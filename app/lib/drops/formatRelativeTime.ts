// formatRelativeTime — a compact "N ago" label for active-drop cards (#20).
//
// PURE: both timestamps are passed in (ms since epoch), so there's no hidden
// Date.now() and the helper is trivially unit-testable. The card supplies
// Date.now() at render; T5's poll-revalidation re-renders the card, so the
// label stays fresh without its own ticking timer.
//
// Uses Intl.RelativeTimeFormat for locale-correct phrasing ("4 min ago", "2 hr
// ago", "3 days ago"). Sub-minute gaps collapse to "just now" rather than
// emitting a jittery "0 seconds ago" while assets stream in.

// Thresholds in seconds. Below MINUTE we say "just now"; we step up to the
// largest unit whose value is ≥ 1.
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function formatRelativeTime(fromMs: number, nowMs: number): string {
  // Clamp negatives (clock skew / a createdAt a hair in the future) to "now".
  const elapsedSec = Math.max(0, Math.round((nowMs - fromMs) / 1000));

  if (elapsedSec < MINUTE) {
    return "just now";
  }

  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "always" });
  if (elapsedSec < HOUR) {
    return rtf.format(-Math.floor(elapsedSec / MINUTE), "minute");
  }
  if (elapsedSec < DAY) {
    return rtf.format(-Math.floor(elapsedSec / HOUR), "hour");
  }
  return rtf.format(-Math.floor(elapsedSec / DAY), "day");
}
