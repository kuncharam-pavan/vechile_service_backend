/**
 * Read-only integrity check of the workshop database (`npm run db:check`).
 *
 *   npm run db:check              readable report
 *   npm run db:check -- --json    the same results as JSON
 *   npm run db:check -- --help    usage
 *
 * Connects with the same DATABASE_URL as the API and verifies what the API
 * maintains: UTF8 encoding, applied migrations, foreign keys, an active
 * administrator, stock against the stock ledger, invoice maths, amounts paid,
 * refunds, labour totals, delivery rules and unique document numbers.
 *
 * It never writes: every check runs SELECT queries (static SQL, no interpolated
 * input) inside its own READ ONLY, REPEATABLE READ transaction, so it is safe on a
 * live database. Examples identify records by document number or part code only;
 * customer names, phone numbers, e-mail addresses and password hashes are never
 * read or printed. Money is compared with a tolerance of 0.01.
 *
 * Exit code 1 when any check FAILs (or the check cannot run), 0 otherwise.
 *
 * Runs directly with Node 24 (type stripping): keep this file to erasable
 * TypeScript syntax and self-contained (packages only, no relative imports).
 */
import 'dotenv/config';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from '@prisma/client';

type Result = 'PASS' | 'WARN' | 'FAIL' | 'INFO';
type Tx = Prisma.TransactionClient;

interface Outcome {
  result: Result;
  detail: string;
  /** Offending rows (or the counted rows of an INFO check); null when not applicable. */
  count: number | null;
  /** At most MAX_EXAMPLES identifiers: document numbers or part codes, never personal data. */
  examples: string[];
}

interface CheckResult extends Outcome {
  id: string;
  group: string;
  check: string;
}

interface CheckDef {
  id: string;
  group: string;
  check: string;
  run: (tx: Tx) => Promise<Outcome>;
}

/** Offending rows: the total count and up to 10 identifiers (each query ends with LIMIT 10). */
interface RefRow {
  ref: string;
  total: number;
}

class UsageError extends Error {}

const MAX_EXAMPLES = 10;
const RESULTS: readonly Result[] = ['PASS', 'WARN', 'FAIL', 'INFO'];
const MIGRATIONS_DIR = new URL('./migrations/', import.meta.url);
const SCHEMA_FILE = new URL('./schema.prisma', import.meta.url);
const USAGE = `Usage:
  npm run db:check               check the database in DATABASE_URL and print a report
  npm run db:check -- --json     print the results as JSON
  npm run db:check -- --help     show this help

Read-only: every query is a SELECT inside a READ ONLY transaction; nothing is changed.
Results: PASS, WARN (worth a look), FAIL (inconsistent data), INFO (counts).
Exit code 1 when any check FAILs, 0 otherwise.`;

// ─────────────────────────────────────────────── helpers

function outcome(result: Result, detail: string, count: number | null = null, examples: string[] = []): Outcome {
  return { result, detail, count, examples: examples.slice(0, MAX_EXAMPLES) };
}

function total(rows: RefRow[]): number {
  return rows[0]?.total ?? 0;
}

function refs(rows: RefRow[]): string[] {
  return rows.map((r) => r.ref);
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function errorMessage(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  // Prisma errors span several lines; the last non-empty one carries the database message.
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return (lines.at(-1) ?? 'Unknown error').slice(0, 300);
}

/** Runs `work` in a READ ONLY, REPEATABLE READ transaction (one consistent snapshot). */
async function readOnly<T>(prisma: PrismaClient, work: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      const [mode] = await tx.$queryRaw<{ mode: string }[]>`SELECT set_config('transaction_read_only', 'on', true) AS mode`;
      if (mode?.mode !== 'on') throw new Error('Could not start a read-only transaction');
      return work(tx);
    },
    { isolationLevel: 'RepeatableRead', maxWait: 10_000, timeout: 120_000 },
  );
}

/** Migration folders shipped with this code (prisma/migrations/<name>/migration.sql), oldest first. */
function localMigrations(): string[] {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(new URL(`./${d.name}/migration.sql`, MIGRATIONS_DIR)))
    .map((d) => d.name)
    .sort();
}

/**
 * Foreign-key constraints the migrations create, replaying ADD / RENAME / DROP
 * CONSTRAINT and DROP / RENAME TABLE in order. Returns constraint name → table.
 */
function expectedForeignKeys(migrations: string[]): Map<string, string> {
  const fks = new Map<string, string>();
  const ident = String.raw`(?:"[^"]+"\.)?"([^"]+)"`;
  const tableRe = new RegExp(String.raw`^(?:ALTER|CREATE)\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:ONLY\s+)?${ident}`, 'i');
  const addRe = /CONSTRAINT\s+"([^"]+)"\s+FOREIGN\s+KEY/gi;
  const renameConstraintRe = /RENAME\s+CONSTRAINT\s+"([^"]+)"\s+TO\s+"([^"]+)"/i;
  const dropConstraintRe = /DROP\s+CONSTRAINT\s+(?:IF\s+EXISTS\s+)?"([^"]+)"/gi;
  const renameTableRe = /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(?:"[^"]+"\.)?"([^"]+)"\s+RENAME\s+TO\s+"([^"]+)"/i;
  const dropTableRe = new RegExp(String.raw`^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?${ident}`, 'i');

  for (const name of migrations) {
    const sql = readFileSync(new URL(`./${name}/migration.sql`, MIGRATIONS_DIR), 'utf8');
    const statements = sql
      .split(';')
      .map((s) =>
        s
          .split('\n')
          .filter((line) => !line.trim().startsWith('--'))
          .join('\n')
          .trim(),
      )
      .filter(Boolean);
    for (const stmt of statements) {
      const droppedTable = dropTableRe.exec(stmt);
      if (droppedTable) {
        for (const [fk, table] of fks) if (table === droppedTable[1]) fks.delete(fk);
        continue;
      }
      const renamedTable = renameTableRe.exec(stmt);
      if (renamedTable) {
        for (const [fk, table] of fks) if (table === renamedTable[1]) fks.set(fk, renamedTable[2]);
        continue;
      }
      const table = tableRe.exec(stmt)?.[1];
      if (!table) continue;
      for (const m of stmt.matchAll(dropConstraintRe)) fks.delete(m[1]);
      const renamed = renameConstraintRe.exec(stmt);
      if (renamed && fks.has(renamed[1])) {
        fks.delete(renamed[1]);
        fks.set(renamed[2], table);
      }
      for (const m of stmt.matchAll(addRe)) fks.set(m[1], table);
    }
  }
  return fks;
}

