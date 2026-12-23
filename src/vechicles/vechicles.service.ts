import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { ilike, likeLiteral, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import * as wf from '../service-orders/workflow.js';
import { CreateVehicleDto, UpdateVehicleDto, VehicleFieldsDto, VehicleQueryDto } from './DTO/vehicle.dto.js';
import { RegisterVehicleDto } from './DTO/register-vehicle.dto.js';

const date = (v?: string) => (v ? new Date(v) : undefined);
/** undefined → leave unchanged, null → clear, string → parsed date. */
const optionalDate = (v: string | null | undefined) => (v == null ? v : new Date(v));

export type VehicleFilters = Pick<VehicleQueryDto, 'type' | 'customerId' | 'fuelType' | 'search'>;

/** Filters for GET /vehicles (shared by the rows and the total). */
export function buildVehicleWhere(q: VehicleFilters): Prisma.VehicleWhereInput {
  return {
    type: q.type,
    customerId: q.customerId,
    ...(q.fuelType && { fuelType: { equals: likeLiteral(q.fuelType), mode: 'insensitive' as const } }),
    ...(q.search && {
      OR: [
        { registrationNumber: ilike(q.search.replace(/\s/g, '')) },
        { brand: ilike(q.search) },
        { model: ilike(q.search) },
        { vin: ilike(q.search) },
        { customer: { name: ilike(q.search) } },
        { customer: { phone: { contains: q.search } } },
      ],
    }),
  };
}

/**
 * PATCH data: only the fields that were sent. `null` clears an optional column
 * (the DTO rejects it for required ones); date strings are parsed.
 */
export function vehicleUpdateData(dto: UpdateVehicleDto): Prisma.VehicleUncheckedUpdateInput {
  const { registrationDate, insuranceExpiry, ...fields } = dto;
  const data: Prisma.VehicleUncheckedUpdateInput = {
    ...fields,
    registrationDate: optionalDate(registrationDate),
    insuranceExpiry: optionalDate(insuranceExpiry),
  };
  return Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined),
  ) as Prisma.VehicleUncheckedUpdateInput;
}

