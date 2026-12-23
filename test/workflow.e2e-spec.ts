import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { assertE2eDatabase } from './e2e-db.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';

const PASSWORD = 'Passw0rd!e2e';

let app: INestApplication<App>;
let prisma: PrismaService;
const tokens: Record<'admin' | 'advisor' | 'accountant' | 'mech1' | 'mech2', string> = {
  admin: '',
  advisor: '',
  accountant: '',
  mech1: '',
  mech2: '',
};
const ids: Record<string, string> = {};

function call(method: Method, path: string, token?: string, body?: unknown) {
  let req = request(app.getHttpServer())[method](`/api${path}`);
  if (token) req = req.set('Authorization', `Bearer ${token}`);
  if (body !== undefined) req = req.send(body as object);
  return req;
}

function ok<T = any>(res: request.Response): T {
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

async function login(email: string, password = PASSWORD) {
  return ok<{ token: string; user: any }>(await call('post', '/auth/login', undefined, { email, password })).token;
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
  await mk('E2E Admin', 'admin@e2e.test', 'ADMIN');
  await mk('E2E Advisor', 'advisor@e2e.test', 'SERVICE_ADVISOR');
  await mk('E2E Accountant', 'accountant@e2e.test', 'ACCOUNTANT');
  const m1 = await mk('Ravi Mechanic', 'mech1@e2e.test', 'MECHANIC');
  const m2 = await mk('Suresh Mechanic', 'mech2@e2e.test', 'MECHANIC');
  ids.mechanic1 = (await prisma.mechanic.create({ data: { name: m1.name, phone: '9000000001', userId: m1.id } })).id;
  ids.mechanic2 = (await prisma.mechanic.create({ data: { name: m2.name, phone: '9000000002', userId: m2.id } })).id;
  await prisma.taxRate.create({ data: { name: 'GST 18%', rate: 18, isDefault: true } });
  ids.part = (
    await prisma.part.create({
      data: { partName: 'Oil Filter', partCode: 'E2E-OF', partPrice: 450, costPrice: 300, availableStock: 10, minimumStock: 2 },
    })
  ).id;
  ids.labourRate = (
    await prisma.labourRate.create({ data: { code: 'E2E-GS', name: 'General service labour', rateType: 'FLAT', amount: 1500 } })
  ).id;
}

const stockOf = async (partId: string) =>
  (await prisma.part.findUniqueOrThrow({ where: { id: partId } })).availableStock;

/** A paginated list response: the rows plus meta.total. */
function page<T>(res: request.Response): { rows: T[]; total: number } {
  const rows = ok<T[]>(res);
  expect(Array.isArray(rows)).toBe(true);
  return { rows, total: (res.body as { meta: { total: number } }).meta.total };
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** Seconds between a JWT's `iat` and `exp` claims. */
function tokenLifetime(token: string): number {
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as { iat: number; exp: number };
  return claims.exp - claims.iat;
}

function addDays(d: Date, days: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + days);
  return r;
}

/** Local calendar day as YYYY-MM-DD: the keys the API uses for its daily series. */
function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

interface JobRef {
  id: string;
  orderNumber: string;
  status: string;
  mechanicId: string | null;
}

interface JobDetail {
  id: string;
  orderNumber: string;
  status: string;
  estimatedCost: number | null;
  mechanic: { id: string } | null;
  labourLines: { amount: number }[];
  statusHistory: { fromStatus: string | null; toStatus: string }[];
  estimates: { id: string; status: string }[];
}

interface EstimateDetail {
  id: string;
  estimateNumber: string;
  status: string;
  subtotal: number;
  discount: number;
  taxAmount: number;
  totalAmount: number;
  validUntil: string | null;
  items: { type: string; description: string; amount: number }[];
  serviceOrder: JobRef & { vehicle: { customer: { id: string; name: string; phone: string } } };
}

interface EstimateRow {
  id: string;
  status: string;
  _count: { items: number };
  serviceOrder: JobRef & { vehicle: { registrationNumber: string; customer: { name: string } } };
}

interface InspectionRow {
  id: string;
  overallCondition: string;
  checklist: { item: string; area: string; condition: string; notes?: string }[];
  serviceOrder: JobRef & { vehicle: { registrationNumber: string } };
  inspectedBy: { id: string; name: string } | null;
}

interface UsageRow {
  id: string;
  quantity: number;
  unitPrice: number;
  part: { id: string; partCode: string; availableStock: number };
  serviceOrder: JobRef;
}

interface ActivityRow {
  id: string;
  action: string;
  entity: string;
  entityId: string | null;
  summary: string;
  user: { id: string; name: string; role: string } | null;
}

interface DashboardView {
  stats: Record<string, number>;
  statusBreakdown: { status: string; count: number }[];
  revenueTrend: { date: string; amount: number }[];
  bookingTrend: { date: string; count: number }[];
  todaysBookings: unknown[];
  upcomingBookings: {
    id: string;
    customer: { id: string; name: string; phone: string };
    vehicle: { id: string; registrationNumber: string };
    servicePackage: { id: string; name: string } | null;
  }[];
  openJobs: {
    id: string;
    status: string;
    priority: string;
    promisedAt: string | null;
    vehicle: { registrationNumber: string };
    mechanic: { id: string; name: string } | null;
  }[];
  recentActivity: { entity: string }[];
  recentCustomers: { id: string; _count: { vehicles: number } }[];
  notifications: unknown[];
  period: {
    from: string;
    to: string;
    revenue: number;
    bookings: number;
    jobsCreated: number;
    jobsCompleted: number;
    newCustomers: number;
    avgTurnaroundHours: number | null;
    onTimeRate: number | null;
    avgRating: number | null;
    feedbackCount: number;
  };
}

interface ReportView {
  revenue: { collected: number; refunded: number; net: number; invoiced: number; outstanding: number; invoiceCount: number };
  revenueByDay: { date: string; amount: number }[];
  revenueByMonth: { month: string; amount: number }[];
  jobsByStatus: { status: string; count: number }[];
  jobs: { created: number; completed: number; delivered: number; cancelled: number; avgTurnaroundHours: number | null };
  topParts: { partId: string; partCode: string; quantity: number; amount: number }[];
  topCustomers: { customerId: string; name: string; invoices: number; amount: number }[];
  vehicleTypes: { type: string; count: number }[];
  topBrands: { brand: string; count: number }[];
  stockFlow: { type: string; quantity: number }[];
  mechanicPerformance: {
    mechanicId: string;
    name: string;
    isActive: boolean;
    jobsCompleted: number;
    labourAmount: number;
    avgRating: number | null;
    ratings: number;
  }[];
  inventoryValue: { atCost: number; atRetail: number; skus: number; lowStock: number };
}

const INSPECTION_SHEET = {
  checklist: [
    { item: 'Air conditioning', area: 'Interior', condition: 'CRITICAL', notes: 'Blowing warm air' },
    { item: 'Brake pads & discs', area: 'Underbody', condition: 'ATTENTION', notes: 'Front pads at 3 mm' },
    { item: 'Tyre pressure', area: 'Tyres & wheels', condition: 'GOOD' },
  ],
  odometerReading: 18500,
  fuelLevel: 'Quarter',
  overallCondition: 'CRITICAL',
  recommendations: 'Recharge AC gas and replace front brake pads',
};

/** Drives a job card from check-in to APPROVED through the real endpoints. */
async function approveJob(orderId: string, items: unknown[]) {
  ok(
    await call('put', `/inspections/service-order/${orderId}`, tokens.advisor, {
      checklist: [{ item: 'Engine oil level', area: 'Engine bay', condition: 'ATTENTION', notes: 'Low and dark' }],
      overallCondition: 'ATTENTION',
      recommendations: 'Oil and filter change',
    }),
  );
  const estimate = ok(await call('post', '/estimates', tokens.advisor, { serviceOrderId: orderId, items }));
  ok(await call('post', `/estimates/${estimate.id}/send`, tokens.advisor));
  ok(
    await call('post', `/estimates/${estimate.id}/approve`, tokens.advisor, {
      approvedByName: 'Customer',
      channel: 'PHONE',
    }),
  );
  return estimate;
}

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = configureApp(moduleRef.createNestApplication()) as INestApplication<App>;
  await app.init();
  prisma = app.get(PrismaService);
  await cleanDatabase();
  await seedStaff();
  tokens.admin = await login('admin@e2e.test');
  tokens.advisor = await login('advisor@e2e.test');
  tokens.accountant = await login('accountant@e2e.test');
  tokens.mech1 = await login('mech1@e2e.test');
  tokens.mech2 = await login('mech2@e2e.test');
});

afterAll(async () => {
  await app?.close();
});

describe('health & authentication', () => {
  it('reports health without a token', async () => {
    expect(ok(await call('get', '/health')).database).toBe('up');
  });

  it('rejects unauthenticated access to business data', async () => {
    fails(await call('get', '/customers'), 401);
  });

  it('never exposes password hashes', async () => {
    const me = ok(await call('get', '/auth/me', tokens.admin));
    expect(me.email).toBe('admin@e2e.test');
    expect(me).not.toHaveProperty('passwordHash');
    expect(me.permissions).toContain('users.manage');
    const users = ok(await call('get', '/users', tokens.admin));
    expect(JSON.stringify(users)).not.toContain('passwordHash');
  });

  it('public signup cannot choose a role and starts inactive until an admin activates it', async () => {
    fails(
      await call('post', '/auth/signup', undefined, { name: 'Mallory', email: 'mallory@e2e.test', password: 'Secret123', role: 'ADMIN' }),
      400,
    );
    fails(await call('post', '/auth/signup', undefined, { name: 'Weak', email: 'weak@e2e.test', password: 'short' }), 400);

    const created = ok(
      await call('post', '/auth/signup', undefined, { name: 'New Advisor', email: 'new@e2e.test', password: 'Secret123' }),
    );
    expect(created.user.role).toBe('SERVICE_ADVISOR');
    expect(created.user.isActive).toBe(false);
    fails(await call('post', '/auth/login', undefined, { email: 'new@e2e.test', password: 'Secret123' }), 403);

    ok(await call('patch', `/users/${created.user.id}`, tokens.admin, { isActive: true }));
    const token = await login('new@e2e.test', 'Secret123');
    expect(token).toBeTruthy();
  });

  it('gives the same error for an unknown email and a wrong password', async () => {
    const a = await call('post', '/auth/login', undefined, { email: 'nobody@e2e.test', password: 'Secret123' });
    const b = await call('post', '/auth/login', undefined, { email: 'admin@e2e.test', password: 'Wrong12345' });
    fails(a, 401);
    fails(b, 401);
    expect(a.body.message).toBe(b.body.message);
  });

  it('logout revokes the token server-side', async () => {
    const token = await login('advisor@e2e.test');
    ok(await call('post', '/auth/logout', token));
    fails(await call('get', '/auth/me', token), 401);
    tokens.advisor = await login('advisor@e2e.test');
  });

  it('enforces role permissions', async () => {
    fails(await call('post', '/customers', tokens.mech1, { name: 'X', email: 'x@e2e.test', phone: '9999999999' }), 403);
    fails(await call('get', '/users', tokens.advisor), 403);
    fails(await call('get', '/reports/summary', tokens.advisor), 403);
    fails(await call('put', '/settings', tokens.accountant, { workshopName: 'Hijacked' }), 403);
  });
});

