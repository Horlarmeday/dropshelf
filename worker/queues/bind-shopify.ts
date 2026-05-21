import type { Job } from "bullmq";

import type { BindShopifyJobData } from "../../app/lib/queues.js";

// Per-stage processor seam. The real stagedUploadsCreate +
// productVariantAppendMedia binding lands in #14; today it's a no-op so the
// scaffolding boots and the integration suite can round-trip a job through
// the bind-shopify queue end-to-end.

export async function bindShopifyProcessor(
  job: Job<BindShopifyJobData>,
): Promise<{ ok: true; assetId: string }> {
  return { ok: true, assetId: job.data?.assetId ?? "" };
}
