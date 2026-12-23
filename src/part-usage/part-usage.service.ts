import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../common/common.services.js';
import { pageArgs, paged } from '../common/pagination.js';
import type { AuthUser } from '../common/permissions.js';
import { StockService } from '../common/stock.service.js';
import { lockOrder } from '../service-orders/order-lock.js';
import * as wf from '../service-orders/workflow.js';
import { CreatePartUsageDto, QueryPartUsageDto, UpdatePartUsageDto } from './DTO/part-usage.dto.js';

const USAGE_INCLUDE = {
  part: { select: { id: true, partName: true, partCode: true, availableStock: true } },
  serviceOrder: { select: { id: true, orderNumber: true, status: true, mechanicId: true } },
} satisfies Prisma.PartUsageInclude;

/**
 * Parts fitted on a job card. Every change moves stock through StockService in
 * the same transaction (SERVICE_USAGE out, RETURN back in), so the part's
 * available stock and the stock ledger always agree.
 */
@Injectable()
export class PartUsageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stock: StockService,
    private readonly activity: ActivityService,
  ) {}

  async list(user: AuthUser, q: QueryPartUsageDto) {
    const where: Prisma.PartUsageWhereInput = {
      serviceOrderId: q.serviceOrderId,
      partId: q.partId,
      serviceOrder: wf.jobScopeFor(user),
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.partUsage.findMany({
        where,
        include: USAGE_INCLUDE,
        orderBy: { createdAt: q.sortOrder ?? 'desc' },
        ...pageArgs(q),
      }),
      this.prisma.partUsage.count({ where }),
    ]);
    return paged(data, total, q);
  }

  async get(user: AuthUser, id: string) {
    const usage = await this.prisma.partUsage.findUnique({ where: { id }, include: USAGE_INCLUDE });
    if (!usage) throw new NotFoundException('Part usage not found');
    wf.assertCanActOn(usage.serviceOrder, user);
    return usage;
  }

  async create(user: AuthUser, dto: CreatePartUsageDto) {
    const part = await this.prisma.part.findUnique({ where: { id: dto.partId } });
    if (!part) throw new NotFoundException('Part not found');
    if (!part.isAvailable) throw new BadRequestException(`${part.partName} is marked unavailable`);

    try {
      const id = await this.prisma.$transaction(
        async (tx) => {
          const order = await lockOrder(tx, dto.serviceOrderId);
          wf.assertWorkEditable(order, user, 'Parts');
          const existing = await tx.partUsage.findUnique({
            where: { serviceOrderId_partId: { serviceOrderId: order.id, partId: part.id } },
          });
          if (existing) {
            throw new ConflictException(`${part.partName} is already on this job card — change its quantity instead`);
          }
          const usage = await tx.partUsage.create({
            data: { serviceOrderId: order.id, partId: part.id, quantity: dto.quantity, unitPrice: part.partPrice },
          });
          await this.stock.apply(tx, {
            partId: part.id,
            quantity: -dto.quantity,
            type: 'SERVICE_USAGE',
            reference: order.orderNumber,
            note: `Fitted on ${order.orderNumber}`,
            userId: user.userId,
          });
          await this.activity.log(
            user,
            'parts',
            'ServiceOrder',
            order.id,
            `Used ${dto.quantity} × ${part.partName} (${part.partCode}) on ${order.orderNumber}`,
            tx,
          );
          return usage.id;
        },
        { timeout: 20_000 },
      );
      return this.get(user, id);
    } catch (e) {
      // A concurrent request added the same part between our check and insert.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException(`${part.partName} is already on this job card — change its quantity instead`);
      }
      throw e;
    }
  }

  /** Changes the quantity fitted; extra units leave stock, surplus units are returned. */
  async update(user: AuthUser, id: string, dto: UpdatePartUsageDto) {
    const ref = await this.findRef(id);
    await this.prisma.$transaction(
      async (tx) => {
        const order = await lockOrder(tx, ref.serviceOrderId);
        wf.assertWorkEditable(order, user, 'Parts');
        const usage = await tx.partUsage.findUnique({ where: { id }, include: { part: { select: { partName: true } } } });
        if (!usage) throw new NotFoundException('Part usage not found');
        const diff = dto.quantity - usage.quantity;
        if (diff === 0) return;

        await this.stock.apply(tx, {
          partId: usage.partId,
          quantity: -diff,
          type: diff > 0 ? 'SERVICE_USAGE' : 'RETURN',
          reference: order.orderNumber,
          note: diff > 0 ? `${diff} more fitted on ${order.orderNumber}` : `${-diff} returned from ${order.orderNumber}`,
          userId: user.userId,
        });
        await tx.partUsage.update({ where: { id }, data: { quantity: dto.quantity } });
        await this.activity.log(
          user,
          'parts',
          'ServiceOrder',
          order.id,
          `Changed ${usage.part.partName} on ${order.orderNumber} from ${usage.quantity} to ${dto.quantity}`,
          tx,
        );
      },
      { timeout: 20_000 },
    );
    return this.get(user, id);
  }

  /** Removes the line and puts the units back into stock. */
  async remove(user: AuthUser, id: string) {
    const ref = await this.findRef(id);
    await this.prisma.$transaction(
      async (tx) => {
        const order = await lockOrder(tx, ref.serviceOrderId);
        wf.assertWorkEditable(order, user, 'Parts');
        const usage = await tx.partUsage.findUnique({ where: { id }, include: { part: { select: { partName: true } } } });
        if (!usage) throw new NotFoundException('Part usage not found');
        await this.stock.apply(tx, {
          partId: usage.partId,
          quantity: usage.quantity,
          type: 'RETURN',
          reference: order.orderNumber,
          note: `Removed from ${order.orderNumber}`,
          userId: user.userId,
        });
        await tx.partUsage.delete({ where: { id } });
        await this.activity.log(
          user,
          'parts',
          'ServiceOrder',
          order.id,
          `Removed ${usage.quantity} × ${usage.part.partName} from ${order.orderNumber} (returned to stock)`,
          tx,
        );
      },
      { timeout: 20_000 },
    );
    return { id };
  }

  private async findRef(id: string) {
    const usage = await this.prisma.partUsage.findUnique({ where: { id }, select: { serviceOrderId: true } });
    if (!usage) throw new NotFoundException('Part usage not found');
    return usage;
  }
}
