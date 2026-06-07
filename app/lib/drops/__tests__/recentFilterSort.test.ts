// Unit tests for applyRecentFilterSort — the home "All drops" filter + sort.
// Pure; no render, no DB.

import { describe, expect, it } from "vitest";
import type { DropState } from "@prisma/client";

import { applyRecentFilterSort, type RecentFilter } from "../recentFilterSort";

interface Row {
  readonly id: string;
  readonly state: DropState;
  readonly completedAtIso: string | null;
}

const rows: Row[] = [
  { id: "c1", state: "COMPLETED", completedAtIso: "2026-05-01T00:00:00Z" },
  { id: "a1", state: "ARCHIVED", completedAtIso: "2026-05-20T00:00:00Z" },
  { id: "c2", state: "COMPLETED", completedAtIso: "2026-05-10T00:00:00Z" },
];

const ids = (r: readonly Row[]) => r.map((x) => x.id);
const run = (f: RecentFilter, newest: boolean) =>
  ids(applyRecentFilterSort(rows, f, newest));

describe("applyRecentFilterSort", () => {
  it("ALL + newest-first → all rows, completedAt desc", () => {
    expect(run("ALL", true)).toEqual(["a1", "c2", "c1"]);
  });

  it("ALL + oldest-first → reversed", () => {
    expect(run("ALL", false)).toEqual(["c1", "c2", "a1"]);
  });

  it("filters to a single state", () => {
    expect(run("COMPLETED", true)).toEqual(["c2", "c1"]);
    expect(run("ARCHIVED", true)).toEqual(["a1"]);
  });

  it("null completedAt sorts last in both directions", () => {
    const withNull: Row[] = [
      { id: "n", state: "COMPLETED", completedAtIso: null },
      { id: "d", state: "COMPLETED", completedAtIso: "2026-05-05T00:00:00Z" },
    ];
    expect(ids(applyRecentFilterSort(withNull, "ALL", true))).toEqual(["d", "n"]);
    expect(ids(applyRecentFilterSort(withNull, "ALL", false))).toEqual(["d", "n"]);
  });

  it("does not mutate the input array", () => {
    const snapshot = ids(rows);
    applyRecentFilterSort(rows, "ALL", false);
    expect(ids(rows)).toEqual(snapshot);
  });
});
