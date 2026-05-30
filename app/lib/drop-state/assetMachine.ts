// Asset Pipeline State Machine — per-photo transition table.
//
// Same shape as the Drop machine but with no time- or aggregate-based guards.
// Terminal states (BOUND, REJECTED, FAILED) are absent from the table — any
// (state, event) lookup against them returns undefined and surfaces as
// IllegalTransitionError.

import { IllegalTransitionError } from "./errors";
import type {
  AssetLike,
  AssetPipelineEvent,
  AssetPipelineEventKind,
  AssetPipelineStatus,
} from "./types";

// (state, eventKind) → next state. Absence ⇒ illegal.
const TABLE: Readonly<
  Record<
    AssetPipelineStatus,
    Partial<Record<AssetPipelineEventKind, AssetPipelineStatus>>
  >
> = {
  PENDING_UPLOAD: {
    UPLOAD_COMPLETE: "UPLOADED",
  },
  UPLOADED: {
    BG_REMOVAL_STARTED: "BG_REMOVING",
    PERMANENT_FAILURE: "FAILED",
  },
  BG_REMOVING: {
    BG_REMOVAL_DONE: "BG_REMOVED",
    PERMANENT_FAILURE: "FAILED",
    SAFETY_REJECTED: "REJECTED",
  },
  BG_REMOVED: {
    CLASSIFY_STARTED: "CLASSIFYING",
    PERMANENT_FAILURE: "FAILED",
  },
  CLASSIFYING: {
    CLASSIFY_DONE: "CLASSIFIED",
    PERMANENT_FAILURE: "FAILED",
  },
  CLASSIFIED: {
    BIND_STARTED: "BINDING_TO_SHOPIFY",
    MERCHANT_REJECTED: "REJECTED",
    PERMANENT_FAILURE: "FAILED",
  },
  BINDING_TO_SHOPIFY: {
    BIND_DONE: "BOUND",
    PERMANENT_FAILURE: "FAILED",
    // Issue #18 + #17 coordination: when bind-shopify fails persistently, #17
    // routes the Binding to PENDING_REVIEW while leaving the Asset parked at
    // BINDING_TO_SHOPIFY. If the merchant then rejects in the Review Queue,
    // the asset has to terminate from this state. Additive (no existing call
    // site fires MERCHANT_REJECTED from BINDING_TO_SHOPIFY); does not affect
    // any other edge in the table.
    MERCHANT_REJECTED: "REJECTED",
  },
  // Terminal states accept no events.
  BOUND: {},
  REJECTED: {},
  FAILED: {},
};

export function canTransitionAsset(
  from: AssetPipelineStatus,
  to: AssetPipelineStatus,
): boolean {
  const eventMap = TABLE[from];
  return Object.values(eventMap).some((dest) => dest === to);
}

export function transitionAsset(
  asset: AssetLike,
  event: AssetPipelineEvent,
): AssetPipelineStatus {
  const eventMap = TABLE[asset.pipelineStatus];
  const to = eventMap[event.kind];
  if (!to) {
    throw new IllegalTransitionError(
      asset.pipelineStatus,
      asset.pipelineStatus,
      `no legal transition from ${asset.pipelineStatus} on event ${event.kind}`,
    );
  }
  return to;
}
