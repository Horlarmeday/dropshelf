// Unit tests for the internal→wire event mapping (issue #16).
//
// Pure functions, no I/O — locks the mapping table the SSE endpoint and client
// agree on. The processedUrl attachment is the endpoint's async concern (it
// needs R2 signing), so toWireEvent itself never emits processedUrl; we assert
// the carriesProcessedUrl predicate marks the one event that gets it.

import { describe, expect, it } from "vitest";

import {
  carriesProcessedUrl,
  pipelineStatusForEvent,
  toWireEvent,
  sseFrame,
} from "../wire";
import type { PipelineEvent } from "../../../../worker/lib/events";

function ev(type: PipelineEvent["type"], over: Partial<PipelineEvent> = {}): PipelineEvent {
  return { type, shopId: "s", dropId: "d", assetId: "a", attempt: 0, ...over };
}

describe("internal→wire mapping (issue #16)", () => {
  it.each([
    ["asset.bg-removal.started", "BG_REMOVING"],
    ["asset.bg-removal.completed", "BG_REMOVED"],
    ["asset.safety.rejected", "REJECTED"],
    ["asset.classify.started", "CLASSIFYING"],
    ["asset.classify.completed", "CLASSIFIED"],
    ["asset.bind-shopify.started", "BINDING_TO_SHOPIFY"],
    ["asset.bind-shopify.completed", "BOUND"],
    ["asset.failed", "FAILED"],
  ] as const)("maps %s → asset_update %s", (type, status) => {
    expect(pipelineStatusForEvent(type)).toBe(status);
    const wire = toWireEvent(ev(type));
    expect(wire).toEqual({ type: "asset_update", assetId: "a", pipelineStatus: status });
  });

  it("maps drop.state → drop_state with the payload state", () => {
    const wire = toWireEvent(ev("drop.state", { assetId: "", payload: { state: "COMPLETED" } }));
    expect(wire).toEqual({ type: "drop_state", state: "COMPLETED" });
  });

  it("defaults drop_state to PROCESSING when payload.state is missing", () => {
    const wire = toWireEvent(ev("drop.state", { assetId: "" }));
    expect(wire).toEqual({ type: "drop_state", state: "PROCESSING" });
  });

  it("flags only bg-removal.completed as carrying processedUrl", () => {
    expect(carriesProcessedUrl("asset.bg-removal.completed")).toBe(true);
    expect(carriesProcessedUrl("asset.classify.completed")).toBe(false);
    expect(carriesProcessedUrl("asset.bind-shopify.completed")).toBe(false);
    expect(carriesProcessedUrl("drop.state")).toBe(false);
  });

  it("serializes a wire event as an SSE data frame ending in a blank line", () => {
    const frame = sseFrame({ type: "drop_state", state: "COMPLETED" });
    expect(frame).toBe('data: {"type":"drop_state","state":"COMPLETED"}\n\n');
  });
});
