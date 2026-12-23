import 'reflect-metadata';
import { BadRequestException, ConflictException, ValidationPipe } from '@nestjs/common';
import type { AuthUser } from '../common/permissions.js';
import { UpdatePurchaseDto } from './DTO/purchase.dto.js';
import { buildPurchaseLines, PurchasesService } from './purchases.service.js';

const actor: AuthUser = { userId: 'user-1', email: 'acc@shop.test', name: 'Accountant', role: 'ACCOUNTANT', mechanicId: null };

function makePo(status: string) {
  return {
    id: 'po-1',
    poNumber: 'PO-2026-00001',
    status,
    supplierId: 'sup-1',
    supplier: { id: 'sup-1', name: 'Bosch Distributors', isActive: true },
    items: [
      { id: 'i-1', partId: 'part-a', quantity: 10, unitCost: 250, amount: 2500 },
      { id: 'i-2', partId: 'part-b', quantity: 4, unitCost: 1200.5, amount: 4802 },
    ],
  };
}

function setup(status = 'ORDERED') {
  const po = makePo(status);
  const prisma = {
    purchaseOrder: {
      findUnique: vi.fn().mockResolvedValue(po),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ ...po, status: 'RECEIVED' }),
    },
    part: { update: vi.fn().mockResolvedValue({}) },
    $transaction: vi.fn(),
  };
  // Interactive transactions run the callback with the same mocked client.
  prisma.$transaction.mockImplementation(async (cb: (tx: typeof prisma) => unknown) => cb(prisma));
  const stock = { apply: vi.fn().mockResolvedValue(undefined) };
  const activity = { log: vi.fn().mockResolvedValue(undefined) };
  const numbering = { next: vi.fn().mockResolvedValue('PO-2026-00002') };
  const service = new PurchasesService(prisma as never, activity as never, numbering as never, stock as never);
  return { po, prisma, stock, activity, service };
}

describe('PurchasesService.receive', () => {
  it('adds every received quantity to stock as a PURCHASE movement and updates cost prices', async () => {
    const { prisma, stock, activity, service } = setup('ORDERED');

    const result = await service.receive(actor, 'po-1');

    expect(prisma.purchaseOrder.updateMany).toHaveBeenCalledWith({
      where: { id: 'po-1', status: 'ORDERED' },
      data: expect.objectContaining({ status: 'RECEIVED', receivedAt: expect.any(Date) }),
    });
    expect(stock.apply).toHaveBeenCalledTimes(2);
    expect(stock.apply).toHaveBeenNthCalledWith(1, prisma, expect.objectContaining({
      partId: 'part-a',
      quantity: 10,
      type: 'PURCHASE',
      reference: 'PO-2026-00001',
      userId: 'user-1',
    }));
    expect(stock.apply).toHaveBeenNthCalledWith(2, prisma, expect.objectContaining({
      partId: 'part-b',
      quantity: 4,
      type: 'PURCHASE',
    }));
    expect(prisma.part.update).toHaveBeenCalledWith({ where: { id: 'part-a' }, data: { costPrice: 250 } });
    expect(prisma.part.update).toHaveBeenCalledWith({ where: { id: 'part-b' }, data: { costPrice: 1200.5 } });
    expect(result.status).toBe('RECEIVED');
    expect(activity.log).toHaveBeenCalledWith(actor, 'receive', 'PurchaseOrder', 'po-1', expect.stringContaining('14 units'));
  });

  it.each(['DRAFT', 'RECEIVED', 'CANCELLED'])('refuses to receive a %s purchase order without touching stock', async (status) => {
    const { prisma, stock, service } = setup(status);

    await expect(service.receive(actor, 'po-1')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(stock.apply).not.toHaveBeenCalled();
  });

  it('adds stock only once when a concurrent receive already claimed the order', async () => {
    const { prisma, stock, service } = setup('ORDERED');
    prisma.purchaseOrder.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.receive(actor, 'po-1')).rejects.toBeInstanceOf(ConflictException);
    expect(stock.apply).not.toHaveBeenCalled();
    expect(prisma.part.update).not.toHaveBeenCalled();
  });

  it('propagates a stock failure so the whole receipt rolls back', async () => {
    const { stock, service, activity } = setup('ORDERED');
    stock.apply.mockRejectedValueOnce(new ConflictException('boom'));

    await expect(service.receive(actor, 'po-1')).rejects.toBeInstanceOf(ConflictException);
    expect(activity.log).not.toHaveBeenCalled();
  });
});

