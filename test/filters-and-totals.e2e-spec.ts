import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { assertE2eDatabase } from './e2e-db.js';

// GET /vehicles?fuelType, GET /payments/summary, GET /payments/refunds/summary
// and clearing optional values with `null` on PATCH /vehicles/:id and /purchases/:id.

type Method = 'get' | 'post' | 'patch';
type Role = 'admin' | 'advisor' | 'accountant' | 'mechanic';
type Query = Record<string, string | number>;

interface Meta {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

interface VehicleRow {
  id: string;
  registrationNumber: string;
  type: string;
  brand: string;
  model: string;
  variant: string | null;
  manufacturingYear: number | null;
  color: string | null;
  fuelType: string | null;
  transmission: string | null;
  currentMileage: number | null;
  vin: string | null;
  engineNumber: string | null;
  registrationDate: string | null;
  insuranceProvider: string | null;
  insuranceExpiry: string | null;
  customerId: string;
}

interface PaymentRow {
  id: string;
  status: string;
  method: string;
  amount: number;
  refundedAmount: number;
}

interface RefundRow {
  id: string;
  amount: number;
}

interface MethodTotal {
  method: string;
  amount: number;
  count: number;
}

interface PaymentSummary {
  count: number;
  collected: number;
  refunded: number;
  net: number;
  byMethod: MethodTotal[];
}

interface RefundSummary {
  count: number;
  amount: number;
}

interface PurchaseOrderView {
  id: string;
  status: string;
  expectedAt: string | null;
  notes: string | null;
  totalAmount: number;
  items: { partId: string; quantity: number }[];
}

const PASSWORD = 'Passw0rd!e2e';

let app: INestApplication<App>;
let prisma: PrismaService;
const tokens: Record<Role, string> = { admin: '', advisor: '', accountant: '', mechanic: '' };
const ids: Record<string, string> = {};

function call(method: Method, path: string, token?: string, body?: object, query?: Query) {
  let req = request(app.getHttpServer())[method](`/api${path}`);
  if (token) req = req.set('Authorization', `Bearer ${token}`);
  if (query) req = req.query(query);
  if (body !== undefined) req = req.send(body);
  return req;
}

const get = (path: string, token: string | undefined, query?: Query) => call('get', path, token, undefined, query);

function ok<T>(res: request.Response): T {
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`${res.request.method} ${res.request.url} → ${res.status}: ${JSON.stringify(res.body)}`);
  }
  expect(res.body.success).toBe(true);
  return res.body.data as T;
}

function fails(res: request.Response, ...statuses: number[]) {
  expect(statuses, `${res.request.method} ${res.request.url} → ${res.status}: ${JSON.stringify(res.body)}`).toContain(
    res.status,
  );
  expect(res.body.success).toBe(false);
  expect(typeof res.body.message).toBe('string');
}

/** A paginated list response: the rows plus meta. */
function page<T>(res: request.Response): { rows: T[]; meta: Meta } {
  const rows = ok<T[]>(res);
  expect(Array.isArray(rows)).toBe(true);
  return { rows, meta: (res.body as { meta: Meta }).meta };
}

async function login(email: string) {
  return ok<{ token: string }>(await call('post', '/auth/login', undefined, { email, password: PASSWORD })).token;
}

async function cleanDatabase() {
  assertE2eDatabase();
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename::text AS tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length > 0) {
    await prisma.$executeRawUnsafe(
      `TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`,
    );
  }
}

async function seedStaff() {
  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  const mk = (name: string, email: string, role: 'ADMIN' | 'SERVICE_ADVISOR' | 'ACCOUNTANT' | 'MECHANIC') =>
    prisma.user.create({ data: { name, email, role, passwordHash } });
  await mk('Totals Admin', 'admin@totals.e2e.test', 'ADMIN');
  await mk('Totals Advisor', 'advisor@totals.e2e.test', 'SERVICE_ADVISOR');
  await mk('Totals Accountant', 'accountant@totals.e2e.test', 'ACCOUNTANT');
  const mechanic = await mk('Totals Mechanic', 'mechanic@totals.e2e.test', 'MECHANIC');
  await prisma.mechanic.create({ data: { name: mechanic.name, phone: '9000000101', userId: mechanic.id } });
}