describe('end-to-end service workflow', () => {
  it('registers a customer with a vehicle in one step', async () => {
    const vehicle = ok(
      await call('post', '/vehicles/register', tokens.advisor, {
        customer: { name: 'Anita Sharma', email: 'anita@e2e.test', phone: '9876543210', city: 'Hyderabad' },
        vehicle: { registrationNumber: 'ts 09 ea 1234', type: 'CAR', brand: 'Hyundai', model: 'Creta', currentMileage: 42000 },
      }),
    );
    expect(vehicle.registrationNumber).toBe('TS09EA1234');
    ids.customer = vehicle.customer.id;
    ids.vehicle = vehicle.id;

    fails(
      await call('post', '/vehicles/register', tokens.advisor, {
        customerId: ids.customer,
        vehicle: { registrationNumber: 'TS09EA1234', brand: 'Hyundai', model: 'i20' },
      }),
      409,
    );
  });

  it('books, confirms and checks the vehicle in', async () => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(10, 0, 0, 0);
    const booking = ok(
      await call('post', '/bookings', tokens.advisor, {
        customerId: ids.customer,
        vehicleId: ids.vehicle,
        scheduledAt: tomorrow.toISOString(),
        complaint: 'Periodic service and engine noise',
      }),
    );
    expect(booking.status).toBe('PENDING');
    fails(
      await call('post', '/bookings', tokens.advisor, {
        customerId: ids.customer,
        vehicleId: ids.vehicle,
        scheduledAt: tomorrow.toISOString(),
        complaint: 'Duplicate',
      }),
      400,
      409,
    );

    ok(await call('patch', `/bookings/${booking.id}/status`, tokens.advisor, { status: 'CONFIRMED' }));
    const job = ok(
      await call('post', `/bookings/${booking.id}/check-in`, tokens.advisor, { odometerReading: 42150, fuelLevel: 'Half' }),
    );
    expect(job.status).toBe('PENDING');
    ids.job = job.id;
    const updatedBooking = ok(await call('get', `/bookings/${booking.id}`, tokens.advisor));
    expect(updatedBooking.status).toBe('CHECKED_IN');
  });

  it('cannot skip customer approval', async () => {
    fails(await call('patch', `/service-orders/${ids.job}/status`, tokens.advisor, { status: 'APPROVED' }), 400);
    fails(await call('patch', `/service-orders/${ids.job}/status`, tokens.advisor, { status: 'IN_PROGRESS' }), 400);
  });

  it('inspects, estimates and records customer approval', async () => {
    const estimate = await approveJob(ids.job, [
      { type: 'LABOUR', labourRateId: ids.labourRate, quantity: 1 },
      { type: 'PART', partId: ids.part, quantity: 2 },
    ]);
    expect(estimate.subtotal).toBe(2400);
    expect(estimate.taxAmount).toBe(432);
    expect(estimate.totalAmount).toBe(2832);

    const job = ok(await call('get', `/service-orders/${ids.job}`, tokens.advisor));
    expect(job.status).toBe('APPROVED');
    expect(job.labourLines).toHaveLength(1);
    expect(job.labourLines[0].amount).toBe(1500);
    expect(job.statusHistory.map((h: any) => h.toStatus)).toEqual(
      expect.arrayContaining(['PENDING', 'INSPECTION', 'AWAITING_APPROVAL', 'APPROVED']),
    );
  });

  it('requires a technician before work starts and scopes mechanics to their own jobs', async () => {
    fails(await call('patch', `/service-orders/${ids.job}/status`, tokens.advisor, { status: 'IN_PROGRESS' }), 400);
    ok(await call('patch', `/service-orders/${ids.job}/assign`, tokens.advisor, { mechanicId: ids.mechanic1 }));

    fails(await call('patch', `/service-orders/${ids.job}/status`, tokens.mech2, { status: 'IN_PROGRESS' }), 403);
    const mech2Jobs = ok<any[]>(await call('get', '/service-orders', tokens.mech2));
    expect(mech2Jobs.find((j) => j.id === ids.job)).toBeUndefined();

    const started = ok(await call('patch', `/service-orders/${ids.job}/status`, tokens.mech1, { status: 'IN_PROGRESS' }));
    expect(started.status).toBe('IN_PROGRESS');
  });

  it('keeps stock consistent when parts are used', async () => {
    const usage = ok(await call('post', '/part-usage', tokens.mech1, { serviceOrderId: ids.job, partId: ids.part, quantity: 2 }));
    ids.usage = usage.id;
    expect(await stockOf(ids.part)).toBe(8);

    fails(await call('patch', `/part-usage/${usage.id}`, tokens.mech1, { quantity: 50 }), 409);
    expect(await stockOf(ids.part)).toBe(8);

    const movements = await prisma.stockMovement.findMany({ where: { partId: ids.part } });
    expect(movements.reduce((s, m) => s + m.quantity, 0)).toBe(-2);
  });

  it('runs quality control, including a failed check that sends the job back', async () => {
    ok(await call('patch', `/service-orders/${ids.job}/status`, tokens.mech1, { status: 'QUALITY_CHECK' }));
    const failed = ok(await call('post', `/service-orders/${ids.job}/quality-check`, tokens.advisor, { passed: false, notes: 'Noise persists' }));
    expect(failed.status).toBe('IN_PROGRESS');
    ok(await call('patch', `/service-orders/${ids.job}/status`, tokens.mech1, { status: 'QUALITY_CHECK' }));
    const passed = ok(await call('post', `/service-orders/${ids.job}/quality-check`, tokens.advisor, { passed: true }));
    expect(passed.status).toBe('COMPLETED');
  });

  it('refuses delivery before the bill is paid', async () => {
    fails(await call('post', `/service-orders/${ids.job}/deliver`, tokens.advisor), 400, 409);
  });

  it('generates exactly one correct invoice and moves the job to ready-for-delivery on issue', async () => {
    const invoice = ok(await call('post', '/invoices/generate', tokens.accountant, { serviceOrderId: ids.job }));
    ids.invoice = invoice.id;
    expect(invoice.labourTotal).toBe(1500);
    expect(invoice.partsTotal).toBe(900);
    expect(invoice.subtotal).toBe(2400);
    expect(invoice.taxAmount).toBe(432);
    expect(invoice.totalAmount).toBe(2832);
    expect(invoice.status).toBe('DRAFT');

    fails(await call('post', '/invoices/generate', tokens.accountant, { serviceOrderId: ids.job }), 409);

    const issued = ok(await call('post', `/invoices/${ids.invoice}/issue`, tokens.accountant));
    expect(issued.status).toBe('ISSUED');
    const job = ok(await call('get', `/service-orders/${ids.job}`, tokens.advisor));
    expect(job.status).toBe('READY_FOR_DELIVERY');
  });

  it('records payments idempotently and blocks overpayment', async () => {
    const key = '2f1b8c1e-7d4a-4c1b-9a51-0c3f5b7e9d11';
    const first = ok(
      await call('post', '/payments', tokens.accountant, { invoiceId: ids.invoice, amount: 1000, method: 'UPI', idempotencyKey: key }),
    );
    const retry = ok(
      await call('post', '/payments', tokens.accountant, { invoiceId: ids.invoice, amount: 1000, method: 'UPI', idempotencyKey: key }),
    );
    expect(retry.id).toBe(first.id);
    ids.payment = first.id;
    expect(await prisma.payment.count({ where: { invoiceId: ids.invoice } })).toBe(1);

    fails(
      await call('post', '/payments', tokens.accountant, {
        invoiceId: ids.invoice,
        amount: 5000,
        method: 'CASH',
        idempotencyKey: '6c0f3a52-1b7e-4d0e-8f3c-2a9b1d4e5f60',
      }),
      400,
      409,
    );

    ok(
      await call('post', '/payments', tokens.accountant, {
        invoiceId: ids.invoice,
        amount: 1832,
        method: 'CARD',
        idempotencyKey: '9a7e5c3b-2d1f-4e6a-8b0c-4d2f6e8a0b13',
      }),
    );
    const invoice = ok(await call('get', `/invoices/${ids.invoice}`, tokens.accountant));
    expect(invoice.status).toBe('PAID');
    expect(invoice.amountPaid).toBe(2832);
    expect(invoice.balance).toBe(0);
  });

  it('delivers the vehicle, schedules the next reminder and collects one feedback', async () => {
    const delivered = ok(await call('post', `/service-orders/${ids.job}/deliver`, tokens.advisor));
    expect(delivered.status).toBe('DELIVERED');
    expect(await prisma.serviceReminder.count({ where: { vehicleId: ids.vehicle } })).toBeGreaterThan(0);

    ok(await call('post', '/feedback', tokens.advisor, { serviceOrderId: ids.job, rating: 5, comment: 'Excellent service' }));
    fails(await call('post', '/feedback', tokens.advisor, { serviceOrderId: ids.job, rating: 4 }), 409);
  });

  it('refunds recalculate the invoice balance and status', async () => {
    fails(await call('post', `/payments/${ids.payment}/refund`, tokens.accountant, { amount: 5000, reason: 'Too much' }), 400, 409);
    ok(await call('post', `/payments/${ids.payment}/refund`, tokens.accountant, { amount: 500, reason: 'Goodwill discount' }));
    const invoice = ok(await call('get', `/invoices/${ids.invoice}`, tokens.accountant));
    expect(invoice.amountPaid).toBe(2332);
    expect(invoice.status).toBe('PARTIALLY_PAID');
  });
});

