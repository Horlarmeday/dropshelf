// Unit tests for formatHoursSaved — the time-saved label. Pure, no DB.
//
// Boundaries that matter (issue #20 added the sub-hour minutes branch so small
// drops stop reading as "~0.1 hrs" / "saved nothing"):
//   0            → "0.0 hrs"  (nothing estimated; no "~")
//   0 < m < 60   → "~N min"   (rounded, floored at 1)
//   m >= 60      → "~X.X hrs"

import { describe, expect, it } from "vitest";

import { formatHoursSaved, MINUTES_SAVED_PER_PHOTO } from "../summary";

describe("formatHoursSaved", () => {
  it("zero → '0.0 hrs' with no tilde", () => {
    expect(formatHoursSaved(0)).toBe("0.0 hrs");
  });

  it("sub-hour totals render as minutes", () => {
    // 4 photos × 1.25 = 5 min — the motivating case from the home list.
    expect(formatHoursSaved(4 * MINUTES_SAVED_PER_PHOTO)).toBe("~5 min");
    expect(formatHoursSaved(30)).toBe("~30 min");
    expect(formatHoursSaved(59)).toBe("~59 min");
  });

  it("any positive sub-minute total floors to '~1 min'", () => {
    // 1 photo × 1.25 = 1.25 → rounds to 1.
    expect(formatHoursSaved(MINUTES_SAVED_PER_PHOTO)).toBe("~1 min");
    expect(formatHoursSaved(0.4)).toBe("~1 min");
  });

  it("near-hour totals cross to hours, never '~60 min'", () => {
    // Gated on raw < 60 before rounding: 59.7 → hours branch.
    expect(formatHoursSaved(59.7)).toBe("~1.0 hrs");
    expect(formatHoursSaved(60)).toBe("~1.0 hrs");
  });

  it("multi-hour totals keep one decimal (wireframe parity)", () => {
    expect(formatHoursSaved(187 * MINUTES_SAVED_PER_PHOTO)).toBe("~3.9 hrs");
    expect(formatHoursSaved(62 * MINUTES_SAVED_PER_PHOTO)).toBe("~1.3 hrs");
  });
});
