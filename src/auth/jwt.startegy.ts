import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../prisma/prisma.service.js';
import { jwtSecret } from '../common/config.js';
import type { AuthUser } from '../common/permissions.js';
import type { JwtPayload } from './auth.service.js';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private readonly prisma: PrismaService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: jwtSecret(),
      algorithms: ['HS256'],
    });
  }

  // Re-checks the user on every request, so deactivation, role changes and
  // logout (token version bump) take effect immediately.
  async validate(payload: JwtPayload): Promise<AuthUser> {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: { mechanic: { select: { id: true } } },
    });
    if (!user || !user.isActive || user.tokenVersion !== payload.tv) {
      throw new UnauthorizedException('Session expired, please sign in again');
    }
    return {
      userId: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      mechanicId: user.mechanic?.id ?? null,
    };
  }
}