describe('PurchasesService.placeOrder', () => {
  it('refuses to place an empty draft', async () => {
    const { prisma, service } = setup('DRAFT');
    prisma.purchaseOrder.findUnique.mockResolvedValue({ ...makePo('DRAFT'), _count: { items: 0 } });

    await expect(service.placeOrder(actor, 'po-1')).rejects.toThrow('Add at least one item');
    expect(prisma.purchaseOrder.updateMany).not.toHaveBeenCalled();
  });
});

// The same pipe configuration as the application (src/app.setup.ts).
const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
const parseUpdate = (body: Record<string, unknown>) =>
  pipe.transform(body, { type: 'body', metatype: UpdatePurchaseDto }) as Promise<UpdatePurchaseDto>;

describe('PurchasesService.update', () => {
  it('clears expectedAt with null and leaves the other fields unchanged', async () => {
    const { prisma, service } = setup('DRAFT');

    await service.update(actor, 'po-1', await parseUpdate({ expectedAt: null }));

    const { where, data } = prisma.purchaseOrder.updateMany.mock.calls[0][0];
    expect(where).toEqual({ id: 'po-1', status: 'DRAFT' });
    expect(data.expectedAt).toBeNull();
    expect(data.supplierId).toBeUndefined();
    expect(data.notes).toBeUndefined();
    expect(data).not.toHaveProperty('totalAmount');
  });

  it('leaves expectedAt unchanged when omitted and parses it when sent', async () => {
    const { prisma, service } = setup('DRAFT');

    await service.update(actor, 'po-1', await parseUpdate({ notes: 'Call before delivery' }));
    expect(prisma.purchaseOrder.updateMany.mock.calls[0][0].data).toMatchObject({
      expectedAt: undefined,
      notes: 'Call before delivery',
    });

    await service.update(actor, 'po-1', await parseUpdate({ expectedAt: '2027-01-15' }));
    expect(prisma.purchaseOrder.updateMany.mock.calls[1][0].data.expectedAt).toEqual(new Date('2027-01-15'));
  });

  it('clears notes with null', async () => {
    const { prisma, service } = setup('DRAFT');
    await service.update(actor, 'po-1', await parseUpdate({ notes: null }));
    expect(prisma.purchaseOrder.updateMany.mock.calls[0][0].data.notes).toBeNull();
  });

  it.each(['ORDERED', 'RECEIVED', 'CANCELLED'])('still refuses to edit a %s purchase order', async (status) => {
    const { prisma, service } = setup(status);

    await expect(service.update(actor, 'po-1', await parseUpdate({ expectedAt: null }))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.purchaseOrder.updateMany).not.toHaveBeenCalled();
  });
});

describe('UpdatePurchaseDto validation', () => {
  it('accepts null for expectedAt and notes', async () => {
    const dto = await parseUpdate({ expectedAt: null, notes: null });
    expect(dto.expectedAt).toBeNull();
    expect(dto.notes).toBeNull();
  });

  it.each([20270115, 'next week', true])('still rejects expectedAt %j', async (expectedAt) => {
    await expect(parseUpdate({ expectedAt })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('keeps validating the other fields', async () => {
    await expect(parseUpdate({ supplierId: 'not-a-uuid' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(parseUpdate({ items: [{ partId: 'x', quantity: 0, unitCost: 1 }] })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(parseUpdate({ status: 'RECEIVED' })).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('buildPurchaseLines', () => {
  it('prices each line and totals with 2-decimal rounding', () => {
    const { lines, totalAmount } = buildPurchaseLines([
      { partId: 'a', quantity: 3, unitCost: 33.33 },
      { partId: 'b', quantity: 2, unitCost: 0.005 },
    ]);
    expect(lines.map((l) => l.amount)).toEqual([99.99, 0.01]);
    expect(totalAmount).toBe(100);
  });

  it('rejects the same part twice', () => {
    expect(() =>
      buildPurchaseLines([
        { partId: 'a', quantity: 1, unitCost: 10 },
        { partId: 'a', quantity: 2, unitCost: 10 },
      ]),
    ).toThrow(BadRequestException);
  });
});
