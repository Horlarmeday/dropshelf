// useEventSource — the client SSE hook for the Processing screen (issue #16).
//
// Wraps the native EventSource over /app/api/drops/:dropId/events. That endpoint
// can't use authenticate.admin: a native EventSource can't set the App Bridge
// Authorization header, and authenticate.admin 302-bounces header-less requests
// to the auth flow (so EventSource just gets HTML and aborts). Instead, this
// hook first fetches a short-lived signed channel token from
// /app/api/drops/:dropId/channel-token — a normal fetch, so App Bridge's patched
// fetch attaches the session-token header and auth Just Works — then opens the
// EventSource with that token on the `token` query param.
//
// The channel token is short-lived, so a reconnect must NOT reuse a stale one.
// This hook owns the connect cycle: it fetches a FRESH token before every
// (re)connect and drives reconnection manually with backoff, rather than letting
// native EventSource auto-reconnect to the same stale URL.
//
// Three responsibilities the page depends on:
//   1. Parse wire events into a latest-wins map keyed by assetId, plus the
//      current Drop state.
//   2. 250ms batching: incoming events accumulate in a ref and flush to React
//      state on a 250ms interval, so a burst of events causes ONE re-render per
//      tick instead of one per event (PRD hard requirement).
//   3. Reconnect state: we expose `isReconnecting` that flips true only after
//      the connection has been down for >3s (debounced) and false the moment a
//      stream reopens — drives the subtle "Reconnecting…" banner.

import { useEffect, useRef, useState } from "react";

import type { AssetPipelineStatus, DropState } from "@prisma/client";
import type { WireEvent } from "../lib/events/wire";
import { buildEventsUrl, channelTokenUrl } from "./eventSourceUrl";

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
const RECONNECT_DELAY_MS = 1_000;

export function useEventSource(dropId: string): UseEventSourceResult {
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

    let cancelled = false;
    let source: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;

    const clearGraceTimer = () => {
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
    };

    // Schedule a reconnect (and arm the grace-window banner) after a failure —
    // shared by connection drops and token-fetch failures.
    const scheduleReconnect = () => {
      if (cancelled) return;
      if (!graceTimer) {
        graceTimer = setTimeout(() => setIsReconnecting(true), RECONNECT_GRACE_MS);
      }
      if (!reconnectTimer) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          void connect();
        }, RECONNECT_DELAY_MS);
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
      clearGraceTimer();
      setIsReconnecting(false);
    };

    const onError = () => {
      // Tear the source down and re-mint a fresh token rather than letting
      // native EventSource retry the same stale URL (the token may have expired,
      // which is what dropped us).
      if (source) {
        source.close();
        source = null;
      }
      scheduleReconnect();
    };

    const connect = async (): Promise<void> => {
      if (cancelled) return;
      let token: string;
      try {
        const res = await fetch(channelTokenUrl(dropId), {
          headers: { Accept: "application/json" },
        });
        if (!res.ok) throw new Error(`channel-token ${res.status}`);
        const body = (await res.json()) as { token?: unknown };
        if (typeof body.token !== "string" || body.token === "") {
          throw new Error("channel-token: missing token");
        }
        token = body.token;
      } catch {
        // Couldn't get a token (transient / auth still settling). Treat like a
        // connection error: show the banner past the grace window and retry.
        scheduleReconnect();
        return;
      }
      if (cancelled) return;

      const next = new EventSource(buildEventsUrl(dropId, token));
      source = next;
      next.addEventListener("message", onMessage);
      next.addEventListener("open", onOpen);
      next.addEventListener("error", onError);
    };

    void connect();

    // 250ms batched flush: one setState per tick when something changed.
    const flush = setInterval(() => {
      if (!dirty.current) return;
      dirty.current = false;
      setAssets(new Map(pendingAssets.current));
      setDropState(pendingDropState.current);
    }, BATCH_FLUSH_MS);

    return () => {
      cancelled = true;
      clearInterval(flush);
      clearGraceTimer();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (source) {
        source.removeEventListener("message", onMessage);
        source.removeEventListener("open", onOpen);
        source.removeEventListener("error", onError);
        source.close();
      }
    };
  }, [dropId]);

  return { assets, dropState, isReconnecting };
}
