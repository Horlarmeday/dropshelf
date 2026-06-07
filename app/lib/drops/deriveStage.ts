// deriveStage — maps an active Drop's pipeline state to a single merchant-facing
// stage key for its home-view card (issue #20).
//
// PURE: no I/O, no prisma, no i18n imports. Returns a StageKey; the card
// resolves it to copy via t(`drops.list.stage.${key}`). This keeps the helper
// locale-agnostic and trivially unit-testable, mirroring deriveName.
//
// Inputs come from the home loader's batched queries (findDropStageInfo +
// findDropsNeedingReview):
//   - dominantStatus: the pipeline status the most assets currently sit in
//     (null when the Drop has no assets yet — a freshly SCOPED drop).
//   - hasFailure: any asset is FAILED/REJECTED.
//   - needsReview: the Drop has ≥1 PENDING_REVIEW binding.
//
// Precedence (highest first):
//   1. needsReview → "readyToReview". This is the actionable terminal state and
//      it matches routeForDrop, which sends "Open Drop" to /review here. Note
//      failure-driven matches surface AS review items (#17), so review wins over
//      a bare failure flag — the merchant resolves both in the review queue.
//   2. hasFailure → "needsAttention". Only reached when assets failed WITHOUT
//      producing a pending review (hard failures); warrants a caution treatment.
//   3. dominantStatus → the in-flight stage label.
//
// The lying percentage bar the old card rendered is gone; this label (plus the
// "N of M" count the card pairs with it) is the source of truth for progress.

import type { AssetPipelineStatus, DropState } from "@prisma/client";

export type StageKey =
  | "uploading"
  | "removingBackgrounds"
  | "matchingVariants"
  | "publishing"
  | "finishing"
  | "processing"
  | "readyToReview"
  | "needsAttention";

export interface DeriveStageInput {
  readonly state: DropState;
  readonly dominantStatus: AssetPipelineStatus | null;
  readonly hasFailure: boolean;
  readonly needsReview: boolean;
}

// Per-status stage label. BOUND maps to "finishing" rather than "publishing":
// once an asset is BOUND its Shopify write is *done*, so "Publishing to Shopify"
// (present-continuous) misrepresents it — the Drop is finishing up, about to
// transition to COMPLETED (maybeCompleteDrop). BINDING_TO_SHOPIFY is the
// genuinely-in-flight publish step. FAILED/REJECTED are caught by the hasFailure
// branch before this map, but are listed so the record stays exhaustive.
const STATUS_TO_STAGE: Record<AssetPipelineStatus, StageKey> = {
  PENDING_UPLOAD: "uploading",
  UPLOADED: "uploading",
  BG_REMOVING: "removingBackgrounds",
  BG_REMOVED: "removingBackgrounds",
  CLASSIFYING: "matchingVariants",
  CLASSIFIED: "matchingVariants",
  BINDING_TO_SHOPIFY: "publishing",
  BOUND: "finishing",
  FAILED: "needsAttention",
  REJECTED: "needsAttention",
};

export function deriveStage(input: DeriveStageInput): StageKey {
  if (input.needsReview) return "readyToReview";
  if (input.hasFailure) return "needsAttention";
  if (input.dominantStatus === null) {
    // No assets yet. A SCOPED drop is legitimately awaiting upload; a drop in
    // any other state with zero assets is anomalous (it shouldn't reach PROCESSING
    // empty), so we fall back to a neutral "processing" rather than claim an
    // "Uploading photos" activity that isn't happening.
    return input.state === "SCOPED" ? "uploading" : "processing";
  }
  return STATUS_TO_STAGE[input.dominantStatus];
}

// Stage keys that warrant the merchant's attention — the card uses this to pick
// a caution/emphasis tone and to sort these drops to the top of the list (T4).
const ATTENTION_STAGES: ReadonlySet<StageKey> = new Set([
  "readyToReview",
  "needsAttention",
]);

export function isAttentionStage(stage: StageKey): boolean {
  return ATTENTION_STAGES.has(stage);
}