/** Relations declared with `fields:` in schema.prisma: each one needs a foreign key. */
function schemaRelationCount(): number | null {
  if (!existsSync(SCHEMA_FILE)) return null;
  return readFileSync(SCHEMA_FILE, 'utf8')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//') && /@relation\([^)]*fields:/.test(line)).length;
}

// ─────────────────────────────────────────────── server & schema

async function checkEncoding(tx: Tx): Promise<Outcome> {
  const [row] = await tx.$queryRaw<{ encoding: string }[]>`SELECT current_setting('server_encoding') AS encoding`;
  const encoding = row?.encoding ?? 'unknown';
  return encoding.toUpperCase() === 'UTF8'
    ? outcome('PASS', 'Database encoding is UTF8.')
    : outcome(
        'FAIL',
        `Database encoding is ${encoding}, not UTF8: text such as "₹" cannot be stored. ` +
          'Create a UTF8 database (ENCODING \'UTF8\' TEMPLATE template0) and move the data into it.',
      );
}

/**
 * Every migration folder must be recorded in _prisma_migrations as finished and not
 * rolled back. `current` tells the runner whether the data checks can run.
 */
async function checkMigrations(tx: Tx): Promise<Outcome & { current: boolean }> {
  const local = localMigrations();
  const [table] = await tx.$queryRaw<{ present: boolean }[]>`SELECT to_regclass('_prisma_migrations') IS NOT NULL AS present`;
  if (!table?.present) {
    return {
      ...outcome('FAIL', 'No _prisma_migrations table: the database was not set up with `npm run db:migrate`.'),
      current: false,
    };
  }
  const rows = await tx.$queryRaw<{ name: string; finished: boolean; rolledBack: boolean }[]>`
    SELECT migration_name AS name, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS "rolledBack"
    FROM _prisma_migrations`;
  const applied = new Set(rows.filter((r) => r.finished && !r.rolledBack).map((r) => r.name));
  const failed = [...new Set(rows.filter((r) => !r.finished && !r.rolledBack && !applied.has(r.name)).map((r) => r.name))].sort();
  const missing = local.filter((m) => !applied.has(m) && !failed.includes(m));
  const unknown = [...applied].filter((m) => !local.includes(m)).sort();
  const problems = [...failed.map((m) => `${m} (failed)`), ...missing.map((m) => `${m} (not applied)`)];
  if (problems.length > 0) {
    return {
      ...outcome(
        'FAIL',
        `${plural(problems.length, 'migration')} of ${local.length} not applied. ` +
          'Run `npm run db:migrate`; a failed migration must be resolved first (see `npx prisma migrate status`).',
        problems.length,
        problems,
      ),
      current: false,
    };
  }
  if (unknown.length > 0) {
    return {
      ...outcome(
        'WARN',
        `All ${local.length} migrations applied, but the database also has ${plural(unknown.length, 'migration')} ` +
          'this copy of the code does not ship: the code may be older than the database.',
        unknown.length,
        unknown,
      ),
      current: true,
    };
  }
  return { ...outcome('PASS', `All ${local.length} migrations are applied.`, 0), current: true };
}

async function checkForeignKeys(tx: Tx): Promise<Outcome> {
  const expected = expectedForeignKeys(localMigrations());
  const present = await tx.$queryRaw<{ name: string; validated: boolean }[]>`
    SELECT c.conname::text AS name, c.convalidated AS validated
    FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.contype = 'f' AND n.nspname = current_schema()
    ORDER BY c.conname`;
  const names = new Set(present.map((p) => p.name));
  const missing = [...expected.keys()].filter((fk) => !names.has(fk)).sort();
  const notValidated = present.filter((p) => !p.validated).map((p) => p.name);
  const extra = present.map((p) => p.name).filter((fk) => !expected.has(fk));
  const relations = schemaRelationCount();

  if (present.length === 0) {
    return outcome('FAIL', 'No foreign-key constraints found: related records are not protected. Run `npm run db:migrate`.', 0);
  }
  if (missing.length > 0) {
    return outcome(
      'FAIL',
      `${plural(missing.length, 'foreign key')} created by the migrations ${missing.length === 1 ? 'is' : 'are'} missing ` +
        `(${present.length} present, ${expected.size} expected). Records may point at rows that do not exist.`,
      missing.length,
      missing,
    );
  }
  const notes: string[] = [];
  if (notValidated.length > 0) notes.push(`${plural(notValidated.length, 'constraint')} NOT VALID (existing rows unchecked)`);
  if (extra.length > 0) notes.push(`${plural(extra.length, 'extra constraint')} not created by the migrations`);
  if (relations !== null && relations !== expected.size) {
    notes.push(`schema.prisma declares ${relations} relations but the migrations create ${expected.size}`);
  }
  const summary = `${present.length - extra.length} of ${expected.size} expected foreign keys present`;
  return notes.length > 0
    ? outcome('WARN', `${summary}; ${notes.join('; ')}.`, notValidated.length + extra.length, [...notValidated, ...extra])
    : outcome('PASS', `${summary}${relations !== null ? ` (one per relation in schema.prisma)` : ''}.`, 0);
}

