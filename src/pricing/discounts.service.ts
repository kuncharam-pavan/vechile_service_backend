import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type Discount, type DiscountType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { round2, toNum } from '../common/money.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { discountAmount, discountUnavailableReason, type DiscountRule } from '../invoices/billing-math.js';
import { optionalBoundary } from '../invoices/billing-db.js';
import { CreateDiscountDto, DiscountQueryDto, UpdateDiscountDto } from './DTO/discount.dto.js';

type Db = PrismaService | Prisma.TransactionClient;

@Injectable()
export class DiscountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
  ) {}

  static rule(d: Pick<Discount, 'type' | 'value' | 'maxDiscount'>): DiscountRule {
    return {
      type: d.type,
      value: toNum(d.value),
      maxDiscount: d.maxDiscount == null ? null : toNum(d.maxDiscount),
    };
  }

  private assertRule(type: DiscountType, value: number) {
    if (type === 'PERCENT' && value > 100) {
      throw new BadRequestException('A percentage discount cannot exceed 100%');
    }
  }

  private assertWindow(from: Date | null, to: Date | null) {
    if (from && to && from > to) throw new BadRequestException('validFrom must be on or before validTo');
  }

  async list(q: DiscountQueryDto) {
    const where: Prisma.DiscountWhereInput = {
      isActive: q.isActive,
      type: q.type,
      ...(q.search && { OR: [{ code: ilike(q.search) }, { name: ilike(q.search) }] }),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.discount.findMany({
        where,
        include: { _count: { select: { invoices: true } } },
        orderBy: [{ isActive: 'desc' }, { createdAt: q.sortOrder ?? 'desc' }],
        ...pageArgs(q),
      }),
      this.prisma.discount.count({ where }),
    ]);
    return paged(data, total, q);
  }

  async create(actor: AuthUser, dto: CreateDiscountDto) {
    this.assertRule(dto.type, dto.value);
    const validFrom = optionalBoundary(dto.validFrom, 'start') ?? null;
    const validTo = optionalBoundary(dto.validTo, 'end') ?? null;
    this.assertWindow(validFrom, validTo);
    if (await this.prisma.discount.findUnique({ where: { code: dto.code } })) {
      throw new ConflictException('A discount with this code already exists');
    }

    const discount = await this.prisma.discount.create({ data: { ...dto, validFrom, validTo } });
    await this.activity.log(actor, 'create', 'Discount', discount.id, `Created discount ${discount.code}`);
    return discount;
  }

  async update(actor: AuthUser, id: string, dto: UpdateDiscountDto) {
    const existing = await this.prisma.discount.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Discount not found');

    this.assertRule(dto.type ?? existing.type, dto.value ?? toNum(existing.value));
    const validFrom = optionalBoundary(dto.validFrom, 'start');
    const validTo = optionalBoundary(dto.validTo, 'end');
    this.assertWindow(
      validFrom === undefined ? existing.validFrom : validFrom,
      validTo === undefined ? existing.validTo : validTo,
    );
    if (dto.usageLimit != null && dto.usageLimit < existing.usedCount) {
      throw new BadRequestException(
        `Usage limit cannot be lower than the number of times already used (${existing.usedCount})`,
      );
    }
    if (dto.code && dto.code !== existing.code) {
      if (await this.prisma.discount.findUnique({ where: { code: dto.code } })) {
        throw new ConflictException('A discount with this code already exists');
      }
    }

    const discount = await this.prisma.discount.update({
      where: { id },
      data: { ...dto, validFrom, validTo },
    });
    await this.activity.log(actor, 'update', 'Discount', id, `Updated discount ${discount.code}`);
    return discount;
  }

  async remove(actor: AuthUser, id: string) {
    const existing = await this.prisma.discount.findUnique({
      where: { id },
      include: { _count: { select: { invoices: true } } },
    });
    if (!existing) throw new NotFoundException('Discount not found');
    if (existing._count.invoices > 0) {
      throw new ConflictException('This discount has been applied to invoices and cannot be deleted. Deactivate it instead.');
    }
    await this.prisma.discount.delete({ where: { id } });
    await this.activity.log(actor, 'delete', 'Discount', id, `Deleted discount ${existing.code}`);
    return { id };
  }

  /** Checks a code and returns what it would take off a bill of `amount`. */
  async validate(code: string, amount = 0) {
    const discount = await this.findUsableByCode(code);
    return { discount, amount: discountAmount(DiscountsService.rule(discount), round2(amount)) };
  }

  async findUsableByCode(code: string, db: Db = this.prisma) {
    const normalised = code.trim().toUpperCase();
    const discount = await db.discount.findUnique({ where: { code: normalised } });
    if (!discount) throw new NotFoundException(`Discount code ${normalised} was not found`);
    return this.assertUsable(discount);
  }

  async findUsableById(id: string, db: Db = this.prisma) {
    const discount = await db.discount.findUnique({ where: { id } });
    if (!discount) throw new NotFoundException('The discount applied to this invoice no longer exists');
    return this.assertUsable(discount);
  }

  private assertUsable(discount: Discount) {
    const reason = discountUnavailableReason(discount);
    if (reason) throw new BadRequestException(reason);
    return discount;
  }
}
