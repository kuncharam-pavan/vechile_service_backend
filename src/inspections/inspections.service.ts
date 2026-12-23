import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { changeOrderStatus } from '../common/order-status.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { lockOrder } from '../service-orders/order-lock.js';
import * as wf from '../service-orders/workflow.js';
import { InspectionQueryDto, UpsertInspectionDto } from './DTO/inspection.dto.js';

const INSPECTION_INCLUDE = {
  serviceOrder: {
    select: {
      id: true,
      orderNumber: true,
      status: true,
      mechanicId: true,
      vehicle: { select: { registrationNumber: true, brand: true, model: true } },
    },
  },
  inspectedBy: { select: { id: true, name: true } },
} satisfies Prisma.VehicleInspectionInclude;

/** The default multi-point checklist offered when a new inspection is started. */
export const CHECKLIST_TEMPLATE: ReadonlyArray<{ item: string; area: string }> = [
  { area: 'Exterior', item: 'Body panels & paint' },
  { area: 'Exterior', item: 'Windshield & glass' },
  { area: 'Exterior', item: 'Wipers & washer jets' },
  { area: 'Exterior', item: 'Headlamps & indicators' },
  { area: 'Exterior', item: 'Tail & brake lamps' },
  { area: 'Tyres & wheels', item: 'Tyre tread depth' },
  { area: 'Tyres & wheels', item: 'Tyre pressure' },
  { area: 'Tyres & wheels', item: 'Spare wheel & jack' },
  { area: 'Engine bay', item: 'Engine oil level' },
  { area: 'Engine bay', item: 'Coolant level' },
  { area: 'Engine bay', item: 'Brake fluid' },
  { area: 'Engine bay', item: 'Battery & terminals' },
  { area: 'Engine bay', item: 'Drive belts' },
  { area: 'Engine bay', item: 'Air filter' },
  { area: 'Engine bay', item: 'Hoses & visible leaks' },
  { area: 'Underbody', item: 'Brake pads & discs' },
  { area: 'Underbody', item: 'Suspension & shock absorbers' },
  { area: 'Underbody', item: 'Steering linkage' },
  { area: 'Underbody', item: 'Exhaust system' },
  { area: 'Interior', item: 'Dashboard warning lights' },
  { area: 'Interior', item: 'Air conditioning' },
  { area: 'Interior', item: 'Horn' },
  { area: 'Interior', item: 'Seat belts' },
  { area: 'Road test', item: 'Clutch & gear shift' },
  { area: 'Road test', item: 'Braking performance' },
  { area: 'Road test', item: 'Noise & vibration' },
];

@Injectable()
export class InspectionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
  ) {}

  checklistTemplate() {
    return CHECKLIST_TEMPLATE;
  }

  async list(user: AuthUser, q: InspectionQueryDto) {
    const search = q.search;
    const where: Prisma.VehicleInspectionWhereInput = {
      overallCondition: q.condition,
      AND: [
        { serviceOrder: wf.jobScopeFor(user) },
        search
          ? {
              OR: [
                { serviceOrder: { orderNumber: ilike(search) } },
                { serviceOrder: { vehicle: { registrationNumber: ilike(search.replace(/\s/g, '')) } } },
                { serviceOrder: { vehicle: { customer: { name: ilike(search) } } } },
                { recommendations: ilike(search) },
                { inspectedBy: { name: ilike(search) } },
              ],
            }
          : {},
      ],
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.vehicleInspection.findMany({
        where,
        include: INSPECTION_INCLUDE,
        orderBy: { updatedAt: q.sortOrder ?? 'desc' },
        ...pageArgs(q),
      }),
      this.prisma.vehicleInspection.count({ where }),
    ]);
    return paged(data, total, q);
  }

  async getForOrder(user: AuthUser, orderId: string) {
    const order = await this.prisma.serviceOrder.findUnique({
      where: { id: orderId },
      select: { id: true, mechanicId: true },
    });
    if (!order) throw new NotFoundException('Service order not found');
    wf.assertCanActOn(order, user);
    const inspection = await this.prisma.vehicleInspection.findUnique({
      where: { serviceOrderId: orderId },
      include: INSPECTION_INCLUDE,
    });
    if (!inspection) throw new NotFoundException('No inspection has been recorded for this job yet');
    return inspection;
  }

  /** Records (or re-records) the inspection sheet; a checked-in job moves to INSPECTION. */
  async upsert(user: AuthUser, orderId: string, dto: UpsertInspectionDto) {
    await this.prisma.$transaction(async (tx) => {
      const order = await lockOrder(tx, orderId);
      wf.assertCanActOn(order, user);
      if (!wf.INSPECTION_EDITABLE_STATUSES.includes(order.status)) {
        throw new BadRequestException(
          `The inspection can only be recorded before the customer approves the work (the job is "${wf.statusLabel(order.status)}")`,
        );
      }
      const current = order.vehicle.currentMileage;
      if (dto.odometerReading !== undefined && current !== null && dto.odometerReading < current) {
        throw new BadRequestException(
          `Odometer reading (${dto.odometerReading} km) cannot be lower than the vehicle's recorded mileage (${current} km)`,
        );
      }

      const data = {
        checklist: dto.checklist.map((c) => ({
          item: c.item,
          area: c.area,
          condition: c.condition,
          ...(c.notes ? { notes: c.notes } : {}),
        })) as Prisma.InputJsonValue,
        odometerReading: dto.odometerReading ?? null,
        fuelLevel: dto.fuelLevel || null,
        exteriorNotes: dto.exteriorNotes || null,
        interiorNotes: dto.interiorNotes || null,
        recommendations: dto.recommendations || null,
        overallCondition: dto.overallCondition,
        inspectedById: user.userId,
      };
      const existing = await tx.vehicleInspection.findUnique({ where: { serviceOrderId: orderId }, select: { id: true } });
      await tx.vehicleInspection.upsert({
        where: { serviceOrderId: orderId },
        create: { serviceOrderId: orderId, ...data },
        update: data,
      });
      if (order.status === 'PENDING') {
        await changeOrderStatus(tx, orderId, 'PENDING', 'INSPECTION', user, 'Inspection recorded');
      }
      const flagged = dto.checklist.filter((c) => c.condition === 'ATTENTION' || c.condition === 'CRITICAL').length;
      await this.activity.log(
        user,
        existing ? 'update' : 'create',
        'VehicleInspection',
        orderId,
        `${existing ? 'Updated' : 'Recorded'} inspection for ${order.orderNumber} (${order.vehicle.registrationNumber})` +
          (flagged > 0 ? ` — ${flagged} item(s) need attention` : ''),
        tx,
      );
    });
    return this.getForOrder(user, orderId);
  }
}
