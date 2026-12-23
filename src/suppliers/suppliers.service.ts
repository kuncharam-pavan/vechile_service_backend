import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { CreateSupplierDto, SupplierQueryDto, UpdateSupplierDto } from './DTO/supplier.dto.js';

const COUNTS = { _count: { select: { parts: true, purchases: true } } } satisfies Prisma.SupplierInclude;

@Injectable()
export class SuppliersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
  ) {}

  private async assertNameFree(name: string, exceptId?: string) {
    const clash = await this.prisma.supplier.findFirst({
      where: { name: { equals: name, mode: 'insensitive' }, ...(exceptId && { id: { not: exceptId } }) },
    });
    if (clash) throw new ConflictException('A supplier with this name already exists');
  }

  async list(q: SupplierQueryDto) {
    const where: Prisma.SupplierWhereInput = {
      isActive: q.isActive,
      ...(q.search && {
        OR: [
          { name: ilike(q.search) },
          { contactPerson: ilike(q.search) },
          { email: ilike(q.search) },
          { phone: { contains: q.search } },
          { gstNumber: ilike(q.search) },
        ],
      }),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.supplier.findMany({
        where,
        include: COUNTS,
        orderBy: [{ isActive: 'desc' }, { name: q.sortOrder ?? 'asc' }],
        ...pageArgs(q),
      }),
      this.prisma.supplier.count({ where }),
    ]);
    return paged(data, total, q);
  }

  async get(id: string) {
    const supplier = await this.prisma.supplier.findUnique({
      where: { id },
      include: {
        ...COUNTS,
        parts: {
          select: { id: true, partName: true, partCode: true, availableStock: true, minimumStock: true, costPrice: true },
          orderBy: { partName: 'asc' },
        },
        purchases: {
          select: { id: true, poNumber: true, status: true, orderDate: true, receivedAt: true, totalAmount: true },
          orderBy: { createdAt: 'desc' },
          take: 10,
        },
      },
    });
    if (!supplier) throw new NotFoundException('Supplier not found');
    return supplier;
  }

  async create(actor: AuthUser, dto: CreateSupplierDto) {
    await this.assertNameFree(dto.name);
    const supplier = await this.prisma.supplier.create({ data: dto, include: COUNTS });
    await this.activity.log(actor, 'create', 'Supplier', supplier.id, `Added supplier ${supplier.name}`);
    return supplier;
  }

  async update(actor: AuthUser, id: string, dto: UpdateSupplierDto) {
    const existing = await this.prisma.supplier.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Supplier not found');
    if (dto.name) await this.assertNameFree(dto.name, id);
    const supplier = await this.prisma.supplier.update({ where: { id }, data: dto, include: COUNTS });
    await this.activity.log(actor, 'update', 'Supplier', id, `Updated supplier ${supplier.name}`);
    return supplier;
  }

  async remove(actor: AuthUser, id: string) {
    const supplier = await this.prisma.supplier.findUnique({ where: { id }, include: COUNTS });
    if (!supplier) throw new NotFoundException('Supplier not found');
    if (supplier._count.purchases > 0) {
      throw new ConflictException('This supplier has purchase orders on record. Mark it inactive instead of deleting it.');
    }
    // Parts that list this supplier are detached automatically (onDelete: SetNull).
    await this.prisma.supplier.delete({ where: { id } });
    await this.activity.log(actor, 'delete', 'Supplier', id, `Deleted supplier ${supplier.name}`);
    return { id };
  }
}
