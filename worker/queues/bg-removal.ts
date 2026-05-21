import type { Job } from "bullmq";

import type { BgRemovalJobData } from "../../app/lib/queues.js";

// Per-stage processor seam. The real fal.ai / Replicate adapter lands in #15;
// today it's a no-op so the scaffolding boots and the integration suite can
// round-trip a job through the bg-removal queue end-to-end.

export async function bgRemovalProcessor(
  job: Job<BgRemovalJobData>,
): Promise<{ ok: true; assetId: string }> {
  return { ok: true, assetId: job.data?.assetId ?? "" };
}
