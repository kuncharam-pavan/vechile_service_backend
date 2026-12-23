import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ServiceStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService, NumberingService, SettingsReader } from '../common/common.services.js';
import { StockService } from '../common/stock.service.js';
import { changeOrderStatus } from '../common/order-status.js';
import { round2, toNum } from '../common/money.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import { hasPermission, type AuthUser } from '../common/permissions.js';
import { NotificationsService, type NotificationType } from '../notifications/notifications.service.js';
import { addMonths, dateRange } from './date-range.js';
import { formatDate, formatMoney, vehicleLabel } from './format.js';
import { lockOrder, lockVehicle, type LockedOrder } from './order-lock.js';
import * as wf from './workflow.js';
import {
  AddLabourDto,
  assignMechanicDto,
  CancelOrderDto,
  CheckInFieldsDto,
  createServiceOrderDto,
  QualityCheckDto,
  ServiceOrderQueryDto,
  updateServiceOrderDto,
  updateServiceStatusDto,
} from './DTO/service-order.dto.js';

export const ORDER_LIST_INCLUDE = {
  vehicle: {
    select: {
      id: true,
      registrationNumber: true,
      brand: true,
      model: true,
      type: true,
      customer: { select: { id: true, name: true, phone: true } },
    },
  },
  mechanic: { select: { id: true, name: true } },
  invoice: { select: { id: true, status: true, totalAmount: true, amountPaid: true } },
} satisfies Prisma.ServiceOrderInclude;

export const ORDER_DETAIL_INCLUDE = {
  vehicle: { include: { customer: true } },
  mechanic: { select: { id: true, name: true, phone: true, specialization: true, isAvailable: true } },
  booking: {
    include: {
      servicePackage: { select: { id: true, code: true, name: true, labourCharge: true, estimatedMinutes: true } },
    },
  },
  inspection: { include: { inspectedBy: { select: { id: true, name: true } } } },
  estimates: {
    include: { items: { orderBy: [{ type: 'asc' }, { description: 'asc' }] } },
    orderBy: { createdAt: 'desc' },
  },
  labourLines: {
    include: {
      mechanic: { select: { id: true, name: true } },
      labourRate: { select: { id: true, code: true, name: true } },
    },
    orderBy: { createdAt: 'asc' },
  },
  partUsages: {
    include: { part: { select: { id: true, partName: true, partCode: true, availableStock: true } } },
    orderBy: { createdAt: 'asc' },
  },
  invoice: {
    include: {
      items: true,
      payments: { include: { refunds: true }, orderBy: { createdAt: 'asc' } },
    },
  },
  statusHistory: { orderBy: { createdAt: 'asc' } },
  feedback: true,
} satisfies Prisma.ServiceOrderInclude;

type DetailOrder = Prisma.ServiceOrderGetPayload<{ include: typeof ORDER_DETAIL_INCLUDE }>;

export interface NewJobCard extends CheckInFieldsDto {
  vehicle: {
    id: string;
    registrationNumber: string;
    brand: string;
    model: string;
    customerId: string;
    customer: { name: string };
  };
  complaint: string;
  /** Timeline note for the PENDING entry, e.g. "Walk-in check-in". */
  note: string;
}

/** Fields a technician (jobs.progress without jobs.write) may edit on their own job. */
const TECHNICIAN_EDITABLE_FIELDS = new Set(['diagnosis', 'workDescription']);

@Injectable()
export class ServiceOrdersService {
  private readonly logger = new Logger(ServiceOrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
    private readonly numbering: NumberingService,
    private readonly stock: StockService,
    private readonly notifications: NotificationsService,
    private readonly settings: SettingsReader,
  ) {}

  // ─────────────────────────────────────────────── queries

