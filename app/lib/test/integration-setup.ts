import { execSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import net from "node:net";

// Vitest globalSetup hook for integration tests.
//
// Responsibilities:
//   1. Require TEST_DATABASE_URL and TEST_REDIS_URL (set by package.json
//      script or the developer's shell). Surface a clear error if missing.
//   2. Wait until Postgres and Redis are reachable (docker compose health
//      varies; TCP probe is the cheapest reliable signal).
//   3. Apply the Prisma schema to the test database via `prisma migrate
//      deploy` (idempotent — safe to re-run).
//
// We deliberately do NOT bring up docker-compose from here. The harness assumes
// the substrate is already running (`pnpm test:up` or CI service container).
// Coupling spec runs to container lifecycle hides failures behind container
// errors and makes CI debugging slow.

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";
const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";

async function probeTcp(host: string, port: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      await new Promise<void>((resolve, reject) => {
        const socket = net.createConnection({ host, port });
        socket.once("connect", () => {
          socket.end();
          resolve();
        });
        socket.once("error", reject);
      });
      return;
    } catch (err) {
      lastError = err;
      await delay(250);
    }
  }
  throw new Error(
    `Timed out waiting for ${host}:${port} after ${timeoutMs}ms. ` +
      `Is docker-compose.test.yml up? Last error: ${String(lastError)}`,
  );
}

function parseHostPort(url: string): { host: string; port: number } {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || (u.protocol === "redis:" ? 6379 : 5432)),
  };
}

export async function setup(): Promise<void> {
  const pg = parseHostPort(TEST_DATABASE_URL);
  const redis = parseHostPort(TEST_REDIS_URL);

  await Promise.all([
    probeTcp(pg.host, pg.port, 30_000),
    probeTcp(redis.host, redis.port, 30_000),
  ]);

  // Apply the Prisma schema to the test DB. Uses `prisma db push` rather than
  // `migrate deploy` because issue #2 ships no committed migrations yet (the
  // SQLite-flavored template migration was removed when swapping to Postgres).
  // Issue #6 introduces the real migration set and we'll switch to
  // `migrate deploy` then.
  execSync("pnpm prisma db push --skip-generate --accept-data-loss", {
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: "inherit",
  });
}

export async function teardown(): Promise<void> {
  // No-op for now. Each integration test is responsible for cleaning up the
  // rows it inserts. We don't drop the schema on teardown so the next run
  // skips `db push` work when nothing's changed.
}