// ─────────────────────────────────────────────── users

async function checkAdmin(tx: Tx): Promise<Outcome> {
  const admins = await tx.user.count({ where: { role: 'ADMIN', isActive: true } });
  return admins > 0
    ? outcome('PASS', `${plural(admins, 'active administrator')}.`, admins)
    : outcome(
        'FAIL',
        'No active administrator: nobody can manage users or settings. ' +
          'Run `npm run users -- activate <email> --role ADMIN` for an existing account.',
        0,
      );
}

async function checkInactiveAccounts(tx: Tx): Promise<Outcome> {
  const [inactive, neverSignedIn] = await Promise.all([
    tx.user.count({ where: { isActive: false } }),
    tx.user.count({ where: { isActive: false, lastLoginAt: null } }),
  ]);
  if (inactive === 0) return outcome('INFO', 'No inactive accounts.', 0);
  return outcome(
    'INFO',
    `${plural(inactive, 'inactive account')}: ${neverSignedIn} never signed in (awaiting activation), ` +
      `${inactive - neverSignedIn} deactivated. Review them under Administration → Users.`,
    inactive,
  );
}

// ─────────────────────────────────────────────── inventory

async function checkNegativeStock(tx: Tx): Promise<Outcome> {
  const rows = await tx.$queryRaw<RefRow[]>`
    SELECT "partCode" || ' (' || "availableStock" || ')' AS ref, count(*) OVER ()::int AS total
    FROM "Part" WHERE "availableStock" < 0
    ORDER BY "partCode" LIMIT 10`;
  return total(rows) > 0
    ? outcome('FAIL', `${plural(total(rows), 'part')} with negative stock (the API never allows it).`, total(rows), refs(rows))
    : outcome('PASS', 'No part has negative stock.', 0);
}

/** Every stock change goes through StockService, which writes a signed StockMovement: their sum is the stock. */
async function checkStockLedger(tx: Tx): Promise<Outcome> {
  const parts = await tx.part.count();
  const mismatched = await tx.$queryRaw<RefRow[]>`
    SELECT p."partCode" || ' (stock ' || p."availableStock" || ', ledger ' || l.moved || ')' AS ref,
           count(*) OVER ()::int AS total
    FROM "Part" p
    JOIN (SELECT "partId", sum(quantity) AS moved FROM "StockMovement" GROUP BY "partId") l ON l."partId" = p.id
    WHERE l.moved <> p."availableStock"
    ORDER BY p."partCode" LIMIT 10`;
  const untracked = await tx.$queryRaw<RefRow[]>`
    SELECT p."partCode" || ' (stock ' || p."availableStock" || ')' AS ref, count(*) OVER ()::int AS total
    FROM "Part" p
    WHERE p."availableStock" <> 0 AND NOT EXISTS (SELECT 1 FROM "StockMovement" m WHERE m."partId" = p.id)
    ORDER BY p."partCode" LIMIT 10`;
  const untrackedNote =
    `${plural(total(untracked), 'part')} with stock but no movement history ` +
    '(added before the stock ledger existed, or edited directly in the database)';
  if (total(mismatched) > 0) {
    return outcome(
      'FAIL',
      `${plural(total(mismatched), 'part')} whose stock differs from the sum of its stock movements` +
        (total(untracked) > 0 ? `; also ${untrackedNote}` : '') +
        '. Investigate before correcting with a stock adjustment.',
      total(mismatched) + total(untracked),
      [...refs(mismatched), ...refs(untracked)],
    );
  }
  if (total(untracked) > 0) {
    return outcome(
      'WARN',
      `${untrackedNote}. Their stock cannot be verified; a stock count and adjustment starts their history.`,
      total(untracked),
      refs(untracked),
    );
  }
  return outcome('PASS', `${plural(parts, 'part')}: stock equals the sum of the stock movements.`, 0);
}

async function checkLowStock(tx: Tx): Promise<Outcome> {
  const rows = await tx.$queryRaw<RefRow[]>`
    SELECT "partCode" || ' (' || "availableStock" || '/' || "minimumStock" || ')' AS ref, count(*) OVER ()::int AS total
    FROM "Part" WHERE "availableStock" <= "minimumStock"
    ORDER BY "availableStock", "partCode" LIMIT 10`;
  return total(rows) > 0
    ? outcome('INFO', `${plural(total(rows), 'part')} at or below minimum stock (stock/minimum).`, total(rows), refs(rows))
    : outcome('INFO', 'No part is at or below its minimum stock.', 0);
}

// ─────────────────────────────────────────────── invoices

/**
 * Billing maths of computeTotals(): total = subtotal − discount + tax, discount within
 * [0, subtotal]. Itemised invoices (built by the API) must also match their lines:
 * subtotal = Σ items = labourTotal + partsTotal, tax = round((subtotal − discount) × rate%, 2).
 */
