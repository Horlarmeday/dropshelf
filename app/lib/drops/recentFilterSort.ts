// recentFilterSort — pure filter + sort for the home "All drops" list (#20).
//
// Client-side over the already-loaded recent rows (≤ RECENT_LIMIT). PURE and
// generic over any row carrying { state, completedAtIso } so it's unit-testable
// without a render. Returns a new array; never mutates the input.

import type { DropState } from "@prisma/client";

// "ALL" plus the two recent states a row can actually be in.
export type RecentFilter = "ALL" | "COMPLETED" | "ARCHIVED";

interface FilterSortRow {
  readonly state: DropState;
  readonly completedAtIso: string | null;
}

export function applyRecentFilterSort<T extends FilterSortRow>(
  rows: readonly T[],
  filter: RecentFilter,
  newestFirst: boolean,
): T[] {
  const filtered =
    filter === "ALL" ? [...rows] : rows.filter((r) => r.state === filter);

  // Sort by completedAt. Null timestamps (shouldn't occur for COMPLETED/ARCHIVED,
  // but the type allows it) sort last regardless of direction so they never
  // crowd the top of a "newest" view.
  return filtered.sort((a, b) => {
    const at = a.completedAtIso === null ? null : Date.parse(a.completedAtIso);
    const bt = b.completedAtIso === null ? null : Date.parse(b.completedAtIso);
    if (at === null && bt === null) return 0;
    if (at === null) return 1;
    if (bt === null) return -1;
    return newestFirst ? bt - at : at - bt;
  });
}
