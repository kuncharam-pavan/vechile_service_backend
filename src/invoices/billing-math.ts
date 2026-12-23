import { round2 } from '../common/money.js';

// Pure billing rules shared by invoices, payments and discounts. No I/O here so
// every rule is unit-testable in isolation.

export interface DiscountRule {
  type: 'PERCENT' | 'FLAT';
  value: number;
  /** Upper bound for PERCENT discounts (ignored for FLAT). */
  maxDiscount?: number | null;
}

/** Discount for a bill of `base`: PERCENT capped by maxDiscount, never more than the base. */
export function discountAmount(rule: DiscountRule, base: number): number {
  if (base <= 0 || rule.value <= 0) return 0;
  let amount = rule.type === 'PERCENT' ? (base * Math.min(rule.value, 100)) / 100 : rule.value;
  if (rule.type === 'PERCENT' && rule.maxDiscount != null) amount = Math.min(amount, rule.maxDiscount);
  return round2(Math.min(amount, base));
}

export interface DiscountAvailability {
  code: string;
  isActive: boolean;
  validFrom: Date | null;
  validTo: Date | null;
  usageLimit: number | null;
  usedCount: number;
}

/** Why a discount code cannot be applied right now, or null when it can. */
export function discountUnavailableReason(d: DiscountAvailability, now: Date = new Date()): string | null {
  if (!d.isActive) return `Discount code ${d.code} is not active`;
  if (d.validFrom && now < d.validFrom) return `Discount code ${d.code} is not valid yet`;
  if (d.validTo && now > d.validTo) return `Discount code ${d.code} has expired`;
  if (d.usageLimit != null && d.usedCount >= d.usageLimit) {
    return `Discount code ${d.code} has reached its usage limit`;
  }
  return null;
}

export type SettlementStatus = 'ISSUED' | 'PARTIALLY_PAID' | 'PAID';

/** Status of an issued invoice implied by its total and the net amount paid. */
export function invoiceStatusFor(total: number, paid: number): SettlementStatus {
  const t = round2(total);
  const p = round2(paid);
  if (p >= t) return 'PAID'; // also covers zero-total invoices
  if (p <= 0) return 'ISSUED';
  return 'PARTIALLY_PAID';
}

export function balanceDue(total: number, paid: number): number {
  return round2(Math.max(total - paid, 0));
}

export function refundableAmount(paymentAmount: number, refundedAmount: number): number {
  return round2(Math.max(paymentAmount - refundedAmount, 0));
}

export interface LabourSource {
  description: string;
  hours: number;
  rate: number;
  /** Amount stored on the job labour line (what the customer approved). */
  amount: number;
}

export interface PartSource {
  partName: string;
  partCode: string;
  quantity: number;
  /** Price snapshot taken when the part was used. */
  unitPrice: number;
}

export interface InvoiceLine {
  type: 'LABOUR' | 'PART';
  description: string;
  quantity: number;
  unitPrice: number;
  amount: number;
}

/** Invoice lines for a job: labour first, then parts, with per-section totals. */
export function buildInvoiceLines(labour: LabourSource[], parts: PartSource[]) {
  const labourLines: InvoiceLine[] = labour.map((l) => ({
    type: 'LABOUR',
    description: l.description,
    quantity: l.hours,
    unitPrice: l.rate,
    amount: round2(l.amount),
  }));
  const partLines: InvoiceLine[] = parts.map((p) => ({
    type: 'PART',
    description: `${p.partName} (${p.partCode})`,
    quantity: p.quantity,
    unitPrice: p.unitPrice,
    amount: round2(p.quantity * p.unitPrice),
  }));
  return {
    lines: [...labourLines, ...partLines],
    labourTotal: round2(labourLines.reduce((s, l) => s + l.amount, 0)),
    partsTotal: round2(partLines.reduce((s, l) => s + l.amount, 0)),
  };
}

export function formatMoney(amount: number, currency = 'INR'): string {
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}