function addDays(d: Date, days: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + days);
  return r;
}

/** Local calendar day as YYYY-MM-DD (what the API's from/to filters take). */
function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const daysAgo = (n: number) => addDays(new Date(), -n);
const cents = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const sum = (values: number[]) => cents(values.reduce((s, v) => s + v, 0));
const regs = (rows: VehicleRow[]) => rows.map((v) => v.registrationNumber).sort();

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = configureApp(moduleRef.createNestApplication()) as INestApplication<App>;
  await app.init();
  prisma = app.get(PrismaService);
  await cleanDatabase();
  await seedStaff();
  tokens.admin = await login('admin@totals.e2e.test');
  tokens.advisor = await login('advisor@totals.e2e.test');
  tokens.accountant = await login('accountant@totals.e2e.test');
  tokens.mechanic = await login('mechanic@totals.e2e.test');

  // Two owners, five vehicles: Petrol in two spellings, Electric, Diesel and one without a fuel type.
  const swift = ok<VehicleRow>(
    await call('post', '/vehicles/register', tokens.advisor, {
      customer: { name: 'Lakshmi Narayanan', email: 'lakshmi.n@example.com', phone: '9849011111', city: 'Hyderabad' },
      vehicle: {
        registrationNumber: 'TS09EA1234',
        type: 'CAR',
        brand: 'Maruti Suzuki',
        model: 'Swift',
        fuelType: 'Petrol',
        transmission: 'Manual',
        currentMileage: 18_400,
      },
    }),
  );
  ids.lakshmi = swift.customerId;
  ids.swift = swift.id;
  ids.creta = ok<VehicleRow>(
    await call('post', '/vehicles', tokens.advisor, {
      customerId: ids.lakshmi,
      registrationNumber: 'TS10FB5678',
      type: 'SUV',
      brand: 'Hyundai',
      model: 'Creta',
      fuelType: 'PETROL',
    }),
  ).id;
  const nexon = ok<VehicleRow>(
    await call('post', '/vehicles/register', tokens.advisor, {
      customer: { name: 'Farhan Qureshi', email: 'farhan.q@example.com', phone: '9849022222', city: 'Bengaluru' },
      vehicle: { registrationNumber: 'KA05MN4321', type: 'SUV', brand: 'Tata', model: 'Nexon EV', fuelType: 'Electric' },
    }),
  );
  ids.farhan = nexon.customerId;
  ids.nexon = nexon.id;
  ids.thar = ok<VehicleRow>(
    await call('post', '/vehicles', tokens.advisor, {
      customerId: ids.farhan,
      registrationNumber: 'MH12PQ8765',
      type: 'SUV',
      brand: 'Mahindra',
      model: 'Thar',
      fuelType: 'Diesel',
    }),
  ).id;
  ids.activa = ok<VehicleRow>(
    await call('post', '/vehicles', tokens.advisor, {
      customerId: ids.farhan,
      registrationNumber: 'TS07GH2468',
      type: 'SCOOTER',
      brand: 'Honda',
      model: 'Activa 6G',
    }),
  ).id;
});

afterAll(async () => {
  await app?.close();
});

