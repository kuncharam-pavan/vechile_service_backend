import 'reflect-metadata';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { AuthUser } from '../common/permissions.js';
import { PartsService } from './parts.service.js';

const actor: AuthUser = { userId: 'user-1', email: 'admin@shop.test', name: 'Admin', role: 'ADMIN', mechanicId: null };

function setup() {
  const part = { id: 'part-1', partName: 'Brake Pad Set', partCode: 'BRK-001', availableStock: 3, minimumStock: 5 };
  const prisma = {
    part: {
      findUnique: vi.fn().mockResolvedValue(part),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ ...part, availableStock: 8 }),
    },
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(async (cb: (tx: typeof prisma) => unknown) => cb(prisma));
  const stock = { apply: vi.fn().mockResolvedValue(undefined) };
  const activity = { log: vi.fn().mockResolvedValue(undefined) };
  const service = new PartsService(prisma as never, activity as never, stock as never);
  return { part, prisma, stock, activity, service };
}

describe('PartsService.adjustStock', () => {
  it('rejects a zero adjustment before touching the ledger', async () => {
    const { prisma, stock, service } = setup();

    await expect(service.adjustStock(actor, 'part-1', { quantity: 0, note: 'stock take' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(stock.apply).not.toHaveBeenCalled();
  });

  it('rejects a fractional adjustment', async () => {
    const { stock, service } = setup();

    await expect(service.adjustStock(actor, 'part-1', { quantity: 1.5, note: 'x' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(stock.apply).not.toHaveBeenCalled();
  });

  it('surfaces the conflict when a write-off would take stock below zero', async () => {
    const { stock, activity, service } = setup();
    stock.apply.mockRejectedValue(
      new ConflictException('Insufficient stock for Brake Pad Set: 3 available, 10 needed'),
    );

    await expect(service.adjustStock(actor, 'part-1', { quantity: -10, note: 'damaged' })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(stock.apply).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ quantity: -10 }));
    expect(activity.log).not.toHaveBeenCalled();
  });

  it('books a positive adjustment as an ADJUSTMENT movement with the note', async () => {
    const { prisma, stock, activity, service } = setup();

    const result = await service.adjustStock(actor, 'part-1', { quantity: 5, note: 'Found in rack B' });

    expect(stock.apply).toHaveBeenCalledWith(prisma, {
      partId: 'part-1',
      quantity: 5,
      type: 'ADJUSTMENT',
      reference: 'Manual adjustment',
      note: 'Found in rack B',
      userId: 'user-1',
    });
    expect(result.availableStock).toBe(8);
    expect(activity.log).toHaveBeenCalledWith(actor, 'adjust_stock', 'Part', 'part-1', expect.stringContaining('+5'));
  });

  it('returns 404 for an unknown part', async () => {
    const { prisma, stock, service } = setup();
    prisma.part.findUnique.mockResolvedValue(null);

    await expect(service.adjustStock(actor, 'missing', { quantity: 2, note: 'x' })).rejects.toThrow('Part not found');
    expect(stock.apply).not.toHaveBeenCalled();
  });
});
