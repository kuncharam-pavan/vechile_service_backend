/** Round half-up to 2 decimal places, avoiding binary float drift (1.005 → 1.01). */
export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function toNum(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return v;
  return Number(v.toString());
}

export interface Totals {
  subtotal: number;
  discount: number;
  taxRate: number;
  taxAmount: number;
  totalAmount: number;
}

/** Discount is applied before tax, and never exceeds the subtotal. */
export function computeTotals(lineAmounts: number[], discount: number, taxRate: number): Totals {
  const subtotal = round2(lineAmounts.reduce((s, a) => s + a, 0));
  const appliedDiscount = round2(Math.min(Math.max(discount, 0), subtotal));
  const taxable = subtotal - appliedDiscount;
  const taxAmount = round2((taxable * taxRate) / 100);
  return {
    subtotal,
    discount: appliedDiscount,
    taxRate,
    taxAmount,
    totalAmount: round2(taxable + taxAmount),
  };
}
