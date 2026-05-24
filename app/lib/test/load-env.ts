// Per-test-file setup: load .env into process.env before each spec evaluates.
//
// Vitest `setupFiles` run inside the worker process before the spec body
// executes, which is exactly where env-driven modules (e.g. app/lib/r2/config
// and app/db.server) read their config. `globalSetup` is the wrong hook here
// — it runs in a parent process and its `process.env` mutations do not
// propagate to workers.

import { config } from "dotenv";

config({ quiet: true });

// Force the app's default Prisma client (app/db.server.ts reads DATABASE_URL
// at import time) onto the integration test database. Without this, route
// integration tests would see an empty schema because the test factories
// write to TEST_DATABASE_URL on :5433 while the route's prisma talks to the
// dev DB on :5432 (from .env).
const TEST_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

process.env.TEST_DATABASE_URL = TEST_URL;
process.env.DATABASE_URL = TEST_URL;

// Quiet the application logger in tests so spec output isn't drowned in JSON
// log lines. Set LOG_LEVEL explicitly before running tests to override (e.g.
// LOG_LEVEL=debug npm run test:integration when debugging a webhook path).
if (process.env.LOG_LEVEL === undefined) {
  process.env.LOG_LEVEL = "silent";
}
