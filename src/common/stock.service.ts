import { ConflictException, Injectable } from '@nestjs/common';
import type { PartMovementType, Prisma } from '@prisma/client';

export interface StockChange {
  partId: string;
  /** Signed: positive adds stock, negative removes it. */
  quantity: number;
  type: PartMovementType;
  reference?: string;
  note?: string;
  userId?: string | null;
}

/**
 * All stock changes go through here, inside the caller's transaction, so the
 * Part.availableStock column and the StockMovement ledger never disagree and
 * stock can never go negative (the decrement is conditional on enough stock).
 */
@Injectable()
export class StockService {
  async apply(tx: Prisma.TransactionClient, change: StockChange) {
    if (change.quantity === 0) return;
    if (change.quantity < 0) {
      const res = await tx.part.updateMany({
        where: { id: change.partId, availableStock: { gte: -change.quantity } },
        data: { availableStock: { decrement: -change.quantity } },
      });
      if (res.count === 0) {
        const part = await tx.part.findUnique({ where: { id: change.partId } });
        throw new ConflictException(
          part
            ? `Insufficient stock for ${part.partName}: ${part.availableStock} available, ${-change.quantity} needed`
            : 'Part not found',
        );
      }
    } else {
      await tx.part.update({
        where: { id: change.partId },
        data: { availableStock: { increment: change.quantity } },
      });
    }
    const part = await tx.part.findUniqueOrThrow({ where: { id: change.partId }, select: { availableStock: true } });
    await tx.stockMovement.create({
      data: {
        partId: change.partId,
        type: change.type,
        quantity: change.quantity,
        balance: part.availableStock,
        reference: change.reference,
        note: change.note,
        createdById: change.userId ?? null,
      },
    });
  }
}
