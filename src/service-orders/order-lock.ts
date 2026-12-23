import { NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/**
 * Row locks taken at the start of every transaction that mutates a job card (or
 * creates one for a vehicle). Concurrent requests on the same row queue up, so
 * the state each transaction validates is still the state it writes against
 * (e.g. parts cannot be added while another request moves the job into QC).
 *
 * Lock order is always Booking → Vehicle → ServiceOrder to avoid deadlocks.
 */

export const LOCKED_ORDER_INCLUDE = {
  invoice: { select: { id: true, status: true, totalAmount: true, amountPaid: true } },
  vehicle: {
    select: {
      id: true,
      registrationNumber: true,
      brand: true,
      model: true,
      customerId: true,
      currentMileage: true,
      customer: { select: { name: true } },
    },
  },
} satisfies Prisma.ServiceOrderInclude;

export type LockedOrder = Prisma.ServiceOrderGetPayload<{ include: typeof LOCKED_ORDER_INCLUDE }>;

export async function lockOrder(tx: Prisma.TransactionClient, id: string): Promise<LockedOrder> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "ServiceOrder" WHERE id = ${id}::uuid FOR UPDATE`;
  if (rows.length === 0) throw new NotFoundException('Service order not found');
  return tx.serviceOrder.findUniqueOrThrow({ where: { id }, include: LOCKED_ORDER_INCLUDE });
}

export async function lockVehicle(tx: Prisma.TransactionClient, id: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Vehicle" WHERE id = ${id}::uuid FOR UPDATE`;
  if (rows.length === 0) throw new NotFoundException('Vehicle not found');
}

export async function lockBooking(tx: Prisma.TransactionClient, id: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Booking" WHERE id = ${id}::uuid FOR UPDATE`;
  if (rows.length === 0) throw new NotFoundException('Booking not found');
}