async function checkInvoiceTotals(tx: Tx): Promise<Outcome> {
  const invoices = await tx.invoice.count();
  const wrong = await tx.$queryRaw<RefRow[]>`
    SELECT i."invoiceNumber" AS ref, count(*) OVER ()::int AS total
    FROM "Invoice" i
    LEFT JOIN (
      SELECT "invoiceId", sum(amount) AS items,
             COALESCE(sum(amount) FILTER (WHERE type = 'LABOUR'), 0) AS labour,
             COALESCE(sum(amount) FILTER (WHERE type = 'PART'), 0) AS parts
      FROM "InvoiceItem" GROUP BY "invoiceId"
    ) it ON it."invoiceId" = i.id
    WHERE abs(i."totalAmount" - (i.subtotal - i.discount + i."taxAmount")) > 0.01
       OR i.subtotal < 0 OR i."taxAmount" < 0 OR i.discount < 0 OR i.discount > i.subtotal + 0.01
       OR (it."invoiceId" IS NOT NULL AND (
            abs(i.subtotal - it.items) > 0.01
         OR abs(i.subtotal - (i."labourTotal" + i."partsTotal")) > 0.01
         OR abs(i."labourTotal" - it.labour) > 0.01
         OR abs(i."partsTotal" - it.parts) > 0.01
         OR abs(i."taxAmount" - round((i.subtotal - i.discount) * i."taxRate" / 100, 2)) > 0.01))
    ORDER BY i."invoiceNumber" LIMIT 10`;
  const unitemised = await tx.$queryRaw<RefRow[]>`
    SELECT i."invoiceNumber" AS ref, count(*) OVER ()::int AS total
    FROM "Invoice" i
    WHERE i.subtotal <> 0 AND NOT EXISTS (SELECT 1 FROM "InvoiceItem" it WHERE it."invoiceId" = i.id)
    ORDER BY i."invoiceNumber" LIMIT 10`;
  const unitemisedNote =
    `${plural(total(unitemised), 'invoice')} without line items (created before itemised invoices, or edited directly), ` +
    'so only their total can be verified';
  if (total(wrong) > 0) {
    return outcome(
      'FAIL',
      `${plural(total(wrong), 'invoice')} whose amounts do not add up (subtotal − discount + tax = total, ` +
        `lines, labour/parts totals or tax rate)` +
        (total(unitemised) > 0 ? `; also ${unitemisedNote}` : '') +
        '.',
      total(wrong) + total(unitemised),
      [...refs(wrong), ...refs(unitemised)],
    );
  }
  if (total(unitemised) > 0) return outcome('WARN', `${unitemisedNote}.`, total(unitemised), refs(unitemised));
  return outcome('PASS', `${plural(invoices, 'invoice')}: subtotal − discount + tax = total, matching the lines.`, 0);
}

/**
 * PaymentsService adds each payment to amountPaid and subtracts each refund, so
 * amountPaid = Σ collected payments (COMPLETED or REFUNDED) − Σ their refunds,
 * and it never exceeds the invoice total.
 */
async function checkAmountPaid(tx: Tx): Promise<Outcome> {
  const rows = await tx.$queryRaw<RefRow[]>`
    WITH paid AS (
      SELECT "invoiceId", sum(amount) AS collected
      FROM "Payment" WHERE status IN ('COMPLETED', 'REFUNDED') GROUP BY "invoiceId"
    ), refunded AS (
      SELECT p."invoiceId", sum(r.amount) AS refunded
      FROM "Refund" r JOIN "Payment" p ON p.id = r."paymentId"
      WHERE p.status IN ('COMPLETED', 'REFUNDED') GROUP BY p."invoiceId"
    )
    SELECT i."invoiceNumber" || ' (recorded ' || i."amountPaid" || ', payments − refunds '
             || (COALESCE(pd.collected, 0) - COALESCE(rf.refunded, 0)) || ', total ' || i."totalAmount" || ')' AS ref,
           count(*) OVER ()::int AS total
    FROM "Invoice" i
    LEFT JOIN paid pd ON pd."invoiceId" = i.id
    LEFT JOIN refunded rf ON rf."invoiceId" = i.id
    WHERE abs(i."amountPaid" - (COALESCE(pd.collected, 0) - COALESCE(rf.refunded, 0))) > 0.01
       OR i."amountPaid" < 0
       OR i."amountPaid" > i."totalAmount" + 0.01
    ORDER BY i."invoiceNumber" LIMIT 10`;
  return total(rows) > 0
    ? outcome(
        'FAIL',
        `${plural(total(rows), 'invoice')} whose amount paid differs from its payments minus refunds, or exceeds its total. ` +
          'Balances, receivables and the delivery rule rely on this figure.',
        total(rows),
        refs(rows),
      )
    : outcome('PASS', 'Every amount paid equals the payments received minus refunds.', 0);
}

/**
 * invoiceStatusFor(): PAID when amountPaid ≥ total, ISSUED when nothing is paid,
 * otherwise PARTIALLY_PAID. DRAFT and CANCELLED invoices carry no payments.
 */
