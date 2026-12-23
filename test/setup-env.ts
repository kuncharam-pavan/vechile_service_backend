import { useE2eDatabase } from './e2e-db.js';

// Runs inside each test worker before the app (and Prisma) are created.
useE2eDatabase();
