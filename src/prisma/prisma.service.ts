import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

/**
 * Milliseconds to wait for the database to accept a new connection. The Supabase
 * pooler sometimes takes longer than a few seconds, which used to surface as P1001.
 */
const CONNECT_TIMEOUT_MS = 30_000;
/** Startup connection attempts before giving up, and the pause between them. */
const CONNECT_ATTEMPTS = 5;
const RETRY_DELAY_MS = 3000;
/** Longest wait for a connection to start a transaction, and longest a transaction may run. */
const TRANSACTION_MAX_WAIT_MS = 10_000;
const TRANSACTION_TIMEOUT_MS = 30_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Queries run through the `pg` driver (schema.prisma uses engineType = "client"),
 * so there is no native engine file for Windows to lock during `prisma generate`.
 * TLS is used without certificate verification, as the previous engine did by
 * default (sslmode=prefer); an `sslmode` in DATABASE_URL overrides it, e.g.
 * `sslmode=disable` for a local Postgres without TLS.
 */
export function createPgAdapter(connectionString = process.env.DATABASE_URL) {
  // A dropped connection (e.g. the pooler closing an idle one) is handled by the
  // pool, which opens a new one on the next query; it is only logged here.
  const logger = new Logger('Database');
  return new PrismaPg(
    {
      connectionString,
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    },
    {
      onPoolError: (err) => logger.warn(`Idle database connection closed: ${err.message}`),
      onConnectionError: (err) => logger.warn(`Database connection error during a transaction: ${err.message}`),
    },
  );
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    super({
      adapter: createPgAdapter(),
      // Prisma's defaults (2s to start, 5s to finish an interactive transaction) are
      // too tight for a remote database: workflows such as sending an estimate make
      // several round trips in one transaction and were cancelled (P2028 → 503).
      transactionOptions: { maxWait: TRANSACTION_MAX_WAIT_MS, timeout: TRANSACTION_TIMEOUT_MS },
    });
  }

  async onModuleInit() {
    // Connections open lazily, so run a trivial query to fail fast on a bad URL;
    // a brief network or pooler hiccup at boot is retried instead of crashing the API.
    for (let attempt = 1; ; attempt++) {
      try {
        await this.$queryRaw`SELECT 1`;
        if (attempt > 1) this.logger.log(`Connected to the database on attempt ${attempt}`);
        return;
      } catch (error) {
        if (attempt >= CONNECT_ATTEMPTS) throw error;
        const reason = error instanceof Error ? error.message.split('\n').filter(Boolean).pop() : String(error);
        this.logger.warn(
          `Database connection failed (${reason}), attempt ${attempt}/${CONNECT_ATTEMPTS}; retrying in ${RETRY_DELAY_MS / 1000}s`,
        );
        await sleep(RETRY_DELAY_MS);
      }
    }
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
