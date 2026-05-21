import type { Job } from "bullmq";

// Structured logging wrapper for BullMQ job execution.
//
// Wraps a processor in `runWithJobLogger` to emit one JSON line per lifecycle
// event (`job.start`, `job.complete`, `job.fail`) on stdout. Axiom and Fly's
// log shipper consume line-delimited JSON; matching the field shape already
// used by `worker/index.ts` keeps a single ingest schema across the worker.

type LogLevel = "info" | "error";

interface LogFields {
  level: LogLevel;
  service: "dropshelf-worker";
  msg: "job.start" | "job.complete" | "job.fail";
  queue: string;
  jobId: string;
  jobName: string;
  attempt: number;
  time: string;
  durationMs?: number;
  error?: { name: string; message: string };
}

function writeLog(fields: LogFields): void {
  process.stdout.write(`${JSON.stringify(fields)}\n`);
}

export async function runWithJobLogger<T>(
  job: Job,
  queue: string,
  fn: () => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  const jobId = job.id ?? "<unknown>";
  const base = {
    level: "info" as const,
    service: "dropshelf-worker" as const,
    queue,
    jobId,
    jobName: job.name,
    attempt: job.attemptsMade + 1,
  };

  writeLog({ ...base, msg: "job.start", time: new Date().toISOString() });

  try {
    const result = await fn();
    writeLog({
      ...base,
      msg: "job.complete",
      time: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
    });
    return result;
  } catch (err) {
    const e = err as Error;
    writeLog({
      ...base,
      level: "error",
      msg: "job.fail",
      time: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      error: { name: e.name, message: e.message },
    });
    throw err;
  }
}
