import { Injectable } from '@nestjs/common';
import type { PartMovementType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { round2, toNum } from '../common/money.js';
import * as wf from '../service-orders/workflow.js';
import { dayKey, dayKeys, fillCounts, monthKey, monthKeys, resolveRange } from './report-utils.js';
import { cashFlow, COLLECTED_STATUSES, netSeries, receivables } from './revenue.js';

const BILLED: Prisma.InvoiceWhereInput['status'] = { notIn: ['DRAFT', 'CANCELLED'] };
const MOVEMENT_TYPES: PartMovementType[] = ['PURCHASE', 'SERVICE_USAGE', 'RETURN', 'ADJUSTMENT'];

function topN<T>(rows: T[], n: number, by: (r: T) => number): T[] {
  return [...rows].sort((a, b) => by(b) - by(a)).slice(0, n);
}

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Business summary for a period (default: the last 30 days). Every figure is computed from the database. */
  async summary(from?: string, to?: string) {
    const range = resolveRange(from, to);
    const w = { gte: range.from, lte: range.to };
    const days = dayKeys(range.from, range.to);
    const months = monthKeys(range.from, range.to);
    const completedInRange: Prisma.ServiceOrderWhereInput = { actualCompletionAt: w, status: { not: 'CANCELLED' } };

    const [
      cash,
      byDay,
      byMonth,
      methodRows,
      invoiceAgg,
      owed,
      statusRows,
      serviceRows,
      partRows,
      mechanics,
      mechanicJobs,
      mechanicLabour,
      mechanicRatings,
      customerDates,
      feedback,
      stock,
      invoices,
      jobsInRange,
      movementRows,
      completedJobs,
      deliveredCount,
    ] = await Promise.all([
      cashFlow(this.prisma, range),
      netSeries(this.prisma, range, days, dayKey),
      netSeries(this.prisma, range, months, monthKey),
      this.prisma.payment.groupBy({
        by: ['method'],
        where: { status: { in: COLLECTED_STATUSES }, paidAt: w },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      this.prisma.invoice.aggregate({
        where: { status: BILLED, issuedAt: w },
        _sum: { totalAmount: true },
        _count: { _all: true },
      }),
      receivables(this.prisma, { issuedAt: w }),
      this.prisma.serviceOrder.groupBy({ by: ['status'], where: { createdAt: w }, _count: { _all: true } }),
      this.prisma.invoiceItem.groupBy({
        by: ['description'],
        where: { type: { not: 'PART' }, invoice: { status: BILLED, issuedAt: w } },
        _sum: { amount: true },
        _count: { _all: true },
        orderBy: { _sum: { amount: 'desc' } },
        take: 10,
      }),
      this.prisma.partUsage.findMany({
        where: { serviceOrder: completedInRange },
        select: { partId: true, quantity: true, unitPrice: true, part: { select: { partName: true, partCode: true } } },
      }),
      this.prisma.mechanic.findMany({ select: { id: true, name: true, isActive: true } }),
      this.prisma.serviceOrder.groupBy({
        by: ['mechanicId'],
        where: { ...completedInRange, mechanicId: { not: null } },
        _count: { _all: true },
      }),
      this.prisma.jobLabour.findMany({
        where: { serviceOrder: completedInRange },
        select: { amount: true, mechanicId: true, serviceOrder: { select: { mechanicId: true } } },
      }),
      this.prisma.feedback.findMany({
        where: { createdAt: w, serviceOrder: { mechanicId: { not: null } } },
        select: { rating: true, serviceOrder: { select: { mechanicId: true } } },
      }),
      this.prisma.customer.findMany({ where: { createdAt: w }, select: { createdAt: true } }),
      this.prisma.feedback.aggregate({ where: { createdAt: w }, _avg: { rating: true }, _count: { _all: true } }),
      this.prisma.part.findMany({ select: { availableStock: true, costPrice: true, partPrice: true, minimumStock: true } }),
      this.prisma.invoice.findMany({
        where: { status: BILLED, issuedAt: w },
        select: {
          totalAmount: true,
          serviceOrder: { select: { vehicle: { select: { customer: { select: { id: true, name: true } } } } } },
        },
      }),
      this.prisma.serviceOrder.findMany({
        where: { createdAt: w },
        select: { vehicleId: true, vehicle: { select: { type: true, brand: true } } },
      }),
      this.prisma.stockMovement.groupBy({ by: ['type'], where: { createdAt: w }, _sum: { quantity: true } }),
      this.prisma.serviceOrder.findMany({
        where: completedInRange,
        select: { createdAt: true, actualCompletionAt: true },
      }),
      this.prisma.serviceOrder.count({ where: { deliveredAt: w, status: 'DELIVERED' } }),
    ]);

    const invoiced = round2(toNum(invoiceAgg._sum.totalAmount));
    const invoiceCount = invoiceAgg._count._all;

    // Parts fitted on jobs completed in the period.
    const partTotals = new Map<string, { partId: string; partName: string; partCode: string; quantity: number; amount: number }>();
    for (const u of partRows) {
      const row = partTotals.get(u.partId) ?? {
        partId: u.partId,
        partName: u.part.partName,
        partCode: u.part.partCode,
        quantity: 0,
        amount: 0,
      };
      row.quantity += u.quantity;
      row.amount = round2(row.amount + u.quantity * toNum(u.unitPrice));
      partTotals.set(u.partId, row);
    }

    // Technician performance.
    const jobsBy = new Map(mechanicJobs.map((r) => [r.mechanicId, r._count._all]));
    // A labour line counts for the technician who logged it, otherwise for the job's
    // technician (lines copied from an estimate approved before anyone was assigned).
    const labourBy = new Map<string, number>();
    for (const line of mechanicLabour) {
      const id = line.mechanicId ?? line.serviceOrder.mechanicId;
      if (id) labourBy.set(id, round2((labourBy.get(id) ?? 0) + toNum(line.amount)));
    }
    const ratings = new Map<string, number[]>();
    for (const f of mechanicRatings) {
      const id = f.serviceOrder.mechanicId;
      if (id) ratings.set(id, [...(ratings.get(id) ?? []), f.rating]);
    }
    const mechanicPerformance = mechanics
      .map((m) => {
        const r = ratings.get(m.id) ?? [];
        return {
          mechanicId: m.id,
          name: m.name,
          isActive: m.isActive,
          jobsCompleted: jobsBy.get(m.id) ?? 0,
          labourAmount: labourBy.get(m.id) ?? 0,
          avgRating: r.length ? round2(r.reduce((s, x) => s + x, 0) / r.length) : null,
          ratings: r.length,
        };
      })
      .filter((m) => m.isActive || m.jobsCompleted > 0 || m.labourAmount > 0)
      .sort((a, b) => b.jobsCompleted - a.jobsCompleted || b.labourAmount - a.labourAmount);

    // Customers by billed value.
    const customerTotals = new Map<string, { customerId: string; name: string; invoices: number; amount: number }>();
    for (const inv of invoices) {
      const c = inv.serviceOrder.vehicle.customer;
      const row = customerTotals.get(c.id) ?? { customerId: c.id, name: c.name, invoices: 0, amount: 0 };
      row.invoices += 1;
      row.amount = round2(row.amount + toNum(inv.totalAmount));
      customerTotals.set(c.id, row);
    }

    // Vehicles serviced.
    const typeCounts = new Map<string, number>();
    const brandCounts = new Map<string, number>();
    for (const j of jobsInRange) {
      typeCounts.set(j.vehicle.type, (typeCounts.get(j.vehicle.type) ?? 0) + 1);
      brandCounts.set(j.vehicle.brand, (brandCounts.get(j.vehicle.brand) ?? 0) + 1);
    }

    const customersPerMonth = new Map<string, number>();
    for (const c of customerDates) {
      const key = monthKey(c.createdAt);
      customersPerMonth.set(key, (customersPerMonth.get(key) ?? 0) + 1);
    }

    const turnaround = completedJobs
      .filter((j) => j.actualCompletionAt)
      .map((j) => ((j.actualCompletionAt as Date).getTime() - j.createdAt.getTime()) / 3_600_000);
    const statusCounts = fillCounts(
      wf.ALL_STATUSES,
      statusRows.map((r) => ({ key: r.status, count: r._count._all })),
    );
    const movementBy = new Map(movementRows.map((r) => [r.type, r._sum.quantity ?? 0]));

    return {
      range: { from: range.from.toISOString(), to: range.to.toISOString() },
      revenue: {
        collected: cash.collected,
        refunded: cash.refunded,
        net: cash.net,
        invoiced,
        outstanding: owed.amount,
        invoiceCount,
        avgTicket: invoiceCount ? round2(invoiced / invoiceCount) : 0,
      },
      revenueByDay: byDay.map((r) => ({ date: r.key, amount: r.value })),
      revenueByMonth: byMonth.map((r) => ({ month: r.key, amount: r.value })),
      paymentsByMethod: methodRows
        .map((r) => ({ method: r.method, amount: round2(toNum(r._sum.amount)), count: r._count._all }))
        .sort((a, b) => b.amount - a.amount),
      jobsByStatus: statusCounts.map((r) => ({ status: r.key, count: r.count })),
      jobs: {
        created: jobsInRange.length,
        completed: completedJobs.length,
        delivered: deliveredCount,
        cancelled: statusCounts.find((r) => r.key === 'CANCELLED')?.count ?? 0,
        avgTurnaroundHours: turnaround.length ? round2(turnaround.reduce((s, h) => s + h, 0) / turnaround.length) : null,
      },
      topServices: serviceRows.map((r) => ({
        description: r.description,
        count: r._count._all,
        amount: round2(toNum(r._sum.amount)),
      })),
      topParts: topN([...partTotals.values()], 10, (r) => r.amount),
      mechanicPerformance,
      customerGrowth: months.map((month) => ({ month, count: customersPerMonth.get(month) ?? 0 })),
      topCustomers: topN([...customerTotals.values()], 10, (r) => r.amount),
      vehicleTypes: [...typeCounts.entries()].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count),
      topBrands: topN(
        [...brandCounts.entries()].map(([brand, count]) => ({ brand, count })),
        8,
        (r) => r.count,
      ),
      feedback: {
        average: round2(feedback._avg.rating ?? 0),
        count: feedback._count._all,
      },
      inventoryValue: {
        atCost: round2(stock.reduce((s, p) => s + p.availableStock * toNum(p.costPrice), 0)),
        atRetail: round2(stock.reduce((s, p) => s + p.availableStock * toNum(p.partPrice), 0)),
        skus: stock.length,
        lowStock: stock.filter((p) => p.availableStock <= p.minimumStock).length,
      },
      stockFlow: MOVEMENT_TYPES.map((type) => ({ type, quantity: movementBy.get(type) ?? 0 })),
    };
  }
}