describe('GET /vehicles?fuelType', () => {
  const list = async (query: Query) => page<VehicleRow>(await get('/vehicles', tokens.advisor, { limit: 100, ...query }));

  it('matches the fuel type case-insensitively, whatever case was stored', async () => {
    for (const fuelType of ['petrol', 'PETROL', 'Petrol', 'pEtRoL']) {
      const { rows, meta } = await list({ fuelType });
      expect(regs(rows)).toEqual(['TS09EA1234', 'TS10FB5678']);
      expect(meta.total).toBe(2);
    }
    const diesel = await list({ fuelType: 'diesel' });
    expect(regs(diesel.rows)).toEqual(['MH12PQ8765']);
    expect(diesel.rows[0].fuelType).toBe('Diesel');
  });

  it('trims the value and treats a blank one as no filter', async () => {
    expect(regs((await list({ fuelType: '  electric ' })).rows)).toEqual(['KA05MN4321']);
    const all = await list({});
    const blank = await list({ fuelType: '   ' });
    expect(blank.meta.total).toBe(all.meta.total);
    expect(all.meta.total).toBe(5);
  });

  it('is an exact match, not a substring search', async () => {
    for (const fuelType of ['Petro', 'etrol', 'Electric Hybrid', 'CNG']) {
      const { rows, meta } = await list({ fuelType });
      expect(rows).toEqual([]);
      expect(meta.total).toBe(0);
    }
  });

  it('combines with search, type and owner', async () => {
    expect(regs((await list({ fuelType: 'electric', search: 'nexon' })).rows)).toEqual(['KA05MN4321']);
    expect((await list({ fuelType: 'electric', search: 'swift' })).meta.total).toBe(0);
    // search also covers the owner's name
    expect(regs((await list({ fuelType: 'petrol', search: 'lakshmi' })).rows)).toEqual(['TS09EA1234', 'TS10FB5678']);
    expect(regs((await list({ fuelType: 'petrol', type: 'SUV' })).rows)).toEqual(['TS10FB5678']);
    expect((await list({ fuelType: 'petrol', customerId: ids.farhan })).meta.total).toBe(0);
    expect(regs((await list({ fuelType: 'diesel', customerId: ids.farhan })).rows)).toEqual(['MH12PQ8765']);
  });

  it('paginates the filtered rows and reports the filtered total in meta', async () => {
    const first = await list({ fuelType: 'petrol', limit: 1, page: 1 });
    const second = await list({ fuelType: 'petrol', limit: 1, page: 2 });
    const third = await list({ fuelType: 'petrol', limit: 1, page: 3 });
    expect(first.meta).toEqual({ total: 2, page: 1, limit: 1, totalPages: 2 });
    expect(second.meta).toEqual({ total: 2, page: 2, limit: 1, totalPages: 2 });
    expect(third.rows).toEqual([]);
    expect(regs([...first.rows, ...second.rows])).toEqual(['TS09EA1234', 'TS10FB5678']);
  });

  it('validates the parameter: at most 30 characters, a single string', async () => {
    expect((await list({ fuelType: 'x'.repeat(30) })).meta.total).toBe(0);
    const tooLong = await get('/vehicles', tokens.advisor, { fuelType: 'x'.repeat(31) });
    fails(tooLong, 400);
    expect(tooLong.body.message).toContain('fuelType');
    fails(await call('get', '/vehicles?fuelType=Petrol&fuelType=Diesel', tokens.advisor), 400);
  });

  it('treats LIKE wildcards in the value literally', async () => {
    // An unusual stored value containing a LIKE wildcard still matches only itself.
    ok(
      await call('post', '/vehicles', tokens.advisor, {
        customerId: ids.farhan,
        registrationNumber: 'KA01ZZ0001',
        type: 'CAR',
        brand: 'Maruti Suzuki',
        model: 'Ertiga',
        fuelType: 'Petrol_CNG',
      }),
    );
    expect(regs((await list({ fuelType: 'petrol_cng' })).rows)).toEqual(['KA01ZZ0001']);
    for (const fuelType of ['%', '_', 'P_trol', 'Petrol%', 'petrol%cng', '\\']) {
      const { rows, meta } = await list({ fuelType });
      expect(rows, `fuelType=${fuelType}`).toEqual([]);
      expect(meta.total).toBe(0);
    }
  });
});

