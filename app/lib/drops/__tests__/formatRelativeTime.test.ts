// Unit tests for formatRelativeTime — the "N ago" label. Pure, no clock.
// Both timestamps are injected, so every boundary is deterministic.

import { describe, expect, it } from "vitest";

import { formatRelativeTime } from "../formatRelativeTime";

const NOW = Date.parse("2026-06-07T12:00:00Z");
const ago = (ms: number) => formatRelativeTime(NOW - ms, NOW);

const SEC = 1000;
const MIN = 60 * SEC;
const HR = 60 * MIN;
const DAY = 24 * HR;

describe("formatRelativeTime", () => {
  it("sub-minute → 'just now'", () => {
    expect(ago(0)).toBe("just now");
    expect(ago(30 * SEC)).toBe("just now");
    expect(ago(59 * SEC)).toBe("just now");
  });

  it("minutes", () => {
    expect(ago(60 * SEC)).toBe("1 minute ago");
    expect(ago(5 * MIN)).toBe("5 minutes ago");
    expect(ago(59 * MIN)).toBe("59 minutes ago");
  });

  it("hours", () => {
    expect(ago(HR)).toBe("1 hour ago");
    expect(ago(2 * HR + 30 * MIN)).toBe("2 hours ago"); // floors
    expect(ago(23 * HR)).toBe("23 hours ago");
  });

  it("days", () => {
    expect(ago(DAY)).toBe("1 day ago");
    expect(ago(3 * DAY)).toBe("3 days ago");
  });

  it("future / clock-skew timestamps clamp to 'just now'", () => {
    expect(formatRelativeTime(NOW + 5 * MIN, NOW)).toBe("just now");
  });
});
