import type { Job } from "bullmq";

import type { ClassifyJobData } from "../../app/lib/queues.js";

// Per-stage processor seam. The real Gemini VLM adapter lands in #15; today
// it's a no-op so the scaffolding boots and the integration suite can
// round-trip a job through the classify queue end-to-end.

export async function classifyProcessor(
  job: Job<ClassifyJobData>,
): Promise<{ ok: true; assetId: string }> {
  return { ok: true, assetId: job.data?.assetId ?? "" };
}
