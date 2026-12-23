import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { LineItemType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService, NumberingService, SettingsReader } from '../common/common.services.js';
import { changeOrderStatus } from '../common/order-status.js';
import { computeTotals, round2, toNum } from '../common/money.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { TaxRatesService } from '../pricing/tax-rates.service.js';
import { endOfDay, parseDateParam, startOfDay } from '../reports/report-utils.js';
import { formatDate, formatMoney, vehicleLabel } from '../service-orders/format.js';
import { lockOrder, type LockedOrder } from '../service-orders/order-lock.js';
import * as wf from '../service-orders/workflow.js';
import {
  ApproveEstimateDto,
  CreateEstimateDto,
  EstimateItemDto,
  EstimateQueryDto,
  RejectEstimateDto,
  UpdateEstimateDto,
} from './DTO/estimate.dto.js';

const LIST_INCLUDE = {
  serviceOrder: {
    select: {
      id: true,
      orderNumber: true,
      status: true,
      mechanicId: true,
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
  _count: { select: { items: true } },
} satisfies Prisma.EstimateInclude;

const DETAIL_INCLUDE = {
  items: { orderBy: [{ type: 'asc' }, { description: 'asc' }] },
  serviceOrder: {
    select: {
      id: true,
      orderNumber: true,
      status: true,
      complaint: true,
      mechanicId: true,
      promisedAt: true,
      vehicle: {
        select: {
          id: true,
          registrationNumber: true,
          brand: true,
          model: true,
          customer: { select: { id: true, name: true, phone: true, email: true } },
        },
      },
    },
  },
} satisfies Prisma.EstimateInclude;

const CHANNEL_LABELS: Record<string, string> = {
  IN_PERSON: 'in person',
  PHONE: 'by phone',
  SMS: 'by SMS',
  EMAIL: 'by e-mail',
  WHATSAPP: 'on WhatsApp',
};

interface PricedLine {
  type: LineItemType;
  description: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  partId: string | null;
  labourRateId: string | null;
  packageId: string | null;
}

@Injectable()
export class EstimatesService {
  private readonly logger = new Logger(EstimatesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
    private readonly numbering: NumberingService,
    private readonly notifications: NotificationsService,
    private readonly taxRates: TaxRatesService,
    private readonly settings: SettingsReader,
  ) {}

  // ─────────────────────────────────────────────── queries

  async list(user: AuthUser, q: EstimateQueryDto) {
    const search = q.search;
    const where: Prisma.EstimateWhereInput = {
      status: q.status,
      serviceOrderId: q.serviceOrderId,
      AND: [
        { serviceOrder: wf.jobScopeFor(user) },
        search
          ? {
              OR: [
                { estimateNumber: ilike(search) },
                { serviceOrder: { orderNumber: ilike(search) } },
                { serviceOrder: { vehicle: { registrationNumber: ilike(search.replace(/\s/g, '')) } } },
                { serviceOrder: { vehicle: { customer: { name: ilike(search) } } } },
                { serviceOrder: { vehicle: { customer: { phone: { contains: search } } } } },
              ],
            }
          : {},
      ],
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.estimate.findMany({
        where,
        include: LIST_INCLUDE,
        orderBy: { createdAt: q.sortOrder ?? 'desc' },
        ...pageArgs(q),
      }),
      this.prisma.estimate.count({ where }),
    ]);
    return paged(data, total, q);
  }

  async get(user: AuthUser, id: string) {
    const estimate = await this.prisma.estimate.findUnique({ where: { id }, include: DETAIL_INCLUDE });
    if (!estimate) throw new NotFoundException('Estimate not found');
    wf.assertCanActOn(estimate.serviceOrder, user);
    return estimate;
  }

  // ─────────────────────────────────────────────── drafting

  async create(user: AuthUser, dto: CreateEstimateDto) {
    const lines = await this.priceLines(dto.items);
    const taxRate = await this.taxRates.resolveRate(dto.taxRateId);
    const totals = computeTotals(
      lines.map((l) => l.amount),
      dto.discount ?? 0,
      taxRate,
    );
    const validUntil = this.validUntil(dto.validUntil);

    const id = await this.prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, dto.serviceOrderId);
      wf.assertCanActOn(order, user);
      this.assertEstimateEditable(order);

      // A new estimate replaces any open one; the customer only ever sees the latest.
      const superseded = await tx.estimate.updateMany({
        where: { serviceOrderId: order.id, status: { in: ['DRAFT', 'SENT'] } },
        data: { status: 'SUPERSEDED' },
      });
      if (order.status === 'AWAITING_APPROVAL') {
        await changeOrderStatus(tx, order.id, 'AWAITING_APPROVAL', 'INSPECTION', user, 'Revised estimate in preparation');
      }

      const estimateNumber = await this.numbering.next('EST', tx);
      const estimate = await tx.estimate.create({
        data: {
          estimateNumber,
          serviceOrderId: order.id,
          ...totals,
          validUntil,
          notes: dto.notes || null,
          items: { create: lines },
        },
      });
      await this.activity.log(
        user,
        'create',
        'Estimate',
        estimate.id,
        `Prepared estimate ${estimateNumber} for ${order.orderNumber}: ${formatMoney(totals.totalAmount)}` +
          (superseded.count > 0 ? ` (supersedes ${superseded.count} earlier estimate(s))` : ''),
        tx,
      );
      return estimate.id;
    });
    return this.get(user, id);
  }

  async update(user: AuthUser, id: string, dto: UpdateEstimateDto) {
    const existing = await this.findOrThrow(id);
    const lines = dto.items ? await this.priceLines(dto.items) : null;
    const taxRate = dto.taxRateId !== undefined ? await this.taxRates.resolveRate(dto.taxRateId) : null;
    const validUntil = dto.validUntil !== undefined ? this.validUntil(dto.validUntil) : undefined;

    await this.prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, existing.serviceOrderId);
      wf.assertCanActOn(order, user);
      const estimate = await tx.estimate.findUniqueOrThrow({ where: { id }, include: { items: true } });
      if (estimate.status !== 'DRAFT') {
        throw new BadRequestException(`Only draft estimates can be edited (this one is ${estimate.status.toLowerCase()})`);
      }
      this.assertEstimateEditable(order);

      const amounts = lines ? lines.map((l) => l.amount) : estimate.items.map((i) => toNum(i.amount));
      const totals = computeTotals(
        amounts,
        dto.discount ?? toNum(estimate.discount),
        taxRate ?? toNum(estimate.taxRate),
      );
      if (lines) await tx.estimateItem.deleteMany({ where: { estimateId: id } });
      await tx.estimate.update({
        where: { id },
        data: {
          ...totals,
          ...(validUntil !== undefined && { validUntil }),
          ...(dto.notes !== undefined && { notes: dto.notes || null }),
          ...(lines && { items: { create: lines } }),
        },
      });
      await this.activity.log(
        user,
        'update',
        'Estimate',
        id,
        `Updated estimate ${estimate.estimateNumber}: ${formatMoney(totals.totalAmount)}`,
        tx,
      );
    });
    return this.get(user, id);
  }

  // ─────────────────────────────────────────────── customer approval cycle

  /** DRAFT → SENT; the job waits for the customer's decision. */
  async send(user: AuthUser, id: string) {
    const existing = await this.findOrThrow(id);
    await this.prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, existing.serviceOrderId);
      wf.assertCanActOn(order, user);
      const estimate = await tx.estimate.findUniqueOrThrow({ where: { id }, include: { _count: { select: { items: true } } } });
      if (estimate.status !== 'DRAFT') {
        throw new BadRequestException(`Only draft estimates can be sent (this one is ${estimate.status.toLowerCase()})`);
      }
      if (estimate._count.items === 0) throw new BadRequestException('Add at least one line before sending the estimate');
      if (estimate.validUntil && estimate.validUntil.getTime() < Date.now()) {
        throw new BadRequestException('This estimate has already expired — update its validity date first');
      }
      this.assertEstimateEditable(order);

      await tx.estimate.update({ where: { id }, data: { status: 'SENT', sentAt: new Date() } });
      if (order.status !== 'AWAITING_APPROVAL') {
        wf.assertTransition(order.status, 'AWAITING_APPROVAL');
        await changeOrderStatus(
          tx,
          order.id,
          order.status,
          'AWAITING_APPROVAL',
          user,
          `Estimate ${estimate.estimateNumber} sent to the customer`,
        );
      }
      const settings = await this.settings.all();
      await this.notifyCustomer(
        tx,
        order,
        'ESTIMATE_READY',
        `Estimate ${estimate.estimateNumber} for your ${order.vehicle.brand} ${order.vehicle.model}`,
        `Hello ${order.vehicle.customer.name}, the estimate for your ${vehicleLabel(order.vehicle)} is ready: ` +
          `${formatMoney(toNum(estimate.totalAmount), settings.currency)} (incl. tax)` +
          (estimate.validUntil ? `, valid until ${formatDate(estimate.validUntil)}` : '') +
          `. Please call ${settings.workshopName} on ${settings.phone} to approve the work.`,
      );
      await this.activity.log(
        user,
        'send',
        'Estimate',
        id,
        `Sent estimate ${estimate.estimateNumber} (${order.orderNumber}) to ${order.vehicle.customer.name}`,
        tx,
      );
    });
    await this.flush(existing.serviceOrderId);
    return this.get(user, id);
  }

  /**
   * SENT → APPROVED and the job is authorised: labour, package and other lines
   * become the job's labour lines (parts are drawn from stock as they are fitted).
   */
  async approve(user: AuthUser, id: string, dto: ApproveEstimateDto) {
    const existing = await this.findOrThrow(id);
    await this.prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, existing.serviceOrderId);
      const estimate = await tx.estimate.findUniqueOrThrow({ where: { id }, include: { items: true } });
      this.assertAwaitingDecision(estimate.status, order);
      if (estimate.validUntil && estimate.validUntil.getTime() < Date.now()) {
        throw new BadRequestException(
          `This estimate expired on ${formatDate(estimate.validUntil)} — prepare a revised estimate for the customer`,
        );
      }
      wf.assertTransition(order.status, 'APPROVED');

      await tx.estimate.update({
        where: { id },
        data: {
          status: 'APPROVED',
          respondedAt: new Date(),
          approvalChannel: dto.channel,
          approvedByName: dto.approvedByName,
          responseNote: dto.note || null,
        },
      });

      const workLines = estimate.items.filter((i) => i.type !== 'PART');
      const rateIds = [...new Set(workLines.map((l) => l.labourRateId).filter((v): v is string => Boolean(v)))];
      const knownRates = new Set(
        rateIds.length > 0
          ? (await tx.labourRate.findMany({ where: { id: { in: rateIds } }, select: { id: true } })).map((r) => r.id)
          : [],
      );
      if (workLines.length > 0) {
        await tx.jobLabour.createMany({
          data: workLines.map((line) => ({
            serviceOrderId: order.id,
            description: line.description,
            hours: line.quantity,
            rate: line.unitPrice,
            amount: line.amount,
            labourRateId: line.labourRateId && knownRates.has(line.labourRateId) ? line.labourRateId : null,
            mechanicId: order.mechanicId,
          })),
        });
      }
      const labour = await tx.jobLabour.aggregate({ where: { serviceOrderId: order.id }, _sum: { amount: true } });

      await changeOrderStatus(
        tx,
        order.id,
        order.status,
        'APPROVED',
        user,
        `Estimate ${estimate.estimateNumber} approved by ${dto.approvedByName} ${CHANNEL_LABELS[dto.channel] ?? ''}`.trim() +
          (dto.note ? ` — ${dto.note}` : ''),
        { estimatedCost: estimate.totalAmount, laborCost: labour._sum.amount ?? 0 },
      );
      await this.notifyCustomer(
        tx,
        order,
        'ESTIMATE_APPROVED',
        `Work approved: ${order.orderNumber}`,
        `Thank you ${order.vehicle.customer.name}. We have recorded your approval of estimate ${estimate.estimateNumber} ` +
          `(${formatMoney(toNum(estimate.totalAmount))}) and will begin work on your ${vehicleLabel(order.vehicle)}.`,
      );
      await this.activity.log(
        user,
        'approve',
        'Estimate',
        id,
        `Recorded approval of ${estimate.estimateNumber} (${order.orderNumber}) by ${dto.approvedByName}`,
        tx,
      );
    });
    await this.flush(existing.serviceOrderId);
    return this.get(user, id);
  }

  /** SENT → REJECTED; the job returns to inspection for a revised estimate (or cancellation). */
  async reject(user: AuthUser, id: string, dto: RejectEstimateDto) {
    const existing = await this.findOrThrow(id);
    await this.prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, existing.serviceOrderId);
      const estimate = await tx.estimate.findUniqueOrThrow({ where: { id } });
      this.assertAwaitingDecision(estimate.status, order);
      wf.assertTransition(order.status, 'INSPECTION');

      await tx.estimate.update({
        where: { id },
        data: {
          status: 'REJECTED',
          respondedAt: new Date(),
          approvalChannel: dto.channel ?? null,
          approvedByName: dto.approvedByName || null,
          responseNote: dto.note || null,
        },
      });
      await changeOrderStatus(
        tx,
        order.id,
        order.status,
        'INSPECTION',
        user,
        `Estimate ${estimate.estimateNumber} declined` + (dto.note ? `: ${dto.note}` : ''),
      );
      await this.activity.log(
        user,
        'reject',
        'Estimate',
        id,
        `Customer declined ${estimate.estimateNumber} (${order.orderNumber})` + (dto.note ? `: ${dto.note}` : ''),
        tx,
      );
    });
    return this.get(user, id);
  }

  // ─────────────────────────────────────────────── helpers

  private async findOrThrow(id: string) {
    const estimate = await this.prisma.estimate.findUnique({ where: { id }, select: { id: true, serviceOrderId: true } });
    if (!estimate) throw new NotFoundException('Estimate not found');
    return estimate;
  }

  private assertEstimateEditable(order: LockedOrder) {
    if (!wf.ESTIMATE_EDITABLE_STATUSES.includes(order.status)) {
      throw new BadRequestException(
        order.status === 'PENDING'
          ? 'Record the vehicle inspection before preparing an estimate'
          : `Estimates can only be prepared while the job is under inspection or awaiting approval (it is "${wf.statusLabel(order.status)}")`,
      );
    }
  }

  private assertAwaitingDecision(status: string, order: LockedOrder) {
    if (status !== 'SENT') {
      throw new BadRequestException(
        status === 'DRAFT'
          ? 'Send the estimate to the customer before recording their decision'
          : `This estimate is ${status.toLowerCase()} and can no longer be approved or declined`,
      );
    }
    if (order.status !== 'AWAITING_APPROVAL') {
      throw new BadRequestException(
        `The job is "${wf.statusLabel(order.status)}", not awaiting the customer's approval`,
      );
    }
  }

  /**
   * "Valid until 20 Dec" means through the end of that calendar day (server time
   * zone), so the estimate is stored as 23:59:59.999 of that day. A date-only
   * value is read as a local calendar date rather than UTC midnight, which would
   * otherwise expire the estimate early on its last valid day.
   */
  private validUntil(value: string | null | undefined): Date | null {
    if (!value) return null;
    const date = endOfDay(parseDateParam(value, 'validUntil'));
    if (date.getTime() < startOfDay(new Date()).getTime()) {
      throw new BadRequestException('The validity date cannot be in the past');
    }
    return date;
  }

  /** Resolves descriptions and unit prices from the catalogue; client prices override defaults. */
  private async priceLines(items: EstimateItemDto[]): Promise<PricedLine[]> {
    const ids = (key: 'partId' | 'labourRateId' | 'packageId', type: LineItemType) => [
      ...new Set(items.filter((i) => i.type === type && i[key]).map((i) => i[key] as string)),
    ];
    const [parts, rates, packages] = await Promise.all([
      this.prisma.part.findMany({ where: { id: { in: ids('partId', 'PART') } } }),
      this.prisma.labourRate.findMany({ where: { id: { in: ids('labourRateId', 'LABOUR') } } }),
      this.prisma.servicePackage.findMany({ where: { id: { in: ids('packageId', 'PACKAGE') } } }),
    ]);
    const partById = new Map(parts.map((p) => [p.id, p]));
    const rateById = new Map(rates.map((r) => [r.id, r]));
    const packageById = new Map(packages.map((p) => [p.id, p]));

    return items.map((item, index) => {
      const n = index + 1;
      let description = item.description;
      let unitPrice = item.unitPrice;
      let partId: string | null = null;
      let labourRateId: string | null = null;
      let packageId: string | null = null;

      if (item.type === 'PART') {
        if (!item.partId) throw new BadRequestException(`Line ${n}: choose the part to quote`);
        const part = partById.get(item.partId);
        if (!part) throw new NotFoundException(`Line ${n}: part not found`);
        if (!part.isAvailable) throw new BadRequestException(`Line ${n}: ${part.partName} is marked unavailable`);
        if (!Number.isInteger(item.quantity)) {
          throw new BadRequestException(`Line ${n}: part quantities must be whole numbers`);
        }
        partId = part.id;
        description ??= `${part.partName} (${part.partCode})`;
        unitPrice ??= toNum(part.partPrice);
      } else if (item.type === 'LABOUR' && item.labourRateId) {
        const rate = rateById.get(item.labourRateId);
        if (!rate) throw new NotFoundException(`Line ${n}: labour rate not found`);
        if (!rate.isActive) throw new BadRequestException(`Line ${n}: labour rate "${rate.name}" is inactive`);
        labourRateId = rate.id;
        description ??= rate.name;
        unitPrice ??= toNum(rate.amount);
      } else if (item.type === 'PACKAGE' && item.packageId) {
        const pkg = packageById.get(item.packageId);
        if (!pkg) throw new NotFoundException(`Line ${n}: service package not found`);
        if (!pkg.isActive) throw new BadRequestException(`Line ${n}: service package "${pkg.name}" is inactive`);
        packageId = pkg.id;
        description ??= pkg.name;
        unitPrice ??= toNum(pkg.labourCharge);
      }

      if (!description) throw new BadRequestException(`Line ${n}: enter a description`);
      if (unitPrice === undefined) throw new BadRequestException(`Line ${n}: enter a unit price`);
      return {
        type: item.type,
        description,
        quantity: item.quantity,
        unitPrice: round2(unitPrice),
        amount: round2(item.quantity * unitPrice),
        partId,
        labourRateId,
        packageId,
      };
    });
  }

  private notifyCustomer(
    tx: Prisma.TransactionClient,
    order: LockedOrder,
    type: 'ESTIMATE_READY' | 'ESTIMATE_APPROVED',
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
  private async flush(serviceOrderId: string) {
    try {
      await this.notifications.dispatchQueued({ serviceOrderId });
    } catch (e) {
      this.logger.warn(
        `Notification dispatch failed for job ${serviceOrderId}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}
