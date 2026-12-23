import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type InvoiceStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService, NumberingService, SettingsReader } from '../common/common.services.js';
import { computeTotals, round2, toNum } from '../common/money.js';
import { changeOrderStatus } from '../common/order-status.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { DiscountsService } from '../pricing/discounts.service.js';
import { TaxRatesService } from '../pricing/tax-rates.service.js';
import {
  balanceDue,
  buildInvoiceLines,
  discountAmount,
  discountUnavailableReason,
  formatMoney,
  invoiceStatusFor,
} from './billing-math.js';
import { dateRange, lockDiscount, lockInvoice } from './billing-db.js';
import { CancelInvoiceDto, GenerateInvoiceDto, InvoiceQueryDto, UpdateInvoiceDto } from './DTO/invoice.dto.js';

type Tx = Prisma.TransactionClient;

/** Where the invoice discount comes from when (re)pricing. */
type DiscountSpec =
  | { kind: 'none' }
  | { kind: 'code'; code: string }
  | { kind: 'id'; id: string }
  | { kind: 'manual'; amount: number };

/** Where the tax rate comes from when (re)pricing. */
type TaxSpec = { kind: 'id'; id: string } | { kind: 'default' } | { kind: 'rate'; rate: number };

const LIST_INCLUDE = {
  serviceOrder: {
    select: {
      id: true,
      orderNumber: true,
      status: true,
      vehicle: {
        select: {
          registrationNumber: true,
          brand: true,
          model: true,
          customer: { select: { id: true, name: true, phone: true } },
        },
      },
    },
  },
} satisfies Prisma.InvoiceInclude;

const DETAIL_INCLUDE = {
  items: { orderBy: [{ type: 'asc' }, { description: 'asc' }] },
  payments: { orderBy: { createdAt: 'asc' }, include: { refunds: { orderBy: { createdAt: 'asc' } } } },
  serviceOrder: {
    include: {
      vehicle: { include: { customer: true } },
      mechanic: { select: { id: true, name: true } },
    },
  },
  discountRef: true,
} satisfies Prisma.InvoiceInclude;

export function withBalance<T extends { status: InvoiceStatus; totalAmount: unknown; amountPaid: unknown }>(invoice: T) {
  return {
    ...invoice,
    balance: invoice.status === 'CANCELLED' ? 0 : balanceDue(toNum(invoice.totalAmount), toNum(invoice.amountPaid)),
  };
}