describe('customer notifications are recorded honestly while no gateway is connected', () => {
  const NO_GATEWAY = 'Not sent: no SMS or e-mail gateway is configured';

  interface NotificationRow {
    id: string;
    type: string;
    channel: string;
    status: string;
    error: string | null;
    sentAt: string | null;
    recipient: string;
    customer: { id: string; name: string };
    vehicle: { registrationNumber: string } | null;
  }

  it('the workflow notified the customer at every step, and nothing is reported as sent', async () => {
    const list = page<NotificationRow>(await call('get', `/notifications?customerId=${ids.customer}&limit=100`, tokens.advisor));
    expect(list.total).toBe(await prisma.notification.count({ where: { customerId: ids.customer } }));
    expect(list.rows.map((r) => r.type)).toEqual(
      expect.arrayContaining([
        'BOOKING_CONFIRMED',
        'CHECKED_IN',
        'ESTIMATE_READY',
        'ESTIMATE_APPROVED',
        'WORK_STARTED',
        'SERVICE_COMPLETED',
        'READY_FOR_DELIVERY',
        'PAYMENT_RECEIVED',
        'DELIVERED',
        'FEEDBACK_REQUEST',
        'REFUND_PROCESSED',
      ]),
    );
    // Two payments were recorded; the idempotent retry did not notify a third time.
    expect(list.rows.filter((r) => r.type === 'PAYMENT_RECEIVED')).toHaveLength(2);
    for (const row of list.rows) {
      expect(row).toMatchObject({
        channel: 'SMS',
        recipient: '9876543210',
        status: 'QUEUED',
        error: NO_GATEWAY,
        sentAt: null,
        customer: { id: ids.customer, name: 'Anita Sharma' },
      });
    }

    expect(page(await call('get', '/notifications?status=SENT', tokens.advisor)).total).toBe(0);
    expect(page(await call('get', '/notifications?status=FAILED', tokens.advisor)).total).toBe(0);
    expect(await prisma.notification.count({ where: { OR: [{ status: { not: 'QUEUED' } }, { sentAt: { not: null } }] } })).toBe(0);

    // Accounts staff may read the log (type is matched case-insensitively); technicians may not.
    const started = page<NotificationRow>(await call('get', '/notifications?status=QUEUED&type=work_started', tokens.accountant));
    expect(started.rows.map((r) => r.type)).toEqual(['WORK_STARTED']);
    fails(await call('get', '/notifications', tokens.mech1), 403);
  });

  it('a one-off message is stored as queued, and the activity log does not claim it was sent', async () => {
    const message = { customerId: ids.customer, vehicleId: ids.vehicle, channel: 'EMAIL', subject: 'Your invoice', message: 'Your invoice is attached.' };
    fails(await call('post', '/notifications', tokens.accountant, message), 403);

    const res = await call('post', '/notifications', tokens.advisor, message);
    expect(res.status).toBe(201);
    const row = ok<NotificationRow>(res);
    expect(row).toMatchObject({
      type: 'CUSTOM',
      channel: 'EMAIL',
      recipient: 'anita@e2e.test',
      status: 'QUEUED',
      error: NO_GATEWAY,
      sentAt: null,
      customer: { id: ids.customer, name: 'Anita Sharma' },
      vehicle: { registrationNumber: 'TS09EA1234' },
    });
    ids.customNotification = row.id;

    const logged = await prisma.activityLog.findMany({ where: { entity: 'Notification', entityId: row.id } });
    expect(logged.map((a) => [a.action, a.summary])).toEqual([['notify', 'Queued (not sent) EMAIL message to Anita Sharma']]);
  });

  it('resending without a gateway leaves the message queued and logs that outcome', async () => {
    fails(await call('post', `/notifications/${ids.customNotification}/resend`, tokens.accountant), 403);
    fails(await call('post', `/notifications/${randomUUID()}/resend`, tokens.advisor), 404);

    const res = await call('post', `/notifications/${ids.customNotification}/resend`, tokens.advisor);
    expect(res.status).toBe(200);
    expect(ok<NotificationRow>(res)).toMatchObject({ id: ids.customNotification, status: 'QUEUED', error: NO_GATEWAY, sentAt: null });

    const retried = await prisma.activityLog.findMany({ where: { entity: 'Notification', entityId: ids.customNotification, action: 'resend' } });
    expect(retried.map((a) => a.summary)).toEqual(['Retried EMAIL message to Anita Sharma: queued (not sent)']);
  });

  it('sending a service reminder answers 503 and records nothing', async () => {
    const reminder = await prisma.serviceReminder.findFirstOrThrow({ where: { vehicleId: ids.vehicle, reminderStatus: 'PENDING' } });
    const notificationsBefore = await prisma.notification.count();
    const reminderActivityBefore = await prisma.activityLog.count({ where: { entity: 'ServiceReminder' } });

    const res = await call('post', `/service-reminders/${reminder.id}/send`, tokens.advisor);
    fails(res, 503);
    expect(res.body.message).toContain('No SMS or e-mail gateway is configured');

    const after = ok<{ reminderStatus: string; notificationSentAt: string | null }>(
      await call('get', `/service-reminders/${reminder.id}`, tokens.advisor),
    );
    expect(after).toMatchObject({ reminderStatus: 'PENDING', notificationSentAt: null });
    expect(await prisma.notification.count()).toBe(notificationsBefore);
    expect(await prisma.notification.count({ where: { type: 'SERVICE_REMINDER' } })).toBe(0);
    expect(await prisma.activityLog.count({ where: { entity: 'ServiceReminder' } })).toBe(reminderActivityBefore);

    // Marking it sent by hand is refused as well, so the status never claims a delivery.
    fails(await call('patch', `/service-reminders/${reminder.id}`, tokens.advisor, { reminderStatus: 'SENT' }), 400);
    fails(await call('post', `/service-reminders/${reminder.id}/send`, tokens.accountant), 403);
    expect((await prisma.serviceReminder.findUniqueOrThrow({ where: { id: reminder.id } })).reminderStatus).toBe('PENDING');
  });
});

describe('cancellation, deletion and reporting rules', () => {
  it('cancelling a job restores every used part to stock', async () => {
    const vehicle = ok(
      await call('post', '/vehicles', tokens.advisor, {
        customerId: ids.customer,
        registrationNumber: 'TS10AB4321',
        brand: 'Maruti Suzuki',
        model: 'Swift',
      }),
    );
    ids.vehicle2 = vehicle.id;
    const job = ok(await call('post', '/service-orders', tokens.advisor, { vehicleId: vehicle.id, complaint: 'Brake squeal' }));
    await approveJob(job.id, [{ type: 'LABOUR', labourRateId: ids.labourRate, quantity: 1 }]);
    ok(await call('patch', `/service-orders/${job.id}/assign`, tokens.advisor, { mechanicId: ids.mechanic2 }));

    const before = await stockOf(ids.part);
    ok(await call('post', '/part-usage', tokens.advisor, { serviceOrderId: job.id, partId: ids.part, quantity: 3 }));
    expect(await stockOf(ids.part)).toBe(before - 3);

    const cancelled = ok(await call('post', `/service-orders/${job.id}/cancel`, tokens.advisor, { reason: 'Customer withdrew' }));
    expect(cancelled.status).toBe('CANCELLED');
    expect(await stockOf(ids.part)).toBe(before);

    const ledger = await prisma.stockMovement.aggregate({ where: { partId: ids.part }, _sum: { quantity: true } });
    const part = await prisma.part.findUniqueOrThrow({ where: { id: ids.part } });
    // 10 opening units were inserted directly (no movement), so ledger = stock - 10.
    expect(ledger._sum.quantity).toBe(part.availableStock - 10);
  });

  it('vehicle deletion protects service history and works for clean vehicles', async () => {
    fails(await call('delete', `/vehicles/${ids.vehicle}`, tokens.admin), 409);
    const spare = ok(
      await call('post', '/vehicles', tokens.advisor, { customerId: ids.customer, registrationNumber: 'KA03MN4521', brand: 'Honda', model: 'City' }),
    );
    ok(await call('delete', `/vehicles/${spare.id}`, tokens.admin));
    fails(await call('delete', `/vehicles/${spare.id}`, tokens.admin), 404);
    fails(await call('delete', `/vehicles/${ids.vehicle2}`, tokens.advisor), 403);
  });

  it('dashboard and reports are computed from the database', async () => {
    const dash = ok(await call('get', '/dashboard', tokens.admin));
    expect(dash.stats.customers).toBeGreaterThanOrEqual(1);
    expect(dash.stats.vehicles).toBeGreaterThanOrEqual(2);
    expect(dash.stats.revenueToday).toBe(2332);

    const mechDash = ok(await call('get', '/dashboard', tokens.mech1));
    expect(mechDash.stats.revenueToday).toBe(0);

    const report = ok(await call('get', '/reports/summary', tokens.accountant));
    expect(report.revenue.net).toBe(2332);
    expect(report.revenue.refunded).toBe(500);
  });
});

const NEW_PASSWORD = 'Rec0vered-pass';

describe('password recovery and remember-me sign-in', () => {
  it('forgot-password answers identically for unknown, inactive and active accounts', async () => {
    const passwordHash = await bcrypt.hash(PASSWORD, 4);
    ids.resetUser = (
      await prisma.user.create({ data: { name: 'Reset Tester', email: 'reset@e2e.test', role: 'SERVICE_ADVISOR', passwordHash } })
    ).id;
    ids.dormantUser = (
      await prisma.user.create({
        data: { name: 'Dormant Advisor', email: 'dormant@e2e.test', role: 'SERVICE_ADVISOR', passwordHash, isActive: false },
      })
    ).id;

    const unknown = ok<{ message: string }>(await call('post', '/auth/forgot-password', undefined, { email: 'nobody@e2e.test' }));
    const dormant = ok<{ message: string }>(await call('post', '/auth/forgot-password', undefined, { email: 'dormant@e2e.test' }));
    const known = ok<{ message: string }>(await call('post', '/auth/forgot-password', undefined, { email: ' Reset@E2E.test ' }));
    expect(unknown.message.length).toBeGreaterThan(0);
    expect(dormant).toEqual(unknown);
    expect(known).toEqual(unknown);

    // Only the active account gets a link, and only a SHA-256 hash of it is stored.
    expect(await prisma.passwordResetToken.count({ where: { userId: ids.dormantUser } })).toBe(0);
    const rows = await prisma.passwordResetToken.findMany({ where: { userId: ids.resetUser } });
    expect(rows).toHaveLength(1);
    expect(rows[0].tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0].usedAt).toBeNull();
    const minutesValid = (rows[0].expiresAt.getTime() - rows[0].createdAt.getTime()) / 60_000;
    expect(minutesValid).toBeGreaterThan(29);
    expect(minutesValid).toBeLessThan(31);

    fails(await call('post', '/auth/forgot-password', undefined, { email: 'not-an-email' }), 400);
  });

  it('reset-password sets the new password, revokes every session and works only once', async () => {
    const oldSession = await login('reset@e2e.test');
    ok(await call('get', '/auth/me', oldSession));

    // Delivery is only logged, so plant a known token the way the service stores it.
    const token = randomBytes(32).toString('base64url');
    await prisma.passwordResetToken.create({
      data: { userId: ids.resetUser, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 15 * 60_000) },
    });

    // The password rule still applies, and a refused attempt does not use up the link.
    fails(await call('post', '/auth/reset-password', undefined, { token, password: 'short' }), 400);
    const done = ok<{ message: string }>(await call('post', '/auth/reset-password', undefined, { token, password: NEW_PASSWORD }));
    expect(done.message.length).toBeGreaterThan(0);

    fails(await call('get', '/auth/me', oldSession), 401);
    fails(await call('post', '/auth/login', undefined, { email: 'reset@e2e.test', password: PASSWORD }), 401);
    ok(await call('get', '/auth/me', await login('reset@e2e.test', NEW_PASSWORD)));

    // Single use: the link cannot be replayed, and the earlier e-mailed link was discarded too.
    fails(await call('post', '/auth/reset-password', undefined, { token, password: 'Replayed123' }), 400);
    const used = await prisma.passwordResetToken.findUniqueOrThrow({ where: { tokenHash: sha256(token) } });
    expect(used.usedAt).not.toBeNull();
    expect(await prisma.passwordResetToken.count({ where: { userId: ids.resetUser, usedAt: null } })).toBe(0);
  });

  it('reset-password refuses expired, unknown, malformed and deactivated-account tokens', async () => {
    const plant = async (userId: string, expiresAt: Date) => {
      const token = randomBytes(32).toString('base64url');
      await prisma.passwordResetToken.create({ data: { userId, tokenHash: sha256(token), expiresAt } });
      return token;
    };
    const expired = await plant(ids.resetUser, new Date(Date.now() - 60_000));
    const dormant = await plant(ids.dormantUser, new Date(Date.now() + 15 * 60_000));

    fails(await call('post', '/auth/reset-password', undefined, { token: expired, password: 'Expired123' }), 400);
    fails(await call('post', '/auth/reset-password', undefined, { token: dormant, password: 'Dormant123' }), 400);
    fails(
      await call('post', '/auth/reset-password', undefined, {
        token: randomBytes(32).toString('base64url'),
        password: 'Unknown123',
      }),
      400,
    );
    fails(await call('post', '/auth/reset-password', undefined, { token: 'not a token', password: 'Malformed123' }), 400);

    // Nothing changed: the password set by the successful reset still signs in.
    expect(await login('reset@e2e.test', NEW_PASSWORD)).toBeTruthy();
  });

  it('remember-me issues a longer-lived token than a normal sign-in', async () => {
    const creds = { email: 'accountant@e2e.test', password: PASSWORD };
    const normal = ok<{ token: string }>(await call('post', '/auth/login', undefined, creds));
    const remembered = ok<{ token: string; user: { email: string } }>(
      await call('post', '/auth/login', undefined, { ...creds, remember: true }),
    );
    expect(remembered.user.email).toBe('accountant@e2e.test');
    expect(tokenLifetime(remembered.token)).toBeGreaterThan(tokenLifetime(normal.token));
    // Documented defaults when the environment does not override them: 8 hours and 7 days.
    if (!process.env.JWT_EXPIRES_IN) expect(tokenLifetime(normal.token)).toBe(8 * 3600);
    if (!process.env.JWT_REMEMBER_EXPIRES_IN) expect(tokenLifetime(remembered.token)).toBe(7 * 24 * 3600);
    ok(await call('get', '/auth/me', remembered.token));
    fails(await call('post', '/auth/login', undefined, { ...creds, remember: 'yes' }), 400);
  });
});

