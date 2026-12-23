import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { CreateLabourRateDto, LabourRateQueryDto, UpdateLabourRateDto } from './DTO/catalog.dto.js';

const RATE_INCLUDE = { category: { select: { id: true, name: true } } } satisfies Prisma.LabourRateInclude;

@Injectable()
export class LabourRatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
  ) {}

  private async assertCategory(categoryId: string) {
    const category = await this.prisma.serviceCategory.findUnique({ where: { id: categoryId } });
    if (!category) throw new NotFoundException('Service category not found');
  }

  private async assertCodeFree(code: string, exceptId?: string) {
    const clash = await this.prisma.labourRate.findUnique({ where: { code } });
    if (clash && clash.id !== exceptId) throw new ConflictException('A labour rate with this code already exists');
  }

  async list(q: LabourRateQueryDto) {
    const where: Prisma.LabourRateWhereInput = {
      isActive: q.isActive,
      categoryId: q.categoryId,
      rateType: q.rateType,
      ...(q.search && {
        OR: [{ name: ilike(q.search) }, { code: ilike(q.search) }, { description: ilike(q.search) }],
      }),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.labourRate.findMany({
        where,
        include: RATE_INCLUDE,
        orderBy: { name: q.sortOrder ?? 'asc' },
        ...pageArgs(q),
      }),
      this.prisma.labourRate.count({ where }),
    ]);
    return paged(data, total, q);
  }

  async get(id: string) {
    const rate = await this.prisma.labourRate.findUnique({
      where: { id },
      include: { ...RATE_INCLUDE, _count: { select: { labourLines: true } } },
    });
    if (!rate) throw new NotFoundException('Labour rate not found');
    return rate;
  }

  async create(actor: AuthUser, dto: CreateLabourRateDto) {
    if (dto.categoryId) await this.assertCategory(dto.categoryId);
    await this.assertCodeFree(dto.code);
    const rate = await this.prisma.labourRate.create({ data: dto, include: RATE_INCLUDE });
    await this.activity.log(actor, 'create', 'LabourRate', rate.id, `Created labour rate ${rate.name} (${rate.code})`);
    return rate;
  }

  async update(actor: AuthUser, id: string, dto: UpdateLabourRateDto) {
    const existing = await this.prisma.labourRate.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Labour rate not found');
    if (dto.categoryId) await this.assertCategory(dto.categoryId);
    if (dto.code && dto.code !== existing.code) await this.assertCodeFree(dto.code, id);

    const rate = await this.prisma.labourRate.update({ where: { id }, data: dto, include: RATE_INCLUDE });
    await this.activity.log(actor, 'update', 'LabourRate', id, `Updated labour rate ${rate.name}`);
    return rate;
  }

  async remove(actor: AuthUser, id: string) {
    const rate = await this.prisma.labourRate.findUnique({
      where: { id },
      include: { _count: { select: { labourLines: true } } },
    });
    if (!rate) throw new NotFoundException('Labour rate not found');
    if (rate._count.labourLines > 0) {
      throw new ConflictException('This labour rate has been billed on job cards. Mark it inactive instead of deleting it.');
    }
    await this.prisma.labourRate.delete({ where: { id } });
    await this.activity.log(actor, 'delete', 'LabourRate', id, `Deleted labour rate ${rate.name}`);
    return { id };
  }
}
