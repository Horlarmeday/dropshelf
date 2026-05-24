// Idempotency-key derivation (issue #15, promoted from the #13 stub).
//
// Pure, deterministic `${assetId}:${stage}` key. Passed as the idempotency
// header to providers that support one (fal.ai/Replicate) so a retried
// pipeline job reuses the exact key the provider already saw — the provider
// dedups and charges once. Gemini/Photoroom have no native idempotency key;
// for those the BullMQ jobId dedup + the worker's status-flip anchor (#13)
// prevent double-charges, and Gemini accepts the small over-spend risk on a
// genuine retry (PRD §"Idempotency module").
//
// No I/O — a single string concatenation, unit-tested as a pure function.

export type IdempotencyStage = "safety" | "bg-removal" | "classify" | "bind";

export function idempotencyKey(params: {
  assetId: string;
  stage: IdempotencyStage;
}): string {
  return `${params.assetId}:${params.stage}`;
}
