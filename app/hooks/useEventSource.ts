// useEventSource — the client SSE hook for the Processing screen (issue #16).
//
// Wraps the native EventSource over /app/api/drops/:dropId/events. The SSE
// request is authenticated by the embedded-app session cookie the iframe
// already carries (EventSource can't attach the App Bridge session-token
// header, so we rely on the same-origin cookie — see the endpoint's auth note).
//
// Three responsibilities the page depends on:
//   1. Parse wire events into a latest-wins map keyed by assetId, plus the
//      current Drop state.
//   2. 250ms batching: incoming events accumulate in a ref and flush to React
//      state on a 250ms interval, so a burst of events causes ONE re-render per
//      tick instead of one per event (PRD hard requirement).
//   3. Reconnect state: EventSource auto-reconnects on drop; we expose
//      `isReconnecting` that flips true only after the connection has been down
//      for >3s (debounced) and false the moment it reopens — drives the subtle
//      "Reconnecting…" banner.

import { useEffect, useRef, useState } from "react";

import type { AssetPipelineStatus, DropState } from "@prisma/client";
import type { WireEvent } from "../lib/events/wire";

/** Per-asset live state the grid renders. */
export interface AssetLiveState {
  readonly pipelineStatus: AssetPipelineStatus;
  /** Latest signed processed-R2 URL, set when the BG_REMOVED event arrives. */
  readonly processedUrl?: string;
}

export interface UseEventSourceResult {
  /** assetId → latest known live state. Stable identity changes per 250ms flush. */
  readonly assets: ReadonlyMap<string, AssetLiveState>;
  /** Latest Drop state from drop_state frames (undefined until first frame). */
  readonly dropState: DropState | undefined;
  /** True only after the connection has been down for >3 seconds. */
  readonly isReconnecting: boolean;
}

const RECONNECT_GRACE_MS = 3_000;
const BATCH_FLUSH_MS = 250;

export function useEventSource(url: string): UseEventSourceResult {
  const [assets, setAssets] = useState<ReadonlyMap<string, AssetLiveState>>(
    () => new Map(),
  );
  const [dropState, setDropState] = useState<DropState | undefined>(undefined);
  const [isReconnecting, setIsReconnecting] = useState(false);

  // Authoritative accumulator. The 250ms flush copies this into React state.
  const pendingAssets = useRef<Map<string, AssetLiveState>>(new Map());
  const pendingDropState = useRef<DropState | undefined>(undefined);
  const dirty = useRef(false);

  useEffect(() => {
    // SSR / non-browser guard: EventSource only exists in the browser.
    if (typeof window === "undefined" || typeof EventSource === "undefined") {
      return;
    }

    const source = new EventSource(url, { withCredentials: true });
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const clearReconnectTimer = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const onMessage = (ev: MessageEvent<string>) => {
      let parsed: WireEvent;
      try {
        parsed = JSON.parse(ev.data) as WireEvent;
      } catch {
        return; // ignore malformed frames; never throw in an event handler.
      }
      if (parsed.type === "asset_update") {
        const prev = pendingAssets.current.get(parsed.assetId);
        pendingAssets.current.set(parsed.assetId, {
          pipelineStatus: parsed.pipelineStatus,
          // Keep a previously-seen processedUrl if this frame doesn't carry one.
          processedUrl: parsed.processedUrl ?? prev?.processedUrl,
        });
        dirty.current = true;
      } else if (parsed.type === "drop_state") {
        pendingDropState.current = parsed.state;
        dirty.current = true;
      }
    };

    const onOpen = () => {
      // Reconnected (or first connect): cancel the grace timer and clear the
      // banner immediately.
      clearReconnectTimer();
      setIsReconnecting(false);
    };

    const onError = () => {
      // EventSource auto-reconnects. Only surface the banner if we stay down
      // past the grace window — a brief blip shouldn't flash the UI.
      if (reconnectTimer) return;
      reconnectTimer = setTimeout(() => {
        setIsReconnecting(true);
      }, RECONNECT_GRACE_MS);
    };

    source.addEventListener("message", onMessage);
    source.addEventListener("open", onOpen);
    source.addEventListener("error", onError);

    // 250ms batched flush: one setState per tick when something changed.
    const flush = setInterval(() => {
      if (!dirty.current) return;
      dirty.current = false;
      setAssets(new Map(pendingAssets.current));
      setDropState(pendingDropState.current);
    }, BATCH_FLUSH_MS);

    return () => {
      clearInterval(flush);
      clearReconnectTimer();
      source.removeEventListener("message", onMessage);
      source.removeEventListener("open", onOpen);
      source.removeEventListener("error", onError);
      source.close();
    };
  }, [url]);

  return { assets, dropState, isReconnecting };
}
