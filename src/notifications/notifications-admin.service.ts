import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { NotificationsService } from './notifications.service.js';
import { CreateNotificationDto, NotificationQueryDto } from './DTO/notification.dto.js';

/** Activity-log wording for what delivery actually did (never claims a queued message was sent). */
function outcomeVerb(status: string): string {
  if (status === 'SENT') return 'Sent';
  if (status === 'FAILED') return 'Failed to send';
  return 'Queued (not sent)';
}

const LIST_INCLUDE = {
  customer: { select: { id: true, name: true } },
  vehicle: { select: { registrationNumber: true } },
} satisfies Prisma.NotificationInclude;

/**
 * Staff-facing notification log: listing, one-off messages and re-sends.
 * Delivery itself is done by the global NotificationsService.
 */
@Injectable()
export class NotificationsAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly activity: ActivityService,
  ) {}

  async list(q: NotificationQueryDto) {
    const where: Prisma.NotificationWhereInput = {
      status: q.status,
      channel: q.channel,
      customerId: q.customerId,
      type: q.type,
      ...(q.search && {
        OR: [
          { message: ilike(q.search) },
          { subject: ilike(q.search) },
          { recipient: ilike(q.search) },
          { customer: { name: ilike(q.search) } },
        ],
      }),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.notification.findMany({
        where,
        include: LIST_INCLUDE,
        orderBy: { createdAt: q.sortOrder ?? 'desc' },
        ...pageArgs(q),
      }),
      this.prisma.notification.count({ where }),
    ]);
    return paged(data, total, q);
  }

  async send(actor: AuthUser, dto: CreateNotificationDto) {
    const customer = await this.prisma.customer.findUnique({ where: { id: dto.customerId } });
    if (!customer) throw new NotFoundException('Customer not found');
    if (dto.vehicleId) {
      const vehicle = await this.prisma.vehicle.findUnique({ where: { id: dto.vehicleId } });
      if (!vehicle) throw new NotFoundException('Vehicle not found');
      if (vehicle.customerId !== dto.customerId) {
        throw new BadRequestException('This vehicle does not belong to the selected customer');
      }
    }

    const sent = await this.notifications.notify({
      customerId: dto.customerId,
      type: 'CUSTOM',
      channel: dto.channel,
      subject: dto.subject,
      message: dto.message,
      vehicleId: dto.vehicleId,
    });
    await this.activity.log(actor, 'notify', 'Notification', sent.id, `${outcomeVerb(sent.status)} ${dto.channel} message to ${customer.name}`);
    return this.prisma.notification.findUniqueOrThrow({ where: { id: sent.id }, include: LIST_INCLUDE });
  }

  async resend(actor: AuthUser, id: string) {
    const existing = await this.prisma.notification.findUnique({
      where: { id },
      include: { customer: { select: { name: true } } },
    });
    if (!existing) throw new NotFoundException('Notification not found');

    const result = await this.notifications.dispatch(id);
    await this.activity.log(
      actor,
      'resend',
      'Notification',
      id,
      `Retried ${existing.channel} message to ${existing.customer.name}: ${outcomeVerb(result.status).toLowerCase()}`,
    );
    return this.prisma.notification.findUniqueOrThrow({ where: { id }, include: LIST_INCLUDE });
  }
}
