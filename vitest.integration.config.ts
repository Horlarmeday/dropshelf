import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

// Integration-test config.
//
// Runs against the test substrate brought up by docker-compose.test.yml
// (Postgres on :5433, Redis on :6380) with the mock AI seam
// (AI_PROVIDER=mock). Real Prisma, real Redis, mocked-only AI/Shopify per the
// PRD §"Testing Decisions".
//
// The global setup file boots Prisma against TEST_DATABASE_URL and applies
// migrations before any spec runs.
export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: "node",
    include: ["app/**/*.integration.test.ts", "worker/**/*.integration.test.ts"],
    exclude: ["**/node_modules/**", "**/build/**"],
    globals: false,
    passWithNoTests: true,
    globalSetup: ["./app/lib/test/integration-setup.ts"],
    // Per-worker hook: load .env into process.env before specs are evaluated,
    // so env-driven modules (e.g. app/lib/r2/config.ts) see their vars.
    setupFiles: ["./app/lib/test/load-env.ts"],
    // Integration tests share Postgres + Redis state per worker; isolate by
    // running serially. We'll revisit concurrency once the schema lands (#6).
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
