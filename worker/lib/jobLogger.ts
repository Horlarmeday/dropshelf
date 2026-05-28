import type { Job } from "bullmq";

import { errFields, logger } from "./logger";

// Structured logging wrapper for BullMQ job execution.
//
// Wraps a processor in `runWithJobLogger` to emit one line per lifecycle event
// (`job.start`, `job.complete`, `job.fail`). Pino does the formatting: JSON
// (line-delimited) in production for Axiom + Fly's log shipper, pretty-printed
// in dev. The `msg` values stay as dotted event names (`"job.start"` etc.) so
// existing Axiom queries that filter on them keep working.

export async function runWithJobLogger<T>(
  job: Job,
  queue: string,
  fn: () => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  const jobId = job.id ?? "<unknown>";
  const base = {
    queue,
    jobId,
    jobName: job.name,
    attempt: job.attemptsMade + 1,
  };

  logger.info(base, "job.start");

  try {
    const result = await fn();
    logger.info({ ...base, durationMs: Date.now() - startedAt }, "job.complete");
    return result;
  } catch (err) {
    logger.error(
      { ...base, durationMs: Date.now() - startedAt, ...errFields(err as Error) },
      "job.fail",
    );
    throw err;
  }
}
