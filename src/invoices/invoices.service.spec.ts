import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../common/permissions.js';
import { DiscountsService } from '../pricing/discounts.service.js';
import { TaxRatesService } from '../pricing/tax-rates.service.js';
import { InvoicesService } from './invoices.service.js';

type Mock = ReturnType<typeof vi.fn>;
type Model = Record<
  'findUnique' | 'findUniqueOrThrow' | 'findFirst' | 'findMany' | 'create' | 'update' | 'updateMany' | 'deleteMany' | 'delete' | 'count',
  Mock
>;

function model(): Model {
  return {
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(async () => []),
    create: vi.fn(),
    update: vi.fn(async (args: { data: unknown }) => args.data),
    updateMany: vi.fn(async () => ({ count: 1 })),
    deleteMany: vi.fn(async () => ({ count: 0 })),
    delete: vi.fn(),
    count: vi.fn(async () => 0),
  };
}

/** Minimal Prisma double: interactive transactions run against the same object. */
function createPrisma() {
  const prisma = {
    invoice: model(),
    invoiceItem: model(),
    discount: model(),
    taxRate: model(),
    serviceOrder: model(),
    serviceStatusHistory: model(),
    jobLabour: model(),
    partUsage: model(),
    $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prisma) : Promise.all(arg as unknown[]),
  );
  return prisma;
}

const user: AuthUser = { userId: 'u-1', email: 'acc@example.com', name: 'Asha', role: 'ACCOUNTANT', mechanicId: null };

const completedJob = {
  id: 'job-1',
  orderNumber: 'JC-2026-00001',
  status: 'COMPLETED',
  vehicleId: 'veh-1',
  vehicle: { customerId: 'cust-1', registrationNumber: 'TS09EA1234', brand: 'Honda', model: 'City' },
};

const save10 = {
  id: 'disc-1',
  code: 'SAVE10',
  type: 'PERCENT',
  value: 10,
  maxDiscount: 100,
  isActive: true,
  validFrom: null,
  validTo: null,
  usageLimit: null,
  usedCount: 0,
};

