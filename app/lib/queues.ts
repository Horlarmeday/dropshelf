import IORedis, { type RedisOptions } from "ioredis";
import { Queue, type Job, type JobsOptions } from "bullmq";

// BullMQ queue definitions and typed enqueue helpers per ADR 0008
// (per-stage queues) and PRD §"Performance SLO".
//
// This module is the single source the *web* side imports to enqueue work,
// and the *worker* side imports to know which queues to consume. Both sides
// share the same connection-builder so REDIS_URL is wired once. The worker
// process owns the `Worker` instances (see worker/index.ts); this module
// never instantiates one.
//
// BullMQ requires `maxRetriesPerRequest: null` and `enableReadyCheck: false`
// on the IORedis client backing Workers/QueueEvents (its blocking BRPOP
// commands otherwise see spurious retry errors). We surface a builder rather
// than a shared singleton because BullMQ Workers and QueueEvents each open
// their own blocking connection — sharing one client would deadlock the
// moment a Worker claims it for a long block.

const FALLBACK_REDIS_URL = "redis://localhost:6379";

export function buildRedisConnection(override?: string): IORedis {
  const url = override ?? process.env.REDIS_URL ?? FALLBACK_REDIS_URL;
  const options: RedisOptions = {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    lazyConnect: false,
  };
  return new IORedis(url, options);
}

// --- Per-queue job-data types --------------------------------------------

export interface BgRemovalJobData {
  assetId: string;
  sourceR2Key: string;
  dropId: string;
  shopId: string;
}

export interface ClassifyJobData {
  assetId: string;
  cutoutR2Key: string;
  dropId: string;
  shopId: string;
  // Set by the bg-removal worker when the final matte scored below
  // MATTING_REVIEW_THRESHOLD but wasn't degenerate (issue #15 policy comment).
  // The classify worker still runs the VLM (the cutout is usable enough to
  // attempt a match) but forces the resulting Binding to PENDING_REVIEW with
  // reviewReason LOW_MATTING_CONFIDENCE regardless of VLM confidence. Carried
  // in job data (not an Asset column) to avoid a second migration; the
  // degenerate case never enqueues classify at all, so this only flags the
  // non-degenerate low-confidence path.
  lowMattingConfidence?: boolean;
}

export interface BindShopifyJobData {
  assetId: string;
  cutoutR2Key: string;
  shopId: string;
  productVariantId: string;
  dropId: string;
}

export type OpsJobData =
  | { kind: "noop"; tag?: string }
  | { kind: "send-email"; to: string; template: string; props: Record<string, unknown> }
  | { kind: "purge-r2-prefix"; prefix: string }
  | { kind: "overage-rollup"; shopId: string; periodEnd: string }
  | { kind: "monthly-credit-reset"; shopId: string };

// --- Queue inventory -----------------------------------------------------

export const BG_REMOVAL_QUEUE = "bg-removal" as const;
export const CLASSIFY_QUEUE = "classify" as const;
export const BIND_SHOPIFY_QUEUE = "bind-shopify" as const;
export const OPS_QUEUE = "ops" as const;

export const QUEUE_NAMES = [
  BG_REMOVAL_QUEUE,
  CLASSIFY_QUEUE,
  BIND_SHOPIFY_QUEUE,
  OPS_QUEUE,
] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

interface QueueDataMap {
  "bg-removal": BgRemovalJobData;
  classify: ClassifyJobData;
  "bind-shopify": BindShopifyJobData;
  ops: OpsJobData;
}

// Defaults match PRD §"Performance SLO" / ADR 0008.
//   bg-removal: 10 — fal.ai/Replicate parallelize well, idempotent.
//   classify:    5 — Gemini RPM cap is the binding constraint.
//   bind-shopify: 2 — Shopify cost-based GraphQL throttle.
//   ops:         5 — modest general-purpose lane.
const DEFAULT_CONCURRENCY: Record<QueueName, number> = {
  "bg-removal": 10,
  classify: 5,
  "bind-shopify": 2,
  ops: 5,
};

