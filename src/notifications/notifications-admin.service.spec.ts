import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../common/permissions.js';
import { NotificationsAdminService } from './notifications-admin.service.js';
import { NO_GATEWAY_MESSAGE } from './notifications.service.js';

const actor: AuthUser = { userId: 'u-1', email: 'sa@shop.test', name: 'Advisor', role: 'SERVICE_ADVISOR', mechanicId: null };
const CUSTOMER_ID = 'c-1';

type Outcome = 'QUEUED' | 'SENT' | 'FAILED';

function setup(outcome: Outcome) {
  const delivered = {
    id: 'n-1',
    channel: 'WHATSAPP',
    status: outcome,
    error: outcome === 'QUEUED' ? NO_GATEWAY_MESSAGE : outcome === 'FAILED' ? 'Gateway timeout' : null,
  };
  const prisma = {
    customer: { findUnique: vi.fn().mockResolvedValue({ id: CUSTOMER_ID, name: 'Anita Sharma' }) },
    vehicle: { findUnique: vi.fn().mockResolvedValue({ id: 'v-1', customerId: CUSTOMER_ID }) },
    notification: {
      findUnique: vi.fn().mockResolvedValue({ id: 'n-1', channel: 'WHATSAPP', customer: { name: 'Anita Sharma' } }),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ ...delivered, customer: { id: CUSTOMER_ID, name: 'Anita Sharma' } }),
    },
  };
  const notifications = {
    notify: vi.fn().mockResolvedValue(delivered),
    dispatch: vi.fn().mockResolvedValue(delivered),
  };
  const activity = { log: vi.fn().mockResolvedValue(undefined) };
  const service = new NotificationsAdminService(prisma as never, notifications as never, activity as never);
  return { prisma, notifications, activity, service };
}

describe('NotificationsAdminService.send', () => {
  it.each([
    ['QUEUED', 'Queued (not sent) WHATSAPP message to Anita Sharma'],
    ['SENT', 'Sent WHATSAPP message to Anita Sharma'],
    ['FAILED', 'Failed to send WHATSAPP message to Anita Sharma'],
  ] as const)('logs what delivery actually did when the outcome is %s', async (outcome, summary) => {
    const { notifications, activity, service } = setup(outcome);

    const row = await service.send(actor, { customerId: CUSTOMER_ID, channel: 'WHATSAPP', message: 'Your car is ready', vehicleId: 'v-1' });

    expect(notifications.notify).toHaveBeenCalledWith({
      customerId: CUSTOMER_ID,
      type: 'CUSTOM',
      channel: 'WHATSAPP',
      subject: undefined,
      message: 'Your car is ready',
      vehicleId: 'v-1',
    });
    expect(activity.log).toHaveBeenCalledWith(actor, 'notify', 'Notification', 'n-1', summary);
    expect(row.status).toBe(outcome);
  });

  it('never claims a queued message was sent', async () => {
    const { activity, service } = setup('QUEUED');

    await service.send(actor, { customerId: CUSTOMER_ID, channel: 'WHATSAPP', message: 'Hello' });

    const summary = String(activity.log.mock.calls[0][4]);
    expect(summary).not.toMatch(/^Sent\b/);
    expect(summary).toContain('not sent');
  });

  it('refuses an unknown customer, an unknown vehicle and another customer’s vehicle before recording anything', async () => {
    const unknownCustomer = setup('QUEUED');
    unknownCustomer.prisma.customer.findUnique.mockResolvedValue(null);
    await expect(
      unknownCustomer.service.send(actor, { customerId: 'nope', channel: 'SMS', message: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const unknownVehicle = setup('QUEUED');
    unknownVehicle.prisma.vehicle.findUnique.mockResolvedValue(null);
    await expect(
      unknownVehicle.service.send(actor, { customerId: CUSTOMER_ID, channel: 'SMS', message: 'x', vehicleId: 'v-9' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const otherOwner = setup('QUEUED');
    otherOwner.prisma.vehicle.findUnique.mockResolvedValue({ id: 'v-2', customerId: 'c-2' });
    await expect(
      otherOwner.service.send(actor, { customerId: CUSTOMER_ID, channel: 'SMS', message: 'x', vehicleId: 'v-2' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    for (const { notifications, activity } of [unknownCustomer, unknownVehicle, otherOwner]) {
      expect(notifications.notify).not.toHaveBeenCalled();
      expect(activity.log).not.toHaveBeenCalled();
    }
  });
});

describe('NotificationsAdminService.resend', () => {
  it.each([
    ['QUEUED', 'Retried WHATSAPP message to Anita Sharma: queued (not sent)'],
    ['SENT', 'Retried WHATSAPP message to Anita Sharma: sent'],
    ['FAILED', 'Retried WHATSAPP message to Anita Sharma: failed to send'],
  ] as const)('re-dispatches and logs the new outcome (%s)', async (outcome, summary) => {
    const { notifications, activity, service } = setup(outcome);

    const row = await service.resend(actor, 'n-1');

    expect(notifications.dispatch).toHaveBeenCalledWith('n-1');
    expect(activity.log).toHaveBeenCalledWith(actor, 'resend', 'Notification', 'n-1', summary);
    expect(row.status).toBe(outcome);
  });

  it('returns 404 for an unknown notification without dispatching', async () => {
    const { prisma, notifications, activity, service } = setup('QUEUED');
    prisma.notification.findUnique.mockResolvedValue(null);

    await expect(service.resend(actor, 'missing')).rejects.toBeInstanceOf(NotFoundException);
    expect(notifications.dispatch).not.toHaveBeenCalled();
    expect(activity.log).not.toHaveBeenCalled();
  });
});
