import type { Prisma } from '@prisma/client';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Start of a date-only value (local midnight) or the exact instant otherwise. */
export function startOf(value: string): Date {
  return DATE_ONLY.test(value) ? new Date(`${value}T00:00:00`) : new Date(value);
}

/** End of a date-only value (local 23:59:59.999) or the exact instant otherwise. */
export function endOf(value: string): Date {
  return DATE_ONLY.test(value) ? new Date(`${value}T23:59:59.999`) : new Date(value);
}

/** Inclusive Prisma date filter from optional `from` / `to` query values. */
export function dateRange(from?: string, to?: string): Prisma.DateTimeFilter | undefined {
  if (!from && !to) return undefined;
  return {
    ...(from && { gte: startOf(from) }),
    ...(to && { lte: endOf(to) }),
  };
}

export function addMonths(date: Date, months: number): Date {
  const d = new Date(date);
  d.setMonth(d.getMonth() + months);
  return d;
}
