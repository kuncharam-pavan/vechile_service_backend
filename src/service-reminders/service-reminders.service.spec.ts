import 'reflect-metadata';
import {
  BadGatewayException,
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { AuthUser } from '../common/permissions.js';
import { NO_GATEWAY_MESSAGE } from '../notifications/notifications.service.js';
import { ServiceRemindersService } from './service-reminders.service.js';

const actor: AuthUser = { userId: 'u-1', email: 'sa@shop.test', name: 'Advisor', role: 'SERVICE_ADVISOR', mechanicId: null };

const reminder = (reminderStatus = 'PENDING') => ({
  id: 'r-1',
  reminderStatus,
  reminderMessage: 'Oil change due',
  relatedServiceOrderId: 'job-1',
  vehicle: { id: 'v-1', customerId: 'c-1', registrationNumber: 'TS09EA1234', brand: 'Honda', model: 'City' },
});

function setup(opts: { canDeliver: boolean; outcome?: { status: string; error: string | null }; found?: unknown }) {
  const prisma = {
    serviceReminder: {
      findUnique: vi.fn().mockResolvedValue(opts.found === undefined ? reminder() : opts.found),
      update: vi.fn().mockImplementation(({ data }) =>
        Promise.resolve({ ...reminder(), ...data, vehicle: { registrationNumber: 'TS09EA1234' } }),
      ),
    },
  };
  const notifications = {
    canDeliver: opts.canDeliver,
    notify: vi.fn().mockResolvedValue({ id: 'n-1', ...(opts.outcome ?? { status: 'SENT', error: null }) }),
  };
  const activity = { log: vi.fn().mockResolvedValue(undefined) };
  const service = new ServiceRemindersService(prisma as never, activity as never, notifications as never);
  return { prisma, notifications, activity, service };
}

describe('ServiceRemindersService.sendReminder', () => {
  it('answers 503 before recording any notification when no gateway is configured', async () => {
    const { prisma, notifications, activity, service } = setup({ canDeliver: false });

    const error = await service.sendReminder(actor, 'r-1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getStatus()).toBe(503);
    expect((error as ServiceUnavailableException).message).toContain('No SMS or e-mail gateway is configured');
    expect(notifications.notify).not.toHaveBeenCalled();
    expect(prisma.serviceReminder.update).not.toHaveBeenCalled();
    expect(activity.log).not.toHaveBeenCalled();
  });

  it('answers 502 and keeps the reminder pending when the configured gateway rejects the message', async () => {
    const { prisma, notifications, activity, service } = setup({
      canDeliver: true,
      outcome: { status: 'FAILED', error: 'Gateway timeout' },
    });

    const error = await service.sendReminder(actor, 'r-1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BadGatewayException);
    expect((error as BadGatewayException).getStatus()).toBe(502);
    expect((error as BadGatewayException).message).toBe('The reminder could not be delivered: Gateway timeout');
    expect(notifications.notify).toHaveBeenCalledTimes(1);
    expect(prisma.serviceReminder.update).not.toHaveBeenCalled();
    expect(activity.log).not.toHaveBeenCalled();
  });

  it('treats a message that is still queued as not delivered (502)', async () => {
    const { prisma, service } = setup({ canDeliver: true, outcome: { status: 'QUEUED', error: NO_GATEWAY_MESSAGE } });

    await expect(service.sendReminder(actor, 'r-1')).rejects.toThrow(`The reminder could not be delivered: ${NO_GATEWAY_MESSAGE}`);
    expect(prisma.serviceReminder.update).not.toHaveBeenCalled();
  });

  it('falls back to a generic reason when the failed row carries no error text', async () => {
    const { service } = setup({ canDeliver: true, outcome: { status: 'FAILED', error: null } });

    await expect(service.sendReminder(actor, 'r-1')).rejects.toThrow('The reminder could not be delivered: delivery failed');
  });

  it('marks the reminder SENT and logs it only after the gateway accepted the message', async () => {
    const { prisma, notifications, activity, service } = setup({ canDeliver: true });

    const updated = await service.sendReminder(actor, 'r-1');

    expect(notifications.notify).toHaveBeenCalledWith({
      customerId: 'c-1',
      type: 'SERVICE_REMINDER',
      subject: 'Service reminder for TS09EA1234',
      message: 'Honda City (TS09EA1234): Oil change due',
      vehicleId: 'v-1',
      serviceOrderId: 'job-1',
    });
    expect(prisma.serviceReminder.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r-1' },
        data: { reminderStatus: 'SENT', notificationSentAt: expect.any(Date) },
      }),
    );
    expect(updated.reminderStatus).toBe('SENT');
    expect(activity.log).toHaveBeenCalledWith(actor, 'send', 'ServiceReminder', 'r-1', 'Sent a service reminder for TS09EA1234');
  });

  it.each(['CANCELLED', 'COMPLETED'])('refuses to send a %s reminder (400) even with a gateway', async (status) => {
    const { notifications, service } = setup({ canDeliver: true, found: reminder(status) });

    await expect(service.sendReminder(actor, 'r-1')).rejects.toBeInstanceOf(BadRequestException);
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown reminder', async () => {
    const { notifications, service } = setup({ canDeliver: false, found: null });

    await expect(service.sendReminder(actor, 'missing')).rejects.toBeInstanceOf(NotFoundException);
    expect(notifications.notify).not.toHaveBeenCalled();
  });
});