async function checkInvoiceStatus(tx: Tx): Promise<Outcome> {
  const rows = await tx.$queryRaw<RefRow[]>`
    SELECT i."invoiceNumber" || ' (' || i.status || ', paid ' || i."amountPaid" || ' of ' || i."totalAmount" || ')' AS ref,
           count(*) OVER ()::int AS total
    FROM "Invoice" i
    WHERE (i.status IN ('DRAFT', 'CANCELLED') AND i."amountPaid" <> 0)
       OR (i.status IN ('ISSUED', 'PARTIALLY_PAID', 'PAID') AND i.status::text <> CASE
             WHEN i."amountPaid" >= i."totalAmount" THEN 'PAID'
             WHEN i."amountPaid" <= 0 THEN 'ISSUED'
             ELSE 'PARTIALLY_PAID' END)
    ORDER BY i."invoiceNumber" LIMIT 10`;
  return total(rows) > 0
    ? outcome(
        'FAIL',
        `${plural(total(rows), 'invoice')} whose status does not match the amount paid ` +
          '(PAID = fully paid, PARTIALLY_PAID = part paid, ISSUED = unpaid; drafts and cancelled invoices hold no payments).',
        total(rows),
        refs(rows),
      )
    : outcome('PASS', 'Every invoice status matches its amount paid.', 0);
}

/** cancelBlocker(): a job can only be cancelled after its invoice has been cancelled. */
async function checkCancelledJobInvoices(tx: Tx): Promise<Outcome> {
  const rows = await tx.$queryRaw<RefRow[]>`
    SELECT i."invoiceNumber" || ' (' || i.status || ', job ' || o."orderNumber" || ')' AS ref, count(*) OVER ()::int AS total
    FROM "Invoice" i JOIN "ServiceOrder" o ON o.id = i."serviceOrderId"
    WHERE o.status = 'CANCELLED' AND i.status <> 'CANCELLED'
    ORDER BY i."invoiceNumber" LIMIT 10`;
  return total(rows) > 0
    ? outcome('FAIL', `${plural(total(rows), 'cancelled job')} with an invoice that is not cancelled.`, total(rows), refs(rows))
    : outcome('PASS', 'No cancelled job has an open invoice.', 0);
}

// ─────────────────────────────────────────────── payments & refunds

async function checkPaymentAmounts(tx: Tx): Promise<Outcome> {
  const rows = await tx.$queryRaw<RefRow[]>`
    SELECT ref, count(*) OVER ()::int AS total FROM (
      SELECT COALESCE(p."paymentNumber", 'payment ' || left(p.id::text, 8))
               || ' (amount ' || p.amount || ', refunded ' || p."refundedAmount"
               || ', refund records ' || COALESCE(r.refund_sum, 0) || ')' AS ref
      FROM "Payment" p
      LEFT JOIN (SELECT "paymentId", sum(amount) AS refund_sum FROM "Refund" GROUP BY "paymentId") r ON r."paymentId" = p.id
      WHERE p.amount < 0 OR p."refundedAmount" < 0
         OR p."refundedAmount" > p.amount + 0.01 OR COALESCE(r.refund_sum, 0) > p.amount + 0.01
      UNION ALL
      SELECT 'refund ' || left(r.id::text, 8) || ' on ' || COALESCE(p."paymentNumber", 'payment ' || left(p.id::text, 8))
               || ' (amount ' || r.amount || ')'
      FROM "Refund" r JOIN "Payment" p ON p.id = r."paymentId"
      WHERE r.amount < 0
    ) x
    ORDER BY ref LIMIT 10`;
  return total(rows) > 0
    ? outcome(
        'FAIL',
        `${plural(total(rows), 'payment or refund', 'payments or refunds')} with a negative amount, or refunded beyond the payment.`,
        total(rows),
        refs(rows),
      )
    : outcome('PASS', 'No negative amounts; no payment is refunded beyond its amount.', 0);
}

/**
 * PaymentsService.refund(): refundedAmount = Σ refund rows; the payment becomes
 * REFUNDED once fully refunded and stays COMPLETED otherwise. Only completed
 * payments can be refunded.
 */
async function checkRefundTotals(tx: Tx): Promise<Outcome> {
  const rows = await tx.$queryRaw<RefRow[]>`
    SELECT COALESCE(p."paymentNumber", 'payment ' || left(p.id::text, 8))
             || ' (' || p.status || ', refunded ' || p."refundedAmount" || ', refund records ' || COALESCE(r.refund_sum, 0)
             || ', amount ' || p.amount || ')' AS ref,
           count(*) OVER ()::int AS total
    FROM "Payment" p
    LEFT JOIN (SELECT "paymentId", sum(amount) AS refund_sum FROM "Refund" GROUP BY "paymentId") r ON r."paymentId" = p.id
    WHERE abs(p."refundedAmount" - COALESCE(r.refund_sum, 0)) > 0.01
       OR (p.status = 'COMPLETED' AND p.amount > 0 AND p."refundedAmount" >= p.amount)
       OR (p.status = 'REFUNDED' AND p."refundedAmount" < p.amount)
       OR (p.status IN ('PENDING', 'FAILED') AND (p."refundedAmount" <> 0 OR r.refund_sum IS NOT NULL))
    ORDER BY 1 LIMIT 10`;
  return total(rows) > 0
    ? outcome(
        'FAIL',
        `${plural(total(rows), 'payment')} whose refunded amount differs from its refund records, or whose status ` +
          'does not match it (REFUNDED = fully refunded).',
        total(rows),
        refs(rows),
      )
    : outcome('PASS', "Every payment's refunded amount equals its refund records.", 0);
}

// ─────────────────────────────────────────────── job cards

