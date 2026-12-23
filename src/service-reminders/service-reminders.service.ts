import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { createReminder, queryReminder, updateReminder } from './DTO/service-reminder.dto.js';

const REMINDER_INCLUDE = {
  vehicle: {
    select: {
      registrationNumber: true,
      brand: true,
      model: true,
      customer: { select: { id: true, name: true, phone: true } },
    },
  },
  relatedServiceOrder: { select: { id: true, orderNumber: true } },
} satisfies Prisma.ServiceReminderInclude;

function endOfToday() {
  const d = new Date();
  d.setHours(23, 59, 59, 999);
  return d;
}

@Injectable()
export class ServiceRemindersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
    private readonly notifications: NotificationsService,
  ) {}

  private async ensureVehicleExists(vehicleId: string) {
    const vehicle = await this.prisma.vehicle.findUnique({ where: { id: vehicleId } });
    if (!vehicle) {
      throw new NotFoundException('Vehicle not found');
    }
    return vehicle;
  }

  /** The related job card must exist and belong to the same vehicle. */
  private async ensureServiceOrderMatches(serviceOrderId: string, vehicleId: string) {
    const order = await this.prisma.serviceOrder.findUnique({ where: { id: serviceOrderId } });
    if (!order) {
      throw new NotFoundException('Related service order not found');
    }
    if (order.vehicleId !== vehicleId) {
      throw new BadRequestException('The related service order belongs to a different vehicle');
    }
  }

  private async getReminderOrThrow(id: string) {
    const reminder = await this.prisma.serviceReminder.findUnique({ where: { id } });
    if (!reminder) {
      throw new NotFoundException('Service reminder not found');
    }
    return reminder;
  }

  async createReminder(actor: AuthUser, dto: createReminder) {
    if (dto.reminderDate === undefined && dto.reminderMileage === undefined) {
      throw new BadRequestException('Provide reminderDate or reminderMileage');
    }

    const vehicle = await this.ensureVehicleExists(dto.vehicleId);
    if (dto.relatedServiceOrderId) {
      await this.ensureServiceOrderMatches(dto.relatedServiceOrderId, dto.vehicleId);
    }

    const reminder = await this.prisma.serviceReminder.create({
      data: {
        reminderMessage: dto.reminderMessage,
        reminderDate: dto.reminderDate ? new Date(dto.reminderDate) : undefined,
        reminderMileage: dto.reminderMileage,
        vehicleId: dto.vehicleId,
        relatedServiceOrderId: dto.relatedServiceOrderId,
      },
      include: REMINDER_INCLUDE,
    });
    await this.activity.log(actor, 'create', 'ServiceReminder', reminder.id, `Scheduled a service reminder for ${vehicle.registrationNumber}`);
    return reminder;
  }

  async getAllReminders(q: queryReminder) {
    const where: Prisma.ServiceReminderWhereInput = {
      vehicleId: q.vehicleId,
      reminderStatus: q.reminderStatus,
      ...(q.due && { reminderDate: { lte: endOfToday() } }),
      ...(q.search && {
        OR: [
          { reminderMessage: ilike(q.search) },
          { vehicle: { registrationNumber: ilike(q.search.replace(/\s/g, '')) } },
          { vehicle: { customer: { name: ilike(q.search) } } },
        ],
      }),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.serviceReminder.findMany({
        where,
        include: REMINDER_INCLUDE,
        orderBy: [{ reminderDate: { sort: q.sortOrder ?? 'asc', nulls: 'last' } }, { createdAt: 'desc' }],
        ...pageArgs(q),
      }),
      this.prisma.serviceReminder.count({ where }),
    ]);
    return paged(data, total, q);
  }

  async readReminder(id: string) {
    const reminder = await this.prisma.serviceReminder.findUnique({ where: { id }, include: REMINDER_INCLUDE });
    if (!reminder) {
      throw new NotFoundException('Service reminder not found');
    }
    return reminder;
  }

  async updateReminder(actor: AuthUser, id: string, dto: updateReminder) {
    const existing = await this.getReminderOrThrow(id);

    if (dto.reminderStatus === 'SENT' && existing.reminderStatus !== 'SENT') {
      throw new BadRequestException('Use the send action to notify the customer and mark the reminder as sent');
    }

    const vehicleId = dto.vehicleId ?? existing.vehicleId;
    if (dto.vehicleId && dto.vehicleId !== existing.vehicleId) {
      await this.ensureVehicleExists(dto.vehicleId);
    }
    const relatedOrderId = dto.relatedServiceOrderId ?? existing.relatedServiceOrderId;
    if (relatedOrderId && (dto.relatedServiceOrderId || dto.vehicleId)) {
      await this.ensureServiceOrderMatches(relatedOrderId, vehicleId);
    }

    const reminder = await this.prisma.serviceReminder.update({
      where: { id },
      data: {
        reminderMessage: dto.reminderMessage,
        reminderDate: dto.reminderDate ? new Date(dto.reminderDate) : undefined,
        reminderMileage: dto.reminderMileage,
        reminderStatus: dto.reminderStatus,
        vehicleId: dto.vehicleId,
        relatedServiceOrderId: dto.relatedServiceOrderId,
      },
      include: REMINDER_INCLUDE,
    });
    await this.activity.log(actor, 'update', 'ServiceReminder', id, `Updated service reminder for ${reminder.vehicle.registrationNumber}`);
    return reminder;
  }

  async sendReminder(actor: AuthUser, id: string) {
    const reminder = await this.prisma.serviceReminder.findUnique({
      where: { id },
      include: { vehicle: { select: { id: true, customerId: true, registrationNumber: true, brand: true, model: true } } },
    });
    if (!reminder) throw new NotFoundException('Service reminder not found');
    if (reminder.reminderStatus === 'CANCELLED' || reminder.reminderStatus === 'COMPLETED') {
      throw new BadRequestException(`A ${reminder.reminderStatus} reminder cannot be sent`);
    }
    if (!this.notifications.canDeliver) {
      throw new ServiceUnavailableException(
        'No SMS or e-mail gateway is configured, so reminders cannot be sent from the app yet. Contact the customer directly.',
      );
    }

    const { vehicle } = reminder;
    const notification = await this.notifications.notify({
      customerId: vehicle.customerId,
      type: 'SERVICE_REMINDER',
      subject: `Service reminder for ${vehicle.registrationNumber}`,
      message: `${vehicle.brand} ${vehicle.model} (${vehicle.registrationNumber}): ${reminder.reminderMessage}`,
      vehicleId: vehicle.id,
      serviceOrderId: reminder.relatedServiceOrderId,
    });
    if (notification.status !== 'SENT') {
      throw new BadGatewayException(`The reminder could not be delivered: ${notification.error ?? 'delivery failed'}`);
    }

    const updated = await this.prisma.serviceReminder.update({
      where: { id },
      data: { reminderStatus: 'SENT', notificationSentAt: new Date() },
      include: REMINDER_INCLUDE,
    });
    await this.activity.log(actor, 'send', 'ServiceReminder', id, `Sent a service reminder for ${vehicle.registrationNumber}`);
    return updated;
  }

  async deleteReminder(actor: AuthUser, id: string) {
    await this.getReminderOrThrow(id);
    await this.prisma.serviceReminder.delete({ where: { id } });
    await this.activity.log(actor, 'delete', 'ServiceReminder', id, 'Deleted a service reminder');
    return { id };
  }
}
