// Internal-event → wire-event translation (issue #16).
//
// The bus carries internal PipelineEvents (`asset.bg-removal.completed`, …);
// the browser consumes a flatter wire shape. The SSE endpoint is the
// translation layer. This module is the single source of truth for that
// mapping so the endpoint and the client hook agree on the contract.
//
// Mapping table (internal PipelineEvent.type → wire):
//   asset.bg-removal.started     → asset_update  BG_REMOVING
//   asset.bg-removal.completed   → asset_update  BG_REMOVED          (+processedUrl)
//   asset.safety.rejected        → asset_update  REJECTED
//   asset.classify.started       → asset_update  CLASSIFYING
//   asset.classify.completed     → asset_update  CLASSIFIED
//   asset.bind-shopify.started   → asset_update  BINDING_TO_SHOPIFY
//   asset.bind-shopify.completed → asset_update  BOUND
//   asset.failed                 → asset_update  FAILED
//   drop.state                   → drop_state    { state }

import type { AssetPipelineStatus, DropState } from "@prisma/client";

import type { PipelineEvent } from "../../../worker/lib/events";

export interface AssetUpdateWireEvent {
  readonly type: "asset_update";
  readonly assetId: string;
  readonly pipelineStatus: AssetPipelineStatus;
  /** Signed processed-R2 URL, present on BG_REMOVED so the grid can swap src. */
  readonly processedUrl?: string;
}

export interface DropStateWireEvent {
  readonly type: "drop_state";
  readonly state: DropState;
}

export type WireEvent = AssetUpdateWireEvent | DropStateWireEvent;

type AssetEventType = Exclude<PipelineEvent["type"], "drop.state">;

const ASSET_STATUS_BY_EVENT: Record<AssetEventType, AssetPipelineStatus> = {
  "asset.bg-removal.started": "BG_REMOVING",
  "asset.bg-removal.completed": "BG_REMOVED",
  "asset.safety.rejected": "REJECTED",
  "asset.classify.started": "CLASSIFYING",
  "asset.classify.completed": "CLASSIFIED",
  "asset.bind-shopify.started": "BINDING_TO_SHOPIFY",
  "asset.bind-shopify.completed": "BOUND",
  "asset.failed": "FAILED",
};

/** The pipelineStatus a given internal asset event maps to. */
export function pipelineStatusForEvent(
  type: AssetEventType,
): AssetPipelineStatus {
  return ASSET_STATUS_BY_EVENT[type];
}

/** True for the event whose wire frame must carry a signed processedUrl. */
export function carriesProcessedUrl(type: PipelineEvent["type"]): boolean {
  return type === "asset.bg-removal.completed";
}

/**
 * Translate an internal PipelineEvent into its wire frame. Returns the
 * asset_update wire shape WITHOUT processedUrl; the endpoint mints and attaches
 * the signed URL for the BG_REMOVED case (it needs async R2 signing + the
 * asset's r2KeyProcessed, which this pure function doesn't have).
 */
export function toWireEvent(event: PipelineEvent): WireEvent {
  if (event.type === "drop.state") {
    const state = (event.payload?.state as DropState | undefined) ?? "PROCESSING";
    return { type: "drop_state", state };
  }
  return {
    type: "asset_update",
    assetId: event.assetId,
    pipelineStatus: pipelineStatusForEvent(event.type),
  };
}

/** Serialize a wire event as an SSE `data:` frame. */
export function sseFrame(event: WireEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}