/** ServiceOrdersService.syncLabourCost(): laborCost = Σ JobLabour.amount after every change. */
async function checkLabourCost(tx: Tx): Promise<Outcome> {
  const mismatched = await tx.$queryRaw<RefRow[]>`
    SELECT o."orderNumber" || ' (labour cost ' || o."laborCost" || ', lines ' || l.line_sum || ')' AS ref,
           count(*) OVER ()::int AS total
    FROM "ServiceOrder" o
    JOIN (SELECT "serviceOrderId", sum(amount) AS line_sum FROM "JobLabour" GROUP BY "serviceOrderId") l
      ON l."serviceOrderId" = o.id
    WHERE abs(o."laborCost" - l.line_sum) > 0.01
    ORDER BY o."orderNumber" LIMIT 10`;
  const unlined = await tx.$queryRaw<RefRow[]>`
    SELECT o."orderNumber" || ' (labour cost ' || o."laborCost" || ')' AS ref, count(*) OVER ()::int AS total
    FROM "ServiceOrder" o
    WHERE o."laborCost" <> 0 AND NOT EXISTS (SELECT 1 FROM "JobLabour" j WHERE j."serviceOrderId" = o.id)
    ORDER BY o."orderNumber" LIMIT 10`;
  const unlinedNote =
    `${plural(total(unlined), 'job card')} with a labour cost but no labour lines ` +
    '(created before labour lines existed, or edited directly)';
  if (total(mismatched) > 0) {
    return outcome(
      'FAIL',
      `${plural(total(mismatched), 'job card')} whose labour cost differs from the sum of its labour lines` +
        (total(unlined) > 0 ? `; also ${unlinedNote}` : '') +
        '.',
      total(mismatched) + total(unlined),
      [...refs(mismatched), ...refs(unlined)],
    );
  }
  if (total(unlined) > 0) return outcome('WARN', `${unlinedNote}.`, total(unlined), refs(unlined));
  return outcome('PASS', 'Every labour cost equals the sum of its labour lines.', 0);
}

/**
 * ServiceOrdersService.deliver(): a job is delivered only when its invoice is PAID.
 * A refund recorded afterwards can reopen the balance (WARN); anything else is a FAIL.
 */
async function checkDeliveredJobs(tx: Tx): Promise<Outcome> {
  const unpaid = await tx.$queryRaw<RefRow[]>`
    SELECT o."orderNumber" || CASE WHEN i.id IS NULL THEN ' (no invoice)'
                                   ELSE ' (invoice ' || i."invoiceNumber" || ' ' || i.status || ')' END AS ref,
           count(*) OVER ()::int AS total
    FROM "ServiceOrder" o
    LEFT JOIN "Invoice" i ON i."serviceOrderId" = o.id
    WHERE o.status = 'DELIVERED' AND (i.id IS NULL OR i.status <> 'PAID')
      AND NOT (i.status IN ('ISSUED', 'PARTIALLY_PAID') AND EXISTS (
            SELECT 1 FROM "Refund" r JOIN "Payment" p ON p.id = r."paymentId" WHERE p."invoiceId" = i.id))
    ORDER BY o."orderNumber" LIMIT 10`;
  const refunded = await tx.$queryRaw<RefRow[]>`
    SELECT o."orderNumber" || ' (invoice ' || i."invoiceNumber" || ' ' || i.status || ')' AS ref,
           count(*) OVER ()::int AS total
    FROM "ServiceOrder" o
    JOIN "Invoice" i ON i."serviceOrderId" = o.id
    WHERE o.status = 'DELIVERED' AND i.status IN ('ISSUED', 'PARTIALLY_PAID')
      AND EXISTS (SELECT 1 FROM "Refund" r JOIN "Payment" p ON p.id = r."paymentId" WHERE p."invoiceId" = i.id)
    ORDER BY o."orderNumber" LIMIT 10`;
  const refundedNote = `${plural(total(refunded), 'delivered job')} with a balance due again after a refund`;
  if (total(unpaid) > 0) {
    return outcome(
      'FAIL',
      `${plural(total(unpaid), 'delivered job')} without a fully paid invoice (delivery requires a PAID invoice)` +
        (total(refunded) > 0 ? `; also ${refundedNote}` : '') +
        '.',
      total(unpaid) + total(refunded),
      [...refs(unpaid), ...refs(refunded)],
    );
  }
  if (total(refunded) > 0) {
    return outcome('WARN', `${refundedNote}: collect or settle the balance.`, total(refunded), refs(refunded));
  }
  return outcome('PASS', 'Every delivered job has a fully paid invoice.', 0);
}

/** Cancelling a job supersedes its open estimates; new estimates are only possible before approval. */
async function checkClosedJobEstimates(tx: Tx): Promise<Outcome> {
  const rows = await tx.$queryRaw<RefRow[]>`
    SELECT e."estimateNumber" || ' (' || e.status || ', job ' || o."orderNumber" || ' ' || o.status || ')' AS ref,
           count(*) OVER ()::int AS total
    FROM "Estimate" e JOIN "ServiceOrder" o ON o.id = e."serviceOrderId"
    WHERE o.status IN ('DELIVERED', 'CANCELLED') AND e.status IN ('DRAFT', 'SENT')
    ORDER BY e."estimateNumber" LIMIT 10`;
  return total(rows) > 0
    ? outcome(
        'FAIL',
        `${plural(total(rows), 'open estimate')} (DRAFT or SENT) on a delivered or cancelled job.`,
        total(rows),
        refs(rows),
      )
    : outcome('PASS', 'No delivered or cancelled job has an open estimate.', 0);
}

// ─────────────────────────────────────────────── notifications

function day(d: Date | null): string {
  return d ? d.toISOString().slice(0, 10) : '?';
}

