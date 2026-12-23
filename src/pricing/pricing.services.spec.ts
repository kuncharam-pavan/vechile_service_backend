import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../common/permissions.js';
import { DiscountsService } from './discounts.service.js';
import { TaxRatesService } from './tax-rates.service.js';

function model() {
  return {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(async () => []),
    create: vi.fn(async (args: { data: Record<string, unknown> }) => ({ id: 'new', ...args.data })),
    update: vi.fn(async (args: { data: Record<string, unknown> }) => ({ id: 'x', ...args.data })),
    updateMany: vi.fn(async () => ({ count: 1 })),
    delete: vi.fn(),
    count: vi.fn(async () => 0),
  };
}

function createPrisma() {
  const prisma = { taxRate: model(), discount: model(), $transaction: vi.fn() };
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prisma) : Promise.all(arg as unknown[]),
  );
  return prisma;
}

const admin: AuthUser = { userId: 'a-1', email: 'admin@example.com', name: 'Admin', role: 'ADMIN', mechanicId: null };

describe('TaxRatesService', () => {
  let prisma: ReturnType<typeof createPrisma>;
  let service: TaxRatesService;

  beforeEach(() => {
    prisma = createPrisma();
    service = new TaxRatesService(prisma as never, { log: vi.fn() } as never);
  });

  it('keeps a single default: creating a default clears the previous one first', async () => {
    prisma.taxRate.findFirst.mockResolvedValue(null);
    await service.create(admin, { name: 'GST 18%', rate: 18, isDefault: true });
    expect(prisma.taxRate.updateMany).toHaveBeenCalledWith({ where: { isDefault: true }, data: { isDefault: false } });
    expect(prisma.taxRate.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.taxRate.create.mock.invocationCallOrder[0],
    );
  });

  it('rejects an inactive default', async () => {
    await expect(service.create(admin, { name: 'GST 5%', rate: 5, isDefault: true, isActive: false })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects duplicate names', async () => {
    prisma.taxRate.findFirst.mockResolvedValue({ id: 'other' });
    await expect(service.create(admin, { name: 'gst 18%', rate: 18 })).rejects.toBeInstanceOf(ConflictException);
  });

  it('drops the default flag when the default rate is deactivated', async () => {
    prisma.taxRate.findUnique.mockResolvedValue({ id: 't1', name: 'GST 18%', isDefault: true, isActive: true });
    await service.update(admin, 't1', { isActive: false });
    expect(prisma.taxRate.update.mock.calls[0][0].data).toMatchObject({ isActive: false, isDefault: false });
  });

  it('resolves the requested, default or zero rate', async () => {
    prisma.taxRate.findUnique.mockResolvedValue({ id: 't1', name: 'GST 12%', rate: 12, isActive: true });
    expect(await service.resolveRate('t1')).toBe(12);

    prisma.taxRate.findUnique.mockResolvedValue({ id: 't2', name: 'Old', rate: 9, isActive: false });
    await expect(service.resolveRate('t2')).rejects.toBeInstanceOf(BadRequestException);

    prisma.taxRate.findUnique.mockResolvedValue(null);
    await expect(service.resolveRate('t3')).rejects.toBeInstanceOf(NotFoundException);

    prisma.taxRate.findFirst.mockResolvedValue({ rate: 18 });
    expect(await service.resolveRate(undefined)).toBe(18);
    prisma.taxRate.findFirst.mockResolvedValue(null);
    expect(await service.resolveRate(undefined)).toBe(0);
  });
});

describe('DiscountsService', () => {
  let prisma: ReturnType<typeof createPrisma>;
  let service: DiscountsService;

  beforeEach(() => {
    prisma = createPrisma();
    service = new DiscountsService(prisma as never, { log: vi.fn() } as never);
  });

  it('rejects percentage discounts above 100%', async () => {
    await expect(
      service.create(admin, { code: 'HALF', name: 'Too much', type: 'PERCENT', value: 120 }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an inverted validity window', async () => {
    await expect(
      service.create(admin, {
        code: 'WIN',
        name: 'Window',
        type: 'FLAT',
        value: 100,
        validFrom: '2026-12-31',
        validTo: '2026-01-01',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects duplicate codes', async () => {
    prisma.discount.findUnique.mockResolvedValue({ id: 'd0' });
    await expect(service.create(admin, { code: 'SAVE10', name: 'Dup', type: 'PERCENT', value: 10 })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('stores validTo as the end of that day', async () => {
    prisma.discount.findUnique.mockResolvedValue(null);
    await service.create(admin, { code: 'DIWALI', name: 'Diwali', type: 'PERCENT', value: 15, validTo: '2026-11-10' });
    const validTo = prisma.discount.create.mock.calls[0][0].data.validTo as Date;
    expect(validTo.getHours()).toBe(23);
    expect(validTo.getMinutes()).toBe(59);
  });

  it('refuses to delete a discount used by invoices', async () => {
    prisma.discount.findUnique.mockResolvedValue({ id: 'd1', code: 'SAVE10', _count: { invoices: 2 } });
    await expect(service.remove(admin, 'd1')).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.discount.delete).not.toHaveBeenCalled();
  });

  it('refuses a usage limit below what was already used', async () => {
    prisma.discount.findUnique.mockResolvedValue({ id: 'd1', code: 'SAVE10', type: 'PERCENT', value: 10, usedCount: 5 });
    await expect(service.update(admin, 'd1', { usageLimit: 3 })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('validates a code and computes the discount for an amount', async () => {
    prisma.discount.findUnique.mockResolvedValue({
      id: 'd1',
      code: 'SAVE10',
      type: 'PERCENT',
      value: 10,
      maxDiscount: 250,
      isActive: true,
      validFrom: null,
      validTo: null,
      usageLimit: null,
      usedCount: 0,
    });
    const res = await service.validate(' save10 ', 4000);
    expect(prisma.discount.findUnique).toHaveBeenCalledWith({ where: { code: 'SAVE10' } });
    expect(res.amount).toBe(250);
  });

  it('404s for an unknown code and 400s for an unusable one', async () => {
    prisma.discount.findUnique.mockResolvedValue(null);
    await expect(service.validate('NOPE', 100)).rejects.toBeInstanceOf(NotFoundException);

    prisma.discount.findUnique.mockResolvedValue({
      id: 'd1',
      code: 'OLD',
      type: 'FLAT',
      value: 100,
      maxDiscount: null,
      isActive: false,
      validFrom: null,
      validTo: null,
      usageLimit: null,
      usedCount: 0,
    });
    await expect(service.validate('OLD', 100)).rejects.toBeInstanceOf(BadRequestException);
  });
});
