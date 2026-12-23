import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { createPgAdapter } from '../src/prisma/prisma.service.js';
import { assertE2eDatabase, E2E_DATABASE } from './e2e-db.js';

// Runs the real `npm run db:check` script (prisma/check-db.ts) against the e2e
// database: a consistent dataset must pass, each kind of inconsistency must be
// reported by its own check, and the script must never change data or print
// personal details.

type Result = 'PASS' | 'WARN' | 'FAIL' | 'INFO';

interface CheckRow {
  id: string;
  group: string;
  check: string;
  result: Result;
  count: number | null;
  detail: string;
  examples: string[];
}

interface Report {
  database: string;
  serverVersion: string;
  ok: boolean;
  summary: Record<Result, number>;
  checks: CheckRow[];
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface Ids {
  adminId: string;
  partId: string;
  vehicleId: string;
  deliveredJobId: string;
  readyJobId: string;
  cancelledJobId: string;
  paidInvoiceId: string;
  openInvoiceId: string;
  partialPaymentId: string;
  supersededEstimateId: string;
}

const BACKEND_DIR = fileURLToPath(new URL('..', import.meta.url));

const CUSTOMER = { name: 'Zarina Privatecustomer', phone: '9988776655', email: 'zarina.private@example.test' };
const ADMIN_EMAIL = 'owner@check-db.e2e.test';
const PASSWORD_HASH = '$2b$04$checkDbE2eHashThatMustNeverAppearInTheReportOutput000';

const ALL_CHECKS = [
  'server.encoding',
  'server.migrations',
  'schema.foreignKeys',
  'users.admin',
  'users.inactive',
  'inventory.negative',
  'inventory.ledger',
  'inventory.low',
  'invoices.totals',
  'invoices.paid',
  'invoices.status',
  'invoices.cancelledJobs',
  'payments.amounts',
  'payments.refunds',
  'jobs.labour',
  'jobs.delivered',
  'jobs.estimates',
  'notifications.sent',
  'notifications.queued',
  'numbering.unique',
];

const prisma = new PrismaClient({ adapter: createPgAdapter() });
let ids: Ids;

function runScript(args: string[], env: NodeJS.ProcessEnv = process.env): Run {
  const res = spawnSync(process.execPath, ['prisma/check-db.ts', ...args], {
    cwd: BACKEND_DIR,
    env,
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (res.error) throw res.error;
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

function expectNoPersonalData(output: string) {
  for (const secret of [CUSTOMER.name, CUSTOMER.phone, CUSTOMER.email, ADMIN_EMAIL, PASSWORD_HASH]) {
    expect(output).not.toContain(secret);
  }
}

/** Runs the script with --json; every run is also checked for leaked personal data. */
function runJson(): { run: Run; report: Report } {
  const run = runScript(['--json']);
  expectNoPersonalData(run.stdout + run.stderr);
  let report: Report;
  try {
    report = JSON.parse(run.stdout) as Report;
  } catch {
    throw new Error(`db:check did not print JSON (exit ${run.status}): ${run.stdout}\n${run.stderr}`);
  }
  expect(report.database).toBe(E2E_DATABASE);
  return { run, report };
}

function checkOf(report: Report, id: string): CheckRow {
  const row = report.checks.find((c) => c.id === id);
  if (!row) throw new Error(`Check ${id} is missing from the report`);
  return row;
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

/** A small workshop whose figures agree everywhere, built the way the API would leave it. */
async function seedConsistent(): Promise<Ids> {
  const admin = await prisma.user.create({
    data: { name: 'Check Owner', email: ADMIN_EMAIL, passwordHash: PASSWORD_HASH, role: 'ADMIN', isActive: true },
  });
  await prisma.user.create({
    data: { name: 'Pending Advisor', email: 'pending@check-db.e2e.test', passwordHash: PASSWORD_HASH, isActive: false },
  });

  // Stock 10 = opening 12 − 2 fitted on the delivered job.
  const part = await prisma.part.create({
    data: { partCode: 'CHK-OIL', partName: 'Engine oil 5W-30', partPrice: 450, costPrice: 300, availableStock: 10, minimumStock: 2 },
  });
  await prisma.stockMovement.create({
    data: { partId: part.id, type: 'ADJUSTMENT', quantity: 12, balance: 12, note: 'Opening stock', createdById: admin.id },
  });
  await prisma.stockMovement.create({
    data: { partId: part.id, type: 'SERVICE_USAGE', quantity: -2, balance: 10, reference: 'JC-CHK-00001' },
  });

  const customer = await prisma.customer.create({ data: CUSTOMER });
  const vehicle = await prisma.vehicle.create({
    data: { registrationNumber: 'TS00CK0001', brand: 'Hyundai', model: 'Creta', customerId: customer.id },
  });

  // Job 1: delivered and paid in full, after a mistaken card payment was refunded.
  // Bill: labour 1500 + parts 900 = 2400, discount 100, GST 18% of 2300 = 414, total 2714.
  const delivered = await prisma.serviceOrder.create({
    data: {
      orderNumber: 'JC-CHK-00001',
      complaint: 'Periodic service',
      status: 'DELIVERED',
      laborCost: 1500,
      deliveredAt: new Date(),
      vehicleId: vehicle.id,
    },
  });
  await prisma.jobLabour.createMany({
    data: [
      { serviceOrderId: delivered.id, description: 'General service', hours: 1, rate: 1000, amount: 1000 },
      { serviceOrderId: delivered.id, description: 'Wheel alignment', hours: 1, rate: 500, amount: 500 },
    ],
  });
  await prisma.partUsage.create({ data: { serviceOrderId: delivered.id, partId: part.id, quantity: 2, unitPrice: 450 } });
  await prisma.estimate.create({
    data: {
      estimateNumber: 'EST-CHK-00001',
      serviceOrderId: delivered.id,
      status: 'APPROVED',
      subtotal: 2400,
      discount: 100,
      taxRate: 18,
      taxAmount: 414,
      totalAmount: 2714,
    },
  });
  const paidInvoice = await prisma.invoice.create({
    data: {
      invoiceNumber: 'INV-CHK-00001',
      status: 'PAID',
      serviceOrderId: delivered.id,
      labourTotal: 1500,
      partsTotal: 900,
      subtotal: 2400,
      discount: 100,
      taxRate: 18,
      taxAmount: 414,
      totalAmount: 2714,
      amountPaid: 2714,
      issuedAt: new Date(),
      items: {
        create: [
          { type: 'LABOUR', description: 'General service', quantity: 1, unitPrice: 1000, amount: 1000 },
          { type: 'LABOUR', description: 'Wheel alignment', quantity: 1, unitPrice: 500, amount: 500 },
          { type: 'PART', description: 'Engine oil 5W-30 (CHK-OIL)', quantity: 2, unitPrice: 450, amount: 900 },
        ],
      },
    },
  });
  const mistaken = await prisma.payment.create({
    data: {
      paymentNumber: 'PAY-CHK-00001',
      invoiceId: paidInvoice.id,
      amount: 500,
      refundedAmount: 500,
      method: 'CARD',
      status: 'REFUNDED',
      paidAt: new Date(),
    },
  });
  await prisma.refund.create({ data: { paymentId: mistaken.id, amount: 500, reason: 'Charged to the wrong card' } });
  await prisma.payment.create({
    data: { paymentNumber: 'PAY-CHK-00002', invoiceId: paidInvoice.id, amount: 2714, method: 'CASH', status: 'COMPLETED', paidAt: new Date() },
  });

  // Job 2: ready for delivery, part paid: 1180 received, 180 refunded → 1000 of 1180.
  const ready = await prisma.serviceOrder.create({
    data: { orderNumber: 'JC-CHK-00002', complaint: 'AC not cooling', status: 'READY_FOR_DELIVERY', laborCost: 1000, vehicleId: vehicle.id },
  });
  await prisma.jobLabour.create({
    data: { serviceOrderId: ready.id, description: 'AC service', hours: 2, rate: 500, amount: 1000 },
  });
  const openInvoice = await prisma.invoice.create({
    data: {
      invoiceNumber: 'INV-CHK-00002',
      status: 'PARTIALLY_PAID',
      serviceOrderId: ready.id,
      labourTotal: 1000,
      partsTotal: 0,
      subtotal: 1000,
      discount: 0,
      taxRate: 18,
      taxAmount: 180,
      totalAmount: 1180,
      amountPaid: 1000,
      issuedAt: new Date(),
      items: { create: [{ type: 'LABOUR', description: 'AC service', quantity: 2, unitPrice: 500, amount: 1000 }] },
    },
  });
  const partial = await prisma.payment.create({
    data: {
      paymentNumber: 'PAY-CHK-00003',
      invoiceId: openInvoice.id,
      amount: 1180,
      refundedAmount: 180,
      method: 'UPI',
      status: 'COMPLETED',
      paidAt: new Date(),
    },
  });
  await prisma.refund.create({ data: { paymentId: partial.id, amount: 180, reason: 'Goodwill adjustment' } });

  // Job 3: cancelled before approval; its estimate was superseded.
  const cancelled = await prisma.serviceOrder.create({
    data: { orderNumber: 'JC-CHK-00003', complaint: 'Customer changed plans', status: 'CANCELLED', vehicleId: vehicle.id },
  });
  const superseded = await prisma.estimate.create({
    data: { estimateNumber: 'EST-CHK-00002', serviceOrderId: cancelled.id, status: 'SUPERSEDED', subtotal: 800, totalAmount: 800 },
  });

  // A queued message that carries the customer's name and phone: none of it may reach the report.
  await prisma.notification.create({
    data: {
      customerId: customer.id,
      vehicleId: vehicle.id,
      serviceOrderId: ready.id,
      type: 'READY_FOR_DELIVERY',
      message: `Hello ${CUSTOMER.name}, your Creta is ready`,
      recipient: CUSTOMER.phone,
      status: 'QUEUED',
    },
  });
  const supplier = await prisma.supplier.create({ data: { name: 'Check Spares' } });
  await prisma.purchaseOrder.create({ data: { poNumber: 'PO-CHK-00001', supplierId: supplier.id } });

  return {
    adminId: admin.id,
    partId: part.id,
    vehicleId: vehicle.id,
    deliveredJobId: delivered.id,
    readyJobId: ready.id,
    cancelledJobId: cancelled.id,
    paidInvoiceId: paidInvoice.id,
    openInvoiceId: openInvoice.id,
    partialPaymentId: partial.id,
    supersededEstimateId: superseded.id,
  };
}

/** Every row count, plus the full rows (with updatedAt) of the tables the checks read most. */
async function snapshot() {
  const counts = await Promise.all([
    prisma.user.count(),
    prisma.customer.count(),
    prisma.vehicle.count(),
    prisma.part.count(),
    prisma.stockMovement.count(),
    prisma.serviceOrder.count(),
    prisma.jobLabour.count(),
    prisma.partUsage.count(),
    prisma.estimate.count(),
    prisma.invoice.count(),
    prisma.invoiceItem.count(),
    prisma.payment.count(),
    prisma.refund.count(),
    prisma.notification.count(),
    prisma.activityLog.count(),
    prisma.purchaseOrder.count(),
    prisma.counter.count(),
    prisma.setting.count(),
  ]);
  const [users, parts, orders, invoices, payments, notifications] = await Promise.all([
    prisma.user.findMany({ orderBy: { email: 'asc' } }),
    prisma.part.findMany({ orderBy: { partCode: 'asc' } }),
    prisma.serviceOrder.findMany({ orderBy: { orderNumber: 'asc' } }),
    prisma.invoice.findMany({ orderBy: { invoiceNumber: 'asc' } }),
    prisma.payment.findMany({ orderBy: { paymentNumber: 'asc' } }),
    prisma.notification.findMany({ orderBy: { createdAt: 'asc' } }),
  ]);
  return JSON.stringify({ counts, users, parts, orders, invoices, payments, notifications });
}

interface Breakage {
  name: string;
  id: string;
  /** Text one of the check's examples must contain (an identifier, never personal data). */
  example: string | null;
  apply: () => Promise<unknown>;
}

const FAILURES: Breakage[] = [
  {
    name: 'a part has negative stock',
    id: 'inventory.negative',
    example: 'CHK-OIL (-3)',
    apply: () => prisma.part.update({ where: { id: ids.partId }, data: { availableStock: -3 } }),
  },
  {
    name: 'stock differs from the stock movements',
    id: 'inventory.ledger',
    example: 'CHK-OIL (stock 7, ledger 10)',
    apply: () => prisma.part.update({ where: { id: ids.partId }, data: { availableStock: 7 } }),
  },
  {
    name: 'an invoice amount paid differs from its payments minus refunds',
    id: 'invoices.paid',
    example: 'INV-CHK-00002',
    apply: () => prisma.invoice.update({ where: { id: ids.openInvoiceId }, data: { amountPaid: 900 } }),
  },
  {
    name: 'a labour cost differs from its labour lines',
    id: 'jobs.labour',
    example: 'JC-CHK-00001 (labour cost 1200',
    apply: () => prisma.serviceOrder.update({ where: { id: ids.deliveredJobId }, data: { laborCost: 1200 } }),
  },
  {
    name: 'no administrator is active',
    id: 'users.admin',
    example: null,
    apply: () => prisma.user.update({ where: { id: ids.adminId }, data: { isActive: false } }),
  },
  {
    name: 'an invoice total does not add up',
    id: 'invoices.totals',
    example: 'INV-CHK-00001',
    apply: () => prisma.invoice.update({ where: { id: ids.paidInvoiceId }, data: { taxAmount: 400 } }),
  },
  {
    name: 'an invoice status does not match its amount paid',
    id: 'invoices.status',
    example: 'INV-CHK-00002 (PAID',
    apply: () => prisma.invoice.update({ where: { id: ids.openInvoiceId }, data: { status: 'PAID' } }),
  },
  {
    name: 'a refunded amount differs from its refund records',
    id: 'payments.refunds',
    example: 'PAY-CHK-00003',
    apply: () => prisma.payment.update({ where: { id: ids.partialPaymentId }, data: { refundedAmount: 100 } }),
  },
  {
    name: 'a delivered job has no invoice',
    id: 'jobs.delivered',
    example: 'JC-CHK-00003 (no invoice)',
    apply: () => prisma.serviceOrder.update({ where: { id: ids.cancelledJobId }, data: { status: 'DELIVERED' } }),
  },
  {
    name: 'a cancelled job keeps an open invoice',
    id: 'invoices.cancelledJobs',
    example: 'INV-CHK-00002',
    apply: () => prisma.serviceOrder.update({ where: { id: ids.readyJobId }, data: { status: 'CANCELLED' } }),
  },
  {
    name: 'a cancelled job keeps an open estimate',
    id: 'jobs.estimates',
    example: 'EST-CHK-00002 (SENT',
    apply: () => prisma.estimate.update({ where: { id: ids.supersededEstimateId }, data: { status: 'SENT' } }),
  },
];

const WARNINGS: Breakage[] = [
  {
    name: 'a part has stock but no movement history',
    id: 'inventory.ledger',
    example: 'CHK-LEGACY (stock 5)',
    apply: () =>
      prisma.part.create({ data: { partCode: 'CHK-LEGACY', partName: 'Legacy wiper', partPrice: 300, availableStock: 5 } }),
  },
  {
    name: 'a job card has a labour cost but no labour lines',
    id: 'jobs.labour',
    example: 'JC-CHK-00004 (labour cost 750',
    apply: () =>
      prisma.serviceOrder.create({
        data: { orderNumber: 'JC-CHK-00004', complaint: 'Old job card', status: 'APPROVED', laborCost: 750, vehicleId: ids.vehicleId },
      }),
  },
  {
    name: 'a refund after delivery reopens the balance',
    id: 'jobs.delivered',
    example: 'JC-CHK-00002 (invoice INV-CHK-00002 PARTIALLY_PAID)',
    apply: () => prisma.serviceOrder.update({ where: { id: ids.readyJobId }, data: { status: 'DELIVERED', deliveredAt: new Date() } }),
  },
];

describe('npm run db:check (prisma/check-db.ts)', () => {
  beforeAll(async () => {
    assertE2eDatabase();
    await prisma.$connect();
  });

  beforeEach(async () => {
    await cleanDatabase();
    ids = await seedConsistent();
  });

  afterAll(async () => {
    await cleanDatabase();
    await prisma.$disconnect();
  });

  it('passes a consistent database: exit 0 and every check PASS or INFO', () => {
    const { run, report } = runJson();

    expect(run.status).toBe(0);
    expect(report.ok).toBe(true);
    expect(report.checks.map((c) => c.id)).toEqual(ALL_CHECKS);
    for (const c of report.checks) expect(['PASS', 'INFO'], `${c.id}: ${c.result} ${c.detail}`).toContain(c.result);
    expect(report.summary).toEqual({ PASS: 16, WARN: 0, FAIL: 0, INFO: 4 });

    expect(checkOf(report, 'users.admin').count).toBe(1);
    expect(checkOf(report, 'users.inactive').count).toBe(1);
    expect(checkOf(report, 'notifications.queued').count).toBe(1);
    expect(checkOf(report, 'notifications.sent').count).toBe(0);
    expect(checkOf(report, 'inventory.low')).toMatchObject({ count: 0, result: 'INFO' });
  });

  it('prints a readable table with a summary line', () => {
    const run = runScript([]);

    expect(run.status).toBe(0);
    expectNoPersonalData(run.stdout + run.stderr);
    expect(run.stdout).toContain(`Database check: ${E2E_DATABASE}`);
    expect(run.stdout).toMatch(/Check\s+Result\s+Detail/);
    expect(run.stdout).toMatch(/Amount paid\s+PASS/);
    expect(run.stdout).toContain('20 checks: 16 PASS, 0 WARN, 0 FAIL, 4 INFO.');
    expect(run.stdout).toContain('No data was changed.');
  });

  it('never modifies data', async () => {
    // Include an inconsistency so the failing code paths run too.
    await prisma.part.update({ where: { id: ids.partId }, data: { availableStock: 7 } });
    const before = await snapshot();

    expect(runScript(['--json']).status).toBe(1);
    expect(runScript([]).status).toBe(1);

    expect(await snapshot()).toBe(before);
  });

  it.each(FAILURES)('FAILs with exit 1 when $name', async ({ id, example, apply }) => {
    await apply();
    const { run, report } = runJson();

    expect(run.status).toBe(1);
    expect(report.ok).toBe(false);
    const row = checkOf(report, id);
    expect(row.result, row.detail).toBe('FAIL');
    expect(row.detail.length).toBeGreaterThan(0);
    if (example) expect(row.examples.some((e) => e.includes(example)), row.examples.join(' | ')).toBe(true);
    expect(report.summary.FAIL).toBeGreaterThanOrEqual(1);
  });

  it.each(WARNINGS)('WARNs (exit 0) when $name', async ({ id, example, apply }) => {
    await apply();
    const { run, report } = runJson();

    expect(run.status).toBe(0);
    expect(report.ok).toBe(true);
    const row = checkOf(report, id);
    expect(row.result, row.detail).toBe('WARN');
    if (example) expect(row.examples.some((e) => e.includes(example)), row.examples.join(' | ')).toBe(true);
    expect(report.summary.FAIL).toBe(0);
  });

  it('reports a failing check in the table and the summary line', async () => {
    await prisma.serviceOrder.update({ where: { id: ids.deliveredJobId }, data: { laborCost: 1200 } });
    const run = runScript([]);

    expect(run.status).toBe(1);
    expectNoPersonalData(run.stdout + run.stderr);
    expect(run.stdout).toMatch(/Labour cost\s+FAIL\s+1 job card whose labour cost differs/);
    expect(run.stdout).toContain('JC-CHK-00001');
    expect(run.stdout).toContain('1 FAIL');
  });

  it('prints usage for --help without connecting to a database', () => {
    const run = runScript(['--help'], { ...process.env, DATABASE_URL: '' });

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('Usage:');
    expect(run.stdout).toContain('npm run db:check -- --json');
  });

  it('rejects unknown arguments with exit 1', () => {
    const run = runScript(['--fix']);

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('Unexpected argument: --fix');
    expect(run.stdout).toBe('');
  });
});
