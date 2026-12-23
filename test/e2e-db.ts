import 'dotenv/config';
import { randomBytes } from 'node:crypto';

export const E2E_DATABASE = 'vehicle_service_e2e';

/**
 * Points DATABASE_URL at a dedicated e2e database on the same server, so tests
 * never touch development data. Idempotent. The URL itself is never printed.
 */
export function useE2eDatabase() {
  const current = process.env.DATABASE_URL;
  if (!current) throw new Error('DATABASE_URL must be set to run e2e tests');
  const url = new URL(current);
  url.pathname = `/${E2E_DATABASE}`;
  process.env.DATABASE_URL = url.toString();
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
  }
}

export function assertE2eDatabase() {
  const name = new URL(process.env.DATABASE_URL ?? 'postgres://x/none').pathname.slice(1);
  if (name !== E2E_DATABASE) throw new Error(`Refusing to clean database "${name}": not the e2e database`);
}
