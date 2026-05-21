import { Worker, type Job } from "bullmq";

import {
  QUEUE_NAMES,
  QUEUE_PROCESSORS,
  buildRedisConnection,
  resolveConcurrency,
  type QueueName,
} from "./queues/index.js";
import { runWithJobLogger } from "./lib/jobLogger.js";

// DropShelf BullMQ worker entrypoint.
//
// Per ADR 0006 this binary runs as the `dropshelf-worker` Fly app, built from
// the same Docker image as `dropshelf-web` and differentiated by start
// command. Per ADR 0008 it consumes from four per-stage queues. The
// processors registered in `worker/queues/<stage>.ts` are no-ops at this
// scaffolding slice; the real per-stage logic lands in #13/#14/#15/#27.

const SHUTDOWN_TIMEOUT_MS = Number(
  process.env.WORKER_SHUTDOWN_TIMEOUT_MS ?? 30_000,
);

function structuredLog(
  level: "info" | "error",
  msg: string,
  extra: Record<string, unknown> = {},
): void {
  process.stdout.write(
    `${JSON.stringify({
      level,
      service: "dropshelf-worker",
      msg,
      time: new Date().toISOString(),
      ...extra,
    })}\n`,
  );
}

function buildWorker(name: QueueName): Worker {
  const concurrency = resolveConcurrency(name);
  const processor = QUEUE_PROCESSORS[name];
  const worker = new Worker(
    name,
    (job: Job) => runWithJobLogger(job, name, () => processor(job, job.token ?? "")),
    {
      connection: buildRedisConnection(),
      concurrency,
    },
  );

  worker.on("error", (err) => {
    structuredLog("error", "worker.error", {
      queue: name,
      error: { name: err.name, message: err.message },
    });
  });

  worker.on("failed", (job, err) => {
    if (!job) return;
    if (job.attemptsMade >= (job.opts.attempts ?? 1)) {
      structuredLog("error", "job.exhausted", {
        queue: name,
        jobId: job.id,
        attempts: job.attemptsMade,
        error: { name: err.name, message: err.message },
      });
    }
  });

  return worker;
}

async function main(): Promise<void> {
  structuredLog("info", "worker.boot", {
    node: process.version,
    pid: process.pid,
    queues: QUEUE_NAMES,
  });

  const workers = QUEUE_NAMES.map((name) => ({
    name,
    worker: buildWorker(name),
  }));

  await Promise.all(workers.map(({ worker }) => worker.waitUntilReady()));

  structuredLog("info", "worker.ready", {
    queues: workers.map(({ name, worker }) => ({
      name,
      concurrency: worker.opts.concurrency,
    })),
  });

  let stopping = false;
  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (stopping) return;
    stopping = true;
    structuredLog("info", "worker.shutdown.begin", {
      signal,
      timeoutMs: SHUTDOWN_TIMEOUT_MS,
    });

    const timeout = setTimeout(() => {
      structuredLog("error", "worker.shutdown.timeout", {
        timeoutMs: SHUTDOWN_TIMEOUT_MS,
      });
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    timeout.unref();

    try {
      await Promise.all(workers.map(({ worker }) => worker.close()));
      structuredLog("info", "worker.shutdown.complete", {});
      clearTimeout(timeout);
      process.exit(0);
    } catch (err) {
      const e = err as Error;
      structuredLog("error", "worker.shutdown.error", {
        error: { name: e.name, message: e.message },
      });
      clearTimeout(timeout);
      process.exit(1);
    }
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err: Error) => {
  structuredLog("error", "worker.boot.error", {
    error: { name: err.name, message: err.message },
  });
  process.exit(1);
});
