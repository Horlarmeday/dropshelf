import type { Processor } from "bullmq";

import {
  BG_REMOVAL_QUEUE,
  BIND_SHOPIFY_QUEUE,
  CLASSIFY_QUEUE,
  OPS_QUEUE,
  type QueueName,
} from "../../app/lib/queues";
import { bgRemovalProcessor } from "./bg-removal";
import { bindShopifyProcessor } from "./bind-shopify";
import { classifyProcessor } from "./classify";
import { opsProcessor } from "./ops";

// Worker-side registry: maps each queue name to the processor `worker/index.ts`
// should boot a BullMQ Worker against. Re-exports the shared types and helpers
// from `app/lib/queues.ts` so worker-internal modules and tests have a single
// `worker/queues` import surface.

export {
  BG_REMOVAL_QUEUE,
  CLASSIFY_QUEUE,
  BIND_SHOPIFY_QUEUE,
  OPS_QUEUE,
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
} from "../../app/lib/queues";
export type {
  BgRemovalJobData,
  BindShopifyJobData,
  ClassifyJobData,
  OpsJobData,
  QueueName,
} from "../../app/lib/queues";

export const QUEUE_PROCESSORS: Record<QueueName, Processor> = {
  [BG_REMOVAL_QUEUE]: bgRemovalProcessor as Processor,
  [CLASSIFY_QUEUE]: classifyProcessor as Processor,
  [BIND_SHOPIFY_QUEUE]: bindShopifyProcessor as Processor,
  [OPS_QUEUE]: opsProcessor as Processor,
};
