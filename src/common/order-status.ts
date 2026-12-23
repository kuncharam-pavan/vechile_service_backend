import type { Prisma, ServiceStatus } from '@prisma/client';
import type { AuthUser } from './permissions.js';

/**
 * Moves a job card to a new status and appends to its status timeline. Callers
 * validate the transition first (see service-orders/workflow.ts).
 */
export async function changeOrderStatus(
  tx: Prisma.TransactionClient,
  orderId: string,
  from: ServiceStatus | null,
  to: ServiceStatus,
  user: AuthUser | null | undefined,
  note?: string,
  extra: Prisma.ServiceOrderUncheckedUpdateInput = {},
) {
  const order = await tx.serviceOrder.update({
    where: { id: orderId },
    data: { ...extra, status: to },
  });
  await tx.serviceStatusHistory.create({
    data: { serviceOrderId: orderId, fromStatus: from, toStatus: to, note, changedBy: user?.name ?? 'system' },
  });
  return order;
}