const CONCURRENCY_ENV_VAR: Record<QueueName, string> = {
  "bg-removal": "BG_REMOVAL_CONCURRENCY",
  classify: "CLASSIFY_CONCURRENCY",
  "bind-shopify": "BIND_SHOPIFY_CONCURRENCY",
  ops: "OPS_CONCURRENCY",
};

// Retry policy per ADR 0008:
//   bg-removal / classify / ops: 3 attempts + exponential backoff (idempotent).
//   bind-shopify: 1 attempt — side-effectful Shopify mutation; ADR 0008
//   prescribes manual reconciliation instead of blind retry.
const RETRY_POLICIES: Record<QueueName, JobsOptions> = {
  "bg-removal": {
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
    removeOnComplete: { age: 24 * 3600, count: 1_000 },
    removeOnFail: false,
  },
  classify: {
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
    removeOnComplete: { age: 24 * 3600, count: 1_000 },
    removeOnFail: false,
  },
  "bind-shopify": {
    attempts: 1,
    backoff: { type: "exponential", delay: 1_000 },
    removeOnComplete: { age: 24 * 3600, count: 1_000 },
    removeOnFail: false,
  },
  ops: {
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
    removeOnComplete: { age: 24 * 3600, count: 1_000 },
    removeOnFail: false,
  },
};

export function resolveConcurrency(name: QueueName): number {
  const raw = process.env[CONCURRENCY_ENV_VAR[name]];
  if (raw === undefined || raw === "") return DEFAULT_CONCURRENCY[name];
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(
      `Invalid ${CONCURRENCY_ENV_VAR[name]}=${raw}; expected a positive integer`,
    );
  }
  return Math.floor(parsed);
}

export function resolveRetryPolicy(name: QueueName): JobsOptions {
  return RETRY_POLICIES[name];
}

// --- Queue singletons ----------------------------------------------------

const queues = new Map<QueueName, Queue>();

export function getQueue<N extends QueueName>(
  name: N,
): Queue<QueueDataMap[N]> {
  let queue = queues.get(name);
  if (!queue) {
    queue = new Queue(name, {
      connection: buildRedisConnection(),
      defaultJobOptions: resolveRetryPolicy(name),
    });
    queues.set(name, queue);
  }
  return queue as Queue<QueueDataMap[N]>;
}

async function enqueue<N extends QueueName>(
  name: N,
  payload: QueueDataMap[N],
  jobName: string,
  opts?: JobsOptions,
): Promise<Job<QueueDataMap[N]>> {
  // BullMQ's Queue type narrows jobName through ExtractNameType which fights
  // generic data types when used through a mapped index. The job name is
  // free-form by design (we use it for log-grepping, not for dispatch), so
  // we drop into a permissive view here for the `.add` call only.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const queue: any = getQueue(name);
  const job = await queue.add(jobName, payload, opts);
  return job as Job<QueueDataMap[N]>;
}

export function enqueueBgRemoval(
  payload: BgRemovalJobData,
  opts?: JobsOptions,
): Promise<Job<BgRemovalJobData>> {
  return enqueue(BG_REMOVAL_QUEUE, payload, "bg-removal", opts);
}

export function enqueueClassify(
  payload: ClassifyJobData,
  opts?: JobsOptions,
): Promise<Job<ClassifyJobData>> {
  return enqueue(CLASSIFY_QUEUE, payload, "classify", opts);
}

export function enqueueBindShopify(
  payload: BindShopifyJobData,
  opts?: JobsOptions,
): Promise<Job<BindShopifyJobData>> {
  return enqueue(BIND_SHOPIFY_QUEUE, payload, "bind-shopify", opts);
}

export function enqueueOps(
  payload: OpsJobData,
  opts?: JobsOptions,
): Promise<Job<OpsJobData>> {
  return enqueue(OPS_QUEUE, payload, "ops", opts);
}

export async function closeAll(): Promise<void> {
  const closers = Array.from(queues.values()).map((q) => q.close());
  queues.clear();
  await Promise.all(closers);
}
