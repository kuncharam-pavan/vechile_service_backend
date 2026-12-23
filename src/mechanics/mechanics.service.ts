import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, ServiceStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import { hasPermission, type AuthUser } from '../common/permissions.js';
import * as wf from '../service-orders/workflow.js';
import { createMechDto, MechanicQueryDto, updateMechDto } from './DTO/mechanic.dto.js';

export const ACTIVE_JOB_STATUSES: ServiceStatus[] = ['APPROVED', 'IN_PROGRESS', 'ON_HOLD', 'QUALITY_CHECK'];

@Injectable()
export class MechanicsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
  ) {}

  private async validateLinks(dto: updateMechDto, id?: string) {
    if (dto.phone) {
      const byPhone = await this.prisma.mechanic.findUnique({ where: { phone: dto.phone } });
      if (byPhone && byPhone.id !== id) throw new ConflictException('Phone number already exists');
    }
    if (dto.userId) {
      const user = await this.prisma.user.findUnique({ where: { id: dto.userId } });
      if (!user) throw new NotFoundException('Linked user not found');
      if (user.role !== 'MECHANIC') throw new BadRequestException('Only MECHANIC accounts can be linked');
      const linked = await this.prisma.mechanic.findUnique({ where: { userId: dto.userId } });
      if (linked && linked.id !== id) throw new ConflictException('User is already linked to another mechanic');
    }
  }

  async createMech(actor: AuthUser, dto: createMechDto) {
    await this.validateLinks(dto);
    const mechanic = await this.prisma.mechanic.create({
      data: { ...dto, joinedAt: dto.joinedAt ? new Date(dto.joinedAt) : undefined },
    });
    await this.activity.log(actor, 'create', 'Mechanic', mechanic.id, `Added technician ${mechanic.name}`);
    return mechanic;
  }

  async updateMech(actor: AuthUser, id: string, dto: updateMechDto) {
    await this.getOneMechRaw(id);
    await this.validateLinks(dto, id);
    const mechanic = await this.prisma.mechanic.update({
      where: { id },
      data: {
        ...dto,
        joinedAt: dto.joinedAt ? new Date(dto.joinedAt) : undefined,
        // An inactive technician can never be available for assignment.
        ...(dto.isActive === false && { isAvailable: false }),
      },
    });
    await this.activity.log(actor, 'update', 'Mechanic', id, `Updated technician ${mechanic.name}`);
    return mechanic;
  }

  async getAllMech(q: MechanicQueryDto) {
    const where: Prisma.MechanicWhereInput = {
      isAvailable: q.isAvailable,
      isActive: q.isActive,
      ...(q.search && { OR: [{ name: ilike(q.search) }, { specialization: ilike(q.search) }, { phone: { contains: q.search } }] }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.mechanic.findMany({
        where,
        include: {
          user: { select: { id: true, email: true } },
          _count: { select: { serviceOrders: { where: { status: { in: ACTIVE_JOB_STATUSES } } } } },
        },
        orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
        ...pageArgs(q),
      }),
      this.prisma.mechanic.count({ where }),
    ]);
    const data = rows.map(({ _count, ...m }) => ({ ...m, activeJobs: _count.serviceOrders }));
    return paged(data, total, q);
  }

  private async getOneMechRaw(id: string) {
    const mechanic = await this.prisma.mechanic.findUnique({ where: { id } });
    if (!mechanic) throw new NotFoundException('Mechanic not found');
    return mechanic;
  }

  /**
   * Technician profile. Another technician viewing it sees no job cards (they only
   * see their own) and labour billed is 0 without billing.read, except on one's own profile.
   */
  async getOneMech(id: string, user: AuthUser) {
    const mechanic = await this.prisma.mechanic.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, email: true, name: true } },
        serviceOrders: {
          where: { status: { in: ACTIVE_JOB_STATUSES }, ...wf.jobScopeFor(user) },
          include: { vehicle: { select: { registrationNumber: true, brand: true, model: true } } },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!mechanic) throw new NotFoundException('Mechanic not found');
    const [completed, labour] = await Promise.all([
      this.prisma.serviceOrder.count({ where: { mechanicId: id, status: { in: ['COMPLETED', 'READY_FOR_DELIVERY', 'DELIVERED'] } } }),
      // Lines without a technician (copied from an estimate approved before anyone was
      // assigned) count for the job's technician.
      this.prisma.jobLabour.aggregate({
        where: { OR: [{ mechanicId: id }, { mechanicId: null, serviceOrder: { mechanicId: id } }] },
        _sum: { amount: true, hours: true },
      }),
    ]);
    const seesBilling = hasPermission(user.role, 'billing.read') || user.mechanicId === id;
    return {
      ...mechanic,
      stats: {
        completedJobs: completed,
        labourBilled: seesBilling ? (labour._sum.amount ?? 0) : 0,
        hoursLogged: labour._sum.hours ?? 0,
      },
    };
  }

  async deleteMech(actor: AuthUser, id: string) {
    const mechanic = await this.prisma.mechanic.findUnique({
      where: { id },
      include: { _count: { select: { serviceOrders: true, labourLines: true } } },
    });
    if (!mechanic) throw new NotFoundException('Mechanic not found');
    if (mechanic._count.serviceOrders + mechanic._count.labourLines > 0) {
      throw new ConflictException('This technician has job history. Mark them inactive instead of deleting.');
    }
    await this.prisma.mechanic.delete({ where: { id } });
    await this.activity.log(actor, 'delete', 'Mechanic', id, `Removed technician ${mechanic.name}`);
    return { id };
  }
}