describe('inspections, estimates and customer decisions', () => {
  it('serves the default checklist template to technicians but not to accounts staff', async () => {
    const template = ok<{ item: string; area: string }[]>(await call('get', '/inspections/checklist-template', tokens.mech1));
    expect(template.length).toBeGreaterThanOrEqual(10);
    for (const row of template) {
      expect(row.item.length).toBeGreaterThan(0);
      expect(row.area.length).toBeGreaterThan(0);
    }
    expect(new Set(template.map((r) => `${r.area}/${r.item}`)).size).toBe(template.length);
    fails(await call('get', '/inspections/checklist-template', tokens.accountant), 403);
  });

  it('the assigned technician records the inspection; inspections are scoped to their own jobs', async () => {
    const vehicle = ok<{ id: string }>(
      await call('post', '/vehicles', tokens.advisor, {
        customerId: ids.customer,
        registrationNumber: 'TS07FK2208',
        type: 'SUV',
        brand: 'Mahindra',
        model: 'XUV700',
      }),
    );
    const job = ok<JobDetail>(
      await call('post', '/service-orders', tokens.advisor, {
        vehicleId: vehicle.id,
        complaint: 'AC not cooling and brake judder',
        mechanicId: ids.mechanic2,
        priority: 'HIGH',
        promisedAt: addDays(new Date(), 2).toISOString(),
      }),
    );
    expect(job.mechanic?.id).toBe(ids.mechanic2);
    ids.job3 = job.id;
    ids.job3Number = job.orderNumber;

    fails(await call('get', `/inspections/service-order/${job.id}`, tokens.advisor), 404);
    fails(await call('put', `/inspections/service-order/${job.id}`, tokens.mech1, INSPECTION_SHEET), 403);
    const inspection = ok<InspectionRow>(await call('put', `/inspections/service-order/${job.id}`, tokens.mech2, INSPECTION_SHEET));
    expect(inspection.serviceOrder.status).toBe('INSPECTION');
    expect(inspection.inspectedBy?.name).toBe('Suresh Mechanic');
    expect(inspection.checklist).toHaveLength(3);
    expect(inspection.serviceOrder.vehicle.registrationNumber).toBe('TS07FK2208');

    fails(await call('get', `/inspections/service-order/${job.id}`, tokens.mech1), 403);
    expect(ok<InspectionRow>(await call('get', `/inspections/service-order/${job.id}`, tokens.mech2)).id).toBe(inspection.id);

    const mine = page<InspectionRow>(await call('get', '/inspections?limit=100', tokens.mech1));
    expect(mine.total).toBe(await prisma.vehicleInspection.count({ where: { serviceOrder: { mechanicId: ids.mechanic1 } } }));
    expect(mine.rows.every((r) => r.serviceOrder.mechanicId === ids.mechanic1)).toBe(true);
    expect(mine.rows.some((r) => r.serviceOrder.id === job.id)).toBe(false);
    const theirs = page<InspectionRow>(await call('get', '/inspections?limit=100', tokens.mech2));
    expect(theirs.rows.some((r) => r.serviceOrder.id === job.id)).toBe(true);
    expect(theirs.rows.every((r) => r.serviceOrder.mechanicId === ids.mechanic2)).toBe(true);

    const everyone = page<InspectionRow>(await call('get', '/inspections?limit=100', tokens.advisor));
    expect(everyone.total).toBe(await prisma.vehicleInspection.count());
    const critical = page<InspectionRow>(await call('get', '/inspections?condition=CRITICAL', tokens.advisor));
    expect(critical.rows.map((r) => r.serviceOrder.id)).toEqual([job.id]);
    const found = page<InspectionRow>(await call('get', `/inspections?search=${job.orderNumber}`, tokens.advisor));
    expect(found.rows.map((r) => r.serviceOrder.id)).toEqual([job.id]);
  });

  it('a declined estimate sends the job back to inspection', async () => {
    const draft = ok<EstimateDetail>(
      await call('post', '/estimates', tokens.advisor, {
        serviceOrderId: ids.job3,
        items: [
          { type: 'LABOUR', labourRateId: ids.labourRate, quantity: 1 },
          { type: 'PART', partId: ids.part, quantity: 2 },
          { type: 'OTHER', description: 'AC gas recharge (R134a)', quantity: 1, unitPrice: 1800 },
        ],
        notes: 'Brake pads quoted as fitted',
      }),
    );
    expect(draft.status).toBe('DRAFT');
    expect(draft.items).toHaveLength(3);
    expect(draft.subtotal).toBe(4200);
    expect(draft.taxAmount).toBe(756);
    expect(draft.totalAmount).toBe(4956);
    ids.declinedEstimate = draft.id;

    // Technicians can read estimates but not send them.
    fails(await call('post', `/estimates/${draft.id}/send`, tokens.mech2), 403);
    const sent = ok<EstimateDetail>(await call('post', `/estimates/${draft.id}/send`, tokens.advisor));
    expect(sent.status).toBe('SENT');
    expect(sent.serviceOrder.status).toBe('AWAITING_APPROVAL');
    // Only drafts can be edited.
    fails(await call('patch', `/estimates/${draft.id}`, tokens.advisor, { discount: 100 }), 400);

    const declined = ok<EstimateDetail>(
      await call('post', `/estimates/${draft.id}/reject`, tokens.advisor, {
        approvedByName: 'Anita Sharma',
        channel: 'PHONE',
        note: 'Only the AC for now',
      }),
    );
    expect(declined.status).toBe('REJECTED');
    expect(declined.serviceOrder.status).toBe('INSPECTION');
    fails(
      await call('post', `/estimates/${draft.id}/approve`, tokens.advisor, { approvedByName: 'Anita Sharma', channel: 'PHONE' }),
      400,
    );

    const job = ok<JobDetail>(await call('get', `/service-orders/${ids.job3}`, tokens.advisor));
    expect(job.status).toBe('INSPECTION');
    expect(job.statusHistory.at(-1)).toMatchObject({ fromStatus: 'AWAITING_APPROVAL', toStatus: 'INSPECTION' });
    expect(job.labourLines).toHaveLength(0);
  });

  it('a revised estimate supersedes the open one, and only a current, valid estimate can be approved', async () => {
    const acRecharge = { type: 'OTHER', description: 'AC gas recharge (R134a)', quantity: 1, unitPrice: 1800 };
    const first = ok<EstimateDetail>(await call('post', '/estimates', tokens.advisor, { serviceOrderId: ids.job3, items: [acRecharge] }));
    const edited = ok<EstimateDetail>(await call('patch', `/estimates/${first.id}`, tokens.advisor, { discount: 300 }));
    expect(edited.discount).toBe(300);
    expect(edited.totalAmount).toBe(1770);
    expect(ok<EstimateDetail>(await call('post', `/estimates/${first.id}/send`, tokens.advisor)).serviceOrder.status).toBe(
      'AWAITING_APPROVAL',
    );

    // A validity date in the past is refused before anything changes.
    fails(
      await call('post', '/estimates', tokens.advisor, {
        serviceOrderId: ids.job3,
        items: [acRecharge],
        validUntil: dayKey(addDays(new Date(), -2)),
      }),
      400,
    );

    const validUntil = dayKey(addDays(new Date(), 7));
    const revised = ok<EstimateDetail>(
      await call('post', '/estimates', tokens.advisor, {
        serviceOrderId: ids.job3,
        items: [acRecharge, { type: 'LABOUR', labourRateId: ids.labourRate, quantity: 1 }],
        validUntil,
      }),
    );
    expect(revised.status).toBe('DRAFT');
    expect(revised.totalAmount).toBe(3894);
    // "Valid until" a calendar day means through the end of that day.
    const validity = new Date(revised.validUntil as string);
    expect(dayKey(validity)).toBe(validUntil);
    expect(validity.getHours()).toBe(23);

    const superseded = ok<EstimateDetail>(await call('get', `/estimates/${first.id}`, tokens.advisor));
    expect(superseded.status).toBe('SUPERSEDED');
    expect(superseded.serviceOrder.status).toBe('INSPECTION');
    fails(await call('post', `/estimates/${first.id}/send`, tokens.advisor), 400);
    fails(
      await call('post', `/estimates/${first.id}/approve`, tokens.advisor, { approvedByName: 'Anita Sharma', channel: 'IN_PERSON' }),
      400,
    );

    ok(await call('post', `/estimates/${revised.id}/send`, tokens.advisor));
    // An estimate whose validity has lapsed cannot be approved.
    await prisma.estimate.update({ where: { id: revised.id }, data: { validUntil: new Date(Date.now() - 60_000) } });
    fails(
      await call('post', `/estimates/${revised.id}/approve`, tokens.advisor, { approvedByName: 'Anita Sharma', channel: 'WHATSAPP' }),
      400,
    );
    await prisma.estimate.update({ where: { id: revised.id }, data: { validUntil: validity } });

    const approved = ok<EstimateDetail>(
      await call('post', `/estimates/${revised.id}/approve`, tokens.advisor, {
        approvedByName: 'Anita Sharma',
        channel: 'WHATSAPP',
        note: 'Go ahead',
      }),
    );
    expect(approved.status).toBe('APPROVED');
    expect(approved.serviceOrder.status).toBe('APPROVED');
    ids.approvedEstimate = approved.id;
    ids.approvedEstimateNumber = approved.estimateNumber;

    const job = ok<JobDetail>(await call('get', `/service-orders/${ids.job3}`, tokens.advisor));
    expect(job.labourLines.map((l) => l.amount).sort((a, b) => a - b)).toEqual([1500, 1800]);
    expect(job.estimatedCost).toBe(3894);
    expect(job.estimates.map((e) => e.status)).toEqual(['APPROVED', 'SUPERSEDED', 'REJECTED']);
    // The inspection is locked once the customer has approved the work.
    fails(await call('put', `/inspections/service-order/${ids.job3}`, tokens.mech2, INSPECTION_SHEET), 400);
  });

  it("lists estimates with filters and keeps other technicians out of a job's estimates", async () => {
    const forJob = page<EstimateRow>(await call('get', `/estimates?serviceOrderId=${ids.job3}`, tokens.advisor));
    expect(forJob.total).toBe(3);
    expect(forJob.rows.map((r) => r.status).sort()).toEqual(['APPROVED', 'REJECTED', 'SUPERSEDED']);
    for (const row of forJob.rows) {
      expect(row.serviceOrder.vehicle.customer.name).toBe('Anita Sharma');
      expect(row._count.items).toBeGreaterThan(0);
    }
    const superseded = page<EstimateRow>(await call('get', '/estimates?status=SUPERSEDED', tokens.advisor));
    expect(superseded.total).toBeGreaterThan(0);
    expect(superseded.rows.every((r) => r.status === 'SUPERSEDED')).toBe(true);
    const byNumber = page<EstimateRow>(await call('get', `/estimates?search=${ids.approvedEstimateNumber}`, tokens.advisor));
    expect(byNumber.rows.map((r) => r.id)).toEqual([ids.approvedEstimate]);

    // The assigned technician may read the job's estimates; another technician may not.
    const detail = ok<EstimateDetail>(await call('get', `/estimates/${ids.approvedEstimate}`, tokens.mech2));
    expect(detail.items).toHaveLength(2);
    expect(detail.serviceOrder.vehicle.customer.phone).toBe('9876543210');
    fails(await call('get', `/estimates/${ids.approvedEstimate}`, tokens.mech1), 403, 404);
    expect(page<EstimateRow>(await call('get', `/estimates?serviceOrderId=${ids.job3}`, tokens.mech1)).total).toBe(0);
    fails(await call('get', `/estimates/${randomUUID()}`, tokens.advisor), 404);
    fails(await call('get', '/estimates?status=PENDING', tokens.advisor), 400);
  });

  it('an estimate needs an inspected job', async () => {
    const job = ok<JobDetail>(
      await call('post', '/service-orders', tokens.advisor, {
        vehicleId: ids.vehicle2,
        complaint: 'Clutch slipping on inclines',
        mechanicId: ids.mechanic1,
        promisedAt: addDays(new Date(), 1).toISOString(),
      }),
    );
    ids.job4 = job.id;
    fails(
      await call('post', '/estimates', tokens.advisor, {
        serviceOrderId: job.id,
        items: [{ type: 'LABOUR', labourRateId: ids.labourRate, quantity: 1 }],
      }),
      400,
    );
  });
});

