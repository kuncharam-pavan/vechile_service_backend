import 'reflect-metadata';
import { BadRequestException, ConflictException, NotFoundException, ValidationPipe, type Type } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../common/permissions.js';
import { PaymentSummaryQueryDto, RefundSummaryQueryDto } from './DTO/payment.dto.js';
import { PaymentsService, paymentWhere, refundWhere } from './payments.service.js';

type Mock = ReturnType<typeof vi.fn>;

function model() {
  return {
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    findMany: vi.fn(async () => []),
    create: vi.fn(),
    update: vi.fn(async (args: { data: unknown }) => args.data),
    count: vi.fn(async () => 0),
    aggregate: vi.fn(),
    groupBy: vi.fn<(args: unknown) => Promise<unknown[]>>(async () => []),
  };
}

function createPrisma() {
  const prisma = {
    invoice: model(),
    payment: model(),
    refund: model(),
    $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prisma) : Promise.all(arg as unknown[]),
  );
  return prisma;
}

const user: AuthUser = { userId: 'u-1', email: 'acc@example.com', name: 'Asha', role: 'ACCOUNTANT', mechanicId: null };
const KEY = '7f1d3a52-3c1e-4f7b-9c55-0a6f3c2b9e11';
const INVOICE_ID = '1b6f8f0e-2f4e-4c55-8a3b-2d9b6c1f0a77';

function invoice(overrides: Record<string, unknown> = {}) {
  return {
    id: INVOICE_ID,
    invoiceNumber: 'INV-2026-00001',
    status: 'ISSUED',
    totalAmount: 1000,
    amountPaid: 0,
    serviceOrder: {
      id: 'job-1',
      vehicleId: 'veh-1',
      vehicle: { customerId: 'cust-1', registrationNumber: 'TS09EA1234' },
    },
    ...overrides,
  };
}

