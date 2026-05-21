import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Queue, QueueEvents, Worker, type Job } from "bullmq";

import {
  QUEUE_NAMES,
  buildRedisConnection,
  closeAll,
  enqueueBgRemoval,
  enqueueBindShopify,
  enqueueClassify,
  enqueueOps,
  getQueue,
  resolveConcurrency,
  resolveRetryPolicy,
} from "../queues/index.js";
import { runWithJobLogger } from "../lib/jobLogger.js";

// Integration tests for issue #7: BullMQ + Redis per-stage queue scaffolding.
//
// Real Redis (via docker-compose.test.yml on :6380), real BullMQ. No mocks.
// Each describe block creates queues under a unique BullMQ prefix so specs
// remain isolated even when run in parallel against the same Redis instance.

const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6380";

function makePrefix(): string {
  return `dropshelf-test-${randomUUID()}`;
}

describe("queue scaffolding — basic round-trip", () => {
  const prefix = makePrefix();
  const cleanup: Array<() => Promise<unknown>> = [];

  afterAll(async () => {
    for (const fn of cleanup.reverse()) {
      await fn().catch(() => {});
    }
  });

  it.each(QUEUE_NAMES)(
    "queue %s exists, accepts a job, and a worker processes it",
    async (queueName) => {
      const queue = new Queue(queueName, {
        prefix,
        connection: buildRedisConnection(TEST_REDIS_URL),
      });
      cleanup.push(() => queue.close());

      const events = new QueueEvents(queueName, {
        prefix,
        connection: buildRedisConnection(TEST_REDIS_URL),
      });
      cleanup.push(() => events.close());
      await events.waitUntilReady();

      const worker = new Worker(
        queueName,
        async (job: Job) => ({ echoed: job.data }),
        {
          prefix,
          connection: buildRedisConnection(TEST_REDIS_URL),
          concurrency: 1,
        },
      );
      cleanup.push(() => worker.close());
      await worker.waitUntilReady();

      const job = await queue.add("smoke", { hello: queueName });
      const result = await job.waitUntilFinished(events, 10_000);

      expect(result).toEqual({ echoed: { hello: queueName } });
    },
  );
});

describe("queue scaffolding — concurrency caps", () => {
  const prefix = makePrefix();
  const queueName = "bg-removal";
  const cap = 3;

  let queue: Queue;
  let worker: Worker;

  beforeAll(async () => {
    queue = new Queue(queueName, {
      prefix,
      connection: buildRedisConnection(TEST_REDIS_URL),
    });

    let active = 0;
    let peak = 0;

    worker = new Worker(
      queueName,
      async () => {
        active += 1;
        peak = Math.max(peak, active);
        await delay(200);
        active -= 1;
        return { peakSeen: peak };
      },
      {
        prefix,
        connection: buildRedisConnection(TEST_REDIS_URL),
        concurrency: cap,
      },
    );
    await worker.waitUntilReady();

    // Expose peak via worker for later inspection.
    (worker as unknown as { __peak: () => number }).__peak = () => peak;
  });

  afterAll(async () => {
    await worker.close();
    await queue.close();
  });

  it("honors the configured concurrency cap", async () => {
    const events = new QueueEvents(queueName, {
      prefix,
      connection: buildRedisConnection(TEST_REDIS_URL),
    });
    await events.waitUntilReady();

    const jobs = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        queue.add("conc", { i }, { removeOnComplete: true }),
      ),
    );

    await Promise.all(jobs.map((j) => j.waitUntilFinished(events, 30_000)));
    await events.close();

    const peak = (worker as unknown as { __peak: () => number }).__peak();
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(cap);
  });
});

