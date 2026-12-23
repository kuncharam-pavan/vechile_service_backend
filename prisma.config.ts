import "dotenv/config";
import { defineConfig } from "prisma/config";

// The Supabase connection pooler sometimes takes longer than Prisma's 5s default
// to accept a connection, which makes `prisma migrate` fail with P1001. Give it
// more time unless the URL already sets a timeout (keeps .env unchanged).
// Mirrors withConnectTimeout() in src/prisma/prisma.service.ts.
const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl && !/[?&]connect_timeout=/.test(databaseUrl)) {
  process.env.DATABASE_URL = `${databaseUrl}${databaseUrl.includes("?") ? "&" : "?"}connect_timeout=30`;
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    // Used by `prisma db seed` and `prisma migrate reset/dev`; same as `npm run db:seed`.
    seed: "node prisma/seed.ts",
  },
});