describe('parts fitted on a job card', () => {
  it('raising, lowering and removing a part keeps stock and the stock ledger in step', async () => {
    ok(await call('patch', `/service-orders/${ids.job3}/status`, tokens.mech2, { status: 'IN_PROGRESS' }));
    const start = await stockOf(ids.part);
    const earlier = new Set(
      (await prisma.stockMovement.findMany({ where: { partId: ids.part }, select: { id: true } })).map((m) => m.id),
    );

    const usage = ok<UsageRow>(
      await call('post', '/part-usage', tokens.mech2, { serviceOrderId: ids.job3, partId: ids.part, quantity: 2 }),
    );
    expect(usage.unitPrice).toBe(450);
    expect(usage.part.availableStock).toBe(start - 2);
    fails(await call('post', '/part-usage', tokens.mech2, { serviceOrderId: ids.job3, partId: ids.part, quantity: 1 }), 409);

    expect(ok<UsageRow>(await call('patch', `/part-usage/${usage.id}`, tokens.mech2, { quantity: 5 })).quantity).toBe(5);
    expect(await stockOf(ids.part)).toBe(start - 5);
    expect(ok<UsageRow>(await call('patch', `/part-usage/${usage.id}`, tokens.mech2, { quantity: 1 })).quantity).toBe(1);
    expect(await stockOf(ids.part)).toBe(start - 1);
    fails(await call('patch', `/part-usage/${usage.id}`, tokens.mech2, { quantity: 0 }), 400);
    fails(await call('patch', `/part-usage/${usage.id}`, tokens.mech2, { quantity: start + 100 }), 409);
    expect(await stockOf(ids.part)).toBe(start - 1);

    expect(ok(await call('delete', `/part-usage/${usage.id}`, tokens.mech2))).toEqual({ id: usage.id });
    expect(await stockOf(ids.part)).toBe(start);
    fails(await call('get', `/part-usage/${usage.id}`, tokens.advisor), 404);

    const movements = (
      await prisma.stockMovement.findMany({ where: { partId: ids.part }, orderBy: { createdAt: 'asc' } })
    ).filter((m) => !earlier.has(m.id));
    expect(movements.map((m) => [m.type, m.quantity])).toEqual([
      ['SERVICE_USAGE', -2],
      ['SERVICE_USAGE', -3],
      ['RETURN', 4],
      ['RETURN', 1],
    ]);
    // The ledger explains the stock change exactly, with a correct running balance.
    expect(movements.reduce((s, m) => s + m.quantity, 0)).toBe((await stockOf(ids.part)) - start);
    let balance = start;
    for (const m of movements) {
      balance += m.quantity;
      expect(m.balance).toBe(balance);
      expect(m.reference).toBe(ids.job3Number);
    }
  });

  it('technicians only see and change parts on their own jobs', async () => {
    const usage = ok<UsageRow>(
      await call('post', '/part-usage', tokens.mech2, { serviceOrderId: ids.job3, partId: ids.part, quantity: 1 }),
    );
    ids.usage3 = usage.id;

    fails(await call('get', `/part-usage/${usage.id}`, tokens.mech1), 403, 404);
    fails(await call('patch', `/part-usage/${usage.id}`, tokens.mech1, { quantity: 2 }), 403, 404);
    fails(await call('delete', `/part-usage/${usage.id}`, tokens.mech1), 403, 404);
    fails(await call('post', '/part-usage', tokens.mech1, { serviceOrderId: ids.job3, partId: ids.part, quantity: 1 }), 403);
    fails(await call('patch', `/part-usage/${usage.id}`, tokens.accountant, { quantity: 2 }), 403);
    expect(page<UsageRow>(await call('get', `/part-usage?serviceOrderId=${ids.job3}`, tokens.mech1)).total).toBe(0);
    const mine = page<UsageRow>(await call('get', '/part-usage?limit=100', tokens.mech1));
    expect(mine.rows.every((r) => r.serviceOrder.mechanicId === ids.mechanic1)).toBe(true);

    const visible = page<UsageRow>(await call('get', `/part-usage?serviceOrderId=${ids.job3}`, tokens.mech2));
    expect(visible.rows.map((r) => r.id)).toEqual([usage.id]);
    expect(visible.rows[0].part.partCode).toBe('E2E-OF');
    expect(visible.rows[0].serviceOrder.orderNumber).toBe(ids.job3Number);
    const byPart = page<UsageRow>(await call('get', `/part-usage?partId=${ids.part}&limit=100`, tokens.accountant));
    expect(byPart.total).toBe(await prisma.partUsage.count({ where: { partId: ids.part } }));
    expect(byPart.rows.every((r) => r.part.id === ids.part)).toBe(true);
    // The refused attempts changed nothing.
    expect(ok<UsageRow>(await call('get', `/part-usage/${usage.id}`, tokens.mech2)).quantity).toBe(1);
  });

  it('parts are frozen once the job leaves approved work', async () => {
    ok(await call('patch', `/service-orders/${ids.job3}/status`, tokens.mech2, { status: 'QUALITY_CHECK' }));
    fails(await call('patch', `/part-usage/${ids.usage3}`, tokens.mech2, { quantity: 2 }), 400);
    fails(await call('delete', `/part-usage/${ids.usage3}`, tokens.advisor), 400);
    fails(await call('post', '/part-usage', tokens.advisor, { serviceOrderId: ids.job3, partId: ids.part, quantity: 1 }), 400);
    const passed = ok<JobDetail>(await call('post', `/service-orders/${ids.job3}/quality-check`, tokens.advisor, { passed: true }));
    expect(passed.status).toBe('COMPLETED');
    // The whole ledger still reconciles: the 10 opening units were inserted without a movement.
    const ledger = await prisma.stockMovement.aggregate({ where: { partId: ids.part }, _sum: { quantity: true } });
    expect(ledger._sum.quantity).toBe((await stockOf(ids.part)) - 10);
  });
});