describe("queue scaffolding — retry policy", () => {
  const prefix = makePrefix();
  const queueName = "classify";
  const attemptsByJob = new Map<string, number>();

  let queue: Queue;
  let events: QueueEvents;
  let worker: Worker;

  beforeAll(async () => {
    queue = new Queue(queueName, {
      prefix,
      connection: buildRedisConnection(TEST_REDIS_URL),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 50 },
        removeOnComplete: false,
        removeOnFail: false,
      },
    });

    events = new QueueEvents(queueName, {
      prefix,
      connection: buildRedisConnection(TEST_REDIS_URL),
    });
    await events.waitUntilReady();

    worker = new Worker(
      queueName,
      async (job: Job) => {
        const tag = String(job.data.tag);
        const n = (attemptsByJob.get(tag) ?? 0) + 1;
        attemptsByJob.set(tag, n);
        if (job.data.failUntil && n < job.data.failUntil) {
          throw new Error(`attempt ${n} failing on purpose`);
        }
        if (job.data.alwaysFail) {
          throw new Error("permanent failure");
        }
        return { attempts: n };
      },
      {
        prefix,
        connection: buildRedisConnection(TEST_REDIS_URL),
        concurrency: 1,
      },
    );
    await worker.waitUntilReady();
  });

  afterAll(async () => {
    await worker.close();
    await events.close();
    await queue.close();
  });

  it("retries a flaky job and succeeds on attempt 3", async () => {
    const job = await queue.add("flaky", { tag: "flaky-1", failUntil: 3 });
    const result = await job.waitUntilFinished(events, 15_000);
    expect(result).toEqual({ attempts: 3 });
    expect(attemptsByJob.get("flaky-1")).toBe(3);
  });

  it("lands in the failed state after exhausting retries (and is not deleted)", async () => {
    const job = await queue.add("doomed", { tag: "doomed-1", alwaysFail: true });

    await expect(
      job.waitUntilFinished(events, 15_000),
    ).rejects.toThrow(/permanent failure/);

    const refreshed = await queue.getJob(job.id!);
    expect(refreshed).not.toBeNull();
    const state = await refreshed!.getState();
    expect(state).toBe("failed");
    expect(refreshed!.attemptsMade).toBe(3);

    const failed = await queue.getFailed();
    expect(failed.some((f) => f.id === job.id)).toBe(true);
  });
});

describe("queue scaffolding — graceful shutdown drains in-flight jobs", () => {
  const prefix = makePrefix();
  const queueName = "ops";

  it("waits for an in-flight job to complete before close() resolves", async () => {
    const queue = new Queue(queueName, {
      prefix,
      connection: buildRedisConnection(TEST_REDIS_URL),
    });

    let finishedAt: number | null = null;

    const worker = new Worker(
      queueName,
      async () => {
        await delay(400);
        finishedAt = Date.now();
        return "ok";
      },
      {
        prefix,
        connection: buildRedisConnection(TEST_REDIS_URL),
        concurrency: 1,
      },
    );
    await worker.waitUntilReady();

    const job = await queue.add("slow", {});
    // Give the worker a tick to pick up the job.
    await delay(100);

    const closeStarted = Date.now();
    await worker.close(); // Non-force: must wait for active jobs.
    const closeFinished = Date.now();

    expect(finishedAt).not.toBeNull();
    expect(finishedAt!).toBeLessThanOrEqual(closeFinished);
    expect(closeFinished - closeStarted).toBeGreaterThan(100);

    const refreshed = await queue.getJob(job.id!);
    const state = await refreshed!.getState();
    expect(state).toBe("completed");

    await queue.close();
  });
});

describe("queue scaffolding — structured logs", () => {
  const prefix = makePrefix();
  const queueName = "bind-shopify";

  it("emits structured JSON for start and complete lifecycle events", async () => {
    const lines: string[] = [];
    const originalWrite = process.stdout.write.bind(process.stdout);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (process.stdout as any).write = (chunk: any, ...rest: any[]) => {
      if (typeof chunk === "string") {
        for (const line of chunk.split("\n")) {
          if (line.startsWith("{") && line.includes('"service"')) {
            lines.push(line);
          }
        }
      }
      return originalWrite(chunk, ...rest);
    };

    try {
      const queue = new Queue(queueName, {
        prefix,
        connection: buildRedisConnection(TEST_REDIS_URL),
      });
      const events = new QueueEvents(queueName, {
        prefix,
        connection: buildRedisConnection(TEST_REDIS_URL),
      });
      await events.waitUntilReady();

      const worker = new Worker(
        queueName,
        async (job: Job) =>
          runWithJobLogger(job, queueName, async () => ({ ok: true })),
        {
          prefix,
          connection: buildRedisConnection(TEST_REDIS_URL),
          concurrency: 1,
        },
      );
      await worker.waitUntilReady();

      const job = await queue.add("logged", { foo: "bar" });
      await job.waitUntilFinished(events, 10_000);

      await worker.close();
      await events.close();
      await queue.close();
    } finally {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (process.stdout as any).write = originalWrite;
    }

    const parsed = lines
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(
        (entry): entry is Record<string, unknown> =>
          entry !== null && entry.queue === queueName,
      );

    const start = parsed.find((e) => e.msg === "job.start");
    const complete = parsed.find((e) => e.msg === "job.complete");

    expect(start).toBeDefined();
    expect(complete).toBeDefined();

    for (const entry of [start!, complete!]) {
      expect(entry.level).toBe("info");
      expect(entry.service).toBe("dropshelf-worker");
      expect(entry.queue).toBe(queueName);
      expect(typeof entry.jobId).toBe("string");
      expect(typeof entry.attempt).toBe("number");
      expect(typeof entry.time).toBe("string");
    }
    expect(typeof complete!.durationMs).toBe("number");
  });
});

