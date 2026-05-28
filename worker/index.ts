import { Worker, type Job } from "bullmq";

import {
  QUEUE_NAMES,
  QUEUE_PROCESSORS,
  buildRedisConnection,
  resolveConcurrency,
  type QueueName,
} from "./queues/index.js";
import { runWithJobLogger } from "./lib/jobLogger";
import { errFields, logger } from "./lib/logger";

// DropShelf BullMQ worker entrypoint.
//
// Per ADR 0006 this binary runs as the `dropshelf-worker` Fly app, built from
// the same Docker image as `dropshelf-web` and differentiated by start
// command. Per ADR 0008 it consumes from four per-stage queues. The
// processors registered in `worker/queues/<stage>.ts` are no-ops at this
// scaffolding slice; the real per-stage logic lands in #13/#14/#15/#27.
//
// Logging: see worker/lib/logger.ts. Every line is pino-formatted — JSON in
// prod (Axiom-friendly), pretty in dev — and auto-carries `service:
// "dropshelf-worker"` via the logger's `base`.

const SHUTDOWN_TIMEOUT_MS = Number(
  process.env.WORKER_SHUTDOWN_TIMEOUT_MS ?? 30_000,
);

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
    logger.error({ queue: name, ...errFields(err) }, "worker.error");
  });

  worker.on("failed", (job, err) => {
    if (!job) return;
    if (job.attemptsMade >= (job.opts.attempts ?? 1)) {
      logger.error(
        {
          queue: name,
          jobId: job.id,
          attempts: job.attemptsMade,
          ...errFields(err),
        },
        "job.exhausted",
      );
    }
  });

  return worker;
}

async function main(): Promise<void> {
  logger.info(
    { node: process.version, pid: process.pid, queues: QUEUE_NAMES },
    "worker.boot",
  );

  const workers = QUEUE_NAMES.map((name) => ({
    name,
    worker: buildWorker(name),
  }));

  await Promise.all(workers.map(({ worker }) => worker.waitUntilReady()));

  logger.info(
    {
      queues: workers.map(({ name, worker }) => ({
        name,
        concurrency: worker.opts.concurrency,
      })),
    },
    "worker.ready",
  );

  let stopping = false;
  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal, timeoutMs: SHUTDOWN_TIMEOUT_MS }, "worker.shutdown.begin");

    const timeout = setTimeout(() => {
      logger.error({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, "worker.shutdown.timeout");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    timeout.unref();

    try {
      await Promise.all(workers.map(({ worker }) => worker.close()));
      logger.info({}, "worker.shutdown.complete");
      clearTimeout(timeout);
      process.exit(0);
    } catch (err) {
      logger.error(errFields(err as Error), "worker.shutdown.error");
      clearTimeout(timeout);
      process.exit(1);
    }
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err: Error) => {
  logger.error(errFields(err), "worker.boot.error");
  process.exit(1);
});
