import 'reflect-metadata';
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { AuthUser } from '../common/permissions.js';
import { ServiceRemindersService } from '../service-reminders/service-reminders.service.js';
import { NO_GATEWAY_MESSAGE, NotificationProvider, NotificationsService } from './notifications.service.js';

const queued = {
  id: 'n-1',
  channel: 'SMS',
  recipient: '9876543210',
  subject: null,
  message: 'Your car is ready',
  status: 'QUEUED',
};

function setup(provider: Partial<NotificationProvider>) {
  const prisma = {
    notification: {
      findUnique: vi.fn().mockResolvedValue(queued),
      update: vi.fn().mockImplementation(({ data }) => Promise.resolve({ ...queued, ...data })),
    },
  };
  const service = new NotificationsService(prisma as never, provider as NotificationProvider);
  return { prisma, service };
}

describe('NotificationsService.dispatch', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('never reports a message as sent when no gateway is configured', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const deliver = vi.fn();
    const { prisma, service } = setup({ configured: false, deliver });

    const result = await service.dispatch('n-1');

    expect(deliver).not.toHaveBeenCalled();
    expect(result.status).toBe('QUEUED');
    expect(prisma.notification.update).toHaveBeenCalledWith({
      where: { id: 'n-1' },
      data: { status: 'QUEUED', sentAt: null, error: NO_GATEWAY_MESSAGE },
    });
    expect(service.canDeliver).toBe(false);
  });

  it('does not log the recipient or message text in production', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      const { service } = setup({ configured: false, deliver: vi.fn() });
      await service.dispatch('n-1');
    } finally {
      process.env.NODE_ENV = previous;
    }
    const written = [...warn.mock.calls, ...log.mock.calls].flat().join(' ');
    expect(written).not.toContain(queued.recipient);
    expect(written).not.toContain(queued.message);
  });

  it('marks a delivered message SENT and a gateway error FAILED', async () => {
    const ok = setup({ configured: true, deliver: vi.fn().mockResolvedValue(undefined) });
    expect((await ok.service.dispatch('n-1')).status).toBe('SENT');

    const failing = setup({ configured: true, deliver: vi.fn().mockRejectedValue(new Error('Gateway timeout')) });
    const failed = await failing.service.dispatch('n-1');
    expect(failed.status).toBe('FAILED');
    expect(failed.error).toBe('Gateway timeout');
  });

  it('the default provider is not configured and refuses to deliver', async () => {
    const provider = new NotificationProvider();
    expect(provider.configured).toBe(false);
    await expect(provider.deliver('SMS', '9876543210', null, 'hi')).rejects.toThrow('No SMS gateway is configured');
  });
});

describe('NotificationsService.notify and dispatchQueued', () => {
  const customer = { id: 'c-1', name: 'Anita', email: 'anita@shop.test', phone: '9876543210' };

  function notifySetup(configured: boolean) {
    const rows = new Map<string, Record<string, unknown>>();
    const db = {
      customer: { findUnique: vi.fn().mockResolvedValue(customer) },
      notification: {
        create: vi.fn().mockImplementation(({ data }) => {
          const row = { id: `n-${rows.size + 1}`, error: null, sentAt: null, ...data };
          rows.set(row.id, row);
          return Promise.resolve(row);
        }),
        findUnique: vi.fn().mockImplementation(({ where }) => Promise.resolve(rows.get(where.id) ?? null)),
        findMany: vi.fn().mockImplementation(() => Promise.resolve([...rows.values()].filter((r) => r.status === 'QUEUED'))),
        update: vi.fn().mockImplementation(({ where, data }) => {
          const row = { ...rows.get(where.id), ...data };
          rows.set(where.id, row);
          return Promise.resolve(row);
        }),
      },
    };
    const deliver = vi.fn().mockResolvedValue(undefined);
    const service = new NotificationsService(db as never, { configured, deliver } as unknown as NotificationProvider);
    return { db, deliver, service };
  }

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('records a QUEUED row and, without a gateway, leaves it queued with the reason', async () => {
    const { db, deliver, service } = notifySetup(false);

    const row = await service.notify({ customerId: 'c-1', type: 'CUSTOM', message: 'Your car is ready' });

    expect(db.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ channel: 'SMS', recipient: customer.phone, status: 'QUEUED' }),
    });
    expect(deliver).not.toHaveBeenCalled();
    expect(row).toMatchObject({ status: 'QUEUED', sentAt: null, error: NO_GATEWAY_MESSAGE });
  });

  it('addresses e-mail to the customer e-mail and delivers through a configured gateway', async () => {
    const { deliver, service } = notifySetup(true);

    const row = await service.notify({ customerId: 'c-1', type: 'CUSTOM', channel: 'EMAIL', subject: 'Hi', message: 'Ready' });

    expect(deliver).toHaveBeenCalledWith('EMAIL', customer.email, 'Hi', 'Ready');
    expect(row).toMatchObject({ status: 'SENT', error: null });
    expect(service.canDeliver).toBe(true);
  });

  it('inside a transaction only writes the row; dispatchQueued delivers it after commit', async () => {
    const { db, deliver, service } = notifySetup(true);
    const tx = db;

    const row = await service.notify({ customerId: 'c-1', type: 'WORK_STARTED', message: 'Started', serviceOrderId: 'job-1' }, tx as never);
    expect(row.status).toBe('QUEUED');
    expect(db.notification.update).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();

    await service.dispatchQueued({ serviceOrderId: 'job-1' });
    expect(db.notification.findMany).toHaveBeenCalledWith({ where: { serviceOrderId: 'job-1', status: 'QUEUED' } });
    expect(deliver).toHaveBeenCalledTimes(1);
    expect((await db.notification.findUnique({ where: { id: row.id } })).status).toBe('SENT');
  });

  it('refuses to notify an unknown customer and to dispatch an unknown notification', async () => {
    const { db, service } = notifySetup(false);
    db.customer.findUnique.mockResolvedValue(null);

    await expect(service.notify({ customerId: 'nope', type: 'CUSTOM', message: 'x' })).rejects.toThrow('Customer not found');
    await expect(service.dispatch('missing')).rejects.toThrow('Notification not found');
    expect(db.notification.create).not.toHaveBeenCalled();
  });
});

describe('ServiceRemindersService.sendReminder without a gateway', () => {
  it('returns 503 and leaves the reminder untouched', async () => {
    const actor: AuthUser = { userId: 'u-1', email: 'sa@shop.test', name: 'Advisor', role: 'SERVICE_ADVISOR', mechanicId: null };
    const prisma = {
      serviceReminder: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'r-1',
          reminderStatus: 'PENDING',
          reminderMessage: 'Oil change due',
          relatedServiceOrderId: null,
          vehicle: { id: 'v-1', customerId: 'c-1', registrationNumber: 'TS09EA1234', brand: 'Honda', model: 'City' },
        }),
        update: vi.fn(),
      },
    };
    const notifications = { canDeliver: false, notify: vi.fn() };
    const activity = { log: vi.fn() };
    const service = new ServiceRemindersService(prisma as never, activity as never, notifications as never);

    await expect(service.sendReminder(actor, 'r-1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(notifications.notify).not.toHaveBeenCalled();
    expect(prisma.serviceReminder.update).not.toHaveBeenCalled();
    expect(activity.log).not.toHaveBeenCalled();
  });
});
