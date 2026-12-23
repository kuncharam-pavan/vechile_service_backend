import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService, NumberingService } from '../common/common.services.js';
import { round2 } from '../common/money.js';
import { ilike, pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { StockService } from '../common/stock.service.js';
import { CreatePurchaseDto, PurchaseItemDto, PurchaseQueryDto, UpdatePurchaseDto } from './DTO/purchase.dto.js';

const DETAIL_INCLUDE = {
  supplier: true,
  items: {
    include: {
      part: { select: { id: true, partName: true, partCode: true, availableStock: true, costPrice: true } },
    },
  },
} satisfies Prisma.PurchaseOrderInclude;

/** Validates uniqueness per part and prices every line (amount = qty × unit cost). */
export function buildPurchaseLines(items: PurchaseItemDto[]) {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.partId)) {
      throw new BadRequestException('Each part can appear only once in a purchase order; combine the quantities');
    }
    seen.add(item.partId);
  }
  const lines = items.map((i) => ({
    partId: i.partId,
    quantity: i.quantity,
    unitCost: round2(i.unitCost),
    amount: round2(i.quantity * i.unitCost),
  }));
  return { lines, totalAmount: round2(lines.reduce((sum, l) => sum + l.amount, 0)) };
}

@Injectable()
export class PurchasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
    private readonly numbering: NumberingService,
    private readonly stock: StockService,
  ) {}

  private async getOrThrow(id: string) {
    const po = await this.prisma.purchaseOrder.findUnique({ where: { id } });
    if (!po) throw new NotFoundException('Purchase order not found');
    return po;
  }

  private async assertActiveSupplier(supplierId: string) {
    const supplier = await this.prisma.supplier.findUnique({ where: { id: supplierId } });
    if (!supplier) throw new NotFoundException('Supplier not found');
    if (!supplier.isActive) throw new BadRequestException(`Supplier ${supplier.name} is inactive`);
    return supplier;
  }

  private async assertPartsExist(partIds: string[]) {
    if (partIds.length === 0) return;
    const found = await this.prisma.part.count({ where: { id: { in: partIds } } });
    if (found !== partIds.length) throw new NotFoundException('One or more parts were not found');
  }

  async list(q: PurchaseQueryDto) {
    const where: Prisma.PurchaseOrderWhereInput = {
      status: q.status,
      supplierId: q.supplierId,
      ...(q.search && {
        OR: [{ poNumber: ilike(q.search) }, { notes: ilike(q.search) }, { supplier: { name: ilike(q.search) } }],
      }),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.purchaseOrder.findMany({
        where,
        include: { supplier: { select: { id: true, name: true } }, _count: { select: { items: true } } },
        orderBy: { createdAt: q.sortOrder ?? 'desc' },
        ...pageArgs(q),
      }),
      this.prisma.purchaseOrder.count({ where }),
    ]);
    return paged(data, total, q);
  }

  async get(id: string) {
    const po = await this.prisma.purchaseOrder.findUnique({ where: { id }, include: DETAIL_INCLUDE });
    if (!po) throw new NotFoundException('Purchase order not found');
    return po;
  }

  async create(actor: AuthUser, dto: CreatePurchaseDto) {
    await this.assertActiveSupplier(dto.supplierId);
    const { lines, totalAmount } = buildPurchaseLines(dto.items);
    await this.assertPartsExist(lines.map((l) => l.partId));

    const po = await this.prisma.$transaction(async (tx) => {
      const poNumber = await this.numbering.next('PO', tx);
      return tx.purchaseOrder.create({
        data: {
          poNumber,
          supplierId: dto.supplierId,
          expectedAt: dto.expectedAt ? new Date(dto.expectedAt) : undefined,
          notes: dto.notes,
          totalAmount,
          items: { create: lines },
        },
        include: DETAIL_INCLUDE,
      });
    });
    await this.activity.log(actor, 'create', 'PurchaseOrder', po.id, `Drafted purchase order ${po.poNumber} for ${po.supplier.name}`);
    return po;
  }

  async update(actor: AuthUser, id: string, dto: UpdatePurchaseDto) {
    const existing = await this.getOrThrow(id);
    if (existing.status !== 'DRAFT') {
      throw new BadRequestException(`Only draft purchase orders can be edited (current status: ${existing.status})`);
    }
    if (dto.supplierId && dto.supplierId !== existing.supplierId) await this.assertActiveSupplier(dto.supplierId);
    const priced = dto.items ? buildPurchaseLines(dto.items) : null;
    if (priced) await this.assertPartsExist(priced.lines.map((l) => l.partId));

    const po = await this.prisma.$transaction(async (tx) => {
      // Conditional update: loses cleanly if someone ordered/cancelled it meanwhile.
      const claimed = await tx.purchaseOrder.updateMany({
        where: { id, status: 'DRAFT' },
        data: {
          supplierId: dto.supplierId,
          // undefined → unchanged, null → cleared.
          expectedAt: dto.expectedAt == null ? dto.expectedAt : new Date(dto.expectedAt),
          notes: dto.notes,
          ...(priced && { totalAmount: priced.totalAmount }),
        },
      });
      if (claimed.count === 0) throw new ConflictException('This purchase order is no longer a draft');
      if (priced) {
        await tx.purchaseItem.deleteMany({ where: { purchaseOrderId: id } });
        if (priced.lines.length > 0) {
          await tx.purchaseItem.createMany({ data: priced.lines.map((l) => ({ ...l, purchaseOrderId: id })) });
        }
      }
      return tx.purchaseOrder.findUniqueOrThrow({ where: { id }, include: DETAIL_INCLUDE });
    });
    await this.activity.log(actor, 'update', 'PurchaseOrder', id, `Updated purchase order ${po.poNumber}`);
    return po;
  }

  async placeOrder(actor: AuthUser, id: string) {
    const po = await this.prisma.purchaseOrder.findUnique({
      where: { id },
      include: { supplier: true, _count: { select: { items: true } } },
    });
    if (!po) throw new NotFoundException('Purchase order not found');
    if (po.status !== 'DRAFT') {
      throw new BadRequestException(`Only draft purchase orders can be placed (current status: ${po.status})`);
    }
    if (po._count.items === 0) throw new BadRequestException('Add at least one item before placing the order');
    if (!po.supplier.isActive) throw new BadRequestException(`Supplier ${po.supplier.name} is inactive`);

    const res = await this.prisma.purchaseOrder.updateMany({
      where: { id, status: 'DRAFT' },
      data: { status: 'ORDERED', orderDate: new Date() },
    });
    if (res.count === 0) throw new ConflictException('This purchase order was changed by someone else; reload and try again');
    await this.activity.log(actor, 'order', 'PurchaseOrder', id, `Placed purchase order ${po.poNumber} with ${po.supplier.name}`);
    return this.get(id);
  }

  async receive(actor: AuthUser, id: string) {
    const po = await this.prisma.purchaseOrder.findUnique({ where: { id }, include: { items: true, supplier: true } });
    if (!po) throw new NotFoundException('Purchase order not found');
    if (po.status !== 'ORDERED') {
      throw new BadRequestException(`Only ordered purchase orders can be received (current status: ${po.status})`);
    }
    if (po.items.length === 0) throw new BadRequestException('This purchase order has no items to receive');

    const received = await this.prisma.$transaction(async (tx) => {
      // Claim the order first: a concurrent second "receive" blocks on the row
      // lock, then matches nothing and rolls back, so stock is added only once.
      const claimed = await tx.purchaseOrder.updateMany({
        where: { id, status: 'ORDERED' },
        data: { status: 'RECEIVED', receivedAt: new Date() },
      });
      if (claimed.count === 0) {
        throw new ConflictException('This purchase order has already been received or cancelled');
      }
      for (const item of po.items) {
        await this.stock.apply(tx, {
          partId: item.partId,
          quantity: item.quantity,
          type: 'PURCHASE',
          reference: po.poNumber,
          note: `Received from ${po.supplier.name}`,
          userId: actor.userId,
        });
        await tx.part.update({ where: { id: item.partId }, data: { costPrice: item.unitCost } });
      }
      return tx.purchaseOrder.findUniqueOrThrow({ where: { id }, include: DETAIL_INCLUDE });
    });

    const units = po.items.reduce((sum, i) => sum + i.quantity, 0);
    await this.activity.log(
      actor,
      'receive',
      'PurchaseOrder',
      id,
      `Received ${po.poNumber} from ${po.supplier.name} (${po.items.length} parts, ${units} units)`,
    );
    return received;
  }

  async cancel(actor: AuthUser, id: string) {
    const po = await this.getOrThrow(id);
    if (po.status !== 'DRAFT' && po.status !== 'ORDERED') {
      throw new BadRequestException(`A ${po.status} purchase order cannot be cancelled`);
    }
    const res = await this.prisma.purchaseOrder.updateMany({
      where: { id, status: { in: ['DRAFT', 'ORDERED'] } },
      data: { status: 'CANCELLED' },
    });
    if (res.count === 0) throw new ConflictException('This purchase order was changed by someone else; reload and try again');
    await this.activity.log(actor, 'cancel', 'PurchaseOrder', id, `Cancelled purchase order ${po.poNumber}`);
    return this.get(id);
  }
}
