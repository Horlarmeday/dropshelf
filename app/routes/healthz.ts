// Healthcheck endpoint for `dropshelf-web` on Fly.io.
//
// Per PRD §"Observability & Cost" the web healthcheck verifies Postgres is
// reachable. Redis is checked once BullMQ wiring lands in issue #7 — until
// then, the healthcheck reports Redis as `skipped` so a fresh deploy of #4
// does not falsely report degraded health.

import prisma from "../db.server";

type HealthStatus = "ok" | "fail" | "skipped";

interface HealthBody {
  ok: boolean;
  postgres: HealthStatus;
  redis: HealthStatus;
  uptimeSec: number;
  time: string;
  error?: string;
}

export async function loader(): Promise<Response> {
  const started = Date.now();
  let postgres: HealthStatus = "fail";
  let error: string | undefined;

  try {
    await prisma.$queryRaw`SELECT 1`;
    postgres = "ok";
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  const body: HealthBody = {
    ok: postgres === "ok",
    postgres,
    redis: "skipped",
    uptimeSec: Math.round(process.uptime()),
    time: new Date().toISOString(),
    ...(error ? { error } : {}),
  };

  return new Response(JSON.stringify(body), {
    status: body.ok ? 200 : 503,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Health-Check-Ms": String(Date.now() - started),
    },
  });
}
