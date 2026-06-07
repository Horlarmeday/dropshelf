// Unit tests for sortActiveDrops — attention-first, then newest-started.
// Pure ordering logic, no render. (The ActiveDropRow markup itself is exercised
// in the home-route integration test and the T9 in-app pass.)

import { describe, expect, it } from "vitest";

import {
  sortActiveDrops,
  type ActiveDropRowData,
} from "../ActiveDropRow";

function drop(
  id: string,
  createdAtIso: string,
  opts: Partial<ActiveDropRowData> = {},
): ActiveDropRowData {
  return {
    id,
    name: "",
    state: "PROCESSING",
    route: `/app/drops/${id}/processing`,
    needsReview: false,
    dominantStatus: "BG_REMOVING",
    hasFailure: false,
    processed: 0,
    total: 0,
    createdAtIso,
    thumbnailUrl: null,
    ...opts,
  };
}

const ids = (rows: readonly ActiveDropRowData[]) => rows.map((d) => d.id);

describe("sortActiveDrops", () => {
  it("floats attention drops (review / failure) above in-flight ones", () => {
    const sorted = sortActiveDrops([
      drop("inflight", "2026-06-07T12:00:00Z"),
      drop("review", "2026-06-07T10:00:00Z", { needsReview: true }),
      drop("failed", "2026-06-07T11:00:00Z", { hasFailure: true }),
    ]);
    // Both attention rows first (their mutual order is newest-first: failed >
    // review), then the in-flight row.
    expect(ids(sorted)).toEqual(["failed", "review", "inflight"]);
  });

  it("within the same bucket, newest started wins", () => {
    const sorted = sortActiveDrops([
      drop("old", "2026-06-07T08:00:00Z"),
      drop("new", "2026-06-07T12:00:00Z"),
      drop("mid", "2026-06-07T10:00:00Z"),
    ]);
    expect(ids(sorted)).toEqual(["new", "mid", "old"]);
  });

  it("does not mutate the input array", () => {
    const input = [
      drop("a", "2026-06-07T10:00:00Z", { needsReview: true }),
      drop("b", "2026-06-07T12:00:00Z"),
    ];
    const snapshot = ids(input);
    sortActiveDrops(input);
    expect(ids(input)).toEqual(snapshot);
  });
});