describe('dashboard and reports additions', () => {
  it('dashboard defaults to a 14-day period with booking trend, open jobs and period figures', async () => {
    const vehicle = ok<{ id: string; customer: { id: string } }>(
      await call('post', '/vehicles/register', tokens.advisor, {
        customer: { name: 'Rahul Verma', email: 'rahul@e2e.test', phone: '9123456780', city: 'Secunderabad' },
        vehicle: { registrationNumber: 'TS08GH7788', type: 'BIKE', brand: 'Royal Enfield', model: 'Classic 350' },
      }),
    );
    const when = addDays(new Date(), 3);
    when.setHours(11, 0, 0, 0);
    const booking = ok<{ id: string }>(
      await call('post', '/bookings', tokens.advisor, {
        customerId: vehicle.customer.id,
        vehicleId: vehicle.id,
        scheduledAt: when.toISOString(),
        complaint: 'First free service',
      }),
    );
    ids.bookingDay = dayKey(when);

    const todayBefore = dayKey(new Date());
    const dash = ok<DashboardView>(await call('get', '/dashboard', tokens.admin));
    const todayAfter = dayKey(new Date());

    expect(dash.bookingTrend).toHaveLength(14);
    expect([todayBefore, todayAfter]).toContain(dash.bookingTrend[13].date);
    for (let i = 1; i < dash.bookingTrend.length; i++) {
      const previous = new Date(`${dash.bookingTrend[i - 1].date}T12:00:00`);
      expect(dayKey(addDays(previous, 1))).toBe(dash.bookingTrend[i].date);
    }
    expect(dash.revenueTrend.map((r) => r.date)).toEqual(dash.bookingTrend.map((r) => r.date));
    expect(dash.statusBreakdown.map((s) => s.status)).toEqual([
      'PENDING',
      'INSPECTION',
      'AWAITING_APPROVAL',
      'APPROVED',
      'IN_PROGRESS',
      'ON_HOLD',
      'QUALITY_CHECK',
      'COMPLETED',
      'READY_FOR_DELIVERY',
    ]);
    for (const key of ['totalBookings', 'pendingServices', 'vehiclesUnderService', 'completedServices', 'totalRevenue', 'openInvoices']) {
      expect(typeof dash.stats[key]).toBe('number');
    }
    expect(dash.stats.totalRevenue).toBe(2332);
    expect(dash.stats.totalBookings).toBe(await prisma.booking.count());

    const upcoming = dash.upcomingBookings.find((b) => b.id === booking.id);
    expect(upcoming).toMatchObject({
      customer: { name: 'Rahul Verma', phone: '9123456780' },
      vehicle: { registrationNumber: 'TS08GH7788' },
      servicePackage: null,
    });

    expect(dash.openJobs.length).toBeGreaterThan(0);
    expect(dash.openJobs.length).toBeLessThanOrEqual(8);
    expect(dash.openJobs.find((j) => j.id === ids.job4)).toMatchObject({ status: 'PENDING', mechanic: { id: ids.mechanic1 } });

    const completedWhere = { actualCompletionAt: { not: null }, status: { not: 'CANCELLED' as const } };
    expect(dash.period.jobsCreated).toBe(await prisma.serviceOrder.count());
    expect(dash.period.jobsCompleted).toBe(await prisma.serviceOrder.count({ where: completedWhere }));
    expect(dash.period.newCustomers).toBe(await prisma.customer.count());
    expect(dash.period.revenue).toBe(2332);
    expect(dash.period.feedbackCount).toBe(1);
    expect(dash.period.avgRating).toBe(5);
    // Only job 3 had a promised time, and it was completed well before it.
    expect(dash.period.onTimeRate).toBe(100);
    expect(dash.period.avgTurnaroundHours).toEqual(expect.any(Number));
    expect(dash.period.bookings).toBe(
      await prisma.booking.count({
        where: { scheduledAt: { gte: new Date(dash.period.from), lte: new Date(dash.period.to) }, status: { not: 'CANCELLED' } },
      }),
    );
  });

  it('dashboard honours a custom period and rejects invalid ones', async () => {
    const now = new Date();
    const from = dayKey(addDays(now, -6));
    const to = dayKey(now);
    const week = ok<DashboardView>(await call('get', `/dashboard?from=${from}&to=${to}`, tokens.admin));
    expect(week.bookingTrend).toHaveLength(7);
    expect(week.bookingTrend[0].date).toBe(from);
    expect(week.bookingTrend[6].date).toBe(to);
    expect(dayKey(new Date(week.period.from))).toBe(from);
    expect(dayKey(new Date(week.period.to))).toBe(to);

    const ahead = ok<DashboardView>(await call('get', `/dashboard?from=${ids.bookingDay}&to=${ids.bookingDay}`, tokens.admin));
    expect(ahead.bookingTrend).toEqual([{ date: ids.bookingDay, count: 1 }]);
    expect(ahead.revenueTrend).toEqual([{ date: ids.bookingDay, amount: 0 }]);
    expect(ahead.period.bookings).toBe(1);

    fails(await call('get', `/dashboard?from=${to}&to=${from}`, tokens.admin), 400);
    fails(await call('get', '/dashboard?from=2024-01-01&to=2025-06-30', tokens.admin), 400);
    fails(await call('get', '/dashboard?from=2026-02-30', tokens.admin), 400);
    fails(await call('get', '/dashboard?to=soon', tokens.admin), 400);
  });

  it("a technician's dashboard is limited to their own jobs and hides money, bookings and admin activity", async () => {
    const mine = ok<DashboardView>(await call('get', '/dashboard', tokens.mech1));
    expect(mine.openJobs.map((j) => j.id)).toContain(ids.job4);
    expect(mine.openJobs.every((j) => j.mechanic?.id === ids.mechanic1)).toBe(true);
    for (const key of ['revenueToday', 'revenueThisMonth', 'pendingPayments', 'totalRevenue', 'openInvoices']) {
      expect(mine.stats[key]).toBe(0);
    }
    expect(mine.period.revenue).toBe(0);
    expect(mine.revenueTrend.every((r) => r.amount === 0)).toBe(true);
    expect(mine.todaysBookings).toEqual([]);
    expect(mine.upcomingBookings).toEqual([]);
    expect(mine.notifications).toEqual([]);
    expect(mine.recentActivity.some((a) => ['Invoice', 'Payment', 'Refund', 'User', 'Setting'].includes(a.entity))).toBe(false);
    expect(mine.stats.vehiclesUnderService).toBe(
      await prisma.serviceOrder.count({ where: { mechanicId: ids.mechanic1, status: { notIn: ['DELIVERED', 'CANCELLED'] } } }),
    );

    const other = ok<DashboardView>(await call('get', '/dashboard', tokens.mech2));
    expect(other.openJobs.some((j) => j.id === ids.job4)).toBe(false);
  });

  it('reports summary carries the additional breakdowns, all computed from the database', async () => {
    const report = ok<ReportView>(await call('get', '/reports/summary', tokens.accountant));
    expect(report.revenueByDay).toHaveLength(30);
    expect(report.revenueByMonth.length).toBeGreaterThanOrEqual(1);
    expect(report.revenueByMonth.reduce((s, m) => s + m.amount, 0)).toBe(report.revenue.net);

    expect(report.jobsByStatus).toHaveLength(11);
    expect(report.jobs.created).toBe(await prisma.serviceOrder.count());
    expect(report.jobs.completed).toBe(
      await prisma.serviceOrder.count({ where: { actualCompletionAt: { not: null }, status: { not: 'CANCELLED' } } }),
    );
    expect(report.jobs.delivered).toBe(1);
    expect(report.jobs.cancelled).toBe(1);
    expect(report.jobsByStatus.find((s) => s.status === 'CANCELLED')?.count).toBe(1);
    expect(report.jobs.avgTurnaroundHours).toEqual(expect.any(Number));

    expect(report.topCustomers[0]).toEqual({ customerId: ids.customer, name: 'Anita Sharma', invoices: 1, amount: 2832 });
    const jobs = await prisma.serviceOrder.findMany({ select: { vehicle: { select: { type: true, brand: true } } } });
    expect(report.vehicleTypes.reduce((s, r) => s + r.count, 0)).toBe(jobs.length);
    for (const row of report.vehicleTypes) expect(row.count).toBe(jobs.filter((j) => j.vehicle.type === row.type).length);
    for (const row of report.topBrands) expect(row.count).toBe(jobs.filter((j) => j.vehicle.brand === row.brand).length);

    // Parts fitted on completed jobs: 2 on job 1 and 1 on job 3 (job 2's parts went back to stock).
    expect(report.topParts.find((p) => p.partId === ids.part)).toMatchObject({ partCode: 'E2E-OF', quantity: 3, amount: 1350 });

    const flow = await prisma.stockMovement.groupBy({ by: ['type'], _sum: { quantity: true } });
    expect(report.stockFlow.map((f) => f.type)).toEqual(['PURCHASE', 'SERVICE_USAGE', 'RETURN', 'ADJUSTMENT']);
    for (const f of report.stockFlow) expect(f.quantity).toBe(flow.find((x) => x.type === f.type)?._sum.quantity ?? 0);

    const parts = await prisma.part.findMany();
    expect(report.inventoryValue.skus).toBe(parts.length);
    expect(report.inventoryValue.lowStock).toBe(parts.filter((p) => p.availableStock <= p.minimumStock).length);
    expect(report.inventoryValue.atCost).toBe(parts.reduce((s, p) => s + p.availableStock * Number(p.costPrice), 0));

    // Job 1 was approved before Ravi was assigned; its estimate labour still counts for him.
    expect(report.mechanicPerformance.find((m) => m.mechanicId === ids.mechanic1)).toEqual({
      mechanicId: ids.mechanic1,
      name: 'Ravi Mechanic',
      isActive: true,
      jobsCompleted: 1,
      labourAmount: 1500,
      avgRating: 5,
      ratings: 1,
    });
    expect(report.mechanicPerformance.find((m) => m.mechanicId === ids.mechanic2)).toMatchObject({
      isActive: true,
      jobsCompleted: 1,
      labourAmount: 3300,
      avgRating: null,
      ratings: 0,
    });
    const technician = ok<{ stats: { labourBilled: number } }>(await call('get', `/mechanics/${ids.mechanic1}`, tokens.advisor));
    expect(technician.stats.labourBilled).toBe(1500);
  });

  it('reports accept a custom range and validate it', async () => {
    const old = ok<ReportView>(await call('get', '/reports/summary?from=2020-01-01&to=2020-01-31', tokens.accountant));
    expect(old.revenueByDay).toHaveLength(31);
    expect(old.revenueByMonth).toEqual([{ month: '2020-01', amount: 0 }]);
    expect(old.revenue.net).toBe(0);
    expect(old.jobs).toEqual({ created: 0, completed: 0, delivered: 0, cancelled: 0, avgTurnaroundHours: null });
    expect(old.topCustomers).toEqual([]);
    expect(old.stockFlow.every((f) => f.quantity === 0)).toBe(true);

    fails(await call('get', '/reports/summary?from=2026-03-10&to=2026-03-01', tokens.accountant), 400);
    fails(await call('get', '/reports/summary?from=2024-01-01&to=2025-12-31', tokens.accountant), 400);
    fails(await call('get', '/reports/summary?from=31-01-2026', tokens.accountant), 400);
  });
});