  async getAllOrders(user: AuthUser, q: ServiceOrderQueryDto) {
    const filters: Prisma.ServiceOrderWhereInput = {
      ...(q.status && q.status.length > 0 ? { status: { in: q.status } } : {}),
      mechanicId: q.mechanicId,
      vehicleId: q.vehicleId,
      priority: q.priority,
      createdAt: dateRange(q.from, q.to),
    };
    if (q.search) {
      const reg = q.search.replace(/[\s-]/g, '');
      filters.OR = [
        { orderNumber: ilike(q.search) },
        { complaint: ilike(q.search) },
        ...(reg ? [{ vehicle: { registrationNumber: ilike(reg) } }] : []),
        { vehicle: { customer: { name: ilike(q.search) } } },
        { vehicle: { customer: { phone: { contains: q.search } } } },
      ];
    }
    const where: Prisma.ServiceOrderWhereInput = { AND: [wf.jobScopeFor(user), filters] };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.serviceOrder.findMany({
        where,
        include: ORDER_LIST_INCLUDE,
        orderBy: { createdAt: q.sortOrder ?? 'desc' },
        ...pageArgs(q),
      }),
      this.prisma.serviceOrder.count({ where }),
    ]);
    return paged(data, total, q);
  }

  /** Job counts per status for the progress board. */
  async board(user: AuthUser) {
    const rows = await this.prisma.serviceOrder.groupBy({
      by: ['status'],
      where: wf.jobScopeFor(user),
      _count: { _all: true },
    });
    const counts = Object.fromEntries(wf.ALL_STATUSES.map((s) => [s, 0])) as Record<ServiceStatus, number>;
    for (const row of rows) counts[row.status] = row._count._all;
    return counts;
  }

  async getOneOrder(id: string, user: AuthUser) {
    const order = await this.prisma.serviceOrder.findUnique({ where: { id }, include: ORDER_DETAIL_INCLUDE });
    if (!order) throw new NotFoundException('Service order not found');
    wf.assertCanActOn(order, user);
    return this.decorate(order, user);
  }

  private decorate(order: DetailOrder, user: AuthUser) {
    const labour = round2(order.labourLines.reduce((s, l) => s + toNum(l.amount), 0));
    const parts = round2(order.partUsages.reduce((s, p) => s + toNum(p.unitPrice) * p.quantity, 0));
    return {
      ...order,
      allowedTransitions: wf.allowedTransitionsFor(order, user),
      canCancel: wf.canCancel(order, user),
      totals: { labour, parts, total: round2(labour + parts) },
    };
  }

  // ─────────────────────────────────────────────── check-in

  /** Validates check-in fields before any transaction is opened. */
  async validateCheckIn(fields: CheckInFieldsDto, vehicle: { currentMileage: number | null }) {
    this.assertOdometer(fields.odometerReading, vehicle.currentMileage);
    if (fields.promisedAt && new Date(fields.promisedAt).getTime() < Date.now()) {
      throw new BadRequestException('The promised delivery time must be in the future');
    }
    if (fields.mechanicId) await this.checkMechanic(fields.mechanicId);
  }

  /**
   * Creates a job card (status PENDING) inside the caller's transaction. Used by
   * walk-in check-in here and by booking check-in. Locks the vehicle so two
   * check-ins cannot both pass the one-open-job rule.
   */
  async createJobCard(tx: Prisma.TransactionClient, user: AuthUser, input: NewJobCard) {
    const { vehicle } = input;
    await lockVehicle(tx, vehicle.id);
    const open = await tx.serviceOrder.findFirst({
      where: { vehicleId: vehicle.id, status: { notIn: wf.CLOSED_STATUSES } },
      select: { orderNumber: true },
    });
    if (open) throw new ConflictException(`This vehicle already has an open job card (${open.orderNumber})`);

    const orderNumber = await this.numbering.next('JC', tx);
    const order = await tx.serviceOrder.create({
      data: {
        orderNumber,
        vehicleId: vehicle.id,
        complaint: input.complaint,
        odometerReading: input.odometerReading,
        fuelLevel: input.fuelLevel,
        priority: input.priority ?? 'NORMAL',
        promisedAt: input.promisedAt ? new Date(input.promisedAt) : undefined,
        mechanicId: input.mechanicId,
      },
    });
    await tx.serviceStatusHistory.create({
      data: { serviceOrderId: order.id, fromStatus: null, toStatus: 'PENDING', note: input.note, changedBy: user.name },
    });
    await this.notifications.notify(
      {
        customerId: vehicle.customerId,
        vehicleId: vehicle.id,
        serviceOrderId: order.id,
        type: 'CHECKED_IN',
        subject: `Checked in: ${orderNumber}`,
        message: `Hi ${vehicle.customer.name}, your ${vehicleLabel(vehicle)} has been checked in under job card ${orderNumber}. We will keep you updated at every step.`,
      },
      tx,
    );
    await this.activity.log(
      user,
      'check_in',
      'ServiceOrder',
      order.id,
      `Checked in ${vehicle.registrationNumber} as ${orderNumber}`,
      tx,
    );
    return order;
  }

  /** Walk-in check-in (no booking). */
  async createOrder(user: AuthUser, dto: createServiceOrderDto) {
    const vehicle = await this.prisma.vehicle.findUnique({
      where: { id: dto.vehicleId },
      include: { customer: { select: { name: true } } },
    });
    if (!vehicle) throw new NotFoundException('Vehicle not found');
    await this.validateCheckIn(dto, vehicle);

    const order = await this.prisma.$transaction((tx) =>
      this.createJobCard(tx, user, {
        vehicle,
        complaint: dto.complaint,
        odometerReading: dto.odometerReading,
        fuelLevel: dto.fuelLevel,
        priority: dto.priority,
        promisedAt: dto.promisedAt,
        mechanicId: dto.mechanicId,
        note: 'Walk-in check-in',
      }),
    );
    await this.flushNotifications(order.id);
    return this.getOneOrder(order.id, user);
  }

  // ─────────────────────────────────────────────── job card edits

  async updateOrder(user: AuthUser, id: string, dto: updateServiceOrderDto) {
    const fields = Object.entries(dto)
      .filter(([, v]) => v !== undefined)
      .map(([k]) => k);
    if (fields.length === 0) throw new BadRequestException('Provide at least one field to update');
    if (!hasPermission(user.role, 'jobs.write') && fields.some((f) => !TECHNICIAN_EDITABLE_FIELDS.has(f))) {
      throw new ForbiddenException('You can only update the diagnosis and work notes');
    }

    await this.prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, id);
      wf.assertCanActOn(order, user);
      if (wf.CLOSED_STATUSES.includes(order.status)) {
        throw new BadRequestException(`A ${wf.statusLabel(order.status).toLowerCase()} job card cannot be edited`);
      }
      this.assertOdometer(dto.odometerReading, order.vehicle.currentMileage);
      await tx.serviceOrder.update({
        where: { id },
        data: { ...dto, promisedAt: dto.promisedAt ? new Date(dto.promisedAt) : undefined },
      });
      await this.activity.log(user, 'update', 'ServiceOrder', id, `Updated job card ${order.orderNumber}`, tx);
    });
    return this.getOneOrder(id, user);
  }

  /** Manual progress moves (see workflow.ts for what is allowed). */
  async updateStatus(user: AuthUser, id: string, dto: updateServiceStatusDto) {
    await this.prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, id);
      wf.assertManualTransition(order, dto.status, user);

      const firstStart = dto.status === 'IN_PROGRESS' && !order.startedAt;
      await changeOrderStatus(
        tx,
        id,
        order.status,
        dto.status,
        user,
        dto.note,
        firstStart ? { startedAt: new Date() } : {},
      );
      if (firstStart) {
        await this.notifyCustomer(
          tx,
          order,
          'WORK_STARTED',
          `Work started: ${order.orderNumber}`,
          `Good news ${order.vehicle.customer.name}! Our technicians have started work on your ${vehicleLabel(order.vehicle)}.`,
        );
      }
      await this.activity.log(
        user,
        'status',
        'ServiceOrder',
        id,
        `${order.orderNumber}: ${wf.statusLabel(order.status)} → ${wf.statusLabel(dto.status)}`,
        tx,
      );
    });
    await this.flushNotifications(id);
    return this.getOneOrder(id, user);
  }

  async assignMechanic(user: AuthUser, id: string, dto: assignMechanicDto) {
    const mechanic = await this.checkMechanic(dto.mechanicId);
    await this.prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, id);
      if (!wf.ASSIGNABLE_STATUSES.includes(order.status)) {
        throw new BadRequestException(
          `A technician cannot be assigned to a job that is "${wf.statusLabel(order.status)}"`,
        );
      }
      if (order.mechanicId === mechanic.id) return;
      await tx.serviceOrder.update({ where: { id }, data: { mechanicId: mechanic.id } });
      await this.activity.log(user, 'assign', 'ServiceOrder', id, `Assigned ${mechanic.name} to ${order.orderNumber}`, tx);
    });
    return this.getOneOrder(id, user);
  }

  // ─────────────────────────────────────────────── labour

  async addLabour(user: AuthUser, id: string, dto: AddLabourDto) {
    const labourRate = dto.labourRateId
      ? await this.prisma.labourRate.findUnique({ where: { id: dto.labourRateId } })
      : null;
    if (dto.labourRateId && !labourRate) throw new NotFoundException('Labour rate not found');
    if (labourRate && !labourRate.isActive) throw new BadRequestException(`Labour rate "${labourRate.name}" is inactive`);

    const description = dto.description ?? labourRate?.name;
    if (!description) throw new BadRequestException('Provide a description or choose a labour rate');
    // Pricing is not a technician's call: without jobs.write the rate always comes
    // from the rate card, so the customer's bill cannot be inflated or zeroed here.
    if (!hasPermission(user.role, 'jobs.write')) {
      if (!labourRate) {
        throw new BadRequestException('Choose a labour rate from the rate card. A service advisor can add custom-priced labour.');
      }
      if (dto.rate !== undefined && dto.rate !== toNum(labourRate.amount)) {
        throw new BadRequestException(`The rate for "${labourRate.name}" is set by the rate card and cannot be changed`);
      }
    }
    const rate = dto.rate ?? (labourRate ? toNum(labourRate.amount) : undefined);
    if (rate === undefined) throw new BadRequestException('Provide a rate or choose a labour rate');
    const hours = dto.hours ?? 1;

    const isTechnician = user.role === 'MECHANIC';
    if (dto.mechanicId && !isTechnician) {
      const mechanic = await this.prisma.mechanic.findUnique({ where: { id: dto.mechanicId } });
      if (!mechanic) throw new NotFoundException('Technician not found');
    }

    await this.prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, id);
      wf.assertWorkEditable(order, user, 'Labour');
      await tx.jobLabour.create({
        data: {
          serviceOrderId: id,
          description,
          hours,
          rate,
          amount: round2(hours * rate),
          labourRateId: labourRate?.id ?? null,
          // Technicians always log their own time.
          mechanicId: isTechnician ? user.mechanicId : (dto.mechanicId ?? order.mechanicId),
        },
      });
      await this.syncLabourCost(tx, id);
      await this.activity.log(user, 'labour', 'ServiceOrder', id, `Added labour "${description}" to ${order.orderNumber}`, tx);
    });
    return this.getOneOrder(id, user);
  }

  async removeLabour(user: AuthUser, id: string, lineId: string) {
    await this.prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, id);
      wf.assertWorkEditable(order, user, 'Labour');
      const line = await tx.jobLabour.findUnique({ where: { id: lineId } });
      if (!line || line.serviceOrderId !== id) throw new NotFoundException('Labour line not found on this job card');
      await tx.jobLabour.delete({ where: { id: lineId } });
      await this.syncLabourCost(tx, id);
      await this.activity.log(
        user,
        'labour',
        'ServiceOrder',
        id,
        `Removed labour "${line.description}" from ${order.orderNumber}`,
        tx,
      );
    });
    return this.getOneOrder(id, user);
  }

  /** Keeps ServiceOrder.laborCost equal to the sum of its labour lines. */
  private async syncLabourCost(tx: Prisma.TransactionClient, id: string) {
    const sum = await tx.jobLabour.aggregate({ where: { serviceOrderId: id }, _sum: { amount: true } });
    await tx.serviceOrder.update({ where: { id }, data: { laborCost: sum._sum.amount ?? 0 } });
  }

  // ─────────────────────────────────────────────── quality check, delivery, cancellation

  async qualityCheck(user: AuthUser, id: string, dto: QualityCheckDto) {
    if (!dto.passed && !dto.notes) throw new BadRequestException('Describe what failed the quality check');

    await this.prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, id);
      if (order.status !== 'QUALITY_CHECK') {
        throw new BadRequestException(
          `The job must be in quality check to record a result (it is "${wf.statusLabel(order.status)}")`,
        );
      }
      const now = new Date();
      if (dto.passed) {
        wf.assertTransition(order.status, 'COMPLETED');
        await changeOrderStatus(
          tx,
          id,
          order.status,
          'COMPLETED',
          user,
          dto.notes ? `Quality check passed: ${dto.notes}` : 'Quality check passed',
          { qcPassed: true, qcNotes: dto.notes ?? null, qcAt: now, actualCompletionAt: now },
        );
        await this.notifyCustomer(
          tx,
          order,
          'SERVICE_COMPLETED',
          `Service completed: ${order.orderNumber}`,
          `The work on your ${vehicleLabel(order.vehicle)} is complete and has passed our quality check. We will share your invoice shortly.`,
        );
      } else {
        wf.assertTransition(order.status, 'IN_PROGRESS');
        await changeOrderStatus(tx, id, order.status, 'IN_PROGRESS', user, `Quality check failed: ${dto.notes}`, {
          qcPassed: false,
          qcNotes: dto.notes,
          qcAt: now,
        });
      }
      await this.activity.log(
        user,
        'quality_check',
        'ServiceOrder',
        id,
        `${order.orderNumber} ${dto.passed ? 'passed' : 'failed'} quality check`,
        tx,
      );
    });
    await this.flushNotifications(id);
    return this.getOneOrder(id, user);
  }

  async deliver(user: AuthUser, id: string) {
    const settings = await this.settings.all();

    await this.prisma.$transaction(
      async (tx) => {
        const order = await lockOrder(tx, id);
        if (order.status === 'DELIVERED') throw new ConflictException('This vehicle has already been delivered');
        if (order.status !== 'READY_FOR_DELIVERY') {
          throw new BadRequestException(
            `Only jobs that are ready for delivery can be delivered (this one is "${wf.statusLabel(order.status)}")`,
          );
        }
        if (!order.invoice || order.invoice.status !== 'PAID') {
          const balance = order.invoice
            ? round2(toNum(order.invoice.totalAmount) - toNum(order.invoice.amountPaid))
            : null;
          throw new BadRequestException(
            balance !== null
              ? `The invoice must be fully paid before delivery (balance due ${formatMoney(balance, settings.currency)})`
              : 'Generate, issue and settle the invoice before delivery',
          );
        }

        const now = new Date();
        await changeOrderStatus(tx, id, order.status, 'DELIVERED', user, 'Vehicle handed over to the customer', {
          deliveredAt: now,
        });

        // Keep the vehicle's mileage current.
        const odometer = order.odometerReading;
        if (odometer !== null && (order.vehicle.currentMileage === null || odometer > order.vehicle.currentMileage)) {
          await tx.vehicle.update({ where: { id: order.vehicleId }, data: { currentMileage: odometer } });
        }

        // This visit fulfils any outstanding reminder; schedule the next service.
        await tx.serviceReminder.updateMany({
          where: { vehicleId: order.vehicleId, reminderStatus: { in: ['PENDING', 'SENT'] } },
          data: { reminderStatus: 'COMPLETED' },
        });
        const booking = await tx.booking.findUnique({
          where: { serviceOrderId: id },
          select: { servicePackage: { select: { recommendedEveryKm: true } } },
        });
        const intervalKm = booking?.servicePackage?.recommendedEveryKm ?? settings.reminderIntervalKm;
        const baseKm = odometer ?? order.vehicle.currentMileage;
        const reminderMileage = baseKm !== null ? baseKm + intervalKm : null;
        const reminderDate = addMonths(now, settings.reminderIntervalMonths);
        await tx.serviceReminder.create({
          data: {
            vehicleId: order.vehicleId,
            relatedServiceOrderId: id,
            reminderDate,
            reminderMileage,
            reminderStatus: 'PENDING',
            reminderMessage:
              `Your ${vehicleLabel(order.vehicle)} is due for its next service on ${formatDate(reminderDate)}` +
              (reminderMileage !== null ? ` or at ${reminderMileage.toLocaleString('en-IN')} km, whichever comes first.` : '.'),
          },
        });

        await this.notifyCustomer(
          tx,
          order,
          'DELIVERED',
          `Delivered: ${order.orderNumber}`,
          `Thank you for choosing ${settings.workshopName}, ${order.vehicle.customer.name}! Your ${vehicleLabel(order.vehicle)} has been delivered. Drive safe!`,
        );
        await this.notifyCustomer(
          tx,
          order,
          'FEEDBACK_REQUEST',
          'How did we do?',
          `How was your service experience for job ${order.orderNumber}? Reply with a rating from 1 to 5 — your feedback helps us improve.`,
        );
        await this.activity.log(user, 'deliver', 'ServiceOrder', id, `Delivered ${order.vehicle.registrationNumber} (${order.orderNumber})`, tx);
      },
      { timeout: 20_000 },
    );
    await this.flushNotifications(id);
    return this.getOneOrder(id, user);
  }

  /** Cancels the job and puts every part used back into stock. */
  async cancelOrder(user: AuthUser, id: string, dto: CancelOrderDto) {
    await this.prisma.$transaction(
      async (tx) => {
        const order = await lockOrder(tx, id);
        const blocker = wf.cancelBlocker(order);
        if (blocker) throw new BadRequestException(blocker);

        const usages = await tx.partUsage.findMany({ where: { serviceOrderId: id } });
        for (const usage of usages) {
          await this.stock.apply(tx, {
            partId: usage.partId,
            quantity: usage.quantity,
            type: 'RETURN',
            reference: order.orderNumber,
            note: `Job ${order.orderNumber} cancelled`,
            userId: user.userId,
          });
        }
        // The parts were never consumed; the stock ledger keeps the audit trail.
        if (usages.length > 0) await tx.partUsage.deleteMany({ where: { serviceOrderId: id } });
        await tx.estimate.updateMany({
          where: { serviceOrderId: id, status: { in: ['DRAFT', 'SENT'] } },
          data: { status: 'SUPERSEDED' },
        });
        await changeOrderStatus(tx, id, order.status, 'CANCELLED', user, dto.reason);
        await this.activity.log(
          user,
          'cancel',
          'ServiceOrder',
          id,
          `Cancelled ${order.orderNumber}: ${dto.reason}` +
            (usages.length > 0 ? ` (${usages.length} part line(s) returned to stock)` : ''),
          tx,
        );
      },
      { timeout: 20_000 },
    );
    return this.getOneOrder(id, user);
  }

  // ─────────────────────────────────────────────── helpers

  async checkMechanic(mechanicId: string) {
    const mechanic = await this.prisma.mechanic.findUnique({ where: { id: mechanicId } });
    if (!mechanic) throw new NotFoundException('Technician not found');
    if (!mechanic.isActive) throw new BadRequestException(`${mechanic.name} is inactive and cannot be assigned`);
    if (!mechanic.isAvailable) throw new BadRequestException(`${mechanic.name} is currently unavailable`);
    return mechanic;
  }

  assertOdometer(reading: number | undefined, current: number | null) {
    if (reading !== undefined && current !== null && reading < current) {
      throw new BadRequestException(
        `Odometer reading (${reading} km) cannot be lower than the vehicle's recorded mileage (${current} km)`,
      );
    }
  }

  private notifyCustomer(
    tx: Prisma.TransactionClient,
    order: LockedOrder,
    type: NotificationType,
    subject: string,
    message: string,
  ) {
    return this.notifications.notify(
      {
        customerId: order.vehicle.customerId,
        vehicleId: order.vehicleId,
        serviceOrderId: order.id,
        type,
        subject,
        message,
      },
      tx,
    );
  }

  /** Delivers notifications queued inside a committed transaction; never fails the request. */
  async flushNotifications(serviceOrderId: string) {
    try {
      await this.notifications.dispatchQueued({ serviceOrderId });
    } catch (e) {
      this.logger.warn(
        `Notification dispatch failed for job ${serviceOrderId}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}
