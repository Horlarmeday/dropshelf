// Worker event seam — the bridge into the SSE progress channel (issue #16).
//
// Pipeline stage processors emit progress events through emit() so they don't
// need to know about HTTP transport or Redis. emit() delegates to the Pipeline
// Progress Event Bus (app/lib/events/bus.ts), which PUBLISHes the event to the
// Drop's Redis channel; the SSE endpoint subscribes per Drop and streams the
// events to the browser.
//
// emit() keeps the SYNCHRONOUS, void-returning contract the #13/#14/#15 call
// sites rely on: it fires the publish and returns immediately, never awaited by
// a handler. A publish failure (e.g. Redis briefly unavailable) is logged and
// swallowed — it must never crash the pipeline handler, which has already
// persisted the authoritative state transition to Postgres.

import { publish } from "../../app/lib/events/bus";
import { logger } from "../../app/lib/logger";

export interface PipelineEvent {
  type:
    | "asset.bg-removal.started"
    | "asset.bg-removal.completed"
    | "asset.safety.rejected"
    | "asset.classify.started"
    | "asset.classify.completed"
    | "asset.bind-shopify.started"
    | "asset.bind-shopify.completed"
    | "asset.failed"
    // Drop-level transition (issue #16). Emitted from maybeCompleteDrop when the
    // Drop reaches COMPLETED. payload carries the new Drop state.
    | "drop.state";
  shopId: string;
  dropId: string;
  // Empty string for drop.state events (which are Drop-scoped, not asset-scoped).
  assetId: string;
  attempt: number;
  payload?: Record<string, unknown>;
}

export function emit(event: PipelineEvent): void {
  // Fire-and-forget: do not await, do not throw into the caller.
  void publish(event).catch((err: unknown) => {
    logger.warn(
      { err, type: event.type, dropId: event.dropId, assetId: event.assetId },
      "event-bus: failed to publish pipeline event",
    );
  });
}