describe('GET /payments/summary and /payments/refunds/summary', () => {
  const year = new Date().getFullYear();

  /** A finished job card with an issued invoice (the long job-card flow is covered by workflow.e2e-spec). */
  async function issuedInvoice(vehicleId: string, n: number, total: number, issuedDaysAgo: number) {
    const issuedAt = daysAgo(issuedDaysAgo);
    const order = await prisma.serviceOrder.create({
      data: {
        orderNumber: `JC-${year}-0090${n}`,
        complaint: 'Periodic service and general check-up',
        status: 'READY_FOR_DELIVERY',
        vehicleId,
        laborCost: total,
        createdAt: addDays(issuedAt, -1),
        actualCompletionAt: issuedAt,
      },
    });
    return prisma.invoice.create({
      data: {
        invoiceNumber: `INV-${year}-0090${n}`,
        status: 'ISSUED',
        labourTotal: total,
        subtotal: total,
        totalAmount: total,
        issuedAt,
        dueAt: addDays(issuedAt, 7),
        serviceOrderId: order.id,
      },
    });
  }

  async function pay(invoiceId: string, amount: number, method: string, transactionId?: string) {
    const body = { invoiceId, amount, method, idempotencyKey: randomUUID(), ...(transactionId && { transactionId }) };
    return ok<PaymentRow>(await call('post', '/payments', tokens.accountant, body));
  }

  async function refund(paymentId: string, amount: number, reason: string) {
    return ok<RefundRow>(await call('post', `/payments/${paymentId}/refund`, tokens.accountant, { amount, reason }));
  }

  /** The summary equals the expectation and agrees with GET /payments for the same filters. */
  async function expectSummary(query: Query, expected: PaymentSummary) {
    const summary = ok<PaymentSummary>(await get('/payments/summary', tokens.accountant, query));
    expect(summary).toEqual(expected);

    const { rows, meta } = page<PaymentRow>(await get('/payments', tokens.accountant, { ...query, limit: 100 }));
    expect(meta.total).toBe(summary.count);
    const collectedRows = rows.filter((p) => p.status === 'COMPLETED' || p.status === 'REFUNDED');
    expect(sum(collectedRows.map((p) => p.amount))).toBe(summary.collected);
    expect(sum(collectedRows.map((p) => p.refundedAmount))).toBe(summary.refunded);
  }

  async function expectRefundSummary(query: Query, expected: RefundSummary) {
    const summary = ok<RefundSummary>(await get('/payments/refunds/summary', tokens.accountant, query));
    expect(summary).toEqual(expected);
    const { rows, meta } = page<RefundRow>(await get('/payments/refunds', tokens.accountant, { ...query, limit: 100 }));
    expect(meta.total).toBe(summary.count);
    expect(sum(rows.map((r) => r.amount))).toBe(summary.amount);
  }

  const ALL: PaymentSummary = {
    count: 5,
    collected: 5700.75,
    refunded: 1700.1,
    net: 4000.65,
    byMethod: [
      { method: 'UPI', amount: 4200.5, count: 2 },
      { method: 'CASH', amount: 1500.25, count: 1 },
    ],
  };
  const OLDER_PAIR: PaymentSummary = {
    count: 2,
    collected: 4500.75,
    refunded: 500.1,
    net: 4000.65,
    byMethod: [
      { method: 'UPI', amount: 3000.5, count: 1 },
      { method: 'CASH', amount: 1500.25, count: 1 },
    ],
  };
  const EMPTY: PaymentSummary = { count: 0, collected: 0, refunded: 0, net: 0, byMethod: [] };

  beforeAll(async () => {
    // Invoice A (Lakshmi's Swift): ₹1500.25 cash + ₹3000.50 UPI 12 days ago, ₹500.10 of the UPI refunded 10 days ago.
    // Invoice B (Lakshmi's Creta): ₹1200 UPI today, refunded in full today; a ₹999.99 cash payment still PENDING.
    // Invoice C (Farhan's Nexon): one FAILED ₹450 UPI attempt.
    const a = await issuedInvoice(ids.swift, 1, 5000, 14);
    const b = await issuedInvoice(ids.creta, 2, 1200, 1);
    const c = await issuedInvoice(ids.nexon, 3, 2000, 1);
    ids.invoiceA = a.id;
    ids.invoiceANumber = a.invoiceNumber;
    ids.invoiceB = b.id;
    ids.invoiceC = c.id;

    ids.p1 = (await pay(a.id, 1500.25, 'CASH')).id;
    ids.p2 = (await pay(a.id, 3000.5, 'UPI', 'UPI-4411-2290')).id;
    ids.r1 = (await refund(ids.p2, 500.1, 'Overcharged for wheel alignment')).id;
    ids.p3 = (await pay(b.id, 1200, 'UPI', 'UPI-7730-1185')).id;
    ids.r2 = (await refund(ids.p3, 1200, 'Customer cancelled the job; full refund')).id;

    await prisma.payment.updateMany({
      where: { id: { in: [ids.p1, ids.p2] } },
      data: { paidAt: daysAgo(12), createdAt: daysAgo(12) },
    });
    await prisma.refund.update({ where: { id: ids.r1 }, data: { createdAt: daysAgo(10) } });
    await prisma.payment.create({
      data: {
        paymentNumber: `PAY-${year}-00901`,
        invoiceId: b.id,
        amount: 999.99,
        method: 'CASH',
        status: 'PENDING',
        notes: 'Cash at the front desk awaiting reconciliation',
        receivedBy: 'Totals Accountant',
      },
    });
    await prisma.payment.create({
      data: {
        paymentNumber: `PAY-${year}-00902`,
        invoiceId: c.id,
        amount: 450,
        method: 'UPI',
        status: 'FAILED',
        transactionId: 'UPI-9902-5521',
        notes: 'UPI collect request declined by the bank',
        receivedBy: 'Totals Accountant',
      },
    });

    // The fixtures are what the scenario says they are.
    const statuses = await prisma.payment.findMany({ select: { status: true }, orderBy: { status: 'asc' } });
    expect(statuses.map((p) => p.status).sort()).toEqual(['COMPLETED', 'COMPLETED', 'FAILED', 'PENDING', 'REFUNDED']);
  });

  it('totals every payment: count of any status, money of COMPLETED/REFUNDED, byMethod largest first', async () => {
    await expectSummary({}, ALL);
  });

  it('applies the method filter', async () => {
    await expectSummary(
      { method: 'UPI' },
      { count: 3, collected: 4200.5, refunded: 1700.1, net: 2500.4, byMethod: [{ method: 'UPI', amount: 4200.5, count: 2 }] },
    );
    await expectSummary(
      { method: 'CASH' },
      { count: 2, collected: 1500.25, refunded: 0, net: 1500.25, byMethod: [{ method: 'CASH', amount: 1500.25, count: 1 }] },
    );
    await expectSummary({ method: 'CARD' }, EMPTY);
  });

  it('applies the status filter', async () => {
    await expectSummary({ status: 'COMPLETED' }, OLDER_PAIR);
    await expectSummary(
      { status: 'REFUNDED' },
      { count: 1, collected: 1200, refunded: 1200, net: 0, byMethod: [{ method: 'UPI', amount: 1200, count: 1 }] },
    );
    await expectSummary({ status: 'PENDING' }, { ...EMPTY, count: 1 });
    await expectSummary({ status: 'FAILED' }, { ...EMPTY, count: 1 });
  });

  it('applies the from/to filters on the payment date (inclusive days)', async () => {
    await expectSummary(
      { from: dayKey(daysAgo(3)) },
      { count: 1, collected: 1200, refunded: 1200, net: 0, byMethod: [{ method: 'UPI', amount: 1200, count: 1 }] },
    );
    await expectSummary({ to: dayKey(daysAgo(5)) }, OLDER_PAIR);
    await expectSummary({ from: dayKey(daysAgo(12)), to: dayKey(daysAgo(12)) }, OLDER_PAIR);
    await expectSummary({ from: dayKey(daysAgo(30)), to: dayKey(daysAgo(20)) }, EMPTY);
  });

  it('applies the search filter (invoice number, transaction id, customer name)', async () => {
    await expectSummary({ search: ids.invoiceANumber }, OLDER_PAIR);
    await expectSummary(
      { search: 'upi-4411' },
      { count: 1, collected: 3000.5, refunded: 500.1, net: 2500.4, byMethod: [{ method: 'UPI', amount: 3000.5, count: 1 }] },
    );
    await expectSummary({ search: 'Farhan' }, { ...EMPTY, count: 1 });
    await expectSummary({ search: 'lakshmi' }, { ...ALL, count: 4 });
  });

  it('applies the invoice filter and combinations', async () => {
    await expectSummary(
      { invoiceId: ids.invoiceB },
      { count: 2, collected: 1200, refunded: 1200, net: 0, byMethod: [{ method: 'UPI', amount: 1200, count: 1 }] },
    );
    await expectSummary({ invoiceId: ids.invoiceC }, { ...EMPTY, count: 1 });
    await expectSummary(
      { method: 'UPI', status: 'COMPLETED' },
      { count: 1, collected: 3000.5, refunded: 500.1, net: 2500.4, byMethod: [{ method: 'UPI', amount: 3000.5, count: 1 }] },
    );
    await expectSummary({ method: 'CASH', status: 'REFUNDED' }, EMPTY);
  });

  it('totals refunds with the refund list filters', async () => {
    await expectRefundSummary({}, { count: 2, amount: 1700.1 });
    await expectRefundSummary({ paymentId: ids.p2 }, { count: 1, amount: 500.1 });
    await expectRefundSummary({ paymentId: ids.p1 }, { count: 0, amount: 0 });
    await expectRefundSummary({ search: 'cancelled' }, { count: 1, amount: 1200 });
    await expectRefundSummary({ search: 'Lakshmi' }, { count: 2, amount: 1700.1 });
    await expectRefundSummary({ from: dayKey(daysAgo(3)) }, { count: 1, amount: 1200 });
    await expectRefundSummary({ to: dayKey(daysAgo(5)) }, { count: 1, amount: 500.1 });
    await expectRefundSummary({ search: 'no such refund' }, { count: 0, amount: 0 });
  });

  it('requires billing.read: a mechanic gets 403, staff with billing.read get the totals', async () => {
    fails(await get('/payments/summary', tokens.mechanic), 403);
    fails(await get('/payments/refunds/summary', tokens.mechanic), 403);
    fails(await get('/payments/summary', undefined), 401);
    fails(await get('/payments/refunds/summary', undefined), 401);
    expect(ok<PaymentSummary>(await get('/payments/summary', tokens.advisor))).toEqual(ALL);
    expect(ok<RefundSummary>(await get('/payments/refunds/summary', tokens.admin))).toEqual({ count: 2, amount: 1700.1 });
  });

  it('routes /summary and /refunds/summary ahead of /payments/:id', async () => {
    const res = await get('/payments/summary', tokens.accountant);
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('meta');
    expect(Object.keys(res.body.data).sort()).toEqual(['byMethod', 'collected', 'count', 'net', 'refunded']);
    expect(Object.keys(ok<RefundSummary>(await get('/payments/refunds/summary', tokens.accountant))).sort()).toEqual([
      'amount',
      'count',
    ]);
    expect(ok<PaymentRow>(await get(`/payments/${ids.p1}`, tokens.accountant)).id).toBe(ids.p1);
    fails(await get(`/payments/${randomUUID()}`, tokens.accountant), 404);
    fails(await get('/payments/summaries', tokens.accountant), 400);
  });

  it('validates the filters and accepts no paging parameters', async () => {
    const paymentQueries: Query[] = [
      { page: 1 },
      { limit: 10 },
      { sortOrder: 'asc' },
      { method: 'BITCOIN' },
      { status: 'LOST' },
      { from: 'yesterday' },
      { invoiceId: 'INV-1' },
    ];
    for (const query of paymentQueries) {
      fails(await get('/payments/summary', tokens.accountant, query), 400);
    }
    const refundQueries: Query[] = [{ page: 2 }, { paymentId: 'abc' }, { to: 'soon' }];
    for (const query of refundQueries) {
      fails(await get('/payments/refunds/summary', tokens.accountant, query), 400);
    }
  });
});

