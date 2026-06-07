// Unit tests for deriveStage — the pure pipeline-status → stage-key mapper.
// No DB, no i18n. Asserts the per-status map and the precedence rules.

import { describe, expect, it } from "vitest";
import type { AssetPipelineStatus, DropState } from "@prisma/client";

import { deriveStage, isAttentionStage, type StageKey } from "../deriveStage";

function stage(
  dominantStatus: AssetPipelineStatus | null,
  opts: { hasFailure?: boolean; needsReview?: boolean; state?: DropState } = {},
): StageKey {
  return deriveStage({
    state: opts.state ?? "PROCESSING",
    dominantStatus,
    hasFailure: opts.hasFailure ?? false,
    needsReview: opts.needsReview ?? false,
  });
}

describe("deriveStage", () => {
  it("maps each in-flight status to its stage label", () => {
    expect(stage("PENDING_UPLOAD")).toBe("uploading");
    expect(stage("UPLOADED")).toBe("uploading");
    expect(stage("BG_REMOVING")).toBe("removingBackgrounds");
    expect(stage("BG_REMOVED")).toBe("removingBackgrounds");
    expect(stage("CLASSIFYING")).toBe("matchingVariants");
    expect(stage("CLASSIFIED")).toBe("matchingVariants");
    expect(stage("BINDING_TO_SHOPIFY")).toBe("publishing");
    // BOUND = binding done → "finishing", not the in-flight "publishing".
    expect(stage("BOUND")).toBe("finishing");
  });

  it("null dominant: SCOPED awaits upload, anything else is neutral processing", () => {
    // A freshly SCOPED drop with no assets is legitimately awaiting upload.
    expect(stage(null, { state: "SCOPED" })).toBe("uploading");
    // A PROCESSING drop with zero assets is anomalous — don't claim "uploading".
    expect(stage(null, { state: "PROCESSING" })).toBe("processing");
    expect(stage(null, { state: "UPLOADING" })).toBe("processing");
  });

  it("needsReview wins over everything (matches routeForDrop → /review)", () => {
    expect(stage("BG_REMOVING", { needsReview: true })).toBe("readyToReview");
    // Even with a failure present, review wins — failures surface as review
    // items, and the Open Drop button routes to the review queue.
    expect(
      stage("BG_REMOVING", { needsReview: true, hasFailure: true }),
    ).toBe("readyToReview");
  });

  it("hasFailure → needsAttention only when there is no pending review", () => {
    expect(stage("CLASSIFYING", { hasFailure: true })).toBe("needsAttention");
    // A dominant FAILED/REJECTED status with no review flag also lands here.
    expect(stage("FAILED", { hasFailure: true })).toBe("needsAttention");
    expect(stage("REJECTED", { hasFailure: true })).toBe("needsAttention");
  });

  it("isAttentionStage flags the actionable stages", () => {
    expect(isAttentionStage("readyToReview")).toBe(true);
    expect(isAttentionStage("needsAttention")).toBe(true);
    expect(isAttentionStage("uploading")).toBe(false);
    expect(isAttentionStage("removingBackgrounds")).toBe(false);
    expect(isAttentionStage("matchingVariants")).toBe(false);
    expect(isAttentionStage("publishing")).toBe(false);
    expect(isAttentionStage("finishing")).toBe(false);
    expect(isAttentionStage("processing")).toBe(false);
  });
});
