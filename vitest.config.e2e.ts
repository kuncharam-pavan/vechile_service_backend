import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['./test/setup-env.ts'],
    fileParallelism: false,
    // Generous limits: the e2e database may be a remote server (e.g. Supabase in
    // another region), where every query is a network round trip.
    testTimeout: 120_000,
    hookTimeout: 300_000,
  },
});
