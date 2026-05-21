import type { Job } from "bullmq";

import type { OpsJobData } from "../../app/lib/queues.js";

// Per-stage processor seam. The real ops jobs (R2 retention purge, overage
// rollup, monthly credit reset, transactional email) land in #27 (and earlier
// for emails). Today it's a no-op so the scaffolding boots and the
// integration suite can round-trip a job through the ops queue end-to-end.

export async function opsProcessor(
  job: Job<OpsJobData>,
): Promise<{ ok: true; kind: string }> {
  return { ok: true, kind: job.data?.kind ?? "noop" };
}
