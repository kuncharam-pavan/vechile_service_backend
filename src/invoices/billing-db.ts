import type { Prisma } from '@prisma/client';

// Row locks for money-moving transactions. Ids are validated UUIDs (ParseUUIDPipe
// / IsUUID) and are always sent as bound parameters.

/** Locks the invoice row until the transaction ends. Returns false if it does not exist. */
export async function lockInvoice(tx: Prisma.TransactionClient, invoiceId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Invoice" WHERE id = ${invoiceId}::uuid FOR UPDATE`;
  return rows.length > 0;
}

/** Locks a discount row so usage counting cannot exceed its limit under concurrency. */
export async function lockDiscount(tx: Prisma.TransactionClient, discountId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Discount" WHERE id = ${discountId}::uuid FOR UPDATE`;
  return rows.length > 0;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** A YYYY-MM-DD value means the whole day (local server time); full timestamps are kept as-is. */
export function dayBoundary(value: string, edge: 'start' | 'end'): Date {
  if (DATE_ONLY.test(value)) {
    return new Date(`${value}T${edge === 'start' ? '00:00:00.000' : '23:59:59.999'}`);
  }
  return new Date(value);
}

/** Inclusive Prisma date filter for optional from/to query values. */
export function dateRange(from?: string, to?: string): Prisma.DateTimeFilter | undefined {
  if (!from && !to) return undefined;
  const filter: Prisma.DateTimeFilter = {};
  if (from) filter.gte = dayBoundary(from, 'start');
  if (to) filter.lte = dayBoundary(to, 'end');
  return filter;
}

/** undefined → leave unchanged, null → clear, string → parsed boundary. */
export function optionalBoundary(value: string | null | undefined, edge: 'start' | 'end'): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return dayBoundary(value, edge);
}
