import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import { hasPermission, type AuthUser, type Permission } from '../common/permissions.js';
import * as wf from '../service-orders/workflow.js';
import { VechiclesService } from '../vechicles/vechicles.service.js';
import { createDto, CustomerQueryDto, updateDto } from './DTO/customer.dto.js';

@Injectable()
export class CustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
    private readonly vehicles: VechiclesService,
  ) {}

  private async assertUnique(email: string | undefined, phone: string | undefined, exceptId?: string) {
    if (email) {
      const byEmail = await this.prisma.customer.findFirst({
        where: { email, ...(exceptId && { id: { not: exceptId } }) },
      });
      if (byEmail) throw new ConflictException('A customer with this email already exists');
    }
    if (phone) {
      const byPhone = await this.prisma.customer.findUnique({ where: { phone } });
      if (byPhone && byPhone.id !== exceptId) {
        throw new ConflictException('A customer with this phone number already exists');
      }
    }
  }

  async createCustomer(actor: AuthUser, dto: createDto) {
    await this.assertUnique(dto.email, dto.phone);
    if (dto.vehicle) await this.vehicles.assertUniqueIdentifiers(dto.vehicle.registrationNumber, dto.vehicle.vin);

    const { vehicle, ...fields } = dto;
    const customer = await this.prisma.customer.create({
      data: {
        ...fields,
        ...(vehicle && { vehicles: { create: this.vehicles.toData(vehicle) } }),
      },
      include: { vehicles: true },
    });
    await this.activity.log(actor, 'create', 'Customer', customer.id, `Registered customer ${customer.name}`);
    return customer;
  }

  async getAllCustomer(q: CustomerQueryDto) {
    const where: Prisma.CustomerWhereInput = {
      ...(q.city && { city: ilike(q.city) }),
      ...(q.search && {
        OR: [
          { name: ilike(q.search) },
          { email: ilike(q.search) },
          { phone: { contains: q.search } },
          { vehicles: { some: { registrationNumber: ilike(q.search.replace(/\s/g, '')) } } },
        ],
      }),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.customer.findMany({
        where,
        include: {
          vehicles: { select: { id: true, registrationNumber: true, brand: true, model: true } },
          _count: { select: { vehicles: true, bookings: true } },
        },
        orderBy: { createdAt: q.sortOrder ?? 'desc' },
        ...pageArgs(q),
      }),
      this.prisma.customer.count({ where }),
    ]);
    return paged(data, total, q);
  }

  /**
   * Customer profile. What each role sees follows its permissions: technicians only
   * get their own job cards, and spend totals, bookings and feedback need the
   * matching read permission (totals are 0 and the lists empty otherwise).
   */
  async getOneCustomer(id: string, user: AuthUser) {
    const can = (p: Permission) => hasPermission(user.role, p);
    const customer = await this.prisma.customer.findUnique({
      where: { id },
      include: {
        vehicles: { orderBy: { createdAt: 'desc' } },
        bookings: { orderBy: { scheduledAt: 'desc' }, take: 10, include: { vehicle: true } },
        feedback: { orderBy: { createdAt: 'desc' }, take: 5 },
        _count: { select: { vehicles: true, bookings: true, notifications: true } },
      },
    });
    if (!customer) throw new NotFoundException('Customer not found');

    const [orders, spend] = await Promise.all([
      this.prisma.serviceOrder.findMany({
        where: { vehicle: { customerId: id }, ...wf.jobScopeFor(user) },
        orderBy: { createdAt: 'desc' },
        take: 10,
        include: { vehicle: { select: { registrationNumber: true, brand: true, model: true } }, invoice: true },
      }),
      can('billing.read')
        ? this.prisma.invoice.aggregate({
            where: { serviceOrder: { vehicle: { customerId: id } }, status: { not: 'CANCELLED' } },
            _sum: { totalAmount: true, amountPaid: true },
          })
        : null,
    ]);
    return {
      ...customer,
      bookings: can('bookings.read') ? customer.bookings : [],
      feedback: can('feedback.read') ? customer.feedback : [],
      recentOrders: orders,
      totals: {
        invoiced: spend?._sum.totalAmount ?? 0,
        paid: spend?._sum.amountPaid ?? 0,
      },
    };
  }

  async updateCustomer(actor: AuthUser, id: string, dto: updateDto) {
    const existing = await this.prisma.customer.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Customer not found');
    await this.assertUnique(dto.email, dto.phone, id);

    const customer = await this.prisma.customer.update({ where: { id }, data: dto, include: { vehicles: true } });
    await this.activity.log(actor, 'update', 'Customer', id, `Updated customer ${customer.name}`);
    return customer;
  }

  async deleteCustomer(actor: AuthUser, id: string) {
    const existing = await this.prisma.customer.findUnique({
      where: { id },
      include: { _count: { select: { vehicles: true, bookings: true, feedback: true, notifications: true } } },
    });
    if (!existing) throw new NotFoundException('Customer not found');
    const c = existing._count;
    if (c.vehicles + c.bookings + c.feedback > 0) {
      throw new ConflictException(
        'This customer has vehicles, bookings or feedback on record. Remove those first to keep service history intact.',
      );
    }
    await this.prisma.$transaction([
      this.prisma.notification.deleteMany({ where: { customerId: id } }),
      this.prisma.customer.delete({ where: { id } }),
    ]);
    await this.activity.log(actor, 'delete', 'Customer', id, `Deleted customer ${existing.name}`);
    return { id };
  }
}
