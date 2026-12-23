/**
 * Staff account administration from the server's command line:
 *
 *   npm run users -- list
 *   npm run users -- activate <email> [--role ADMIN|SERVICE_ADVISOR|MECHANIC|ACCOUNTANT]
 *
 * Self-service sign-up creates an inactive SERVICE_ADVISOR account that only an
 * administrator can activate. On a new installation there is no administrator
 * yet, so the first one is activated here by someone with access to the server:
 * sign up on the web page, then run `npm run users -- activate <email> --role ADMIN`.
 * After that, use the Users page in the app for every other account.
 *
 * Connects with the same DATABASE_URL as the API. Only activates or changes a
 * role; it never disables or deletes, and it never prints passwords. Changing an
 * administrator to another role is refused when they are the last active one
 * (the same rule, and the same lock, as the Users page).
 *
 * Runs directly with Node 24 (type stripping): keep this file to erasable
 * TypeScript syntax and self-contained (packages only, no relative imports).
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type UserRole } from '@prisma/client';

const ROLES: readonly UserRole[] = ['ADMIN', 'SERVICE_ADVISOR', 'MECHANIC', 'ACCOUNTANT'];
/** Same pg_advisory_xact_lock key pair as UsersService, so the API and this script never race. */
const ADMIN_LOCK_NAMESPACE = 41_002;
const ADMIN_LOCK_KEY = 1;
const USAGE = `Usage:
  npm run users -- list
  npm run users -- activate <email> [--role ADMIN|SERVICE_ADVISOR|MECHANIC|ACCOUNTANT]`;

class UsageError extends Error {}

// Same driver settings as src/prisma/prisma.service.ts (schema uses engineType = "client").
const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 30_000 }),
});

async function list() {
  const users = await prisma.user.findMany({
    orderBy: [{ isActive: 'asc' }, { createdAt: 'asc' }],
    select: { name: true, email: true, role: true, isActive: true, createdAt: true },
  });
  if (users.length === 0) {
    console.log('No staff accounts yet. Sign up on the web page first.');
    return;
  }
  console.table(
    users.map((u) => ({
      name: u.name,
      email: u.email,
      role: u.role,
      status: u.isActive ? 'active' : 'inactive',
      created: u.createdAt.toISOString().slice(0, 10),
    })),
  );
  const pending = users.filter((u) => !u.isActive).length;
  if (pending > 0) console.log(`${pending} inactive account(s). Activate one with: npm run users -- activate <email>`);
}

async function activate(email: string, role: UserRole | undefined) {
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, name: true, role: true, isActive: true },
  });
  if (!user) {
    throw new UsageError(`No account uses ${email}. Sign up on the web page first, then run this again.`);
  }

  const roleChanged = role !== undefined && role !== user.role;
  if (user.isActive && !roleChanged) {
    console.log(`${user.name} <${email}> is already active as ${user.role}. Nothing changed.`);
    return;
  }

  const finalRole = role ?? user.role;
  const summary = [
    user.isActive ? null : 'activated',
    roleChanged ? `role ${user.role} → ${finalRole}` : null,
  ]
    .filter(Boolean)
    .join(', ');

  const removesAdmin = roleChanged && user.isActive && user.role === 'ADMIN' && finalRole !== 'ADMIN';

  await prisma.$transaction(async (tx) => {
    if (removesAdmin) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADMIN_LOCK_NAMESPACE}::int, ${ADMIN_LOCK_KEY}::int)`;
      const others = await tx.user.count({ where: { role: 'ADMIN', isActive: true, id: { not: user.id } } });
      if (others === 0) {
        throw new UsageError(
          `${user.name} <${email}> is the only active administrator. Activate another administrator first, then change this role.`,
        );
      }
    }
    await tx.user.update({
      where: { id: user.id },
      // A role change revokes existing sessions so the new rights apply at once (same as the Users page).
      data: { isActive: true, ...(roleChanged ? { role: finalRole, tokenVersion: { increment: 1 } } : {}) },
    });
    await tx.activityLog.create({
      data: {
        userId: null,
        action: 'update',
        entity: 'User',
        entityId: user.id,
        summary: `Account ${user.name} ${summary} from the server command line`,
      },
    });
  });
  console.log(`${user.name} <${email}>: ${summary}. They can now sign in as ${finalRole}.`);
}

function parseRole(value: string | undefined): UserRole {
  const role = value?.trim().toUpperCase();
  const match = ROLES.find((r) => r === role);
  if (!match) throw new UsageError(`--role must be one of ${ROLES.join(', ')}`);
  return match;
}

async function main(args: string[]) {
  const [command, ...rest] = args;
  if (command === 'list' && rest.length === 0) return list();
  if (command === 'activate') {
    let email: string | undefined;
    let role: UserRole | undefined;
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === '--role') role = parseRole(rest[++i]);
      else if (arg.startsWith('--role=')) role = parseRole(arg.slice('--role='.length));
      else if (!email && !arg.startsWith('--')) email = arg.trim().toLowerCase();
      else throw new UsageError(`Unexpected argument: ${arg}\n${USAGE}`);
    }
    if (!email) throw new UsageError(`Missing e-mail address.\n${USAGE}`);
    return activate(email, role);
  }
  throw new UsageError(USAGE);
}

try {
  await main(process.argv.slice(2));
} catch (e) {
  if (e instanceof UsageError) console.error(e.message);
  else console.error('Failed:', e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
