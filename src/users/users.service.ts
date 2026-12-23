import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { BCRYPT_ROUNDS, SAFE_USER_SELECT } from '../auth/auth.service.js';
import { ChangeRoleDto, CreateUserDto, ResetPasswordDto, UpdateDto, UserQueryDto } from './DTO/user.dto.js';

const ROLE_LABELS: Record<UserRole, string> = {
  ADMIN: 'Administrator',
  SERVICE_ADVISOR: 'Service Advisor',
  MECHANIC: 'Mechanic',
  ACCOUNTANT: 'Accountant',
};

/** A signup request: never activated, never signed in. Its role is chosen when it is approved. */
const isPendingRequest = (u: { isActive: boolean; lastLoginAt: Date | null }) => !u.isActive && !u.lastLoginAt;

/**
 * pg_advisory_xact_lock key pair that serialises every change able to remove an
 * active administrator, so two admins demoting each other at the same moment
 * cannot leave the workshop with none.
 */
const ADMIN_LOCK_NAMESPACE = 41_002;
const ADMIN_LOCK_KEY = 1;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
  ) {}

  async list(q: UserQueryDto) {
    const where: Prisma.UserWhereInput = {
      role: q.role,
      isActive: q.isActive,
      ...(q.search && { OR: [{ name: ilike(q.search) }, { email: ilike(q.search) }] }),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        select: SAFE_USER_SELECT,
        orderBy: [{ isActive: 'asc' }, { createdAt: 'desc' }],
        ...pageArgs(q),
      }),
      this.prisma.user.count({ where }),
    ]);
    return paged(data, total, q);
  }

  async getUser(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id }, select: SAFE_USER_SELECT });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async create(actor: AuthUser, dto: CreateUserDto) {
    if (await this.prisma.user.findUnique({ where: { email: dto.email } })) {
      throw new ConflictException('An account with this email already exists');
    }
    const user = await this.prisma.user.create({
      data: {
        name: dto.name,
        email: dto.email,
        phone: dto.phone,
        role: dto.role,
        isActive: true,
        passwordHash: await bcrypt.hash(dto.password, BCRYPT_ROUNDS),
      },
      select: SAFE_USER_SELECT,
    });
    await this.activity.log(actor, 'create', 'User', user.id, `Created ${user.role} account for ${user.name}`);
    return user;
  }

  async updateUser(actor: AuthUser, id: string, dto: UpdateDto) {
    const existing = await this.prisma.user.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('User not found');
    if (Object.values(dto).every((v) => v === undefined)) {
      throw new BadRequestException('Provide at least one field to update');
    }

    // Choosing the role while approving a request is also administrator-only.
    if (dto.role !== undefined && dto.role !== existing.role && actor.role !== 'ADMIN') {
      throw new ForbiddenException('Only an administrator can change roles');
    }
    // Once approved, a role changes only through changeRole(), which records a reason.
    if (dto.role !== undefined && dto.role !== existing.role && !isPendingRequest(existing)) {
      throw new BadRequestException('Use "Change role" and give a reason to change the role of an approved account');
    }

    const demoting = dto.role !== undefined && dto.role !== 'ADMIN' && existing.role === 'ADMIN';
    const disabling = dto.isActive === false && existing.isActive;
    if (id === actor.userId && (demoting || disabling)) {
      throw new BadRequestException('You cannot remove your own admin access or disable your own account');
    }
    const removesAdmin = (demoting || disabling) && existing.role === 'ADMIN';

    if (dto.email && dto.email !== existing.email) {
      const clash = await this.prisma.user.findUnique({ where: { email: dto.email } });
      if (clash) throw new ConflictException('An account with this email already exists');
    }

    // Role or status changes revoke existing sessions so new rights apply at once.
    const revoke = (dto.role !== undefined && dto.role !== existing.role) || disabling;
    return this.prisma.$transaction(async (tx) => {
      if (removesAdmin) await this.assertAnotherAdmin(tx, id);
      const user = await tx.user.update({
        where: { id },
        data: { ...dto, ...(revoke && { tokenVersion: { increment: 1 } }) },
        select: SAFE_USER_SELECT,
      });
      await this.activity.log(actor, 'update', 'User', id, `Updated account ${user.name}`, tx);
      return user;
    });
  }

  /**
   * Change an approved account's role. The role decides what the user can access,
   * so their sessions are revoked and the change and its reason go to the activity log.
   */
  async changeRole(actor: AuthUser, id: string, dto: ChangeRoleDto) {
    // Only administrators change roles, even if users.manage is ever granted to another role.
    if (actor.role !== 'ADMIN') throw new ForbiddenException('Only an administrator can change roles');
    const existing = await this.prisma.user.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('User not found');
    if (id === actor.userId) throw new BadRequestException('You cannot change your own role');
    if (isPendingRequest(existing)) {
      throw new BadRequestException('Approve this access request first; the role is chosen when approving');
    }
    if (dto.role === existing.role) throw new BadRequestException(`${existing.name} is already ${ROLE_LABELS[dto.role]}`);

    return this.prisma.$transaction(async (tx) => {
      if (existing.role === 'ADMIN' && existing.isActive) await this.assertAnotherAdmin(tx, id);
      const user = await tx.user.update({
        where: { id },
        data: { role: dto.role, tokenVersion: { increment: 1 } },
        select: SAFE_USER_SELECT,
      });
      await this.activity.log(
        actor,
        'change_role',
        'User',
        id,
        `Changed ${user.name}'s role from ${ROLE_LABELS[existing.role]} to ${ROLE_LABELS[dto.role]}. Reason: ${dto.reason}`,
        tx,
      );
      return user;
    });
  }

  async resetPassword(actor: AuthUser, id: string, dto: ResetPasswordDto) {
    await this.getUser(id);
    await this.prisma.user.update({
      where: { id },
      data: {
        passwordHash: await bcrypt.hash(dto.password, BCRYPT_ROUNDS),
        tokenVersion: { increment: 1 },
      },
    });
    await this.activity.log(actor, 'reset_password', 'User', id, 'Reset a staff password');
    return { message: 'Password reset' };
  }

  async deleteUser(actor: AuthUser, id: string) {
    const existing = await this.prisma.user.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('User not found');
    if (id === actor.userId) throw new BadRequestException('You cannot delete your own account');

    return this.prisma.$transaction(async (tx) => {
      if (existing.role === 'ADMIN' && existing.isActive) await this.assertAnotherAdmin(tx, id);
      // Related rows (mechanic profile, activity, inspections) use onDelete: SetNull.
      const user = await tx.user.delete({ where: { id }, select: SAFE_USER_SELECT });
      await this.activity.log(actor, 'delete', 'User', id, `Deleted account ${existing.name}`, tx);
      return user;
    });
  }

  /** Must run inside the transaction that removes the admin; holds the admin lock until it ends. */
  private async assertAnotherAdmin(tx: Prisma.TransactionClient, excludingId: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADMIN_LOCK_NAMESPACE}::int, ${ADMIN_LOCK_KEY}::int)`;
    const admins = await tx.user.count({
      where: { role: 'ADMIN', isActive: true, id: { not: excludingId } },
    });
    if (admins === 0) throw new BadRequestException('At least one active administrator is required');
  }
}
