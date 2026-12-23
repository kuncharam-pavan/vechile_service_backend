import 'reflect-metadata';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../common/permissions.js';
import { FeedbackService } from './feedback.service.js';

const actor: AuthUser = { userId: 'user-1', email: 'sa@shop.test', name: 'Advisor', role: 'SERVICE_ADVISOR', mechanicId: null };

function order(status: string, feedback: { id: string } | null = null) {
  return {
    id: 'order-1',
    orderNumber: 'JC-2026-00007',
    status,
    vehicle: { customerId: 'cust-9', registrationNumber: 'TS09EA1234' },
    feedback,
  };
}

function setup(o: ReturnType<typeof order> | null) {
  const prisma = {
    serviceOrder: { findUnique: vi.fn().mockResolvedValue(o) },
    feedback: { create: vi.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'fb-1', ...data })) },
  };
  const activity = { log: vi.fn().mockResolvedValue(undefined) };
  const service = new FeedbackService(prisma as never, activity as never);
  return { prisma, activity, service };
}

describe('FeedbackService.create', () => {
  it('rejects feedback for a job that has not been delivered (400)', async () => {
    const { prisma, service } = setup(order('READY_FOR_DELIVERY'));

    await expect(service.create(actor, { serviceOrderId: 'order-1', rating: 5 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.feedback.create).not.toHaveBeenCalled();
  });

  it('rejects a second feedback for the same job (409)', async () => {
    const { prisma, service } = setup(order('DELIVERED', { id: 'fb-existing' }));

    await expect(service.create(actor, { serviceOrderId: 'order-1', rating: 4 })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.feedback.create).not.toHaveBeenCalled();
  });

  it('maps a concurrent duplicate insert (P2002) to 409', async () => {
    const { prisma, service } = setup(order('DELIVERED'));
    prisma.feedback.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' }),
    );

    await expect(service.create(actor, { serviceOrderId: 'order-1', rating: 4 })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('returns 404 for an unknown job', async () => {
    const { service } = setup(null);

    await expect(service.create(actor, { serviceOrderId: 'nope', rating: 3 })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("records delivered-job feedback against the vehicle owner", async () => {
    const { prisma, activity, service } = setup(order('DELIVERED'));

    await service.create(actor, { serviceOrderId: 'order-1', rating: 5, comment: 'Spotless work' });

    expect(prisma.feedback.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { serviceOrderId: 'order-1', customerId: 'cust-9', rating: 5, comment: 'Spotless work' },
      }),
    );
    expect(activity.log).toHaveBeenCalledWith(actor, 'create', 'Feedback', 'fb-1', expect.stringContaining('JC-2026-00007'));
  });
});
