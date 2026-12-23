import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { toNum } from '../common/money.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { CreateTaxRateDto, TaxRateQueryDto, UpdateTaxRateDto } from './DTO/tax-rate.dto.js';

type Db = PrismaService | Prisma.TransactionClient;

@Injectable()
export class TaxRatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
  ) {}

  async list(q: TaxRateQueryDto) {
    const where: Prisma.TaxRateWhereInput = {
      isActive: q.isActive,
      ...(q.search && { name: ilike(q.search) }),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.taxRate.findMany({
        where,
        orderBy: [{ isDefault: 'desc' }, { isActive: 'desc' }, { rate: 'asc' }],
        ...pageArgs(q),
      }),
      this.prisma.taxRate.count({ where }),
    ]);
    return paged(data, total, q);
  }

  private async assertNameFree(name: string, exceptId?: string) {
    const clash = await this.prisma.taxRate.findFirst({
      where: { name: { equals: name, mode: 'insensitive' }, ...(exceptId && { id: { not: exceptId } }) },
    });
    if (clash) throw new ConflictException('A tax rate with this name already exists');
  }

  async create(actor: AuthUser, dto: CreateTaxRateDto) {
    if (dto.isDefault && dto.isActive === false) {
      throw new BadRequestException('The default tax rate must be active');
    }
    await this.assertNameFree(dto.name);

    // Only one default: clear the old one in the same transaction.
    const taxRate = await this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) await tx.taxRate.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
      return tx.taxRate.create({ data: dto });
    });
    await this.activity.log(actor, 'create', 'TaxRate', taxRate.id, `Added tax rate ${taxRate.name} (${dto.rate}%)`);
    return taxRate;
  }

  async update(actor: AuthUser, id: string, dto: UpdateTaxRateDto) {
    const existing = await this.prisma.taxRate.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Tax rate not found');
    if (dto.name) await this.assertNameFree(dto.name, id);

    const active = dto.isActive ?? existing.isActive;
    if (dto.isDefault === true && !active) throw new BadRequestException('The default tax rate must be active');
    // Deactivating the current default also removes its default flag.
    const data: Prisma.TaxRateUpdateInput = { ...dto, ...(!active && { isDefault: false }) };

    const taxRate = await this.prisma.$transaction(async (tx) => {
      if (dto.isDefault === true && !existing.isDefault) {
        await tx.taxRate.updateMany({ where: { isDefault: true, id: { not: id } }, data: { isDefault: false } });
      }
      return tx.taxRate.update({ where: { id }, data });
    });
    await this.activity.log(actor, 'update', 'TaxRate', id, `Updated tax rate ${taxRate.name}`);
    return taxRate;
  }

  /** Invoices store the rate value itself, so a tax rate can always be removed. */
  async remove(actor: AuthUser, id: string) {
    const existing = await this.prisma.taxRate.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Tax rate not found');
    await this.prisma.taxRate.delete({ where: { id } });
    await this.activity.log(actor, 'delete', 'TaxRate', id, `Deleted tax rate ${existing.name}`);
    return { id };
  }

  /** Percentage to apply: the given active rate, else the default active rate, else 0. */
  async resolveRate(taxRateId: string | undefined, db: Db = this.prisma): Promise<number> {
    if (taxRateId) {
      const rate = await db.taxRate.findUnique({ where: { id: taxRateId } });
      if (!rate) throw new NotFoundException('Tax rate not found');
      if (!rate.isActive) throw new BadRequestException(`Tax rate ${rate.name} is inactive`);
      return toNum(rate.rate);
    }
    const fallback = await db.taxRate.findFirst({ where: { isDefault: true, isActive: true } });
    return fallback ? toNum(fallback.rate) : 0;
  }
}