function isUniqueViolation(e: unknown) {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

@Injectable()
export class InvoicesService {
  private readonly logger = new Logger(InvoicesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly numbering: NumberingService,
    private readonly activity: ActivityService,
    private readonly settings: SettingsReader,
    private readonly notifications: NotificationsService,
    private readonly discounts: DiscountsService,
    private readonly taxRates: TaxRatesService,
  ) {}

  // ───────────────────────────────────────────────────────────── queries

  async list(q: InvoiceQueryDto) {
    const where: Prisma.InvoiceWhereInput = {
      status: q.status,
      createdAt: dateRange(q.from, q.to),
      ...(q.search && {
        OR: [
          { invoiceNumber: ilike(q.search) },
          { serviceOrder: { orderNumber: ilike(q.search) } },
          { serviceOrder: { vehicle: { registrationNumber: ilike(q.search.replace(/[\s-]/g, '')) } } },
          { serviceOrder: { vehicle: { customer: { name: ilike(q.search) } } } },
          { serviceOrder: { vehicle: { customer: { phone: { contains: q.search } } } } },
        ],
      }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.invoice.findMany({
        where,
        include: LIST_INCLUDE,
        orderBy: { createdAt: q.sortOrder ?? 'desc' },
        ...pageArgs(q),
      }),
      this.prisma.invoice.count({ where }),
    ]);
    return paged(rows.map(withBalance), total, q);
  }

  async findOne(id: string) {
    const invoice = await this.prisma.invoice.findUnique({ where: { id }, include: DETAIL_INCLUDE });
    if (!invoice) throw new NotFoundException('Invoice not found');
    return withBalance(invoice);
  }

  // ───────────────────────────────────────────────────────────── commands

  /** Builds a DRAFT invoice from a COMPLETED job's labour lines and parts used. */
  async generate(user: AuthUser, dto: GenerateInvoiceDto) {
    const discount = this.discountSpec(dto, { kind: 'none' });
    const tax: TaxSpec = dto.taxRateId ? { kind: 'id', id: dto.taxRateId } : { kind: 'default' };

    let result: { id: string; invoiceNumber: string; orderNumber: string; total: number; replaced: string | null };
    try {
      result = await this.prisma.$transaction(async (tx) => {
        const order = await tx.serviceOrder.findUnique({
          where: { id: dto.serviceOrderId },
          include: { invoice: true },
        });
        if (!order) throw new NotFoundException('Service order not found');
        if (order.invoice && order.invoice.status !== 'CANCELLED') {
          throw new ConflictException(`Invoice ${order.invoice.invoiceNumber} already exists for this job`);
        }
        if (order.status !== 'COMPLETED') {
          throw new ConflictException(
            `An invoice can only be generated for a COMPLETED job (this job is ${order.status})`,
          );
        }

        const priced = await this.price(tx, order.id, discount, tax);
        const invoiceNumber = await this.numbering.next('INV', tx);
        const data = {
          invoiceNumber,
          status: 'DRAFT' as const,
          labourTotal: priced.labourTotal,
          partsTotal: priced.partsTotal,
          subtotal: priced.subtotal,
          discount: priced.discount,
          taxRate: priced.taxRate,
          taxAmount: priced.taxAmount,
          totalAmount: priced.totalAmount,
          amountPaid: 0,
          issuedAt: null,
          dueAt: null,
          notes: dto.notes ?? null,
          discountId: priced.discountId,
        };

        // serviceOrderId is unique: a cancelled invoice row is reused for the new draft.
        if (order.invoice) {
          await tx.invoiceItem.deleteMany({ where: { invoiceId: order.invoice.id } });
          const updated = await tx.invoice.update({
            where: { id: order.invoice.id },
            data: { ...data, items: { create: priced.lines } },
          });
          return {
            id: updated.id,
            invoiceNumber,
            orderNumber: order.orderNumber,
            total: priced.totalAmount,
            replaced: order.invoice.invoiceNumber,
          };
        }
        const created = await tx.invoice.create({
          data: { ...data, serviceOrderId: order.id, items: { create: priced.lines } },
        });
        return { id: created.id, invoiceNumber, orderNumber: order.orderNumber, total: priced.totalAmount, replaced: null };
      });
    } catch (e) {
      // Two simultaneous requests for the same job: the unique serviceOrderId wins.
      if (isUniqueViolation(e)) throw new ConflictException('An invoice already exists for this job');
      throw e;
    }

    const { currency } = await this.settings.all();
    await this.activity.log(
      user,
      'generate',
      'Invoice',
      result.id,
      `Generated draft invoice ${result.invoiceNumber} for ${result.orderNumber} (${formatMoney(result.total, currency)})` +
        (result.replaced ? `, replacing cancelled ${result.replaced}` : ''),
    );
    return this.findOne(result.id);
  }

  /** Re-prices a DRAFT invoice from the job; omitted fields keep their current values. */
  async update(user: AuthUser, id: string, dto: UpdateInvoiceDto) {
    const invoiceNumber = await this.prisma.$transaction(async (tx) => {
      if (!(await lockInvoice(tx, id))) throw new NotFoundException('Invoice not found');
      const invoice = await tx.invoice.findUniqueOrThrow({ where: { id } });
      if (invoice.status !== 'DRAFT') {
        throw new ConflictException(`Only draft invoices can be edited (this invoice is ${invoice.status})`);
      }

      const current: DiscountSpec = invoice.discountId
        ? { kind: 'id', id: invoice.discountId }
        : toNum(invoice.discount) > 0
          ? { kind: 'manual', amount: toNum(invoice.discount) }
          : { kind: 'none' };
      const discount = this.discountSpec(dto, current);
      const tax: TaxSpec = dto.taxRateId ? { kind: 'id', id: dto.taxRateId } : { kind: 'rate', rate: toNum(invoice.taxRate) };
      const priced = await this.price(tx, invoice.serviceOrderId, discount, tax);

      await tx.invoiceItem.deleteMany({ where: { invoiceId: id } });
      await tx.invoice.update({
        where: { id },
        data: {
          labourTotal: priced.labourTotal,
          partsTotal: priced.partsTotal,
          subtotal: priced.subtotal,
          discount: priced.discount,
          taxRate: priced.taxRate,
          taxAmount: priced.taxAmount,
          totalAmount: priced.totalAmount,
          discountId: priced.discountId,
          ...(dto.notes !== undefined && { notes: dto.notes }),
          items: { create: priced.lines },
        },
      });
      return invoice.invoiceNumber;
    });

    await this.activity.log(user, 'update', 'Invoice', id, `Recalculated draft invoice ${invoiceNumber}`);
    return this.findOne(id);
  }

  /** DRAFT → ISSUED; the job becomes READY_FOR_DELIVERY and the customer is told. */
  async issue(user: AuthUser, id: string) {
    const settings = await this.settings.all();

    const issued = await this.prisma.$transaction(async (tx) => {
      if (!(await lockInvoice(tx, id))) throw new NotFoundException('Invoice not found');
      const invoice = await tx.invoice.findUniqueOrThrow({
        where: { id },
        include: { serviceOrder: { include: { vehicle: true } } },
      });
      if (invoice.status !== 'DRAFT') {
        throw new ConflictException(`Only draft invoices can be issued (this invoice is ${invoice.status})`);
      }
      const order = invoice.serviceOrder;
      if (order.status !== 'COMPLETED') {
        throw new ConflictException(`The job must be COMPLETED before its invoice is issued (it is ${order.status})`);
      }

      // Count the discount use now, re-checking validity and the usage limit under a row lock.
      if (invoice.discountId) {
        await lockDiscount(tx, invoice.discountId);
        const discount = await tx.discount.findUnique({ where: { id: invoice.discountId } });
        const reason = discount ? discountUnavailableReason(discount) : 'The applied discount no longer exists';
        if (reason) throw new ConflictException(`${reason}. Update the invoice before issuing it.`);
        await tx.discount.update({ where: { id: invoice.discountId }, data: { usedCount: { increment: 1 } } });
      }

      const total = toNum(invoice.totalAmount);
      const now = new Date();
      const dueAt = new Date(now.getTime() + settings.invoiceDueDays * 24 * 60 * 60 * 1000);
      await tx.invoice.update({
        where: { id },
        // A zero-total invoice (e.g. fully discounted) is settled on issue.
        data: { status: invoiceStatusFor(total, toNum(invoice.amountPaid)), issuedAt: now, dueAt },
      });
      await changeOrderStatus(
        tx,
        order.id,
        order.status,
        'READY_FOR_DELIVERY',
        user,
        `Invoice ${invoice.invoiceNumber} issued`,
      );

      const amount = formatMoney(total, settings.currency);
      await this.notifications.notify(
        {
          customerId: order.vehicle.customerId,
          type: 'READY_FOR_DELIVERY',
          vehicleId: order.vehicleId,
          serviceOrderId: order.id,
          subject: `${order.vehicle.registrationNumber} is ready for pickup`,
          message:
            `Your ${order.vehicle.brand} ${order.vehicle.model} (${order.vehicle.registrationNumber}) is ready for delivery. ` +
            `Invoice ${invoice.invoiceNumber}: ${amount}, due by ${dueAt.toDateString()}.`,
        },
        tx,
      );
      await this.activity.log(user, 'issue', 'Invoice', id, `Issued invoice ${invoice.invoiceNumber} (${amount})`, tx);
      return { serviceOrderId: order.id };
    });

    await this.dispatch(issued.serviceOrderId);
    return this.findOne(id);
  }

  /** Voids an unpaid invoice; an issued one sends the job back to COMPLETED. */
  async cancel(user: AuthUser, id: string, dto: CancelInvoiceDto) {
    await this.prisma.$transaction(async (tx) => {
      if (!(await lockInvoice(tx, id))) throw new NotFoundException('Invoice not found');
      const invoice = await tx.invoice.findUniqueOrThrow({ where: { id }, include: { serviceOrder: true } });
      if (invoice.status === 'CANCELLED') throw new ConflictException('This invoice is already cancelled');
      if (toNum(invoice.amountPaid) > 0) {
        throw new ConflictException('This invoice has payments recorded. Refund them before cancelling the invoice.');
      }
      if (invoice.serviceOrder.status === 'DELIVERED') {
        throw new ConflictException('The invoice of a delivered job cannot be cancelled');
      }

      const wasIssued = invoice.status !== 'DRAFT';
      if (wasIssued && invoice.serviceOrder.status === 'READY_FOR_DELIVERY') {
        await changeOrderStatus(
          tx,
          invoice.serviceOrderId,
          'READY_FOR_DELIVERY',
          'COMPLETED',
          user,
          `Invoice ${invoice.invoiceNumber} cancelled${dto.reason ? `: ${dto.reason}` : ''}`,
        );
      }
      if (wasIssued && invoice.discountId) {
        await tx.discount.updateMany({
          where: { id: invoice.discountId, usedCount: { gt: 0 } },
          data: { usedCount: { decrement: 1 } },
        });
      }
      await tx.invoice.update({ where: { id }, data: { status: 'CANCELLED' } });
      await this.activity.log(
        user,
        'cancel',
        'Invoice',
        id,
        `Cancelled invoice ${invoice.invoiceNumber}${dto.reason ? `: ${dto.reason}` : ''}`,
        tx,
      );
    });
    return this.findOne(id);
  }

  // ───────────────────────────────────────────────────────────── helpers

  private discountSpec(dto: { discountCode?: string; discount?: number }, fallback: DiscountSpec): DiscountSpec {
    if (dto.discountCode && dto.discount) {
      throw new BadRequestException('Apply either a discount code or a manual discount, not both');
    }
    if (dto.discountCode) return { kind: 'code', code: dto.discountCode };
    if (dto.discount !== undefined) {
      return dto.discount > 0 ? { kind: 'manual', amount: round2(dto.discount) } : { kind: 'none' };
    }
    return fallback;
  }

  /** Lines and totals for a job, priced with the given discount and tax. */
  private async price(tx: Tx, serviceOrderId: string, discount: DiscountSpec, tax: TaxSpec) {
    const labour = await tx.jobLabour.findMany({ where: { serviceOrderId }, orderBy: { createdAt: 'asc' } });
    const parts = await tx.partUsage.findMany({
      where: { serviceOrderId },
      include: { part: { select: { partName: true, partCode: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const built = buildInvoiceLines(
      labour.map((l) => ({
        description: l.description,
        hours: toNum(l.hours),
        rate: toNum(l.rate),
        amount: toNum(l.amount),
      })),
      parts.map((p) => ({
        partName: p.part.partName,
        partCode: p.part.partCode,
        quantity: p.quantity,
        unitPrice: toNum(p.unitPrice),
      })),
    );
    const subtotal = round2(built.labourTotal + built.partsTotal);

    let discountValue = 0;
    let discountId: string | null = null;
    if (discount.kind === 'code' || discount.kind === 'id') {
      const d =
        discount.kind === 'code'
          ? await this.discounts.findUsableByCode(discount.code, tx)
          : await this.discounts.findUsableById(discount.id, tx);
      discountValue = discountAmount(DiscountsService.rule(d), subtotal);
      discountId = d.id;
    } else if (discount.kind === 'manual') {
      if (discount.amount > subtotal) {
        throw new BadRequestException(`Discount cannot exceed the subtotal of ${subtotal.toFixed(2)}`);
      }
      discountValue = discount.amount;
    }

    const taxRate =
      tax.kind === 'rate' ? tax.rate : await this.taxRates.resolveRate(tax.kind === 'id' ? tax.id : undefined, tx);
    const totals = computeTotals(
      built.lines.map((l) => l.amount),
      discountValue,
      taxRate,
    );
    return {
      lines: built.lines,
      labourTotal: built.labourTotal,
      partsTotal: built.partsTotal,
      discountId,
      ...totals,
    };
  }

  /** Delivers queued customer notifications after commit; never fails the request. */
  private async dispatch(serviceOrderId: string) {
    try {
      await this.notifications.dispatchQueued({ serviceOrderId });
    } catch (e) {
      this.logger.warn(`Notification dispatch failed for job ${serviceOrderId}: ${(e as Error).message}`);
    }
  }
}
