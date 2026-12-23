import { PrismaClient, type UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createPgAdapter } from '../src/prisma/prisma.service.js';
import { assertE2eDatabase } from './e2e-db.js';

/**
 * The staff account CLI (prisma/manage-users.ts), run exactly as `npm run users -- …`
 * does: a separate Node process using the same DATABASE_URL (the e2e database here).
 */
const BACKEND_DIR = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = 'prisma/manage-users.ts';
const ROLE_ERROR = '--role must be one of ADMIN, SERVICE_ADVISOR, MECHANIC, ACCOUNTANT';
/** UsersService and the CLI serialise admin removals on pg_advisory_xact_lock(41002, 1). */
const ADMIN_LOCK = { namespace: 41_002, key: 1 };

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function cli(...args: string[]): CliResult {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: BACKEND_DIR,
    env: process.env,
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Starts the CLI without waiting for it, for the lock test. */
function cliAsync(...args: string[]): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: BACKEND_DIR, env: process.env });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

const prisma = new PrismaClient({ adapter: createPgAdapter() });
let passwordHash = '';

async function cleanDatabase() {
  assertE2eDatabase();
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename::text AS tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length > 0) {
    await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
  }
}

const createUser = (name: string, email: string, role: UserRole, isActive: boolean) =>
  prisma.user.create({ data: { name, email, role, isActive, passwordHash } });

const userByEmail = (email: string) => prisma.user.findUniqueOrThrow({ where: { email } });

const cliActivity = () =>
  prisma.activityLog.findMany({ where: { entity: 'User' }, orderBy: { createdAt: 'asc' } });

/** Fails with the CLI's own output, so a broken run explains itself. */
function expectExit(result: CliResult, status: number) {
  expect(result.status, `exit ${result.status}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`).toBe(status);
}

