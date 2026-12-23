import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { CatalogQueryDto, CreateServiceCategoryDto, UpdateServiceCategoryDto } from './DTO/catalog.dto.js';

@Injectable()
export class ServiceCategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
  ) {}

  private async getOrThrow(id: string) {
    const category = await this.prisma.serviceCategory.findUnique({ where: { id } });
    if (!category) throw new NotFoundException('Service category not found');
    return category;
  }

  private async assertNameFree(name: string, exceptId?: string) {
    const clash = await this.prisma.serviceCategory.findFirst({
      where: { name: { equals: name, mode: 'insensitive' }, ...(exceptId && { id: { not: exceptId } }) },
    });
    if (clash) throw new ConflictException('A service category with this name already exists');
  }

  async list(q: CatalogQueryDto) {
    const where: Prisma.ServiceCategoryWhereInput = {
      isActive: q.isActive,
      ...(q.search && { OR: [{ name: ilike(q.search) }, { description: ilike(q.search) }] }),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.serviceCategory.findMany({
        where,
        include: { _count: { select: { packages: true } } },
        orderBy: { name: q.sortOrder ?? 'asc' },
        ...pageArgs(q),
      }),
      this.prisma.serviceCategory.count({ where }),
    ]);
    return paged(data, total, q);
  }

  async get(id: string) {
    const category = await this.prisma.serviceCategory.findUnique({
      where: { id },
      include: {
        packages: {
          select: { id: true, code: true, name: true, labourCharge: true, estimatedMinutes: true, isActive: true },
          orderBy: { name: 'asc' },
        },
        labourRates: {
          select: { id: true, code: true, name: true, rateType: true, amount: true, isActive: true },
          orderBy: { name: 'asc' },
        },
        _count: { select: { packages: true, labourRates: true } },
      },
    });
    if (!category) throw new NotFoundException('Service category not found');
    return category;
  }

  async create(actor: AuthUser, dto: CreateServiceCategoryDto) {
    await this.assertNameFree(dto.name);
    const category = await this.prisma.serviceCategory.create({
      data: dto,
      include: { _count: { select: { packages: true } } },
    });
    await this.activity.log(actor, 'create', 'ServiceCategory', category.id, `Created service category ${category.name}`);
    return category;
  }

  async update(actor: AuthUser, id: string, dto: UpdateServiceCategoryDto) {
    await this.getOrThrow(id);
    if (dto.name) await this.assertNameFree(dto.name, id);
    const category = await this.prisma.serviceCategory.update({
      where: { id },
      data: dto,
      include: { _count: { select: { packages: true } } },
    });
    await this.activity.log(actor, 'update', 'ServiceCategory', id, `Updated service category ${category.name}`);
    return category;
  }

  async remove(actor: AuthUser, id: string) {
    const category = await this.prisma.serviceCategory.findUnique({
      where: { id },
      include: { _count: { select: { packages: true } } },
    });
    if (!category) throw new NotFoundException('Service category not found');
    if (category._count.packages > 0) {
      throw new ConflictException(
        'This category still has service packages. Move or delete them first, or mark the category inactive.',
      );
    }
    // Labour rates linked to the category are detached automatically (onDelete: SetNull).
    await this.prisma.serviceCategory.delete({ where: { id } });
    await this.activity.log(actor, 'delete', 'ServiceCategory', id, `Deleted service category ${category.name}`);
    return { id };
  }
}
