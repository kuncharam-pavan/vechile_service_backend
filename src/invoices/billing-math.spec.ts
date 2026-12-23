import { computeTotals } from '../common/money.js';
import {
  balanceDue,
  buildInvoiceLines,
  discountAmount,
  discountUnavailableReason,
  formatMoney,
  invoiceStatusFor,
  refundableAmount,
} from './billing-math.js';
import { dateRange, dayBoundary, optionalBoundary } from './billing-db.js';

describe('discountAmount', () => {
  it('takes a percentage of the bill', () => {
    expect(discountAmount({ type: 'PERCENT', value: 10 }, 1500)).toBe(150);
  });

  it('caps percentage discounts at maxDiscount', () => {
    expect(discountAmount({ type: 'PERCENT', value: 10, maxDiscount: 100 }, 1500)).toBe(100);
    expect(discountAmount({ type: 'PERCENT', value: 10, maxDiscount: 500 }, 1500)).toBe(150);
  });

  it('applies flat discounts as-is and ignores maxDiscount for them', () => {
    expect(discountAmount({ type: 'FLAT', value: 300, maxDiscount: 100 }, 1000)).toBe(300);
  });

  it('never exceeds the bill', () => {
    expect(discountAmount({ type: 'FLAT', value: 800 }, 500)).toBe(500);
    expect(discountAmount({ type: 'PERCENT', value: 150 }, 500)).toBe(500);
  });

  it('is zero for an empty bill or a zero value', () => {
    expect(discountAmount({ type: 'PERCENT', value: 10 }, 0)).toBe(0);
    expect(discountAmount({ type: 'FLAT', value: 0 }, 100)).toBe(0);
  });

  it('rounds to two decimals', () => {
    // 99.99 × 12.5 % = 12.49875
    expect(discountAmount({ type: 'PERCENT', value: 12.5 }, 99.99)).toBe(12.5);
  });
});

describe('discountUnavailableReason', () => {
  const base = {
    code: 'SAVE10',
    isActive: true,
    validFrom: null,
    validTo: null,
    usageLimit: null,
    usedCount: 0,
  };
  const now = new Date('2026-06-15T12:00:00Z');

  it('accepts an active, unlimited code', () => {
    expect(discountUnavailableReason(base, now)).toBeNull();
  });

  it('rejects inactive codes', () => {
    expect(discountUnavailableReason({ ...base, isActive: false }, now)).toMatch(/not active/);
  });

  it('respects the validity window', () => {
    expect(discountUnavailableReason({ ...base, validFrom: new Date('2026-07-01') }, now)).toMatch(/not valid yet/);
    expect(discountUnavailableReason({ ...base, validTo: new Date('2026-06-01') }, now)).toMatch(/expired/);
    expect(
      discountUnavailableReason({ ...base, validFrom: new Date('2026-06-01'), validTo: new Date('2026-06-30') }, now),
    ).toBeNull();
  });

  it('rejects codes that reached their usage limit', () => {
    expect(discountUnavailableReason({ ...base, usageLimit: 5, usedCount: 5 }, now)).toMatch(/usage limit/);
    expect(discountUnavailableReason({ ...base, usageLimit: 5, usedCount: 4 }, now)).toBeNull();
  });
});

describe('invoiceStatusFor', () => {
  it('is ISSUED with nothing paid', () => expect(invoiceStatusFor(1000, 0)).toBe('ISSUED'));
  it('is PARTIALLY_PAID with part paid', () => expect(invoiceStatusFor(1000, 400)).toBe('PARTIALLY_PAID'));
  it('is PAID when fully paid', () => expect(invoiceStatusFor(1000, 1000)).toBe('PAID'));
  it('treats a zero-total invoice as PAID', () => expect(invoiceStatusFor(0, 0)).toBe('PAID'));
  it('is not fooled by float drift', () => expect(invoiceStatusFor(0.3, 0.1 + 0.2)).toBe('PAID'));
});

describe('balanceDue / refundableAmount', () => {
  it('computes what is left to pay, never negative', () => {
    expect(balanceDue(1652, 652)).toBe(1000);
    expect(balanceDue(100, 150)).toBe(0);
  });

  it('computes what is left to refund on a payment', () => {
    expect(refundableAmount(1000, 400)).toBe(600);
    expect(refundableAmount(1000, 1000)).toBe(0);
  });
});

describe('buildInvoiceLines', () => {
  it('puts labour before parts and totals each section', () => {
    const { lines, labourTotal, partsTotal } = buildInvoiceLines(
      [{ description: 'Periodic service', hours: 2, rate: 500, amount: 1000 }],
      [
        { partName: 'Oil filter', partCode: 'OF-110', quantity: 1, unitPrice: 350 },
        { partName: 'Engine oil 1L', partCode: 'EO-5W30', quantity: 4, unitPrice: 612.5 },
      ],
    );
    expect(lines.map((l) => l.type)).toEqual(['LABOUR', 'PART', 'PART']);
    expect(lines[1]).toMatchObject({ description: 'Oil filter (OF-110)', quantity: 1, unitPrice: 350, amount: 350 });
    expect(lines[2].amount).toBe(2450);
    expect(labourTotal).toBe(1000);
    expect(partsTotal).toBe(2800);
  });

  it('uses the approved labour amount from the job line', () => {
    const { lines } = buildInvoiceLines([{ description: 'Package', hours: 1, rate: 2499, amount: 2499 }], []);
    expect(lines[0].amount).toBe(2499);
  });

  it('feeds computeTotals for the final bill (discount before tax)', () => {
    const { lines } = buildInvoiceLines(
      [{ description: 'Labour', hours: 2, rate: 500, amount: 1000 }],
      [{ partName: 'Filter', partCode: 'F1', quantity: 2, unitPrice: 250 }],
    );
    const discount = discountAmount({ type: 'PERCENT', value: 10, maxDiscount: 100 }, 1500);
    expect(computeTotals(lines.map((l) => l.amount), discount, 18)).toEqual({
      subtotal: 1500,
      discount: 100,
      taxRate: 18,
      taxAmount: 252,
      totalAmount: 1652,
    });
  });
});

describe('date helpers', () => {
  it('expands a date-only value to the whole local day', () => {
    const start = dayBoundary('2026-03-10', 'start');
    const end = dayBoundary('2026-03-10', 'end');
    expect(start.getHours()).toBe(0);
    expect(end.getHours()).toBe(23);
    expect(end.getMilliseconds()).toBe(999);
  });

  it('keeps full timestamps unchanged', () => {
    expect(dayBoundary('2026-03-10T05:30:00.000Z', 'end').toISOString()).toBe('2026-03-10T05:30:00.000Z');
  });

  it('builds inclusive ranges', () => {
    expect(dateRange()).toBeUndefined();
    const r = dateRange('2026-03-01', '2026-03-31');
    expect(r?.gte).toBeInstanceOf(Date);
    expect(r?.lte).toBeInstanceOf(Date);
    expect(dateRange(undefined, '2026-03-31')?.gte).toBeUndefined();
  });

  it('distinguishes leave-unchanged from clear', () => {
    expect(optionalBoundary(undefined, 'start')).toBeUndefined();
    expect(optionalBoundary(null, 'start')).toBeNull();
    expect(optionalBoundary('2026-01-01', 'start')).toBeInstanceOf(Date);
  });
});

describe('formatMoney', () => {
  it('formats rupees', () => {
    expect(formatMoney(1652, 'INR')).toContain('1,652.00');
  });

  it('falls back for unknown currency codes', () => {
    expect(formatMoney(10, 'NOT-A-CODE')).toBe('NOT-A-CODE 10.00');
  });
});