describe("queue scaffolding — typed enqueue helpers from worker/queues/index.ts", () => {
  // Smoke-tests the production helpers that the web side will call.
  // Uses the *real* queue names (no prefix override) so this only runs when
  // REDIS_URL points at the test Redis. The integration-setup probe guarantees
  // localhost:6380 is reachable; we coerce REDIS_URL onto the test instance
  // for this block.
  let originalRedisUrl: string | undefined;
  let cleanupCloser: (() => Promise<void>) | null = null;

  beforeAll(() => {
    originalRedisUrl = process.env.REDIS_URL;
    process.env.REDIS_URL = TEST_REDIS_URL;
  });

  afterEach(async () => {
    if (cleanupCloser) {
      await cleanupCloser().catch(() => {});
      cleanupCloser = null;
    }
  });

  afterAll(async () => {
    await closeAll();
    if (originalRedisUrl === undefined) {
      delete process.env.REDIS_URL;
    } else {
      process.env.REDIS_URL = originalRedisUrl;
    }
  });

  it("each helper enqueues onto the correct queue", async () => {
    const cases: Array<[string, (payload: Record<string, unknown>) => Promise<Job>]> = [
      ["bg-removal", (p) => enqueueBgRemoval(p as never)],
      ["classify", (p) => enqueueClassify(p as never)],
      ["bind-shopify", (p) => enqueueBindShopify(p as never)],
      ["ops", (p) => enqueueOps(p as never)],
    ];

    for (const [name, enqueue] of cases) {
      // Each iteration spins up a dedicated worker so the job actually
      // completes — otherwise the queue grows orphan jobs that survive into
      // later test runs against the same Redis instance.
      const worker = new Worker(
        name,
        async (job: Job) => ({ ack: job.id }),
        {
          connection: buildRedisConnection(TEST_REDIS_URL),
          concurrency: 1,
        },
      );
      await worker.waitUntilReady();

      const events = new QueueEvents(name, {
        connection: buildRedisConnection(TEST_REDIS_URL),
      });
      await events.waitUntilReady();

      const job = await enqueue({ tag: `helper-${name}` });
      expect(job.queueName).toBe(name);

      await job.waitUntilFinished(events, 10_000);

      // Drain leftover state for this queue before moving on.
      const queue = getQueue(name as (typeof QUEUE_NAMES)[number]);
      await queue.drain(true);

      await events.close();
      await worker.close();
    }
  });

  it("resolveConcurrency reads env overrides with sensible defaults", () => {
    expect(resolveConcurrency("bg-removal")).toBe(
      Number(process.env.BG_REMOVAL_CONCURRENCY ?? 10),
    );
    expect(resolveConcurrency("classify")).toBe(
      Number(process.env.CLASSIFY_CONCURRENCY ?? 5),
    );
    expect(resolveConcurrency("bind-shopify")).toBe(
      Number(process.env.BIND_SHOPIFY_CONCURRENCY ?? 2),
    );
    expect(resolveConcurrency("ops")).toBe(
      Number(process.env.OPS_CONCURRENCY ?? 5),
    );
  });

  it("resolveRetryPolicy returns per-queue defaults per ADR 0008", () => {
    expect(resolveRetryPolicy("bg-removal").attempts).toBe(3);
    expect(resolveRetryPolicy("classify").attempts).toBe(3);
    expect(resolveRetryPolicy("bind-shopify").attempts).toBe(1);
    expect(resolveRetryPolicy("ops").attempts).toBe(3);
    for (const name of QUEUE_NAMES) {
      const policy = resolveRetryPolicy(name);
      // BullMQ types `backoff` as `number | BackoffOptions`; the queue config
      // always uses the object form so we narrow here for the assertion.
      const backoff = policy.backoff;
      expect(backoff).toBeTypeOf("object");
      const obj = backoff as { type: string; delay: number };
      expect(obj.type).toBe("exponential");
      expect(typeof obj.delay).toBe("number");
    }
  });
});
