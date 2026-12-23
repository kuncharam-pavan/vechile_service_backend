import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type Payment } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService, NumberingService, SettingsReader } from '../common/common.services.js';
import { round2, toNum } from '../common/money.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { balanceDue, formatMoney, invoiceStatusFor, refundableAmount } from '../invoices/billing-math.js';
import { dateRange, lockInvoice } from '../invoices/billing-db.js';
import { COLLECTED_STATUSES } from '../reports/revenue.js';
import {
  CreatePaymentDto,
  PaymentQueryDto,
  PaymentSummaryQueryDto,
  RefundDto,
  RefundQueryDto,
  RefundSummaryQueryDto,
} from './DTO/payment.dto.js';

export type PaymentFilters = Pick<PaymentQueryDto, 'method' | 'status' | 'invoiceId' | 'from' | 'to' | 'search'>;
export type RefundFilters = Pick<RefundQueryDto, 'paymentId' | 'from' | 'to' | 'search'>;

/** Filters of GET /payments, shared with GET /payments/summary so the two always agree. */
export function paymentWhere(q: PaymentFilters): Prisma.PaymentWhereInput {
  return {
    method: q.method,
    status: q.status,
    invoiceId: q.invoiceId,
    paidAt: dateRange(q.from, q.to),
    ...(q.search && {
      OR: [
        { paymentNumber: ilike(q.search) },
        { transactionId: ilike(q.search) },
        { invoice: { invoiceNumber: ilike(q.search) } },
        { invoice: { serviceOrder: { orderNumber: ilike(q.search) } } },
        { invoice: { serviceOrder: { vehicle: { registrationNumber: ilike(q.search.replace(/[\s-]/g, '')) } } } },
        { invoice: { serviceOrder: { vehicle: { customer: { name: ilike(q.search) } } } } },
      ],
    }),
  };
}

/** Filters of GET /payments/refunds, shared with GET /payments/refunds/summary. */
export function refundWhere(q: RefundFilters): Prisma.RefundWhereInput {
  return {
    paymentId: q.paymentId,
    createdAt: dateRange(q.from, q.to),
    ...(q.search && {
      OR: [
        { reason: ilike(q.search) },
        { payment: { paymentNumber: ilike(q.search) } },
        { payment: { invoice: { invoiceNumber: ilike(q.search) } } },
        { payment: { invoice: { serviceOrder: { vehicle: { customer: { name: ilike(q.search) } } } } } },
      ],
    }),
  };
}

const LIST_INCLUDE = {
  invoice: {
    select: {
      id: true,
      invoiceNumber: true,
      status: true,
      serviceOrder: {
        select: {
          id: true,
          orderNumber: true,
          vehicle: { select: { registrationNumber: true, customer: { select: { id: true, name: true } } } },
        },
      },
    },
  },
} satisfies Prisma.PaymentInclude;