describe('InvoicesService', () => {
  let prisma: ReturnType<typeof createPrisma>;
  let activity: { log: Mock };
  let notifications: { notify: Mock; dispatchQueued: Mock };
  let service: InvoicesService;

  beforeEach(() => {
    prisma = createPrisma();
    activity = { log: vi.fn() };
    notifications = { notify: vi.fn(), dispatchQueued: vi.fn() };
    const numbering = { next: vi.fn(async (prefix: string) => `${prefix}-2026-00001`) };
    const settings = { all: vi.fn(async () => ({ invoiceDueDays: 7, currency: 'INR' })) };
    service = new InvoicesService(
      prisma as never,
      numbering as never,
      activity as never,
      settings as never,
      notifications as never,
      new DiscountsService(prisma as never, activity as never),
      new TaxRatesService(prisma as never, activity as never),
    );
    // findOne() after a command
    prisma.invoice.findUnique.mockImplementation(async () => ({
      id: 'inv-1',
      status: 'DRAFT',
      totalAmount: 1652,
      amountPaid: 0,
    }));
  });

  function jobWithLines(invoice: unknown = null) {
    prisma.serviceOrder.findUnique.mockResolvedValue({ ...completedJob, invoice });
    prisma.jobLabour.findMany.mockResolvedValue([
      { description: 'Periodic service', hours: 2, rate: 500, amount: 1000, createdAt: new Date() },
    ]);
    prisma.partUsage.findMany.mockResolvedValue([
      { quantity: 2, unitPrice: 250, part: { partName: 'Oil filter', partCode: 'OF-110' } },
    ]);
    prisma.taxRate.findFirst.mockResolvedValue({ id: 'tax-1', name: 'GST 18%', rate: 18, isActive: true, isDefault: true });
    prisma.invoice.create.mockResolvedValue({ id: 'inv-1', invoiceNumber: 'INV-2026-00001' });
  }

  describe('generate', () => {
    it('rejects a second invoice for the same job with 409', async () => {
      prisma.serviceOrder.findUnique.mockResolvedValue({
        ...completedJob,
        status: 'READY_FOR_DELIVERY',
        invoice: { id: 'inv-1', invoiceNumber: 'INV-2026-00001', status: 'ISSUED' },
      });
      await expect(service.generate(user, { serviceOrderId: 'job-1' })).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.invoice.create).not.toHaveBeenCalled();
      expect(prisma.invoice.update).not.toHaveBeenCalled();
    });

    it('requires the job to be COMPLETED', async () => {
      prisma.serviceOrder.findUnique.mockResolvedValue({ ...completedJob, status: 'IN_PROGRESS', invoice: null });
      await expect(service.generate(user, { serviceOrderId: 'job-1' })).rejects.toThrow(/COMPLETED/);
    });

    it('404s for an unknown job', async () => {
      prisma.serviceOrder.findUnique.mockResolvedValue(null);
      await expect(service.generate(user, { serviceOrderId: 'job-x' })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('prices labour + parts, applies a capped discount code before default tax', async () => {
      jobWithLines();
      prisma.discount.findUnique.mockResolvedValue(save10);

      const result = await service.generate(user, { serviceOrderId: 'job-1', discountCode: 'save10' });

      expect(prisma.discount.findUnique).toHaveBeenCalledWith({ where: { code: 'SAVE10' } });
      const data = prisma.invoice.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        invoiceNumber: 'INV-2026-00001',
        status: 'DRAFT',
        serviceOrderId: 'job-1',
        labourTotal: 1000,
        partsTotal: 500,
        subtotal: 1500,
        discount: 100,
        taxRate: 18,
        taxAmount: 252,
        totalAmount: 1652,
        amountPaid: 0,
        discountId: 'disc-1',
      });
      expect(data.items.create).toEqual([
        { type: 'LABOUR', description: 'Periodic service', quantity: 2, unitPrice: 500, amount: 1000 },
        { type: 'PART', description: 'Oil filter (OF-110)', quantity: 2, unitPrice: 250, amount: 500 },
      ]);
      expect(result.balance).toBe(1652);
      expect(activity.log).toHaveBeenCalled();
    });

    it('rejects a discount code and a manual discount together', async () => {
      await expect(
        service.generate(user, { serviceOrderId: 'job-1', discountCode: 'SAVE10', discount: 50 }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects a manual discount larger than the subtotal', async () => {
      jobWithLines();
      await expect(service.generate(user, { serviceOrderId: 'job-1', discount: 2000 })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('rejects an expired discount code', async () => {
      jobWithLines();
      prisma.discount.findUnique.mockResolvedValue({ ...save10, validTo: new Date('2020-01-01') });
      await expect(service.generate(user, { serviceOrderId: 'job-1', discountCode: 'SAVE10' })).rejects.toThrow(/expired/);
    });

    it('reuses a cancelled invoice row (serviceOrderId is unique) with fresh lines', async () => {
      jobWithLines({ id: 'inv-old', invoiceNumber: 'INV-2026-00000', status: 'CANCELLED' });
      prisma.invoice.update.mockResolvedValue({ id: 'inv-old' });

      await service.generate(user, { serviceOrderId: 'job-1', discount: 0 });

      expect(prisma.invoiceItem.deleteMany).toHaveBeenCalledWith({ where: { invoiceId: 'inv-old' } });
      expect(prisma.invoice.create).not.toHaveBeenCalled();
      const args = prisma.invoice.update.mock.calls[0][0];
      expect(args.where).toEqual({ id: 'inv-old' });
      expect(args.data).toMatchObject({ status: 'DRAFT', totalAmount: 1770, discount: 0, issuedAt: null, discountId: null });
    });
  });

  describe('issue', () => {
    function draftInvoice(overrides: Record<string, unknown> = {}) {
      prisma.invoice.findUniqueOrThrow.mockResolvedValue({
        id: 'inv-1',
        invoiceNumber: 'INV-2026-00001',
        status: 'DRAFT',
        totalAmount: 1652,
        amountPaid: 0,
        discountId: null,
        serviceOrderId: 'job-1',
        serviceOrder: completedJob,
        ...overrides,
      });
    }

    it('issues the invoice, moves the job to READY_FOR_DELIVERY and notifies after commit', async () => {
      draftInvoice({ discountId: 'disc-1' });
      prisma.discount.findUnique.mockResolvedValue(save10);

      await service.issue(user, 'inv-1');

      expect(prisma.$queryRaw).toHaveBeenCalledTimes(2); // invoice + discount row locks
      expect(prisma.discount.update).toHaveBeenCalledWith({
        where: { id: 'disc-1' },
        data: { usedCount: { increment: 1 } },
      });
      const invoiceUpdate = prisma.invoice.update.mock.calls[0][0];
      expect(invoiceUpdate.data.status).toBe('ISSUED');
      const days = (invoiceUpdate.data.dueAt.getTime() - invoiceUpdate.data.issuedAt.getTime()) / 86_400_000;
      expect(days).toBe(7);
      expect(prisma.serviceOrder.update).toHaveBeenCalledWith({
        where: { id: 'job-1' },
        data: { status: 'READY_FOR_DELIVERY' },
      });
      expect(prisma.serviceStatusHistory.create).toHaveBeenCalled();
      expect(notifications.notify.mock.calls[0][0]).toMatchObject({ type: 'READY_FOR_DELIVERY', customerId: 'cust-1' });
      expect(notifications.dispatchQueued).toHaveBeenCalledWith({ serviceOrderId: 'job-1' });
    });

    it('settles a zero-total invoice on issue', async () => {
      draftInvoice({ totalAmount: 0 });
      await service.issue(user, 'inv-1');
      expect(prisma.invoice.update.mock.calls[0][0].data.status).toBe('PAID');
    });

    it('refuses when the discount reached its usage limit meanwhile', async () => {
      draftInvoice({ discountId: 'disc-1' });
      prisma.discount.findUnique.mockResolvedValue({ ...save10, usageLimit: 3, usedCount: 3 });

      await expect(service.issue(user, 'inv-1')).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.discount.update).not.toHaveBeenCalled();
      expect(prisma.serviceOrder.update).not.toHaveBeenCalled();
    });

    it('only issues drafts', async () => {
      draftInvoice({ status: 'ISSUED' });
      await expect(service.issue(user, 'inv-1')).rejects.toBeInstanceOf(ConflictException);
    });

    it('404s when the invoice does not exist', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]);
      await expect(service.issue(user, 'missing')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('cancel', () => {
    it('refuses while payments are on record', async () => {
      prisma.invoice.findUniqueOrThrow.mockResolvedValue({
        id: 'inv-1',
        status: 'PARTIALLY_PAID',
        amountPaid: 500,
        serviceOrder: { status: 'READY_FOR_DELIVERY' },
      });
      await expect(service.cancel(user, 'inv-1', {})).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.invoice.update).not.toHaveBeenCalled();
    });

    it('refuses for a delivered job', async () => {
      prisma.invoice.findUniqueOrThrow.mockResolvedValue({
        id: 'inv-1',
        status: 'PAID',
        amountPaid: 0,
        serviceOrder: { status: 'DELIVERED' },
      });
      await expect(service.cancel(user, 'inv-1', {})).rejects.toThrow(/delivered/);
    });

    it('sends the job back to COMPLETED and releases the discount use', async () => {
      prisma.invoice.findUniqueOrThrow.mockResolvedValue({
        id: 'inv-1',
        invoiceNumber: 'INV-2026-00001',
        status: 'ISSUED',
        amountPaid: 0,
        discountId: 'disc-1',
        serviceOrderId: 'job-1',
        serviceOrder: { id: 'job-1', status: 'READY_FOR_DELIVERY' },
      });

      await service.cancel(user, 'inv-1', { reason: 'Wrong labour rate' });

      expect(prisma.serviceOrder.update).toHaveBeenCalledWith({ where: { id: 'job-1' }, data: { status: 'COMPLETED' } });
      expect(prisma.discount.updateMany).toHaveBeenCalledWith({
        where: { id: 'disc-1', usedCount: { gt: 0 } },
        data: { usedCount: { decrement: 1 } },
      });
      expect(prisma.invoice.update).toHaveBeenCalledWith({ where: { id: 'inv-1' }, data: { status: 'CANCELLED' } });
    });

    it('cancels a draft without touching the job or the discount', async () => {
      prisma.invoice.findUniqueOrThrow.mockResolvedValue({
        id: 'inv-1',
        invoiceNumber: 'INV-2026-00001',
        status: 'DRAFT',
        amountPaid: 0,
        discountId: 'disc-1',
        serviceOrderId: 'job-1',
        serviceOrder: { id: 'job-1', status: 'COMPLETED' },
      });
      await service.cancel(user, 'inv-1', {});
      expect(prisma.serviceOrder.update).not.toHaveBeenCalled();
      expect(prisma.discount.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('only edits drafts', async () => {
      prisma.invoice.findUniqueOrThrow.mockResolvedValue({ id: 'inv-1', status: 'ISSUED' });
      await expect(service.update(user, 'inv-1', { notes: 'x' })).rejects.toBeInstanceOf(ConflictException);
    });

    it('keeps the current tax rate and manual discount when not provided', async () => {
      prisma.invoice.findUniqueOrThrow.mockResolvedValue({
        id: 'inv-1',
        invoiceNumber: 'INV-2026-00001',
        status: 'DRAFT',
        serviceOrderId: 'job-1',
        discountId: null,
        discount: 200,
        taxRate: 5,
      });
      jobWithLines();

      await service.update(user, 'inv-1', { notes: 'Customer asked for itemised bill' });

      const data = prisma.invoice.update.mock.calls[0][0].data;
      // (1500 − 200) × 5 % = 65
      expect(data).toMatchObject({ subtotal: 1500, discount: 200, taxRate: 5, taxAmount: 65, totalAmount: 1365 });
      expect(data.notes).toBe('Customer asked for itemised bill');
      expect(prisma.taxRate.findFirst).not.toHaveBeenCalled();
    });
  });
});