describe('workshop settings and the activity log', () => {
  const SETTING_KEYS = [
    'workshopName',
    'tagline',
    'address',
    'phone',
    'email',
    'gstNumber',
    'currency',
    'invoiceDueDays',
    'bookingSlotCapacity',
    'openingTime',
    'closingTime',
    'reminderIntervalMonths',
    'reminderIntervalKm',
  ];

  it('any signed-in user reads the settings; the branding endpoint is public', async () => {
    const settings = ok<Record<string, string | number>>(await call('get', '/settings', tokens.mech1));
    expect(Object.keys(settings).sort()).toEqual([...SETTING_KEYS].sort());
    fails(await call('get', '/settings'), 401);
    const branding = ok<Record<string, string>>(await call('get', '/settings/branding'));
    expect(branding).toEqual({ workshopName: settings.workshopName, tagline: settings.tagline });
  });

  it('administrators update settings partially, with validation', async () => {
    const original = ok<Record<string, string | number>>(await call('get', '/settings', tokens.admin));
    const updated = ok<Record<string, string | number>>(
      await call('put', '/settings', tokens.admin, {
        workshopName: '  Apex Auto Care Kukatpally ',
        tagline: 'Trusted multi-brand service',
        openingTime: '08:30',
        gstNumber: '36aabcu9603r1zx',
      }),
    );
    expect(updated.workshopName).toBe('Apex Auto Care Kukatpally');
    expect(updated.openingTime).toBe('08:30');
    expect(updated.gstNumber).toBe('36AABCU9603R1ZX');
    expect(updated.closingTime).toBe(original.closingTime);
    expect(ok(await call('get', '/settings/branding'))).toEqual({
      workshopName: 'Apex Auto Care Kukatpally',
      tagline: 'Trusted multi-brand service',
    });

    // The closing time must follow the opening time, including the stored one.
    fails(await call('put', '/settings', tokens.admin, { openingTime: '18:00', closingTime: '09:00' }), 400);
    fails(await call('put', '/settings', tokens.admin, { closingTime: '08:00' }), 400);
    fails(await call('put', '/settings', tokens.admin, { openingTime: '9am' }), 400);
    fails(await call('put', '/settings', tokens.admin, { gstNumber: 'NOT-A-GSTIN' }), 400);
    fails(await call('put', '/settings', tokens.admin, { bookingSlotCapacity: 0 }), 400);
    fails(await call('put', '/settings', tokens.admin, { theme: 'dark' }), 400);
    fails(await call('put', '/settings', tokens.advisor, { workshopName: 'Hijacked' }), 403);
    const unchanged = ok<Record<string, string | number>>(await call('get', '/settings', tokens.admin));
    expect(unchanged.openingTime).toBe('08:30');
    expect(unchanged.closingTime).toBe(original.closingTime);
    expect(unchanged.bookingSlotCapacity).toBe(original.bookingSlotCapacity);

    const restored = ok<Record<string, string | number>>(
      await call('put', '/settings', tokens.admin, {
        workshopName: original.workshopName,
        tagline: original.tagline,
        openingTime: original.openingTime,
        gstNumber: original.gstNumber,
      }),
    );
    expect(restored).toEqual(original);
  });

  it('administrators browse and filter the activity log', async () => {
    const all = page<ActivityRow>(await call('get', '/activity?limit=100', tokens.admin));
    expect(all.total).toBe(await prisma.activityLog.count());

    const settingRows = page<ActivityRow>(await call('get', '/activity?entity=Setting', tokens.admin));
    expect(settingRows.total).toBeGreaterThanOrEqual(2);
    expect(settingRows.rows.every((r) => r.entity === 'Setting')).toBe(true);
    expect(settingRows.rows[0].user).toMatchObject({ name: 'E2E Admin', role: 'ADMIN' });

    const declined = page<ActivityRow>(await call('get', '/activity?entity=Estimate&action=reject', tokens.admin));
    expect(declined.rows.map((r) => r.entityId)).toEqual([ids.declinedEstimate]);

    const advisorId = (await prisma.user.findUniqueOrThrow({ where: { email: 'advisor@e2e.test' } })).id;
    const byAdvisor = page<ActivityRow>(await call('get', `/activity?userId=${advisorId}&limit=100`, tokens.admin));
    expect(byAdvisor.total).toBeGreaterThan(0);
    expect(byAdvisor.rows.every((r) => r.user?.id === advisorId)).toBe(true);

    const searched = page<ActivityRow>(await call('get', `/activity?search=${ids.job3Number}`, tokens.admin));
    expect(searched.total).toBeGreaterThan(0);
    expect(searched.rows.every((r) => r.summary.includes(ids.job3Number))).toBe(true);

    // A window around today (robust to midnight) versus one long ago.
    const now = new Date();
    const recent = page<ActivityRow>(
      await call('get', `/activity?from=${dayKey(addDays(now, -1))}&to=${dayKey(addDays(now, 1))}`, tokens.admin),
    );
    expect(recent.total).toBe(all.total);
    expect(page<ActivityRow>(await call('get', '/activity?from=2020-01-01&to=2020-01-31', tokens.admin)).total).toBe(0);
  });

  it('lists the distinct audited entities, for administrators only', async () => {
    const entities = ok<string[]>(await call('get', '/activity/entities', tokens.admin));
    expect(new Set(entities).size).toBe(entities.length);
    expect(entities).toEqual([...entities].sort());
    expect(entities).toEqual(
      expect.arrayContaining(['Estimate', 'Invoice', 'Payment', 'ServiceOrder', 'Setting', 'User', 'VehicleInspection']),
    );
    for (const token of [tokens.advisor, tokens.accountant, tokens.mech1]) {
      fails(await call('get', '/activity', token), 403);
      fails(await call('get', '/activity/entities', token), 403);
    }
    fails(await call('get', '/activity?entity=Service%20Order!', tokens.admin), 400);
  });
});

describe('security hardening', () => {
  interface HistoryView {
    orders: { id: string; mechanicId: string | null }[];
    summary: { visits: number };
  }
  interface CustomerView {
    bookings: unknown[];
    feedback: unknown[];
    recentOrders: { id: string; mechanicId: string | null }[];
    totals: { invoiced: number; paid: number };
  }
  interface MechanicView {
    serviceOrders: { id: string }[];
    stats: { labourBilled: number; hoursLogged: number };
  }

  it('technicians price labour only from the rate card; advisors may set a custom rate', async () => {
    const vehicle = ok(
      await call('post', '/vehicles/register', tokens.advisor, {
        customer: { name: 'Scope Tester', email: 'scope@e2e.test', phone: '9876500011' },
        vehicle: { registrationNumber: 'TS11SC0001', brand: 'Honda', model: 'City' },
      }),
    );
    ids.scopeCustomer = vehicle.customer.id;
    ids.scopeVehicle = vehicle.id;
    const job = ok<JobRef>(await call('post', '/service-orders', tokens.advisor, { vehicleId: vehicle.id, complaint: 'Knock from the front axle' }));
    ids.scopeJob = job.id;
    await approveJob(job.id, [{ type: 'LABOUR', labourRateId: ids.labourRate, quantity: 1 }]);
    ok(await call('patch', `/service-orders/${job.id}/assign`, tokens.advisor, { mechanicId: ids.mechanic1 }));
    const path = `/service-orders/${job.id}/labour`;

    // A technician can neither invent a price nor override the rate card.
    fails(await call('post', path, tokens.mech1, { description: 'Axle inspection', hours: 1, rate: 99_999 }), 400);
    fails(await call('post', path, tokens.mech1, { labourRateId: ids.labourRate, hours: 1, rate: 1 }), 400);
    fails(await call('post', path, tokens.mech1, { labourRateId: ids.labourRate, hours: 1, rate: 0 }), 400);
    const before = await prisma.jobLabour.count({ where: { serviceOrderId: job.id } });
    expect(before).toBe(1);

    ok(await call('post', path, tokens.mech1, { labourRateId: ids.labourRate, hours: 2, rate: 1500 }));
    const logged = ok<JobDetail>(await call('post', path, tokens.mech1, { labourRateId: ids.labourRate }));
    expect(logged.labourLines.map((l) => l.amount)).toEqual([1500, 3000, 1500]);

    const custom = ok<JobDetail>(await call('post', path, tokens.advisor, { description: 'Axle bush replacement', hours: 1, rate: 2500 }));
    expect(custom.labourLines.map((l) => l.amount)).toEqual([1500, 3000, 1500, 2500]);
  });

  it("vehicle history, customer and technician profiles keep other technicians' jobs and money out", async () => {
    // Vehicle history: only the assigned technician (and office staff) see the job.
    const advisorHistory = ok<HistoryView>(await call('get', `/vehicles/${ids.scopeVehicle}/history`, tokens.advisor));
    expect(advisorHistory.orders.map((o) => o.id)).toEqual([ids.scopeJob]);
    const ownHistory = ok<HistoryView>(await call('get', `/vehicles/${ids.scopeVehicle}/history`, tokens.mech1));
    expect(ownHistory.orders.map((o) => o.id)).toEqual([ids.scopeJob]);
    const otherHistory = ok<HistoryView>(await call('get', `/vehicles/${ids.scopeVehicle}/history`, tokens.mech2));
    expect(otherHistory.orders).toEqual([]);
    expect(otherHistory.summary.visits).toBe(0);

    // Customer profile of the main workflow customer: paid invoices, a booking and feedback exist.
    const full = ok<CustomerView>(await call('get', `/customers/${ids.customer}`, tokens.advisor));
    expect(full.totals.paid).toBeGreaterThan(0);
    expect(full.bookings.length).toBeGreaterThan(0);
    expect(full.feedback.length).toBeGreaterThan(0);
    expect(full.recentOrders.map((o) => o.mechanicId)).toEqual(expect.arrayContaining([ids.mechanic1, ids.mechanic2]));
    for (const [token, mechanicId] of [
      [tokens.mech1, ids.mechanic1],
      [tokens.mech2, ids.mechanic2],
    ] as const) {
      const scoped = ok<CustomerView>(await call('get', `/customers/${ids.customer}`, token));
      expect(scoped.recentOrders.length).toBeGreaterThan(0);
      expect(scoped.recentOrders.every((o) => o.mechanicId === mechanicId)).toBe(true);
      expect(scoped.totals).toEqual({ invoiced: 0, paid: 0 });
      expect(scoped.bookings).toEqual([]);
      expect(scoped.feedback).toEqual([]);
    }
    const accounts = ok<CustomerView>(await call('get', `/customers/${ids.customer}`, tokens.accountant));
    expect(accounts.totals).toEqual(full.totals);

    // Technician profile: colleagues see neither the jobs nor the labour billed.
    const office = ok<MechanicView>(await call('get', `/mechanics/${ids.mechanic1}`, tokens.advisor));
    expect(office.serviceOrders.map((o) => o.id)).toContain(ids.scopeJob);
    expect(office.stats.labourBilled).toBeGreaterThan(0);
    const own = ok<MechanicView>(await call('get', `/mechanics/${ids.mechanic1}`, tokens.mech1));
    expect(own.serviceOrders.map((o) => o.id)).toContain(ids.scopeJob);
    expect(own.stats.labourBilled).toBe(office.stats.labourBilled);
    const colleague = ok<MechanicView>(await call('get', `/mechanics/${ids.mechanic1}`, tokens.mech2));
    expect(colleague.serviceOrders).toEqual([]);
    expect(colleague.stats.labourBilled).toBe(0);
    expect(colleague.stats.hoursLogged).toBe(office.stats.hoursLogged);
  });

  it('accepts only HS256 tokens signed with the server secret', async () => {
    const admin = await prisma.user.findUniqueOrThrow({ where: { email: 'admin@e2e.test' } });
    const payload = { sub: admin.id, role: admin.role, tv: admin.tokenVersion };
    const signer = new JwtService({ secret: process.env.JWT_SECRET });
    ok(await call('get', '/auth/me', signer.sign(payload, { algorithm: 'HS256' })));
    fails(await call('get', '/auth/me', signer.sign(payload, { algorithm: 'HS512' })), 401);
    const unsigned = [
      Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url'),
      Buffer.from(JSON.stringify({ ...payload, iat: Math.floor(Date.now() / 1000) })).toString('base64url'),
      '',
    ].join('.');
    fails(await call('get', '/auth/me', unsigned), 401);
  });

  it('rate-limits password changes so a stolen token cannot guess the current password', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const res = await call('post', '/auth/change-password', tokens.mech2, { currentPassword: `Wrong${i}pass`, newPassword: 'Another1pass' });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 5)).toEqual([400, 400, 400, 400, 400]);
    expect(statuses[5]).toBe(429);
  });

  it('changes an approved role only with a reason, logs it and signs the user out', async () => {
    const staff = ok<{ id: string }>(
      await call('post', '/users', tokens.admin, { name: 'Role Change', email: 'role.change@e2e.test', role: 'SERVICE_ADVISOR', password: PASSWORD }),
    );
    const staffToken = await login('role.change@e2e.test');
    const me = await prisma.user.findUniqueOrThrow({ where: { email: 'admin@e2e.test' } });

    // The general edit can no longer change an approved account's role.
    fails(await call('patch', `/users/${staff.id}`, tokens.admin, { role: 'ACCOUNTANT' }), 400);
    // A proper reason is required.
    fails(await call('patch', `/users/${staff.id}/role`, tokens.admin, { role: 'ACCOUNTANT' }), 400);
    fails(await call('patch', `/users/${staff.id}/role`, tokens.admin, { role: 'ACCOUNTANT', reason: 'because' }), 400);
    // No-op, self-change and non-admins are refused.
    fails(await call('patch', `/users/${staff.id}/role`, tokens.admin, { role: 'SERVICE_ADVISOR', reason: 'Same role as before, nothing changes' }), 400);
    fails(await call('patch', `/users/${me.id}/role`, tokens.admin, { role: 'ACCOUNTANT', reason: 'Trying to change my own role' }), 400);
    // Only administrators can change roles.
    for (const token of [tokens.advisor, tokens.accountant, tokens.mech1]) {
      fails(await call('patch', `/users/${staff.id}/role`, token, { role: 'ADMIN', reason: 'Promoting someone without rights' }), 403);
    }

    const reason = 'Moved to the accounts team from January';
    const updated = ok<{ role: string }>(await call('patch', `/users/${staff.id}/role`, tokens.admin, { role: 'ACCOUNTANT', reason }));
    expect(updated.role).toBe('ACCOUNTANT');
    fails(await call('get', '/auth/me', staffToken), 401);

    const log = await prisma.activityLog.findFirstOrThrow({ where: { entityId: staff.id, action: 'change_role' } });
    expect(log.summary).toContain('from Service Advisor to Accountant');
    expect(log.summary).toContain(reason);
  });

  it('a pending signup gets its role on approval, not through a role change', async () => {
    const created = ok(
      await call('post', '/auth/signup', undefined, { name: 'Pending Person', email: 'pending.role@e2e.test', password: 'Secret123' }),
    );
    fails(
      await call('patch', `/users/${created.user.id}/role`, tokens.admin, { role: 'MECHANIC', reason: 'Joining the workshop floor team' }),
      400,
    );
    const approved = ok<{ role: string; isActive: boolean }>(
      await call('patch', `/users/${created.user.id}`, tokens.admin, { isActive: true, role: 'MECHANIC' }),
    );
    expect(approved).toMatchObject({ role: 'MECHANIC', isActive: true });
  });

  it('two administrators demoting each other at once cannot leave the workshop without one', async () => {
    const second = ok<{ id: string }>(
      await call('post', '/users', tokens.admin, { name: 'Second Admin', email: 'admin2@e2e.test', role: 'ADMIN', password: PASSWORD }),
    );
    const secondToken = await login('admin2@e2e.test');
    const first = await prisma.user.findUniqueOrThrow({ where: { email: 'admin@e2e.test' } });

    const reason = 'Moving to the front desk full time';
    const results = await Promise.all([
      call('patch', `/users/${second.id}/role`, tokens.admin, { role: 'SERVICE_ADVISOR', reason }),
      call('patch', `/users/${first.id}/role`, secondToken, { role: 'SERVICE_ADVISOR', reason }),
    ]);
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect([400, 401]).toContain(statuses.find((s) => s !== 200));
    expect(await prisma.user.count({ where: { role: 'ADMIN', isActive: true } })).toBe(1);
  });
});

