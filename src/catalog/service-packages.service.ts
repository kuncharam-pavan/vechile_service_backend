import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { CreateServicePackageDto, ServicePackageQueryDto, UpdateServicePackageDto } from './DTO/catalog.dto.js';

const PACKAGE_INCLUDE = { category: { select: { id: true, name: true } } } satisfies Prisma.ServicePackageInclude;

@Injectable()
export class ServicePackagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
  ) {}

  private async assertCategory(categoryId: string) {
    const category = await this.prisma.serviceCategory.findUnique({ where: { id: categoryId } });
    if (!category) throw new NotFoundException('Service category not found');
  }

  private async assertCodeFree(code: string, exceptId?: string) {
    const clash = await this.prisma.servicePackage.findUnique({ where: { code } });
    if (clash && clash.id !== exceptId) throw new ConflictException('A service package with this code already exists');
  }

  async list(q: ServicePackageQueryDto) {
    const where: Prisma.ServicePackageWhereInput = {
      isActive: q.isActive,
      categoryId: q.categoryId,
      ...(q.search && {
        OR: [{ name: ilike(q.search) }, { code: ilike(q.search) }, { description: ilike(q.search) }],
      }),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.servicePackage.findMany({
        where,
        include: PACKAGE_INCLUDE,
        orderBy: { name: q.sortOrder ?? 'asc' },
        ...pageArgs(q),
      }),
      this.prisma.servicePackage.count({ where }),
    ]);
    return paged(data, total, q);
  }

  async get(id: string) {
    const pkg = await this.prisma.servicePackage.findUnique({
      where: { id },
      include: { ...PACKAGE_INCLUDE, _count: { select: { bookings: true } } },
    });
    if (!pkg) throw new NotFoundException('Service package not found');
    return pkg;
  }

  async create(actor: AuthUser, dto: CreateServicePackageDto) {
    await this.assertCategory(dto.categoryId);
    await this.assertCodeFree(dto.code);
    const pkg = await this.prisma.servicePackage.create({ data: dto, include: PACKAGE_INCLUDE });
    await this.activity.log(actor, 'create', 'ServicePackage', pkg.id, `Created service package ${pkg.name} (${pkg.code})`);
    return pkg;
  }

  async update(actor: AuthUser, id: string, dto: UpdateServicePackageDto) {
    const existing = await this.prisma.servicePackage.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Service package not found');
    if (dto.categoryId) await this.assertCategory(dto.categoryId);
    if (dto.code && dto.code !== existing.code) await this.assertCodeFree(dto.code, id);

    const pkg = await this.prisma.servicePackage.update({ where: { id }, data: dto, include: PACKAGE_INCLUDE });
    await this.activity.log(actor, 'update', 'ServicePackage', id, `Updated service package ${pkg.name}`);
    return pkg;
  }

  async remove(actor: AuthUser, id: string) {
    const pkg = await this.prisma.servicePackage.findUnique({
      where: { id },
      include: { _count: { select: { bookings: true } } },
    });
    if (!pkg) throw new NotFoundException('Service package not found');
    if (pkg._count.bookings > 0) {
      throw new ConflictException('This package is referenced by bookings. Mark it inactive instead of deleting it.');
    }
    await this.prisma.servicePackage.delete({ where: { id } });
    await this.activity.log(actor, 'delete', 'ServicePackage', id, `Deleted service package ${pkg.name}`);
    return { id };
  }
}