beforeAll(async () => {
  await cleanDatabase();
  passwordHash = await bcrypt.hash('Passw0rd!cli', 4);
  await createUser('Founding Admin', 'founder@e2e.test', 'ADMIN', true);
  await createUser('Dormant Admin', 'dormant.admin@e2e.test', 'ADMIN', false);
  await createUser('Pending Person', 'pending@e2e.test', 'SERVICE_ADVISOR', false);
  await createUser('Ravi Technician', 'tech@e2e.test', 'MECHANIC', true);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('staff account CLI: usage errors', () => {
  it.each([
    ['no arguments', []],
    ['an unknown command', ['delete', 'pending@e2e.test']],
    ['list with extra arguments', ['list', '--all']],
  ])('prints the usage and exits 1 for %s', (_label, args) => {
    const result = cli(...args);
    expectExit(result, 1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Usage:');
    expect(result.stderr).toContain('npm run users -- list');
    expect(result.stderr).toContain('npm run users -- activate <email> [--role ADMIN|SERVICE_ADVISOR|MECHANIC|ACCOUNTANT]');
  });

  it('requires an e-mail address and refuses unexpected arguments', () => {
    const missing = cli('activate');
    expectExit(missing, 1);
    expect(missing.stderr).toContain('Missing e-mail address.');

    const onlyRole = cli('activate', '--role', 'ADMIN');
    expectExit(onlyRole, 1);
    expect(onlyRole.stderr).toContain('Missing e-mail address.');

    const extra = cli('activate', 'pending@e2e.test', '--force');
    expectExit(extra, 1);
    expect(extra.stderr).toContain('Unexpected argument: --force');

    const twoEmails = cli('activate', 'pending@e2e.test', 'tech@e2e.test');
    expectExit(twoEmails, 1);
    expect(twoEmails.stderr).toContain('Unexpected argument: tech@e2e.test');
  });

  it('refuses an e-mail address that has no account', async () => {
    const result = cli('activate', 'Nobody@E2E.test');
    expectExit(result, 1);
    expect(result.stderr.trim()).toBe('No account uses nobody@e2e.test. Sign up on the web page first, then run this again.');
    expect(await cliActivity()).toEqual([]);
  });

  it.each([
    ['an unknown role', ['--role', 'OWNER']],
    ['an unknown role in --role=', ['--role=superuser']],
    ['a missing role value', ['--role']],
  ])('refuses %s and changes nothing', async (_label, roleArgs) => {
    const result = cli('activate', 'pending@e2e.test', ...roleArgs);
    expectExit(result, 1);
    expect(result.stderr.trim()).toBe(ROLE_ERROR);
    expect(await userByEmail('pending@e2e.test')).toMatchObject({ isActive: false, role: 'SERVICE_ADVISOR', tokenVersion: 0 });
    expect(await cliActivity()).toEqual([]);
  });
});

describe('staff account CLI: activate', () => {
  it('activates a pending sign-up with its current role and records who did it', async () => {
    const before = await userByEmail('pending@e2e.test');

    const result = cli('activate', 'pending@e2e.test');

    expectExit(result, 0);
    expect(result.stdout.trim()).toBe('Pending Person <pending@e2e.test>: activated. They can now sign in as SERVICE_ADVISOR.');
    const after = await userByEmail('pending@e2e.test');
    expect(after).toMatchObject({ isActive: true, role: 'SERVICE_ADVISOR', tokenVersion: before.tokenVersion });
    expect(after.passwordHash).toBe(before.passwordHash);

    const activity = await cliActivity();
    expect(activity).toHaveLength(1);
    expect(activity[0]).toMatchObject({
      userId: null,
      action: 'update',
      entity: 'User',
      entityId: before.id,
      summary: 'Account Pending Person activated from the server command line',
    });
  });

  it('--role=admin with an upper-case e-mail promotes the account and revokes its sessions', async () => {
    const before = await userByEmail('pending@e2e.test');

    const result = cli('activate', 'PENDING@E2E.TEST', '--role=admin');

    expectExit(result, 0);
    expect(result.stdout.trim()).toBe(
      'Pending Person <pending@e2e.test>: role SERVICE_ADVISOR → ADMIN. They can now sign in as ADMIN.',
    );
    expect(await userByEmail('pending@e2e.test')).toMatchObject({
      isActive: true,
      role: 'ADMIN',
      tokenVersion: before.tokenVersion + 1,
    });
    const activity = await cliActivity();
    expect(activity).toHaveLength(2);
    expect(activity[1]).toMatchObject({
      userId: null,
      entityId: before.id,
      summary: 'Account Pending Person role SERVICE_ADVISOR → ADMIN from the server command line',
    });
  });

  it('is idempotent: repeating the same command changes nothing', async () => {
    const before = await userByEmail('pending@e2e.test');

    const result = cli('activate', 'pending@e2e.test', '--role', 'ADMIN');

    expectExit(result, 0);
    expect(result.stdout.trim()).toBe('Pending Person <pending@e2e.test> is already active as ADMIN. Nothing changed.');
    expect(await userByEmail('pending@e2e.test')).toMatchObject({ role: 'ADMIN', tokenVersion: before.tokenVersion });
    expect(await cliActivity()).toHaveLength(2);
  });

  it('activating and changing the role at once is one change with one activity row', async () => {
    const before = await userByEmail('dormant.admin@e2e.test');

    const result = cli('activate', 'dormant.admin@e2e.test', '--role', 'Accountant');

    expectExit(result, 0);
    expect(result.stdout.trim()).toBe(
      'Dormant Admin <dormant.admin@e2e.test>: activated, role ADMIN → ACCOUNTANT. They can now sign in as ACCOUNTANT.',
    );
    expect(await userByEmail('dormant.admin@e2e.test')).toMatchObject({
      isActive: true,
      role: 'ACCOUNTANT',
      tokenVersion: before.tokenVersion + 1,
    });
    const activity = await cliActivity();
    expect(activity).toHaveLength(3);
    expect(activity[2].summary).toBe('Account Dormant Admin activated, role ADMIN → ACCOUNTANT from the server command line');
  });
});

describe('staff account CLI: the last active administrator', () => {
  it('allows demoting an administrator while another active one remains', async () => {
    const before = await userByEmail('founder@e2e.test');

    const result = cli('activate', 'founder@e2e.test', '--role', 'SERVICE_ADVISOR');

    expectExit(result, 0);
    expect(result.stdout).toContain('role ADMIN → SERVICE_ADVISOR');
    expect(await userByEmail('founder@e2e.test')).toMatchObject({
      role: 'SERVICE_ADVISOR',
      tokenVersion: before.tokenVersion + 1,
    });
    expect(await prisma.user.count({ where: { role: 'ADMIN', isActive: true } })).toBe(1);
  });

  it('refuses to demote the only active administrator', async () => {
    const before = await userByEmail('pending@e2e.test');
    const activityBefore = await cliActivity();

    const result = cli('activate', 'pending@e2e.test', '--role', 'MECHANIC');

    expectExit(result, 1);
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toBe(
      'Pending Person <pending@e2e.test> is the only active administrator. Activate another administrator first, then change this role.',
    );
    expect(await userByEmail('pending@e2e.test')).toMatchObject({ role: 'ADMIN', isActive: true, tokenVersion: before.tokenVersion });
    expect(await cliActivity()).toEqual(activityBefore);
  });

  it('waits for the administrator lock held by the API, then re-checks before demoting', async () => {
    // Two active administrators again: founder is promoted back.
    expectExit(cli('activate', 'founder@e2e.test', '--role', 'ADMIN'), 0);
    expect(await prisma.user.count({ where: { role: 'ADMIN', isActive: true } })).toBe(2);
    const pendingUser = await userByEmail('pending@e2e.test');

    const { demotion } = await prisma.$transaction(
      async (tx) => {
        // Act as the Users page demoting the other administrator, holding the shared lock.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADMIN_LOCK.namespace}::int, ${ADMIN_LOCK.key}::int)`;
        const started = cliAsync('activate', 'founder@e2e.test', '--role', 'MECHANIC');

        // Wait until the CLI is blocked on that lock, as seen from another connection
        // (a two-key advisory lock shows as classid = first key, objid = second key).
        const deadline = Date.now() + 45_000;
        for (;;) {
          const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
            SELECT count(*)::int AS waiting FROM pg_locks
            WHERE locktype = 'advisory' AND classid = 41002 AND objid = 1 AND objsubid = 2 AND NOT granted`;
          if (waiting > 0) break;
          if (Date.now() > deadline) throw new Error('The CLI never waited for the administrator lock');
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        await tx.user.update({
          where: { id: pendingUser.id },
          data: { role: 'SERVICE_ADVISOR', tokenVersion: { increment: 1 } },
        });
        // Wrapped, so the transaction commits without waiting for the CLI to finish.
        return { demotion: started };
      },
      { maxWait: 10_000, timeout: 50_000 },
    );

    const result = await demotion;
    expectExit(result, 1);
    expect(result.stderr).toContain('Founding Admin <founder@e2e.test> is the only active administrator.');
    expect(await userByEmail('founder@e2e.test')).toMatchObject({ role: 'ADMIN', isActive: true });
    expect(await prisma.user.count({ where: { role: 'ADMIN', isActive: true } })).toBe(1);
  }, 60_000);
});

describe('staff account CLI: list', () => {
  it('lists every account with role and status, inactive first, and never a password hash', async () => {
    await createUser('Late Signup', 'late@e2e.test', 'SERVICE_ADVISOR', false);

    const result = cli('list');

    expectExit(result, 0);
    const users = await prisma.user.findMany();
    expect(users).toHaveLength(5);
    for (const user of users) {
      const line = result.stdout.split('\n').find((l) => l.includes(`'${user.email}'`));
      expect(line, `no row for ${user.email}`).toBeDefined();
      expect(line).toContain(`'${user.role}'`);
      expect(line).toContain(user.isActive ? `'active'` : `'inactive'`);
      expect(result.stdout).not.toContain(user.passwordHash);
    }
    expect(result.stdout).not.toMatch(/passwordHash|\$2[aby]\$/);
    // Inactive accounts come first so the ones waiting for activation stand out.
    expect(result.stdout.indexOf('late@e2e.test')).toBeLessThan(result.stdout.indexOf('founder@e2e.test'));
    expect(result.stdout).toContain('1 inactive account(s). Activate one with: npm run users -- activate <email>');
  });

  it('says so when there are no accounts yet', async () => {
    await cleanDatabase();

    const result = cli('list');

    expectExit(result, 0);
    expect(result.stdout.trim()).toBe('No staff accounts yet. Sign up on the web page first.');
  });
});
