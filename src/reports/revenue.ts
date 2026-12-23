import type { PaymentStatus, Prisma, PrismaClient } from '@prisma/client';
import { round2, toNum } from '../common/money.js';
import { fillSeries, type SeriesRow } from './report-utils.js';

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Money counts as collected when it was received (Payment.paidAt). A payment that
 * was later refunded in full keeps status REFUNDED but was still collected; the
 * refund itself is subtracted on the day it was issued (Refund.createdAt).
 */
export const COLLECTED_STATUSES: PaymentStatus[] = ['COMPLETED', 'REFUNDED'];

export interface Window {
  from?: Date;
  to?: Date;
}

const within = (w: Window): Prisma.DateTimeFilter | undefined =>
  w.from || w.to ? { ...(w.from && { gte: w.from }), ...(w.to && { lte: w.to }) } : undefined;

export async function cashFlow(db: Db, w: Window = {}) {
  const [payments, refunds] = await Promise.all([
    db.payment.aggregate({
      where: { status: { in: COLLECTED_STATUSES }, paidAt: within(w) ?? { not: null } },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    db.refund.aggregate({ where: { createdAt: within(w) }, _sum: { amount: true } }),
  ]);
  const collected = round2(toNum(payments._sum.amount));
  const refunded = round2(toNum(refunds._sum.amount));
  return { collected, refunded, net: round2(collected - refunded), paymentCount: payments._count._all };
}

/** Net takings (payments − refunds) bucketed by `keyOf` over `keys`. */
export async function netSeries(db: Db, w: Required<Window>, keys: string[], keyOf: (d: Date) => string) {
  const [payments, refunds] = await Promise.all([
    db.payment.findMany({
      where: { status: { in: COLLECTED_STATUSES }, paidAt: { gte: w.from, lte: w.to } },
      select: { paidAt: true, amount: true },
    }),
    db.refund.findMany({
      where: { createdAt: { gte: w.from, lte: w.to } },
      select: { createdAt: true, amount: true },
    }),
  ]);
  const rows: SeriesRow[] = [
    ...payments.filter((p) => p.paidAt).map((p) => ({ key: keyOf(p.paidAt as Date), value: toNum(p.amount) })),
    ...refunds.map((r) => ({ key: keyOf(r.createdAt), value: -toNum(r.amount) })),
  ];
  return fillSeries(keys, rows);
}

/** Money still owed on issued invoices. */
export async function receivables(db: Db, where: Prisma.InvoiceWhereInput = {}) {
  const open = await db.invoice.aggregate({
    where: { ...where, status: { in: ['ISSUED', 'PARTIALLY_PAID'] } },
    _sum: { totalAmount: true, amountPaid: true },
    _count: { _all: true },
  });
  return {
    amount: round2(toNum(open._sum.totalAmount) - toNum(open._sum.amountPaid)),
    count: open._count._all,
  };
}
