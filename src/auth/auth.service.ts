import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService, type JwtSignOptions } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { appUrl, jwtRememberExpiresIn } from '../common/config.js';
import { ROLE_PERMISSIONS, type AuthUser } from '../common/permissions.js';
import { ChangePasswordDto, ForgotPasswordDto, LoginDto, ResetPasswordDto, SignUpDto } from './DTO/auth.dto.js';
import { PasswordResetMailer } from './password-reset.mailer.js';

export const BCRYPT_ROUNDS = 12;
const DUMMY_HASH = bcrypt.hashSync('timing-equaliser-not-a-password', BCRYPT_ROUNDS);
const RESET_TOKEN_MINUTES = 30;
/** forgot-password never answers faster than this, so its timing does not reveal registered e-mails. */
const FORGOT_PASSWORD_MIN_MS = 300;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export const SAFE_USER_SELECT = {
  id: true,
  name: true,
  email: true,
  phone: true,
  role: true,
  isActive: true,
  lastLoginAt: true,
  createdAt: true,
  mechanic: { select: { id: true, name: true } },
} as const;

export interface JwtPayload {
  sub: string;
  role: string;
  tv: number;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly activity: ActivityService,
    private readonly resetMailer: PasswordResetMailer,
  ) {}

  async signup(dto: SignUpDto) {
    const existing = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (existing) throw new ConflictException('An account with this email already exists');

    const user = await this.prisma.user.create({
      data: {
        name: dto.name,
        email: dto.email,
        phone: dto.phone,
        passwordHash: await bcrypt.hash(dto.password, BCRYPT_ROUNDS),
        // Least privilege: the account cannot sign in until an admin activates it.
        role: 'SERVICE_ADVISOR',
        isActive: false,
      },
      select: SAFE_USER_SELECT,
    });
    await this.activity.log(null, 'signup', 'User', user.id, `${user.name} requested staff access`);
    return {
      message: 'Account created. An administrator must activate it before you can sign in.',
      user,
    };
  }

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    // Always run bcrypt so response time does not reveal whether the email exists.
    const hash = user?.passwordHash ?? DUMMY_HASH;
    const valid = await bcrypt.compare(dto.password, hash);
    if (!user || !valid) throw new UnauthorizedException('Invalid email or password');
    if (!user.isActive) {
      throw new ForbiddenException('Your account is pending activation or has been disabled');
    }

    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    const payload: JwtPayload = { sub: user.id, role: user.role, tv: user.tokenVersion };
    const options: JwtSignOptions | undefined = dto.remember
      ? { expiresIn: jwtRememberExpiresIn() as JwtSignOptions['expiresIn'] }
      : undefined;
    return {
      token: await this.jwtService.signAsync(payload, options),
      user: await this.me(user.id),
    };
  }

  async me(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: SAFE_USER_SELECT });
    if (!user) throw new UnauthorizedException('Session expired');
    return { ...user, permissions: ROLE_PERMISSIONS[user.role] };
  }

  /** Revokes every token issued to the user so far. */
  async logout(user: AuthUser) {
    await this.prisma.user.update({
      where: { id: user.userId },
      data: { tokenVersion: { increment: 1 } },
    });
    return { message: 'Signed out' };
  }

  /**
   * Starts a self-service reset. The answer never reveals whether the e-mail is
   * registered; only active accounts receive a link. Each request replaces any
   * earlier link, and only a hash of the token is stored.
   */
  async forgotPassword(dto: ForgotPasswordDto) {
    const started = Date.now();
    try {
      await this.issueResetLink(dto.email);
    } finally {
      // Same response time whether or not a link was issued.
      await sleep(FORGOT_PASSWORD_MIN_MS - (Date.now() - started));
    }
    return {
      message: `If an active account exists for that e-mail, we have sent a reset link. It is valid for ${RESET_TOKEN_MINUTES} minutes.`,
    };
  }

  /** Issues a link for an active account; does nothing for unknown or inactive e-mails. */
  private async issueResetLink(email: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, name: true, email: true, isActive: true },
    });
    if (!user?.isActive) return;

    const token = randomBytes(32).toString('base64url');
    await this.prisma.$transaction(async (tx) => {
      await tx.passwordResetToken.deleteMany({ where: { userId: user.id } });
      await tx.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + RESET_TOKEN_MINUTES * 60_000),
        },
      });
      await this.activity.log(null, 'password_reset_request', 'User', user.id, `Password reset requested for ${user.email}`, tx);
    });
    await this.resetMailer.send(user, `${appUrl()}/reset-password?token=${token}`, RESET_TOKEN_MINUTES);
  }

  /** Completes a reset: single use, expiring, and every existing session is revoked. */
  async resetPassword(dto: ResetPasswordDto) {
    const invalid = new BadRequestException('This reset link is invalid or has expired. Please request a new one.');
    const record = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash: hashToken(dto.token) },
      include: { user: { select: { id: true, name: true, isActive: true } } },
    });
    if (!record || record.usedAt || record.expiresAt.getTime() < Date.now() || !record.user.isActive) throw invalid;

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    await this.prisma.$transaction(async (tx) => {
      // Claim the token atomically so two concurrent submissions cannot both use it.
      const claimed = await tx.passwordResetToken.updateMany({
        where: { id: record.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (claimed.count === 0) throw invalid;
      await tx.user.update({
        where: { id: record.userId },
        data: { passwordHash, tokenVersion: { increment: 1 } },
      });
      await tx.passwordResetToken.deleteMany({ where: { userId: record.userId, id: { not: record.id } } });
      await this.activity.log(null, 'password_reset', 'User', record.userId, `${record.user.name} reset their password`, tx);
    });
    return { message: 'Your password has been reset. Sign in with your new password.' };
  }

  async changePassword(user: AuthUser, dto: ChangePasswordDto) {
    const record = await this.prisma.user.findUniqueOrThrow({ where: { id: user.userId } });
    if (!(await bcrypt.compare(dto.currentPassword, record.passwordHash))) {
      throw new BadRequestException('Current password is incorrect');
    }
    if (dto.currentPassword === dto.newPassword) {
      throw new BadRequestException('New password must be different from the current password');
    }
    await this.prisma.user.update({
      where: { id: user.userId },
      data: {
        passwordHash: await bcrypt.hash(dto.newPassword, BCRYPT_ROUNDS),
        tokenVersion: { increment: 1 },
      },
    });
    await this.activity.log(user, 'password_change', 'User', user.userId, `${user.name} changed their password`);
    return { message: 'Password changed. Please sign in again.' };
  }
}
