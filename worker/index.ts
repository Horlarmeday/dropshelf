// DropShelf BullMQ worker entry point.
//
// Per ADR 0006, production runs two Fly apps from a single Docker image —
// `dropshelf-web` (the React Router 7 server) and `dropshelf-worker` (this
// process). They share env, Postgres (Neon), Redis (Fly/Upstash), and R2.
//
// Issue #4 ships this as a placeholder heartbeat loop so the worker app
// deploys cleanly and Fly can verify the process stays alive. The real
// BullMQ scaffolding, per-stage queues, and stage consumers (`bg-removal`,
// `classify`, `bind-shopify`, `ops`) land in issue #7. Replace this loop
// when wiring the actual consumer — do not delete the SIGTERM handler.

const HEARTBEAT_INTERVAL_MS = 10_000;

let stopping = false;

function log(message: string, extra: Record<string, unknown> = {}): void {
  const payload = {
    level: "info",
    service: "dropshelf-worker",
    msg: message,
    time: new Date().toISOString(),
    ...extra,
  };
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function shutdown(signal: NodeJS.Signals): void {
  if (stopping) return;
  stopping = true;
  log("shutdown", { signal });
  process.exit(0);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

log("boot", {
  node: process.version,
  pid: process.pid,
  note: "placeholder heartbeat — BullMQ consumers land in issue #7",
});

setInterval(() => {
  if (stopping) return;
  log("heartbeat", { uptimeSec: Math.round(process.uptime()) });
}, HEARTBEAT_INTERVAL_MS);
