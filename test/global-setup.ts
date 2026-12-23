import { execSync } from 'node:child_process';
import { useE2eDatabase } from './e2e-db.js';

/** Creates the dedicated e2e database if needed and applies all migrations to it. */
export default function setup() {
  useE2eDatabase();
  execSync('npx prisma migrate deploy', { stdio: 'ignore', env: process.env });
}