describe('PATCH null clears optional values', () => {
  describe('PATCH /vehicles/:id', () => {
    const FULL = {
      registrationNumber: 'AP39CD9012',
      type: 'CAR',
      brand: 'Honda',
      model: 'City',
      variant: 'VX CVT',
      manufacturingYear: 2021,
      color: 'Platinum White',
      fuelType: 'Petrol',
      transmission: 'Automatic',
      currentMileage: 25_000,
      vin: 'MAKGM6530MN100123',
      engineNumber: 'L15ZF1234567',
      registrationDate: '2021-03-15',
      insuranceProvider: 'ICICI Lombard',
      insuranceExpiry: '2027-03-14',
    };
    const patch = (body: object, id = ids.city) => call('patch', `/vehicles/${id}`, tokens.advisor, body);
    const reload = async (id = ids.city) => ok<VehicleRow>(await get(`/vehicles/${id}`, tokens.advisor));

    beforeAll(async () => {
      const created = ok<VehicleRow>(await call('post', '/vehicles', tokens.advisor, { ...FULL, customerId: ids.lakshmi }));
      ids.city = created.id;
      expect(created.registrationDate).toBe('2021-03-15T00:00:00.000Z');
      expect(created.insuranceExpiry).toBe('2027-03-14T00:00:00.000Z');
    });

    it('clears registrationDate and insuranceExpiry with null; omitted fields are unchanged', async () => {
      const updated = ok<VehicleRow>(await patch({ registrationDate: null, insuranceExpiry: null }));
      expect(updated.registrationDate).toBeNull();
      expect(updated.insuranceExpiry).toBeNull();

      const stored = await reload();
      expect(stored).toMatchObject({
        registrationDate: null,
        insuranceExpiry: null,
        registrationNumber: FULL.registrationNumber,
        brand: 'Honda',
        model: 'City',
        variant: 'VX CVT',
        fuelType: 'Petrol',
        insuranceProvider: 'ICICI Lombard',
        currentMileage: 25_000,
        vin: FULL.vin,
      });
      const row = await prisma.vehicle.findUniqueOrThrow({ where: { id: ids.city } });
      expect(row.registrationDate).toBeNull();
      expect(row.insuranceExpiry).toBeNull();
    });

    it('clears optional text and number fields with null', async () => {
      expect((await get('/vehicles', tokens.advisor, { fuelType: 'petrol', search: 'City' })).body.meta.total).toBe(1);

      ok(
        await patch({
          variant: null,
          manufacturingYear: null,
          color: null,
          fuelType: null,
          transmission: null,
          vin: null,
          engineNumber: null,
          insuranceProvider: null,
        }),
      );

      expect(await reload()).toMatchObject({
        variant: null,
        manufacturingYear: null,
        color: null,
        fuelType: null,
        transmission: null,
        vin: null,
        engineNumber: null,
        insuranceProvider: null,
        // untouched
        registrationNumber: FULL.registrationNumber,
        type: 'CAR',
        brand: 'Honda',
        model: 'City',
        currentMileage: 25_000,
        customerId: ids.lakshmi,
      });
      // A cleared fuel type no longer matches the filter.
      expect((await get('/vehicles', tokens.advisor, { fuelType: 'petrol', search: 'City' })).body.meta.total).toBe(0);
    });

    it('sets values again and leaves the cleared fields that were not sent alone', async () => {
      ok(await patch({ registrationDate: '2021-03-20', color: 'Lunar Silver' }));
      expect(await reload()).toMatchObject({
        registrationDate: '2021-03-20T00:00:00.000Z',
        color: 'Lunar Silver',
        insuranceExpiry: null,
        variant: null,
        vin: null,
      });
    });

    it('rejects null for required fields and wrong types, changing nothing', async () => {
      const before = await reload();
      for (const body of [
        { brand: null },
        { model: null },
        { registrationNumber: null },
        { type: null },
        { customerId: null },
        { registrationDate: 'some day' },
        { insuranceExpiry: 20270314 },
        { manufacturingYear: 'new' },
        { color: 7 },
      ]) {
        fails(await patch(body), 400);
      }
      expect(await reload()).toEqual(before);
    });

    it('refuses to clear a recorded mileage but allows null while none is recorded', async () => {
      const res = await patch({ currentMileage: null });
      fails(res, 400);
      expect(res.body.message).toBe('The recorded mileage cannot be cleared');
      expect((await reload()).currentMileage).toBe(25_000);
      fails(await patch({ currentMileage: 24_000 }), 400);

      // The Activa was registered without an odometer reading.
      expect(ok<VehicleRow>(await patch({ currentMileage: null }, ids.activa)).currentMileage).toBeNull();
      expect(ok<VehicleRow>(await patch({ currentMileage: 1_200 }, ids.activa)).currentMileage).toBe(1_200);
    });
  });

  describe('PATCH /purchases/:id', () => {
    const patch = (body: object) => call('patch', `/purchases/${ids.po}`, tokens.accountant, body);
    const reload = async () => ok<PurchaseOrderView>(await get(`/purchases/${ids.po}`, tokens.accountant));

    beforeAll(async () => {
      const part = await prisma.part.create({
        data: { partName: 'Brake Pad Set (Front)', partCode: 'BP-HC-F01', partPrice: 2450, costPrice: 1650, minimumStock: 4 },
      });
      ids.part = part.id;
      const supplier = ok<{ id: string }>(
        await call('post', '/suppliers', tokens.accountant, {
          name: 'Sri Venkateswara Auto Parts',
          contactPerson: 'Ramesh',
          phone: '9848012345',
        }),
      );
      const po = ok<PurchaseOrderView>(
        await call('post', '/purchases', tokens.accountant, {
          supplierId: supplier.id,
          expectedAt: '2027-01-15',
          notes: 'Two Creta jobs waiting for pads',
          items: [{ partId: part.id, quantity: 4, unitCost: 1650 }],
        }),
      );
      ids.po = po.id;
      expect(po.status).toBe('DRAFT');
      expect(po.expectedAt).toBe('2027-01-15T00:00:00.000Z');
    });

    it('clears expectedAt with null and leaves the rest of the draft unchanged', async () => {
      const updated = ok<PurchaseOrderView>(await patch({ expectedAt: null }));
      expect(updated.expectedAt).toBeNull();
      expect(updated).toMatchObject({ status: 'DRAFT', notes: 'Two Creta jobs waiting for pads', totalAmount: 6600 });
      expect(updated.items).toEqual([expect.objectContaining({ partId: ids.part, quantity: 4 })]);
      expect((await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: ids.po } })).expectedAt).toBeNull();
    });

    it('keeps expectedAt cleared when other fields are edited, and can set it again', async () => {
      expect(ok<PurchaseOrderView>(await patch({ notes: 'Deliver to bay 2' }))).toMatchObject({
        expectedAt: null,
        notes: 'Deliver to bay 2',
      });
      expect(ok<PurchaseOrderView>(await patch({ expectedAt: '2027-01-20' })).expectedAt).toBe('2027-01-20T00:00:00.000Z');
      expect((await reload()).notes).toBe('Deliver to bay 2');
    });

    it('still rejects a wrong type for expectedAt', async () => {
      fails(await patch({ expectedAt: 'tomorrow' }), 400);
      fails(await patch({ expectedAt: 20270120 }), 400);
      expect((await reload()).expectedAt).toBe('2027-01-20T00:00:00.000Z');
    });

    it('only drafts are editable, also for clearing', async () => {
      expect(ok<PurchaseOrderView>(await call('post', `/purchases/${ids.po}/order`, tokens.accountant)).status).toBe('ORDERED');
      const res = await patch({ expectedAt: null });
      fails(res, 400);
      expect(res.body.message).toContain('Only draft purchase orders can be edited');
      expect((await reload()).expectedAt).toBe('2027-01-20T00:00:00.000Z');
    });
  });
});