async function checkSentNotifications(tx: Tx): Promise<Outcome> {
  const sent = await tx.notification.aggregate({
    where: { status: 'SENT' },
    _count: { _all: true },
    _min: { createdAt: true },
    _max: { createdAt: true },
  });
  const n = sent._count._all;
  if (n === 0) return outcome('INFO', 'No notification is marked SENT (no SMS or e-mail gateway is connected in this build).', 0);
  return outcome(
    'INFO',
    `${plural(n, 'notification')} marked SENT (created ${day(sent._min.createdAt)} to ${day(sent._max.createdAt)}). ` +
      'No gateway is connected in this build, so SENT rows created before the honest-delivery fix were never delivered.',
    n,
  );
}

async function checkQueuedNotifications(tx: Tx): Promise<Outcome> {
  const [queued, failed] = await Promise.all([
    tx.notification.count({ where: { status: 'QUEUED' } }),
    tx.notification.count({ where: { status: 'FAILED' } }),
  ]);
  return outcome(
    'INFO',
    `${queued} queued (not delivered until a gateway is connected; use Resend afterwards), ${failed} failed.`,
    queued,
  );
}

// ─────────────────────────────────────────────── numbering

const NUMBERED: readonly { table: string; column: string }[] = [
  { table: 'Invoice', column: 'invoiceNumber' },
  { table: 'ServiceOrder', column: 'orderNumber' },
  { table: 'Estimate', column: 'estimateNumber' },
  { table: 'PurchaseOrder', column: 'poNumber' },
  { table: 'Booking', column: 'bookingNumber' },
  { table: 'Payment', column: 'paymentNumber' },
];

async function checkUniqueNumbers(tx: Tx): Promise<Outcome> {
  const indexed = await tx.$queryRaw<{ table: string; column: string }[]>`
    SELECT t.relname::text AS "table", a.attname::text AS "column"
    FROM pg_index x
    JOIN pg_class t ON t.oid = x.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = x.indkey[0]
    WHERE n.nspname = current_schema() AND x.indisunique AND x.indisvalid AND x.indnatts = 1 AND x.indpred IS NULL`;
  const duplicates = await tx.$queryRaw<RefRow[]>`
    SELECT ref, count(*) OVER ()::int AS total FROM (
      SELECT 'Invoice ' || "invoiceNumber" AS ref FROM "Invoice" GROUP BY "invoiceNumber" HAVING count(*) > 1
      UNION ALL
      SELECT 'ServiceOrder ' || "orderNumber" FROM "ServiceOrder" GROUP BY "orderNumber" HAVING count(*) > 1
      UNION ALL
      SELECT 'Estimate ' || "estimateNumber" FROM "Estimate" GROUP BY "estimateNumber" HAVING count(*) > 1
      UNION ALL
      SELECT 'PurchaseOrder ' || "poNumber" FROM "PurchaseOrder" GROUP BY "poNumber" HAVING count(*) > 1
      UNION ALL
      SELECT 'Booking ' || "bookingNumber" FROM "Booking" GROUP BY "bookingNumber" HAVING count(*) > 1
      UNION ALL
      SELECT 'Payment ' || "paymentNumber" FROM "Payment" WHERE "paymentNumber" IS NOT NULL
      GROUP BY "paymentNumber" HAVING count(*) > 1
    ) d
    ORDER BY ref LIMIT 10`;
  const unprotected = NUMBERED.filter((n) => !indexed.some((i) => i.table === n.table && i.column === n.column)).map(
    (n) => `${n.table}.${n.column}`,
  );
  if (total(duplicates) > 0) {
    return outcome(
      'FAIL',
      `${plural(total(duplicates), 'duplicated document number')}` +
        (unprotected.length > 0 ? `; no unique index on ${unprotected.join(', ')}` : '') +
        '.',
      total(duplicates),
      refs(duplicates),
    );
  }
  if (unprotected.length > 0) {
    return outcome(
      'WARN',
      `No duplicates, but ${plural(unprotected.length, 'number column')} lack a unique index: ${unprotected.join(', ')}. ` +
        'Run `npm run db:migrate`.',
      unprotected.length,
      unprotected,
    );
  }
  return outcome(
    'PASS',
    `Invoice, job card, estimate, purchase order, booking and payment numbers are unique (enforced by unique indexes).`,
    0,
  );
}

// ─────────────────────────────────────────────── runner

const DATA_CHECKS: readonly CheckDef[] = [
  { id: 'users.admin', group: 'Users', check: 'Active administrator', run: checkAdmin },
  { id: 'users.inactive', group: 'Users', check: 'Accounts awaiting activation', run: checkInactiveAccounts },
  { id: 'inventory.negative', group: 'Inventory', check: 'No negative stock', run: checkNegativeStock },
  { id: 'inventory.ledger', group: 'Inventory', check: 'Stock matches movements', run: checkStockLedger },
  { id: 'inventory.low', group: 'Inventory', check: 'Low stock', run: checkLowStock },
  { id: 'invoices.totals', group: 'Invoices', check: 'Invoice totals', run: checkInvoiceTotals },
  { id: 'invoices.paid', group: 'Invoices', check: 'Amount paid', run: checkAmountPaid },
  { id: 'invoices.status', group: 'Invoices', check: 'Invoice status', run: checkInvoiceStatus },
  { id: 'invoices.cancelledJobs', group: 'Invoices', check: 'Invoices of cancelled jobs', run: checkCancelledJobInvoices },
  { id: 'payments.amounts', group: 'Payments', check: 'Payment and refund amounts', run: checkPaymentAmounts },
  { id: 'payments.refunds', group: 'Payments', check: 'Refunded amounts', run: checkRefundTotals },
  { id: 'jobs.labour', group: 'Job cards', check: 'Labour cost', run: checkLabourCost },
  { id: 'jobs.delivered', group: 'Job cards', check: 'Delivered jobs paid', run: checkDeliveredJobs },
  { id: 'jobs.estimates', group: 'Job cards', check: 'Open estimates on closed jobs', run: checkClosedJobEstimates },
  { id: 'notifications.sent', group: 'Notifications', check: 'Notifications marked SENT', run: checkSentNotifications },
  { id: 'notifications.queued', group: 'Notifications', check: 'Notifications queued', run: checkQueuedNotifications },
  { id: 'numbering.unique', group: 'Numbering', check: 'Unique document numbers', run: checkUniqueNumbers },
];