describe('PaymentsService', () => {
  let prisma: ReturnType<typeof createPrisma>;
  let notifications: { notify: Mock; dispatchQueued: Mock };
  let activity: { log: Mock };
  let service: PaymentsService;
  /** Payments that "exist" in the fake database, by idempotency key and id. */
  let stored: Record<string, Record<string, unknown>>;

  beforeEach(() => {
    prisma = createPrisma();
    notifications = { notify: vi.fn(), dispatchQueued: vi.fn() };
    activity = { log: vi.fn() };
    stored = {};
    const numbering = { next: vi.fn(async (prefix: string) => `${prefix}-2026-00001`) };
    const settings = { all: vi.fn(async () => ({ currency: 'INR', invoiceDueDays: 7 })) };
    service = new PaymentsService(
      prisma as never,
      numbering as never,
      activity as never,
      settings as never,
      notifications as never,
    );

    prisma.payment.findUnique.mockImplementation(
      async (args: { where: { id?: string; idempotencyKey?: string; transactionId?: string } }) => {
        const w = args.where;
        if (w.idempotencyKey) return stored[w.idempotencyKey] ?? null;
        if (w.id) return Object.values(stored).find((p) => p.id === w.id) ?? null;
        return null;
      },
    );
    prisma.payment.create.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
      id: 'pay-new',
      refundedAmount: 0,
      ...args.data,
    }));
  });

  const dto = (amount: number, extra: Record<string, unknown> = {}) => ({
    invoiceId: INVOICE_ID,
    amount,
    method: 'UPI' as const,
    idempotencyKey: KEY,
    ...extra,
  });

  describe('create', () => {
    it('records a part payment and marks the invoice PARTIALLY_PAID', async () => {
      prisma.invoice.findUniqueOrThrow.mockResolvedValue(invoice());
      // findOne() after commit
      prisma.payment.findUnique.mockImplementationOnce(async () => null).mockImplementationOnce(async () => null);
      prisma.payment.findUnique.mockImplementation(async () => ({
        id: 'pay-new',
        amount: 400,
        refundedAmount: 0,
        status: 'COMPLETED',
      }));

      const result = await service.create(user, dto(400));

      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      expect(prisma.payment.create.mock.calls[0][0].data).toMatchObject({
        amount: 400,
        status: 'COMPLETED',
        idempotencyKey: KEY,
        paymentNumber: 'PAY-2026-00001',
        receivedBy: 'Asha',
      });
      expect(prisma.invoice.update).toHaveBeenCalledWith({
        where: { id: INVOICE_ID },
        data: { amountPaid: 400, status: 'PARTIALLY_PAID' },
      });
      expect(notifications.notify.mock.calls[0][0]).toMatchObject({ type: 'PAYMENT_RECEIVED', customerId: 'cust-1' });
      expect(notifications.dispatchQueued).toHaveBeenCalledWith({ serviceOrderId: 'job-1' });
      expect(result.refundable).toBe(400);
    });

    it('marks the invoice PAID when the balance is cleared', async () => {
      prisma.invoice.findUniqueOrThrow.mockResolvedValue(invoice({ status: 'PARTIALLY_PAID', amountPaid: 400 }));
      prisma.payment.findUnique
        .mockImplementationOnce(async () => null)
        .mockImplementationOnce(async () => null)
        .mockImplementation(async () => ({ id: 'pay-new', amount: 600, refundedAmount: 0, status: 'COMPLETED' }));

      await service.create(user, dto(600));

      expect(prisma.invoice.update).toHaveBeenCalledWith({
        where: { id: INVOICE_ID },
        data: { amountPaid: 1000, status: 'PAID' },
      });
    });

    it('rejects an overpayment and records nothing', async () => {
      prisma.invoice.findUniqueOrThrow.mockResolvedValue(invoice({ status: 'PARTIALLY_PAID', amountPaid: 700 }));

      await expect(service.create(user, dto(300.01))).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.payment.create).not.toHaveBeenCalled();
      expect(prisma.invoice.update).not.toHaveBeenCalled();
    });

    it('rejects payments against draft or paid invoices', async () => {
      prisma.invoice.findUniqueOrThrow.mockResolvedValue(invoice({ status: 'DRAFT' }));
      await expect(service.create(user, dto(100))).rejects.toBeInstanceOf(ConflictException);

      prisma.invoice.findUniqueOrThrow.mockResolvedValue(invoice({ status: 'PAID', amountPaid: 1000 }));
      await expect(service.create(user, dto(100))).rejects.toThrow(/already fully paid/);
      expect(prisma.payment.create).not.toHaveBeenCalled();
    });

    it('returns the original payment for a retried submission and creates nothing', async () => {
      stored[KEY] = { id: 'pay-1', invoiceId: INVOICE_ID, amount: 400, refundedAmount: 0, status: 'COMPLETED' };

      const result = await service.create(user, dto(400));

      expect(result.id).toBe('pay-1');
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.payment.create).not.toHaveBeenCalled();
      expect(prisma.invoice.update).not.toHaveBeenCalled();
    });

    it('detects a concurrent retry that committed while waiting for the invoice lock', async () => {
      // Not there before the lock, there after it.
      prisma.payment.findUnique
        .mockImplementationOnce(async () => null)
        .mockImplementationOnce(async () => ({ id: 'pay-1', invoiceId: INVOICE_ID, amount: 400 }))
        .mockImplementation(async () => ({ id: 'pay-1', amount: 400, refundedAmount: 0, status: 'COMPLETED' }));

      const result = await service.create(user, dto(400));

      expect(result.id).toBe('pay-1');
      expect(prisma.payment.create).not.toHaveBeenCalled();
      expect(prisma.invoice.update).not.toHaveBeenCalled();
      expect(notifications.dispatchQueued).not.toHaveBeenCalled();
    });

    it('refuses to reuse an idempotency key for a different payment', async () => {
      stored[KEY] = { id: 'pay-1', invoiceId: INVOICE_ID, amount: 400, refundedAmount: 0, status: 'COMPLETED' };
      await expect(service.create(user, dto(500))).rejects.toBeInstanceOf(ConflictException);
    });

    it('turns a unique-key race on idempotencyKey into the original payment', async () => {
      prisma.invoice.findUniqueOrThrow.mockResolvedValue(invoice());
      prisma.payment.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: 'test',
          meta: { target: ['idempotencyKey'] },
        }),
      );
      prisma.payment.findUnique
        .mockImplementationOnce(async () => null) // fast path
        .mockImplementationOnce(async () => null) // under lock
        .mockImplementation(async () => ({ id: 'pay-1', invoiceId: INVOICE_ID, amount: 400, refundedAmount: 0, status: 'COMPLETED' }));

      const result = await service.create(user, dto(400));
      expect(result.id).toBe('pay-1');
    });

    it('rejects a duplicate transaction reference', async () => {
      prisma.invoice.findUniqueOrThrow.mockResolvedValue(invoice());
      prisma.payment.findUnique.mockImplementation(async (args: { where: { transactionId?: string } }) =>
        args.where.transactionId ? { id: 'pay-9' } : null,
      );
      await expect(service.create(user, dto(100, { transactionId: 'UPI-123' }))).rejects.toThrow(/transaction ID/);
      expect(prisma.payment.create).not.toHaveBeenCalled();
    });

    it('404s for an unknown invoice', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]);
      await expect(service.create(user, dto(100))).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('refund', () => {
    const payment = (overrides: Record<string, unknown> = {}) => ({
      id: 'pay-1',
      paymentNumber: 'PAY-2026-00001',
      invoiceId: INVOICE_ID,
      amount: 1000,
      refundedAmount: 0,
      status: 'COMPLETED',
      ...overrides,
    });

    beforeEach(() => {
      prisma.payment.findUnique.mockResolvedValue({ invoiceId: INVOICE_ID });
      prisma.refund.create.mockResolvedValue({ id: 'ref-1' });
      prisma.refund.findUniqueOrThrow.mockResolvedValue({ id: 'ref-1' });
    });

    it('rejects a refund larger than what is refundable', async () => {
      prisma.payment.findUniqueOrThrow.mockResolvedValue(payment({ refundedAmount: 700 }));
      prisma.invoice.findUniqueOrThrow.mockResolvedValue(invoice({ status: 'PAID', amountPaid: 300 }));

      await expect(service.refund(user, 'pay-1', { amount: 300.5, reason: 'Overcharged' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.refund.create).not.toHaveBeenCalled();
    });

    it('partially refunds: payment stays COMPLETED, invoice drops to PARTIALLY_PAID', async () => {
      prisma.payment.findUniqueOrThrow.mockResolvedValue(payment());
      prisma.invoice.findUniqueOrThrow.mockResolvedValue(invoice({ status: 'PAID', amountPaid: 1000 }));

      await service.refund(user, 'pay-1', { amount: 400, reason: 'Goodwill' });

      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      expect(prisma.refund.create).toHaveBeenCalledWith({
        data: { paymentId: 'pay-1', amount: 400, reason: 'Goodwill', processedBy: 'Asha' },
      });
      expect(prisma.payment.update).toHaveBeenCalledWith({
        where: { id: 'pay-1' },
        data: { refundedAmount: 400, status: 'COMPLETED' },
      });
      expect(prisma.invoice.update).toHaveBeenCalledWith({
        where: { id: INVOICE_ID },
        data: { amountPaid: 600, status: 'PARTIALLY_PAID' },
      });
      expect(notifications.notify.mock.calls[0][0]).toMatchObject({ type: 'REFUND_PROCESSED' });
      expect(notifications.dispatchQueued).toHaveBeenCalledWith({ serviceOrderId: 'job-1' });
    });

    it('fully refunds: payment REFUNDED, invoice back to ISSUED', async () => {
      prisma.payment.findUniqueOrThrow.mockResolvedValue(payment({ refundedAmount: 400 }));
      prisma.invoice.findUniqueOrThrow.mockResolvedValue(invoice({ status: 'PARTIALLY_PAID', amountPaid: 600 }));

      await service.refund(user, 'pay-1', { amount: 600, reason: 'Job redone elsewhere' });

      expect(prisma.payment.update).toHaveBeenCalledWith({
        where: { id: 'pay-1' },
        data: { refundedAmount: 1000, status: 'REFUNDED' },
      });
      expect(prisma.invoice.update).toHaveBeenCalledWith({
        where: { id: INVOICE_ID },
        data: { amountPaid: 0, status: 'ISSUED' },
      });
    });

    it('refuses refunds on cancelled invoices', async () => {
      prisma.payment.findUniqueOrThrow.mockResolvedValue(payment());
      prisma.invoice.findUniqueOrThrow.mockResolvedValue(invoice({ status: 'CANCELLED' }));
      await expect(service.refund(user, 'pay-1', { amount: 10, reason: 'Test' })).rejects.toBeInstanceOf(ConflictException);
    });

    it('refuses refunds of an already fully refunded payment', async () => {
      prisma.payment.findUniqueOrThrow.mockResolvedValue(payment({ refundedAmount: 1000, status: 'REFUNDED' }));
      prisma.invoice.findUniqueOrThrow.mockResolvedValue(invoice({ status: 'ISSUED', amountPaid: 0 }));
      await expect(service.refund(user, 'pay-1', { amount: 1, reason: 'Again' })).rejects.toBeInstanceOf(ConflictException);
    });

    it('404s for an unknown payment', async () => {
      prisma.payment.findUnique.mockResolvedValue(null);
      await expect(service.refund(user, 'nope', { amount: 1, reason: 'x y z' })).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('summary', () => {
    const dec = (v: string) => new Prisma.Decimal(v);
    const methodRow = (method: string, amount: string | null, count: number) => ({
      method,
      _sum: { amount: amount === null ? null : dec(amount) },
      _count: { _all: count },
    });
    const totals = (amount: string | null, refundedAmount: string | null) => ({
      _sum: { amount: amount === null ? null : dec(amount), refundedAmount: refundedAmount === null ? null : dec(refundedAmount) },
    });
    const COLLECTED = { status: { in: ['COMPLETED', 'REFUNDED'] } };

    it('counts with the list filter and sums only COMPLETED/REFUNDED rows within it', async () => {
      const q = { method: 'UPI' as const, search: 'INV-2026', from: '2026-12-01', to: '2026-12-31' };
      prisma.payment.count.mockResolvedValue(3);
      prisma.payment.aggregate.mockResolvedValue(totals('4200.50', '1700.10'));
      prisma.payment.groupBy.mockResolvedValue([methodRow('UPI', '4200.50', 2)]);

      const result = await service.summary(q);

      const where = paymentWhere(q);
      expect(prisma.payment.count).toHaveBeenCalledWith({ where });
      expect(prisma.payment.aggregate).toHaveBeenCalledWith({
        where: { AND: [where, COLLECTED] },
        _sum: { amount: true, refundedAmount: true },
      });
      expect(prisma.payment.groupBy.mock.calls[0][0]).toMatchObject({
        by: ['method'],
        where: { AND: [where, COLLECTED] },
        _sum: { amount: true },
        _count: { _all: true },
      });
      expect(prisma.payment.findMany).not.toHaveBeenCalled();
      expect(result).toEqual({
        count: 3,
        collected: 4200.5,
        refunded: 1700.1,
        net: 2500.4,
        byMethod: [{ method: 'UPI', amount: 4200.5, count: 2 }],
      });
    });

    it('keeps a status filter outside COMPLETED/REFUNDED (the money totals then come back empty)', async () => {
      prisma.payment.count.mockResolvedValue(1);
      prisma.payment.aggregate.mockResolvedValue(totals(null, null));

      const result = await service.summary({ status: 'PENDING' });

      expect(prisma.payment.aggregate.mock.calls[0][0].where).toEqual({
        AND: [paymentWhere({ status: 'PENDING' }), COLLECTED],
      });
      expect(result).toEqual({ count: 1, collected: 0, refunded: 0, net: 0, byMethod: [] });
    });

    it('returns numbers rounded to 2 dp and net without float drift', async () => {
      prisma.payment.count.mockResolvedValue(5);
      prisma.payment.aggregate.mockResolvedValue(totals('5700.75', '1700.10'));
      prisma.payment.groupBy.mockResolvedValue([methodRow('CASH', '1500.25', 1), methodRow('UPI', '4200.50', 2)]);

      const result = await service.summary({});

      // 5700.75 − 1700.10 is 4000.6499999999996 in floating point.
      expect(result.net).toBe(4000.65);
      expect(result.collected).toBe(5700.75);
      expect(result.refunded).toBe(1700.1);
      for (const value of [result.collected, result.refunded, result.net, ...result.byMethod.map((m) => m.amount)]) {
        expect(typeof value).toBe('number');
      }

      prisma.payment.aggregate.mockResolvedValue(totals('0.30', '0.10'));
      expect((await service.summary({})).net).toBe(0.2);
    });

    it('orders byMethod by amount (largest first), ties by method name', async () => {
      prisma.payment.aggregate.mockResolvedValue(totals('3200.00', '0'));
      prisma.payment.groupBy.mockResolvedValue([
        methodRow('CASH', '500.00', 1),
        methodRow('UPI', '2000.00', 3),
        methodRow('CARD', '500.00', 2),
        methodRow('BANK_TRANSFER', '200.00', 1),
      ]);

      const { byMethod } = await service.summary({});

      expect(byMethod).toEqual([
        { method: 'UPI', amount: 2000, count: 3 },
        { method: 'CARD', amount: 500, count: 2 },
        { method: 'CASH', amount: 500, count: 1 },
        { method: 'BANK_TRANSFER', amount: 200, count: 1 },
      ]);
    });

    it('answers zeros and an empty breakdown when nothing matches', async () => {
      prisma.payment.count.mockResolvedValue(0);
      prisma.payment.aggregate.mockResolvedValue(totals(null, null));
      prisma.payment.groupBy.mockResolvedValue([]);

      expect(await service.summary({ invoiceId: INVOICE_ID })).toEqual({
        count: 0,
        collected: 0,
        refunded: 0,
        net: 0,
        byMethod: [],
      });
    });
  });

  describe('refundSummary', () => {
    it('counts and totals the refunds matching the refund list filter', async () => {
      const q = { paymentId: 'pay-1', search: 'goodwill', from: '2026-12-01' };
      prisma.refund.aggregate.mockResolvedValue({ _sum: { amount: new Prisma.Decimal('1700.10') }, _count: { _all: 2 } });

      expect(await service.refundSummary(q)).toEqual({ count: 2, amount: 1700.1 });
      expect(prisma.refund.aggregate).toHaveBeenCalledWith({
        where: refundWhere(q),
        _sum: { amount: true },
        _count: { _all: true },
      });
      expect(prisma.refund.findMany).not.toHaveBeenCalled();
    });

    it('answers zeros when nothing matches', async () => {
      prisma.refund.aggregate.mockResolvedValue({ _sum: { amount: null }, _count: { _all: 0 } });
      expect(await service.refundSummary({})).toEqual({ count: 0, amount: 0 });
    });
  });
});

describe('paymentWhere', () => {
  it('maps every list filter, with an inclusive date range on paidAt', () => {
    const where = paymentWhere({
      method: 'CASH',
      status: 'COMPLETED',
      invoiceId: INVOICE_ID,
      from: '2026-12-01',
      to: '2026-12-31',
      search: 'TS 09-EA',
    });
    expect(where).toMatchObject({ method: 'CASH', status: 'COMPLETED', invoiceId: INVOICE_ID });
    expect(where.paidAt).toEqual({
      gte: new Date('2026-12-01T00:00:00.000'),
      lte: new Date('2026-12-31T23:59:59.999'),
    });
    expect(where.OR).toHaveLength(6);
    expect(where.OR).toContainEqual({ paymentNumber: { contains: 'TS 09-EA', mode: 'insensitive' } });
    expect(where.OR).toContainEqual({
      invoice: { serviceOrder: { vehicle: { registrationNumber: { contains: 'TS09EA', mode: 'insensitive' } } } },
    });
  });

  it('filters nothing when no filter is given', () => {
    expect(paymentWhere({})).toEqual({ method: undefined, status: undefined, invoiceId: undefined, paidAt: undefined });
  });
});

describe('refundWhere', () => {
  it('maps the refund list filters, with the date range on createdAt', () => {
    const where = refundWhere({ paymentId: 'pay-1', from: '2026-12-01', search: 'goodwill' });
    expect(where.paymentId).toBe('pay-1');
    expect(where.createdAt).toEqual({ gte: new Date('2026-12-01T00:00:00.000') });
    expect(where.OR).toContainEqual({ reason: { contains: 'goodwill', mode: 'insensitive' } });
    expect(refundWhere({})).toEqual({ paymentId: undefined, createdAt: undefined });
  });
});

describe('summary query DTOs', () => {
  // The same pipe configuration as the application (src/app.setup.ts).
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const parse = <T>(metatype: Type<T>, value: Record<string, string>) =>
    pipe.transform(value, { type: 'query', metatype }) as Promise<T>;

  it('accepts exactly the list filters of GET /payments', async () => {
    const q = await parse(PaymentSummaryQueryDto, {
      method: 'UPI',
      status: 'REFUNDED',
      from: '2026-12-01',
      to: '2026-12-31',
      invoiceId: INVOICE_ID,
      search: '  INV-2026 ',
    });
    expect(q).toEqual({
      method: 'UPI',
      status: 'REFUNDED',
      from: '2026-12-01',
      to: '2026-12-31',
      invoiceId: INVOICE_ID,
      search: 'INV-2026',
    });
  });

  it.each<Record<string, string>>([
    { page: '1' },
    { limit: '10' },
    { sortOrder: 'asc' },
    { method: 'BITCOIN' },
    { from: 'yesterday' },
    { invoiceId: 'INV-1' },
  ])(
    'rejects %j on the payment summary',
    async (value) => {
      await expect(parse(PaymentSummaryQueryDto, value)).rejects.toBeInstanceOf(BadRequestException);
    },
  );

  it('accepts the refund list filters and rejects paging', async () => {
    const q = await parse(RefundSummaryQueryDto, { paymentId: INVOICE_ID, from: '2026-12-01', to: '2026-12-31', search: 'x' });
    expect(q).toEqual({ paymentId: INVOICE_ID, from: '2026-12-01', to: '2026-12-31', search: 'x' });
    await expect(parse(RefundSummaryQueryDto, { page: '2' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(parse(RefundSummaryQueryDto, { paymentId: 'nope' })).rejects.toBeInstanceOf(BadRequestException);
  });
});
