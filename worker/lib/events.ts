// Worker event bus stub (placeholder for issue #16 SSE bridge).
//
// Pipeline stage processors emit progress events through this seam so the SSE
// bus added in #16 can subscribe without the processors needing to know about
// HTTP transport. Today the implementation is a no-op — the seam exists so the
// call sites in #13/#14/#15 don't need to be re-plumbed when #16 lands.

export interface PipelineEvent {
  type:
    | "asset.bg-removal.started"
    | "asset.bg-removal.completed"
    | "asset.safety.rejected"
    | "asset.classify.started"
    | "asset.classify.completed"
    | "asset.bind-shopify.started"
    | "asset.bind-shopify.completed"
    | "asset.failed";
  shopId: string;
  dropId: string;
  assetId: string;
  attempt: number;
  payload?: Record<string, unknown>;
}

export function emit(_event: PipelineEvent): void {
  // No-op until #16 wires the SSE bridge. Intentionally synchronous and
  // void-returning so callers don't need to await it.
}