async function runCheck(prisma: PrismaClient, def: CheckDef): Promise<CheckResult> {
  try {
    return { id: def.id, group: def.group, check: def.check, ...(await readOnly(prisma, def.run)) };
  } catch (e) {
    return {
      id: def.id,
      group: def.group,
      check: def.check,
      ...outcome('FAIL', `Could not run this check: ${errorMessage(e)}`),
    };
  }
}

async function runAll(prisma: PrismaClient): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  results.push(await runCheck(prisma, { id: 'server.encoding', group: 'Server', check: 'UTF8 encoding', run: checkEncoding }));

  const migrations = { id: 'server.migrations', group: 'Server', check: 'Migrations applied' };
  let schemaCurrent = false;
  try {
    const { current, ...found } = await readOnly(prisma, checkMigrations);
    schemaCurrent = current;
    results.push({ ...migrations, ...found });
  } catch (e) {
    results.push({ ...migrations, ...outcome('FAIL', `Could not run this check: ${errorMessage(e)}`) });
  }
  results.push(await runCheck(prisma, { id: 'schema.foreignKeys', group: 'Schema', check: 'Foreign keys', run: checkForeignKeys }));

  if (!schemaCurrent) {
    // The data checks read the current schema; on an older one they would only report missing columns.
    results.push({
      id: 'data.skipped',
      group: 'Data',
      check: 'Data checks',
      ...outcome('WARN', `Skipped ${DATA_CHECKS.length} data checks until every migration is applied (npm run db:migrate).`),
    });
    return results;
  }
  for (const def of DATA_CHECKS) results.push(await runCheck(prisma, def));
  return results;
}

function summarise(results: CheckResult[]): Record<Result, number> {
  const summary: Record<Result, number> = { PASS: 0, WARN: 0, FAIL: 0, INFO: 0 };
  for (const r of results) summary[r.result] += 1;
  return summary;
}

function withExamples(r: CheckResult): string {
  if (r.examples.length === 0) return r.detail;
  const more = r.count !== null && r.count > r.examples.length ? `, … (${r.count - r.examples.length} more)` : '';
  return `${r.detail} Examples: ${r.examples.join(', ')}${more}`;
}

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines.length > 0 ? lines : [''];
}

function printTable(database: string, version: string, results: CheckResult[]) {
  const checkWidth = Math.max('Check'.length, ...results.map((r) => r.check.length));
  const resultWidth = 6;
  const detailWidth = Math.max(40, (process.stdout.columns || 120) - checkWidth - resultWidth - 6);
  const row = (a: string, b: string, c: string) => `${a.padEnd(checkWidth)}  ${b.padEnd(resultWidth)}  ${c}`.trimEnd();

  console.log(`Database check: ${database} (PostgreSQL ${version}), read-only\n`);
  console.log(row('Check', 'Result', 'Detail'));
  console.log(row('-'.repeat(checkWidth), '-'.repeat(resultWidth), '-'.repeat(Math.min(detailWidth, 60))));
  let group = '';
  for (const r of results) {
    if (r.group !== group) {
      group = r.group;
      console.log(`[${group}]`);
    }
    const [first, ...rest] = wrap(withExamples(r), detailWidth);
    console.log(row(r.check, r.result, first));
    for (const line of rest) console.log(row('', '', line));
  }
}

async function main(args: string[]) {
  let json = false;
  for (const arg of args) {
    if (arg === '--help' || arg === '-h') {
      console.log(USAGE);
      return;
    }
    if (arg === '--json') json = true;
    else throw new UsageError(`Unexpected argument: ${arg}\n${USAGE}`);
  }
  if (!process.env.DATABASE_URL) throw new UsageError('DATABASE_URL is not set: it must point at the workshop database.');

  // Same driver settings as src/prisma/prisma.service.ts (schema uses engineType = "client").
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 30_000 }),
  });
  try {
    const [server] = await readOnly(prisma, (tx) =>
      tx.$queryRaw<{ database: string; version: string }[]>`
        SELECT current_database()::text AS database, current_setting('server_version') AS version`,
    );
    const database = server?.database ?? 'unknown';
    const version = server?.version ?? 'unknown';
    const results = await runAll(prisma);
    const summary = summarise(results);
    const ok = summary.FAIL === 0;

    if (json) {
      console.log(JSON.stringify({ database, serverVersion: version, ok, summary, checks: results }, null, 2));
    } else {
      printTable(database, version, results);
      const counts = RESULTS.map((r) => `${summary[r]} ${r}`).join(', ');
      console.log(
        `\n${results.length} checks: ${counts}. ${
          ok ? 'No inconsistencies found.' : 'Fix the FAIL items (README: "Checking the database").'
        } No data was changed.`,
      );
    }
    if (!ok) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

try {
  await main(process.argv.slice(2));
} catch (e) {
  if (e instanceof UsageError) console.error(e.message);
  else console.error('Database check failed:', errorMessage(e));
  process.exitCode = 1;
}
