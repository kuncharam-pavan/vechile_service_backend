import { Injectable } from '@nestjs/common';
import type { Prisma, ServiceStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { round2 } from '../common/money.js';
import { hasPermission, type AuthUser } from '../common/permissions.js';
import { ACTIVE_JOB_STATUSES } from '../mechanics/mechanics.service.js';
import * as wf from '../service-orders/workflow.js';
import {
  addDays,
  addMonths,
  dayKey,
  dayKeys,
  endOfDay,
  monthKey,
  monthKeys,
  resolveRange,
  startOfDay,
  startOfMonth,
} from '../reports/report-utils.js';
import { cashFlow, netSeries, receivables } from '../reports/revenue.js';

const OPEN_STATUSES: ServiceStatus[] = wf.ALL_STATUSES.filter((s) => !wf.CLOSED_STATUSES.includes(s));
const NOT_STARTED: ServiceStatus[] = ['PENDING', 'INSPECTION', 'AWAITING_APPROVAL'];
const DONE_STATUSES: ServiceStatus[] = ['COMPLETED', 'READY_FOR_DELIVERY', 'DELIVERED'];
/** Default analytics period: the last 14 days including today. */
const DASHBOARD_PERIOD_DAYS = 14;
/** Audit entries that reveal money movements or account administration. */
const FINANCE_ENTITIES = ['Invoice', 'Payment', 'Refund', 'Discount', 'TaxRate', 'PurchaseOrder', 'Supplier'];
const ADMIN_ENTITIES = ['User', 'Setting'];

const BOOKING_CARD_INCLUDE = {
  customer: { select: { id: true, name: true, phone: true } },
  vehicle: { select: { id: true, registrationNumber: true, brand: true, model: true } },
  servicePackage: { select: { id: true, name: true } },
} satisfies Prisma.BookingInclude;

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Everything on the dashboard comes from the database. Financial figures are 0
   * for roles without billing.read, and job figures are limited to a mechanic's
   * own jobs. `from`/`to` choose the analytics period (default: last 14 days).
   */
  async summary(user: AuthUser, from?: string, to?: string) {
    const now = new Date();
    const can = (p: Parameters<typeof hasPermission>[1]) => hasPermission(user.role, p);
    const finance = can('billing.read');
    const scope = wf.jobScopeFor(user);
    const jobs = (where: Prisma.ServiceOrderWhereInput) => this.prisma.serviceOrder.count({ where: { AND: [scope, where] } });

    const today = { gte: startOfDay(now), lte: endOfDay(now) };
    const monthStart = startOfMonth(now);
    const period = resolveRange(from, to, now, DASHBOARD_PERIOD_DAYS);
    const days = dayKeys(period.from, period.to);
    const sixMonthsFrom = addMonths(monthStart, -5);
    const months = monthKeys(sixMonthsFrom, now);
    const inPeriod = { gte: period.from, lte: period.to };

    const hiddenEntities = [...(finance ? [] : FINANCE_ENTITIES), ...(can('users.manage') ? [] : ADMIN_ENTITIES)];

    const [
      customers,
      vehicles,
      todaysBookingsCount,
      totalBookings,
      activeJobs,
      completedThisMonth,
      pendingApprovals,
      pendingServices,
      vehiclesUnderService,
      completedServices,
      mechanicsAvailable,
      mechanicsTotal,
      lowStockCount,
      statusRows,
      lowStock,
      todaysBookings,
      upcomingBookings,
      recentActivity,
      mechanicRows,
      openJobs,
      recentCustomers,
      notifications,
      bookingDates,
      periodBookings,
      jobsCreated,
      completedInPeriod,
      newCustomers,
      feedback,
    ] = await Promise.all([
      this.prisma.customer.count(),
      this.prisma.vehicle.count(),
      this.prisma.booking.count({ where: { scheduledAt: today, status: { not: 'CANCELLED' } } }),
      this.prisma.booking.count(),
      jobs({ status: { in: ACTIVE_JOB_STATUSES } }),
      jobs({ actualCompletionAt: { gte: monthStart }, status: { not: 'CANCELLED' } }),
      jobs({ status: 'AWAITING_APPROVAL' }),
      jobs({ status: { in: NOT_STARTED } }),
      jobs({ status: { in: OPEN_STATUSES } }),
      jobs({ status: { in: DONE_STATUSES } }),
      this.prisma.mechanic.count({ where: { isActive: true, isAvailable: true } }),
      this.prisma.mechanic.count({ where: { isActive: true } }),
      this.prisma.part.count({ where: { availableStock: { lte: this.prisma.part.fields.minimumStock } } }),
      this.prisma.serviceOrder.groupBy({
        by: ['status'],
        where: { AND: [scope, { status: { in: OPEN_STATUSES } }] },
        _count: { _all: true },
      }),
      this.prisma.part.findMany({
        where: { availableStock: { lte: this.prisma.part.fields.minimumStock } },
        select: { id: true, partName: true, partCode: true, availableStock: true, minimumStock: true },
        orderBy: [{ availableStock: 'asc' }, { partName: 'asc' }],
        take: 6,
      }),
      can('bookings.read')
        ? this.prisma.booking.findMany({
            where: { scheduledAt: today },
            include: BOOKING_CARD_INCLUDE,
            orderBy: { scheduledAt: 'asc' },
            take: 12,
          })
        : Promise.resolve([]),
      can('bookings.read')
        ? this.prisma.booking.findMany({
            where: {
              scheduledAt: { gt: endOfDay(now), lte: endOfDay(addDays(now, 7)) },
              status: { in: ['PENDING', 'CONFIRMED'] },
            },
            include: BOOKING_CARD_INCLUDE,
            orderBy: { scheduledAt: 'asc' },
            take: 8,
          })
        : Promise.resolve([]),
      this.prisma.activityLog.findMany({
        where: hiddenEntities.length > 0 ? { entity: { notIn: hiddenEntities } } : {},
        select: {
          id: true,
          action: true,
          entity: true,
          entityId: true,
          summary: true,
          createdAt: true,
          user: { select: { name: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 8,
      }),
      this.prisma.mechanic.findMany({
        where: { isActive: true },
        select: {
          id: true,
          name: true,
          specialization: true,
          isAvailable: true,
          _count: { select: { serviceOrders: { where: { status: { in: ACTIVE_JOB_STATUSES } } } } },
        },
        orderBy: { name: 'asc' },
        take: 12,
      }),
      this.prisma.serviceOrder.findMany({
        where: { AND: [scope, { status: { in: [...ACTIVE_JOB_STATUSES, 'PENDING', 'INSPECTION', 'AWAITING_APPROVAL'] } }] },
        select: {
          id: true,
          orderNumber: true,
          status: true,
          priority: true,
          complaint: true,
          promisedAt: true,
          createdAt: true,
          vehicle: { select: { registrationNumber: true, brand: true, model: true } },
          mechanic: { select: { id: true, name: true } },
        },
        orderBy: [{ promisedAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
        take: 8,
      }),
      can('customers.read')
        ? this.prisma.customer.findMany({
            select: { id: true, name: true, phone: true, city: true, createdAt: true, _count: { select: { vehicles: true } } },
            orderBy: { createdAt: 'desc' },
            take: 5,
          })
        : Promise.resolve([]),
      can('notifications.read')
        ? this.prisma.notification.findMany({
            select: {
              id: true,
              type: true,
              channel: true,
              status: true,
              subject: true,
              message: true,
              createdAt: true,
              customer: { select: { id: true, name: true } },
            },
            orderBy: { createdAt: 'desc' },
            take: 6,
          })
        : Promise.resolve([]),
      this.prisma.booking.findMany({
        where: { scheduledAt: inPeriod, status: { not: 'CANCELLED' } },
        select: { scheduledAt: true },
      }),
      this.prisma.booking.count({ where: { scheduledAt: inPeriod, status: { not: 'CANCELLED' } } }),
      jobs({ createdAt: inPeriod }),
      this.prisma.serviceOrder.findMany({
        where: { AND: [scope, { actualCompletionAt: inPeriod, status: { not: 'CANCELLED' } }] },
        select: { createdAt: true, actualCompletionAt: true, promisedAt: true },
      }),
      this.prisma.customer.count({ where: { createdAt: inPeriod } }),
      this.prisma.feedback.aggregate({
        where: { createdAt: inPeriod, ...(user.role === 'MECHANIC' ? { serviceOrder: scope } : {}) },
        _avg: { rating: true },
        _count: { _all: true },
      }),
    ]);

    const [todayCash, monthCash, allTimeCash, periodCash, owed, revenueTrend, monthly] = finance
      ? await Promise.all([
          cashFlow(this.prisma, { from: today.gte, to: today.lte }),
          cashFlow(this.prisma, { from: monthStart, to: now }),
          cashFlow(this.prisma),
          cashFlow(this.prisma, period),
          receivables(this.prisma),
          netSeries(this.prisma, period, days, dayKey),
          netSeries(this.prisma, { from: sixMonthsFrom, to: now }, months, monthKey),
        ])
      : [null, null, null, null, null, days.map((key) => ({ key, value: 0 })), months.map((key) => ({ key, value: 0 }))];

    const statusCounts = new Map(statusRows.map((r) => [r.status, r._count._all]));
    const bookingsPerDay = new Map<string, number>();
    for (const b of bookingDates) {
      const key = dayKey(b.scheduledAt);
      bookingsPerDay.set(key, (bookingsPerDay.get(key) ?? 0) + 1);
    }

    const turnaround = completedInPeriod
      .filter((j) => j.actualCompletionAt)
      .map((j) => ((j.actualCompletionAt as Date).getTime() - j.createdAt.getTime()) / 3_600_000);
    const promised = completedInPeriod.filter((j) => j.promisedAt && j.actualCompletionAt);
    const onTime = promised.filter((j) => (j.actualCompletionAt as Date) <= (j.promisedAt as Date)).length;

    return {
      stats: {
        customers,
        vehicles,
        todaysBookings: todaysBookingsCount,
        activeJobs,
        completedThisMonth,
        pendingApprovals,
        mechanicsAvailable,
        mechanicsTotal,
        lowStockCount,
        revenueToday: todayCash?.net ?? 0,
        revenueThisMonth: monthCash?.net ?? 0,
        pendingPayments: owed?.amount ?? 0,
        // Additional totals (additive to the original contract).
        totalBookings,
        pendingServices,
        vehiclesUnderService,
        completedServices,
        totalRevenue: allTimeCash?.net ?? 0,
        openInvoices: owed?.count ?? 0,
      },
      statusBreakdown: OPEN_STATUSES.map((status) => ({ status, count: statusCounts.get(status) ?? 0 })),
      revenueTrend: revenueTrend.map((r) => ({ date: r.key, amount: r.value })),
      monthlyRevenue: monthly.map((r) => ({ month: r.key, amount: r.value })),
      bookingTrend: days.map((date) => ({ date, count: bookingsPerDay.get(date) ?? 0 })),
      lowStock,
      todaysBookings,
      upcomingBookings,
      recentActivity,
      mechanics: mechanicRows.map(({ _count, ...m }) => ({ ...m, activeJobs: _count.serviceOrders })),
      openJobs,
      recentCustomers,
      notifications,
      period: {
        from: period.from.toISOString(),
        to: period.to.toISOString(),
        revenue: periodCash?.net ?? 0,
        bookings: periodBookings,
        jobsCreated,
        jobsCompleted: completedInPeriod.length,
        newCustomers,
        avgTurnaroundHours: turnaround.length ? round2(turnaround.reduce((s, h) => s + h, 0) / turnaround.length) : null,
        onTimeRate: promised.length ? round2((onTime / promised.length) * 100) : null,
        avgRating: feedback._count._all ? round2(feedback._avg.rating ?? 0) : null,
        feedbackCount: feedback._count._all,
      },
    };
  }
}
