// useActivePoll — periodically re-runs the current route's loader while there's
// live work to watch (the Drops home view's active drops — #20).
//
// Why polling and not SSE: the per-drop EventSource (useEventSource) opens one
// connection + token fetch per drop. On the home view that would fan out to N
// connections; a single loader revalidation refreshes every active drop's stage
// in one round-trip and scales cleanly. The staleness window is one interval.
//
// Behaviour:
//   • Only polls while `active` is true (no active drops → no requests).
//   • Pauses when the tab is hidden, so a backgrounded admin tab doesn't wake
//     the loader every interval; on re-show it revalidates once immediately so
//     a returning merchant never stares at stale stages, then resumes the timer.
//   • Never stacks: skips a tick if a revalidation is already in flight.

import { useEffect } from "react";
import { useRevalidator } from "react-router";

export function useActivePoll(active: boolean, intervalMs: number): void {
  const revalidator = useRevalidator();
  // The revalidator identity is stable across renders, but its `.state` is read
  // inside the interval callback (not closed over) so the in-flight guard sees
  // the live value.
  const revalidate = revalidator.revalidate;

  useEffect(() => {
    if (!active) return;

    let timer: ReturnType<typeof setInterval> | null = null;

    const tick = () => {
      if (document.hidden) return;
      if (revalidator.state !== "idle") return;
      revalidate();
    };

    const start = () => {
      if (timer === null) {
        timer = setInterval(tick, intervalMs);
      }
    };
    const stop = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        // Returning to the tab: refresh now, then resume ticking.
        if (revalidator.state === "idle") revalidate();
        start();
      }
    };

    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // `revalidator.state` is intentionally NOT a dep — re-subscribing the timer
    // on every state flip would reset the interval. The callback reads it live.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, intervalMs, revalidate]);
}