const DETAIL_INCLUDE = {
  refunds: { orderBy: { createdAt: 'asc' } },
  invoice: {
    include: {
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
              customer: { select: { id: true, name: true, phone: true, email: true } },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.PaymentInclude;

const REFUND_INCLUDE = {
  payment: {
    select: {
      id: true,
      paymentNumber: true,
      method: true,
      amount: true,
      refundedAmount: true,
      status: true,
      invoice: {
        select: {
          id: true,
          invoiceNumber: true,
          status: true,
          serviceOrder: {
            select: {
              orderNumber: true,
              vehicle: { select: { registrationNumber: true, customer: { select: { id: true, name: true } } } },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.RefundInclude;

const INVOICE_CONTEXT = {
  serviceOrder: {
    select: { id: true, vehicleId: true, vehicle: { select: { customerId: true, registrationNumber: true } } },
  },
} satisfies Prisma.InvoiceInclude;

function withRefundable<T extends { amount: unknown; refundedAmount: unknown; status: string }>(p: T) {
  return {
    ...p,
    refundable: p.status === 'COMPLETED' ? refundableAmount(toNum(p.amount), toNum(p.refundedAmount)) : 0,
  };
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly numbering: NumberingService,
    private readonly activity: ActivityService,
    private readonly settings: SettingsReader,
    private readonly notifications: NotificationsService,
  ) {}

  // ───────────────────────────────────────────────────────────── queries

  async list(q: PaymentQueryDto) {
    const where = paymentWhere(q);
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.payment.findMany({
        where,
        include: LIST_INCLUDE,
        orderBy: { createdAt: q.sortOrder ?? 'desc' },
        ...pageArgs(q),
      }),
      this.prisma.payment.count({ where }),
    ]);
    return paged(rows.map(withRefundable), total, q);
  }

  async findOne(id: string) {
    const payment = await this.prisma.payment.findUnique({ where: { id }, include: DETAIL_INCLUDE });
    if (!payment) throw new NotFoundException('Payment not found');
    return withRefundable(payment);
  }

  /**
   * Totals for every payment matching the GET /payments filters. `count` covers
   * any status; the money figures cover the collected ones (COMPLETED/REFUNDED,
   * as in the reports): collected = Σ amount, refunded = Σ refundedAmount.
   */
  async summary(q: PaymentSummaryQueryDto) {
    const where = paymentWhere(q);
    const collectedWhere: Prisma.PaymentWhereInput = { AND: [where, { status: { in: COLLECTED_STATUSES } }] };
    const [count, totals, methods] = await this.prisma.$transaction([
      this.prisma.payment.count({ where }),
      this.prisma.payment.aggregate({ where: collectedWhere, _sum: { amount: true, refundedAmount: true } }),
      this.prisma.payment.groupBy({
        by: ['method'],
        where: collectedWhere,
        _sum: { amount: true },
        _count: { _all: true },
        orderBy: { method: 'asc' },
      }),
    ]);
    const collected = round2(toNum(totals._sum.amount));
    const refunded = round2(toNum(totals._sum.refundedAmount));
    const byMethod = methods
      .map((m) => ({ method: m.method, amount: round2(toNum(m._sum.amount)), count: m._count._all }))
      .sort((a, b) => b.amount - a.amount || a.method.localeCompare(b.method));
    return { count, collected, refunded, net: round2(collected - refunded), byMethod };
  }

  async listRefunds(q: RefundQueryDto) {
    const where = refundWhere(q);
    const [data, total] = await this.prisma.$transaction([
      this.prisma.refund.findMany({
        where,
        include: REFUND_INCLUDE,
        orderBy: { createdAt: q.sortOrder ?? 'desc' },
        ...pageArgs(q),
      }),
      this.prisma.refund.count({ where }),
    ]);
    return paged(data, total, q);
  }

  /** Number and total of the refunds matching the GET /payments/refunds filters. */
  async refundSummary(q: RefundSummaryQueryDto) {
    const totals = await this.prisma.refund.aggregate({
      where: refundWhere(q),
      _sum: { amount: true },
      _count: { _all: true },
    });
    return { count: totals._count._all, amount: round2(toNum(totals._sum.amount)) };
  }

  // ───────────────────────────────────────────────────────────── commands

  /**
   * Records a payment against an issued invoice. Idempotent on `idempotencyKey`,
   * and the invoice row is locked so concurrent payments cannot overpay it.
   */
  async create(user: AuthUser, dto: CreatePaymentDto) {
    const prior = await this.prisma.payment.findUnique({ where: { idempotencyKey: dto.idempotencyKey } });
    if (prior) return this.replay(prior, dto);

    const { currency } = await this.settings.all();
    const fmt = (n: number) => formatMoney(n, currency);

    try {
      const outcome = await this.prisma.$transaction(async (tx) => {
        if (!(await lockInvoice(tx, dto.invoiceId))) throw new NotFoundException('Invoice not found');

        // A retry of the same submission may have committed while we waited for the lock.
        const duplicate = await tx.payment.findUnique({ where: { idempotencyKey: dto.idempotencyKey } });
        if (duplicate) {
          this.assertSameRequest(duplicate, dto);
          return { id: duplicate.id, serviceOrderId: null };
        }

        const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: dto.invoiceId }, include: INVOICE_CONTEXT });
        if (invoice.status !== 'ISSUED' && invoice.status !== 'PARTIALLY_PAID') {
          throw new ConflictException(
            invoice.status === 'PAID'
              ? `Invoice ${invoice.invoiceNumber} is already fully paid`
              : `Payments can only be recorded against an issued invoice (this invoice is ${invoice.status})`,
          );
        }
        const total = toNum(invoice.totalAmount);
        const paid = toNum(invoice.amountPaid);
        const balance = balanceDue(total, paid);
        const amount = round2(dto.amount);
        if (amount > balance) {
          throw new BadRequestException(`Payment of ${fmt(amount)} exceeds the balance due of ${fmt(balance)}`);
        }
        if (dto.transactionId) {
          const clash = await tx.payment.findUnique({ where: { transactionId: dto.transactionId } });
          if (clash) throw new ConflictException('A payment with this transaction ID has already been recorded');
        }

        const paymentNumber = await this.numbering.next('PAY', tx);
        const payment = await tx.payment.create({
          data: {
            paymentNumber,
            invoiceId: invoice.id,
            amount,
            method: dto.method,
            status: 'COMPLETED',
            transactionId: dto.transactionId ?? null,
            idempotencyKey: dto.idempotencyKey,
            paidAt: new Date(),
            notes: dto.notes ?? null,
            receivedBy: user.name,
          },
        });

        const newPaid = round2(paid + amount);
        const status = invoiceStatusFor(total, newPaid);
        await tx.invoice.update({ where: { id: invoice.id }, data: { amountPaid: newPaid, status } });

        const order = invoice.serviceOrder;
        await this.notifications.notify(
          {
            customerId: order.vehicle.customerId,
            type: 'PAYMENT_RECEIVED',
            vehicleId: order.vehicleId,
            serviceOrderId: order.id,
            subject: `Payment received for ${invoice.invoiceNumber}`,
            message:
              `We received ${fmt(amount)} (${dto.method.replace('_', ' ')}) for invoice ${invoice.invoiceNumber}. ` +
              (status === 'PAID' ? 'Your invoice is fully paid — thank you!' : `Balance due: ${fmt(balanceDue(total, newPaid))}.`),
          },
          tx,
        );
        await this.activity.log(
          user,
          'payment',
          'Payment',
          payment.id,
          `Recorded ${fmt(amount)} ${dto.method} payment ${paymentNumber} for ${invoice.invoiceNumber}`,
          tx,
        );
        return { id: payment.id, serviceOrderId: order.id };
      });

      if (outcome.serviceOrderId) await this.dispatch(outcome.serviceOrderId);
      return this.findOne(outcome.id);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const target = String(e.meta?.target ?? '');
        if (target.includes('idempotencyKey')) {
          const existing = await this.prisma.payment.findUnique({ where: { idempotencyKey: dto.idempotencyKey } });
          if (existing) return this.replay(existing, dto);
        }
        if (target.includes('transactionId')) {
          throw new ConflictException('A payment with this transaction ID has already been recorded');
        }
        throw new ConflictException('This payment has already been recorded');
      }
      throw e;
    }
  }

  /** Refunds part or all of a completed payment and re-settles its invoice. */
  async refund(user: AuthUser, paymentId: string, dto: RefundDto) {
    const target = await this.prisma.payment.findUnique({ where: { id: paymentId }, select: { invoiceId: true } });
    if (!target) throw new NotFoundException('Payment not found');
    const { currency } = await this.settings.all();
    const fmt = (n: number) => formatMoney(n, currency);

    const outcome = await this.prisma.$transaction(async (tx) => {
      await lockInvoice(tx, target.invoiceId);
      // Re-read under the lock so concurrent refunds see each other.
      const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
      const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: payment.invoiceId }, include: INVOICE_CONTEXT });
      if (invoice.status === 'CANCELLED') {
        throw new ConflictException('Refunds cannot be issued against a cancelled invoice');
      }
      if (payment.status !== 'COMPLETED') {
        throw new ConflictException(`Only completed payments can be refunded (this payment is ${payment.status})`);
      }

      const paymentAmount = toNum(payment.amount);
      const refundable = refundableAmount(paymentAmount, toNum(payment.refundedAmount));
      const amount = round2(dto.amount);
      if (amount > refundable) {
        throw new BadRequestException(`Refund of ${fmt(amount)} exceeds the refundable amount of ${fmt(refundable)}`);
      }

      const refund = await tx.refund.create({
        data: { paymentId, amount, reason: dto.reason, processedBy: user.name },
      });
      const refunded = round2(toNum(payment.refundedAmount) + amount);
      await tx.payment.update({
        where: { id: paymentId },
        data: { refundedAmount: refunded, status: refunded >= paymentAmount ? 'REFUNDED' : 'COMPLETED' },
      });

      const total = toNum(invoice.totalAmount);
      const newPaid = round2(Math.max(toNum(invoice.amountPaid) - amount, 0));
      await tx.invoice.update({
        where: { id: invoice.id },
        data: { amountPaid: newPaid, status: invoiceStatusFor(total, newPaid) },
      });

      const order = invoice.serviceOrder;
      await this.notifications.notify(
        {
          customerId: order.vehicle.customerId,
          type: 'REFUND_PROCESSED',
          vehicleId: order.vehicleId,
          serviceOrderId: order.id,
          subject: `Refund processed for ${invoice.invoiceNumber}`,
          message: `A refund of ${fmt(amount)} for invoice ${invoice.invoiceNumber} has been processed. Reason: ${dto.reason}`,
        },
        tx,
      );
      await this.activity.log(
        user,
        'refund',
        'Payment',
        paymentId,
        `Refunded ${fmt(amount)} on ${payment.paymentNumber ?? 'payment'} (${invoice.invoiceNumber}): ${dto.reason}`,
        tx,
      );
      return { refundId: refund.id, serviceOrderId: order.id };
    });

    await this.dispatch(outcome.serviceOrderId);
    return this.prisma.refund.findUniqueOrThrow({ where: { id: outcome.refundId }, include: REFUND_INCLUDE });
  }

  // ───────────────────────────────────────────────────────────── helpers

  private async replay(existing: Payment, dto: CreatePaymentDto) {
    this.assertSameRequest(existing, dto);
    return this.findOne(existing.id);
  }

  /** The same idempotency key must describe the same payment. */
  private assertSameRequest(existing: Pick<Payment, 'invoiceId' | 'amount'>, dto: CreatePaymentDto) {
    if (existing.invoiceId !== dto.invoiceId || round2(toNum(existing.amount)) !== round2(dto.amount)) {
      throw new ConflictException('This idempotency key was already used for a different payment');
    }
  }

  private async dispatch(serviceOrderId: string) {
    try {
      await this.notifications.dispatchQueued({ serviceOrderId });
    } catch (e) {
      this.logger.warn(`Notification dispatch failed for job ${serviceOrderId}: ${(e as Error).message}`);
    }
  }
}