@Injectable()
export class VechiclesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
  ) {}

  toData(v: VehicleFieldsDto) {
    return {
      ...v,
      registrationDate: date(v.registrationDate),
      insuranceExpiry: date(v.insuranceExpiry),
    } as Omit<Prisma.VehicleUncheckedCreateInput, 'customerId'>;
  }

  async assertUniqueIdentifiers(registrationNumber?: string, vin?: string | null, exceptId?: string) {
    if (registrationNumber) {
      const reg = await this.prisma.vehicle.findUnique({ where: { registrationNumber } });
      if (reg && reg.id !== exceptId) {
        throw new ConflictException('A vehicle with this registration number already exists');
      }
    }
    if (vin) {
      const byVin = await this.prisma.vehicle.findUnique({ where: { vin } });
      if (byVin && byVin.id !== exceptId) throw new ConflictException('A vehicle with this VIN already exists');
    }
  }

  private async assertCustomer(customerId: string) {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw new NotFoundException('Customer not found');
    return customer;
  }

  async createVechile(actor: AuthUser, dto: CreateVehicleDto) {
    await this.assertCustomer(dto.customerId);
    await this.assertUniqueIdentifiers(dto.registrationNumber, dto.vin);
    const { customerId, ...fields } = dto;
    const vehicle = await this.prisma.vehicle.create({
      data: { ...this.toData(fields), customerId },
      include: { customer: true },
    });
    await this.activity.log(actor, 'create', 'Vehicle', vehicle.id, `Added vehicle ${vehicle.registrationNumber}`);
    return vehicle;
  }

  /** Vehicle Registration: new or existing owner plus vehicle, atomically. */
  async register(actor: AuthUser, dto: RegisterVehicleDto) {
    if (!dto.customerId && !dto.customer) {
      throw new BadRequestException('Provide an existing customerId or new customer details');
    }
    if (dto.customerId) await this.assertCustomer(dto.customerId);
    if (dto.customer) {
      const clash = await this.prisma.customer.findFirst({
        where: { OR: [{ phone: dto.customer.phone }, { email: dto.customer.email }] },
      });
      if (clash) {
        throw new ConflictException(
          `A customer with this ${clash.phone === dto.customer.phone ? 'phone number' : 'email'} already exists. Select the existing customer instead.`,
        );
      }
    }
    await this.assertUniqueIdentifiers(dto.vehicle.registrationNumber, dto.vehicle.vin);

    const vehicle = await this.prisma.$transaction(async (tx) => {
      const customerId = dto.customerId ?? (await tx.customer.create({ data: dto.customer! })).id;
      return tx.vehicle.create({
        data: { ...this.toData(dto.vehicle), customerId },
        include: { customer: true },
      });
    });
    await this.activity.log(
      actor,
      'register',
      'Vehicle',
      vehicle.id,
      `Registered ${vehicle.registrationNumber} for ${vehicle.customer.name}`,
    );
    return vehicle;
  }

  async getAllVechile(q: VehicleQueryDto) {
    const where = buildVehicleWhere(q);
    const [data, total] = await this.prisma.$transaction([
      this.prisma.vehicle.findMany({
        where,
        include: {
          customer: { select: { id: true, name: true, phone: true } },
          _count: { select: { serviceOrders: true } },
        },
        orderBy: { createdAt: q.sortOrder ?? 'desc' },
        ...pageArgs(q),
      }),
      this.prisma.vehicle.count({ where }),
    ]);
    return paged(data, total, q);
  }

  async getOneVechile(id: string) {
    const vehicle = await this.prisma.vehicle.findUnique({
      where: { id },
      include: {
        customer: true,
        reminders: { orderBy: { createdAt: 'desc' }, take: 5 },
        bookings: { orderBy: { scheduledAt: 'desc' }, take: 5 },
        _count: { select: { serviceOrders: true } },
      },
    });
    if (!vehicle) throw new NotFoundException('Vehicle not found');
    return vehicle;
  }

  /**
   * Vehicle Service History: every job card with its work, parts, bill and rating.
   * Technicians only see the job cards assigned to them, as everywhere else.
   */
  async history(id: string, user: AuthUser) {
    const vehicle = await this.prisma.vehicle.findUnique({
      where: { id },
      include: { customer: { select: { id: true, name: true, phone: true } } },
    });
    if (!vehicle) throw new NotFoundException('Vehicle not found');

    const orders = await this.prisma.serviceOrder.findMany({
      where: { vehicleId: id, ...wf.jobScopeFor(user) },
      orderBy: { createdAt: 'desc' },
      include: {
        mechanic: { select: { id: true, name: true } },
        labourLines: true,
        partUsages: { include: { part: { select: { partName: true, partCode: true } } } },
        invoice: { select: { id: true, invoiceNumber: true, status: true, totalAmount: true, amountPaid: true } },
        feedback: { select: { rating: true, comment: true } },
        inspection: { select: { overallCondition: true, recommendations: true } },
      },
    });
    const totalSpent = orders.reduce((s, o) => s + Number(o.invoice?.amountPaid ?? 0), 0);
    return {
      vehicle,
      orders,
      summary: {
        visits: orders.length,
        completed: orders.filter((o) => o.status === 'DELIVERED').length,
        totalSpent,
        lastVisit: orders[0]?.createdAt ?? null,
      },
    };
  }

  async updateVechilesData(actor: AuthUser, id: string, dto: UpdateVehicleDto) {
    const existing = await this.prisma.vehicle.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Vehicle not found');
    if (dto.customerId) await this.assertCustomer(dto.customerId);
    await this.assertUniqueIdentifiers(dto.registrationNumber, dto.vin, id);
    // The odometer never goes backwards, so a recorded reading cannot be cleared either.
    if (dto.currentMileage === null && existing.currentMileage) {
      throw new BadRequestException('The recorded mileage cannot be cleared');
    }
    if (dto.currentMileage != null && existing.currentMileage && dto.currentMileage < existing.currentMileage) {
      throw new BadRequestException('Mileage cannot be lower than the recorded mileage');
    }

    const vehicle = await this.prisma.vehicle.update({
      where: { id },
      data: vehicleUpdateData(dto),
      include: { customer: true },
    });
    await this.activity.log(actor, 'update', 'Vehicle', id, `Updated vehicle ${vehicle.registrationNumber}`);
    return vehicle;
  }

  async deleteVechile(actor: AuthUser, id: string) {
    const existing = await this.prisma.vehicle.findUnique({
      where: { id },
      include: { _count: { select: { serviceOrders: true, bookings: true } } },
    });
    if (!existing) throw new NotFoundException('Vehicle not found');
    if (existing._count.serviceOrders > 0 || existing._count.bookings > 0) {
      throw new ConflictException(
        'This vehicle has bookings or service history and cannot be deleted. Service records must be retained.',
      );
    }
    // Reminders and notifications belong to the vehicle and go with it.
    await this.prisma.$transaction([
      this.prisma.serviceReminder.deleteMany({ where: { vehicleId: id } }),
      this.prisma.notification.updateMany({ where: { vehicleId: id }, data: { vehicleId: null } }),
      this.prisma.vehicle.delete({ where: { id } }),
    ]);
    await this.activity.log(actor, 'delete', 'Vehicle', id, `Deleted vehicle ${existing.registrationNumber}`);
    return { id };
  }
}