// Runs last so the extra job cards cannot shift the dashboard and report figures asserted above.
describe('job card list filtered by priority', () => {
  interface JobRow {
    id: string;
    priority: string;
    status: string;
    mechanic: { id: string; name: string } | null;
  }

  const jobs = async (query: string, token: string) => page<JobRow>(await call('get', `/service-orders?${query}&limit=100`, token));
  const idsOf = (list: { rows: JobRow[] }) => list.rows.map((r) => r.id);

  it('office staff get only the requested priority, with a matching total', async () => {
    // Add an URGENT job for Ravi and an unassigned LOW one; the earlier jobs are NORMAL, and job 3 is HIGH.
    const first = ok<{ id: string; customer: { id: string } }>(
      await call('post', '/vehicles/register', tokens.advisor, {
        customer: { name: 'Priority Tester', email: 'priority@e2e.test', phone: '9876500022' },
        vehicle: { registrationNumber: 'TS12PR0001', brand: 'Tata', model: 'Nexon' },
      }),
    );
    const second = ok<{ id: string }>(
      await call('post', '/vehicles', tokens.advisor, {
        customerId: first.customer.id,
        registrationNumber: 'TS12PR0002',
        brand: 'Tata',
        model: 'Punch',
      }),
    );
    const urgent = ok<JobRef & { priority: string }>(
      await call('post', '/service-orders', tokens.advisor, {
        vehicleId: first.id,
        complaint: 'Steering locks up at low speed',
        priority: 'URGENT',
        mechanicId: ids.mechanic1,
      }),
    );
    const low = ok<JobRef & { priority: string }>(
      await call('post', '/service-orders', tokens.advisor, { vehicleId: second.id, complaint: 'Wiper blades squeak', priority: 'LOW' }),
    );
    expect([urgent.priority, low.priority]).toEqual(['URGENT', 'LOW']);
    ids.urgentJob = urgent.id;
    ids.lowJob = low.id;

    let sum = 0;
    for (const priority of ['LOW', 'NORMAL', 'HIGH', 'URGENT']) {
      const list = await jobs(`priority=${priority}`, tokens.advisor);
      expect(list.total).toBe(await prisma.serviceOrder.count({ where: { priority } }));
      expect(list.rows).toHaveLength(list.total);
      expect(list.rows.every((r) => r.priority === priority)).toBe(true);
      sum += list.total;
    }
    expect(sum).toBe(await prisma.serviceOrder.count());

    expect(idsOf(await jobs('priority=URGENT', tokens.advisor))).toEqual([urgent.id]);
    expect(idsOf(await jobs('priority=LOW', tokens.advisor))).toEqual([low.id]);
    expect(idsOf(await jobs('priority=HIGH', tokens.advisor))).toEqual([ids.job3]);
    const normal = await jobs('priority=NORMAL', tokens.advisor);
    expect(idsOf(normal)).toEqual(expect.arrayContaining([ids.job, ids.job4, ids.scopeJob]));
    expect(idsOf(normal)).not.toContain(urgent.id);
  });

  it('combines with the status filter and search', async () => {
    expect(idsOf(await jobs('priority=HIGH&status=COMPLETED', tokens.advisor))).toEqual([ids.job3]);
    expect((await jobs('priority=HIGH&status=PENDING,IN_PROGRESS', tokens.advisor)).total).toBe(0);

    const pending = await jobs('priority=NORMAL&status=PENDING', tokens.advisor);
    expect(pending.total).toBe(await prisma.serviceOrder.count({ where: { priority: 'NORMAL', status: 'PENDING' } }));
    expect(idsOf(pending)).toContain(ids.job4);
    expect(pending.rows.every((r) => r.priority === 'NORMAL' && r.status === 'PENDING')).toBe(true);

    const urgentPending = await jobs('priority=URGENT&status=PENDING&status=INSPECTION', tokens.advisor);
    expect(idsOf(urgentPending)).toEqual([ids.urgentJob]);

    expect(idsOf(await jobs('priority=LOW&search=TS12PR', tokens.advisor))).toEqual([ids.lowJob]);
    expect((await jobs('priority=LOW&search=TS12PR0001', tokens.advisor)).total).toBe(0);
  });

  it('a technician only gets their own jobs, whatever the priority asked for', async () => {
    const urgentMine = await jobs('priority=URGENT', tokens.mech1);
    expect(idsOf(urgentMine)).toEqual([ids.urgentJob]);
    expect(urgentMine.rows[0].mechanic?.id).toBe(ids.mechanic1);
    expect((await jobs('priority=URGENT', tokens.mech2)).total).toBe(0);

    // Job 3 (HIGH) is Suresh's: Ravi cannot see it, not even by naming Suresh.
    expect((await jobs('priority=HIGH', tokens.mech1)).total).toBe(0);
    expect((await jobs(`priority=HIGH&mechanicId=${ids.mechanic2}`, tokens.mech1)).total).toBe(0);
    expect(idsOf(await jobs('priority=HIGH', tokens.mech2))).toEqual([ids.job3]);

    const normal = await jobs('priority=NORMAL', tokens.mech1);
    expect(normal.total).toBe(await prisma.serviceOrder.count({ where: { priority: 'NORMAL', mechanicId: ids.mechanic1 } }));
    expect(normal.total).toBeGreaterThan(0);
    expect(normal.rows.every((r) => r.priority === 'NORMAL' && r.mechanic?.id === ids.mechanic1)).toBe(true);

    // The unassigned LOW job is visible to the office only.
    expect((await jobs('priority=LOW', tokens.mech1)).total).toBe(0);
    expect((await jobs('priority=LOW', tokens.mech2)).total).toBe(0);
  });

  it('rejects a priority outside LOW, NORMAL, HIGH and URGENT', async () => {
    for (const bad of ['CRITICAL', 'urgent', '', 'HIGH&priority=LOW']) {
      const res = await call('get', `/service-orders?priority=${bad}`, tokens.advisor);
      fails(res, 400);
      expect(res.body.message).toBe('priority must be one of the following values: LOW, NORMAL, HIGH, URGENT');
    }
    fails(await call('get', '/service-orders?priority=SOON', tokens.mech1), 400);
  });
});
