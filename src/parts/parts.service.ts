import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { StockService } from '../common/stock.service.js';
import { AdjustStockDto, CreatePartDto, GetPartsQueryDto, MovementQueryDto, UpdatePartDto } from './DTO/part.dto.js';

const PART_INCLUDE = { supplier: { select: { id: true, name: true } } } satisfies Prisma.PartInclude;

@Injectable()
export class PartsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
    private readonly stock: StockService,
  ) {}

  private isUniqueViolation(e: unknown) {
    return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
  }

  private async getPartOrThrow(id: string) {
    const part = await this.prisma.part.findUnique({ where: { id } });
    if (!part) {
      throw new NotFoundException('Part not found');
    }
    return part;
  }

  private async assertSupplier(supplierId?: string | null) {
    if (!supplierId) return;
    const supplier = await this.prisma.supplier.findUnique({ where: { id: supplierId } });
    if (!supplier) throw new NotFoundException('Supplier not found');
  }

  private async assertCodeFree(partCode: string, exceptId?: string) {
    const clash = await this.prisma.part.findUnique({ where: { partCode } });
    if (clash && clash.id !== exceptId) throw new ConflictException('A part with this part code already exists');
  }

  async createPart(actor: AuthUser, dto: CreatePartDto) {
    await this.assertSupplier(dto.supplierId);
    await this.assertCodeFree(dto.partCode);
    const { availableStock = 0, ...fields } = dto;

    try {
      // The part starts at zero and the opening quantity is booked through the
      // stock ledger, so the movement history always explains the balance.
      const part = await this.prisma.$transaction(async (tx) => {
        const created = await tx.part.create({ data: { ...fields, availableStock: 0 } });
        await this.stock.apply(tx, {
          partId: created.id,
          quantity: availableStock,
          type: 'ADJUSTMENT',
          reference: created.partCode,
          note: 'Opening stock',
          userId: actor.userId,
        });
        return tx.part.findUniqueOrThrow({ where: { id: created.id }, include: PART_INCLUDE });
      });
      await this.activity.log(actor, 'create', 'Part', part.id, `Added part ${part.partName} (${part.partCode})`);
      return part;
    } catch (e) {
      if (this.isUniqueViolation(e)) {
        throw new ConflictException('A part with this part code already exists');
      }
      throw e;
    }
  }

  async getAllParts(q: GetPartsQueryDto) {
    const where: Prisma.PartWhereInput = {
      supplierId: q.supplierId,
      isAvailable: q.isAvailable,
      ...(q.category && { category: { equals: q.category, mode: 'insensitive' } }),
      // Column-to-column comparison via a Prisma field reference.
      ...(q.lowStock && { availableStock: { lte: this.prisma.part.fields.minimumStock } }),
      ...(q.search && {
        OR: [
          { partName: ilike(q.search) },
          { partCode: ilike(q.search) },
          { brand: ilike(q.search) },
          { category: ilike(q.search) },
        ],
      }),
    };

    const [data, total] = await this.prisma.$transaction([
      this.prisma.part.findMany({
        where,
        include: PART_INCLUDE,
        orderBy: { partName: q.sortOrder ?? 'asc' },
        ...pageArgs(q),
      }),
      this.prisma.part.count({ where }),
    ]);
    return paged(data, total, q);
  }

  async getCategories() {
    const rows = await this.prisma.part.findMany({
      where: { category: { not: null } },
      distinct: ['category'],
      select: { category: true },
      orderBy: { category: 'asc' },
    });
    return rows.map((r) => r.category).filter((c): c is string => !!c);
  }

  async getOnePart(id: string) {
    const part = await this.prisma.part.findUnique({
      where: { id },
      include: {
        ...PART_INCLUDE,
        movements: {
          orderBy: { createdAt: 'desc' },
          take: 10,
          include: { createdBy: { select: { name: true } } },
        },
        _count: { select: { partUsages: true, purchaseItems: true } },
      },
    });
    if (!part) throw new NotFoundException('Part not found');
    return part;
  }

  async updatePart(actor: AuthUser, id: string, dto: UpdatePartDto) {
    const existing = await this.getPartOrThrow(id);
    await this.assertSupplier(dto.supplierId);
    if (dto.partCode && dto.partCode !== existing.partCode) await this.assertCodeFree(dto.partCode, id);

    try {
      const part = await this.prisma.part.update({ where: { id }, data: dto, include: PART_INCLUDE });
      await this.activity.log(actor, 'update', 'Part', id, `Updated part ${part.partName} (${part.partCode})`);
      return part;
    } catch (e) {
      if (this.isUniqueViolation(e)) {
        throw new ConflictException('A part with this part code already exists');
      }
      throw e;
    }
  }

  async deletePart(actor: AuthUser, id: string) {
    const part = await this.getPartOrThrow(id);

    // PartUsage and PurchaseItem rows reference parts with onDelete: Restrict.
    const [usageCount, purchaseCount] = await Promise.all([
      this.prisma.partUsage.count({ where: { partId: id } }),
      this.prisma.purchaseItem.count({ where: { partId: id } }),
    ]);
    if (usageCount > 0 || purchaseCount > 0) {
      throw new ConflictException(
        'This part is used in service orders or purchase orders and cannot be deleted; mark it unavailable instead',
      );
    }
    await this.prisma.part.delete({ where: { id } });
    await this.activity.log(actor, 'delete', 'Part', id, `Deleted part ${part.partName} (${part.partCode})`);
    return { id };
  }

  async adjustStock(actor: AuthUser, id: string, dto: AdjustStockDto) {
    if (!Number.isInteger(dto.quantity) || dto.quantity === 0) {
      throw new BadRequestException('Adjustment quantity must be a non-zero whole number');
    }
    const part = await this.getPartOrThrow(id);

    // StockService refuses (409) to take the balance below zero.
    const updated = await this.prisma.$transaction(async (tx) => {
      await this.stock.apply(tx, {
        partId: id,
        quantity: dto.quantity,
        type: 'ADJUSTMENT',
        reference: 'Manual adjustment',
        note: dto.note,
        userId: actor.userId,
      });
      return tx.part.findUniqueOrThrow({ where: { id }, include: PART_INCLUDE });
    });

    const sign = dto.quantity > 0 ? '+' : '';
    await this.activity.log(
      actor,
      'adjust_stock',
      'Part',
      id,
      `Adjusted ${part.partName} stock by ${sign}${dto.quantity} (${dto.note})`,
    );
    return updated;
  }

  async listMovements(q: MovementQueryDto) {
    const where: Prisma.StockMovementWhereInput = {
      partId: q.partId,
      type: q.type,
      ...(q.search && {
        OR: [
          { reference: ilike(q.search) },
          { note: ilike(q.search) },
          { part: { partName: ilike(q.search) } },
          { part: { partCode: ilike(q.search) } },
        ],
      }),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.stockMovement.findMany({
        where,
        include: {
          part: { select: { partName: true, partCode: true } },
          createdBy: { select: { name: true } },
        },
        orderBy: { createdAt: q.sortOrder ?? 'desc' },
        ...pageArgs(q),
      }),
      this.prisma.stockMovement.count({ where }),
    ]);
    return paged(data, total, q);
  }
}
