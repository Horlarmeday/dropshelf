// RecentDropsTable — the "All drops" list on the home view (#20 redesign).
//
// The recent set (COMPLETED + ARCHIVED, ≤ RECENT_LIMIT) is the "manage" half of
// the home view. Filtering and sorting are CLIENT-side over the already-loaded
// rows: with the 50-row cap there's no paging, so re-sorting in the browser is
// instant and needs no loader round-trip or query-param contract.
//
// Filter: All / Completed / Archived chips (a row's state is one of those two).
// Sort:   Newest ⇄ Oldest by completedAt. The loader already returns newest-
//         first, so "Newest" is the default and the toggle just reverses.
//
// Polaris Web Components only (ADR 0005). i18n via react-i18next.

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type { DropState } from "@prisma/client";
import { applyRecentFilterSort, type RecentFilter } from "../lib/drops/recentFilterSort";

export interface RecentTableRow {
  readonly id: string;
  readonly name: string;
  readonly state: DropState;
  readonly completedAtIso: string | null;
  readonly photoCount: number;
  readonly hoursSaved: string;
}

// Absolute past-month date (e.g. "May 12") per docs/microcopy.md §Date/time.
function formatDate(iso: string | null): string {
  if (iso === null) return "—";
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

// The chips offered. We always show All + Completed; Archived only appears when
// the data actually contains an archived row, so it's never a dead filter.
function filterChips(rows: readonly RecentTableRow[]): RecentFilter[] {
  const chips: RecentFilter[] = ["ALL", "COMPLETED"];
  if (rows.some((r) => r.state === "ARCHIVED")) chips.push("ARCHIVED");
  return chips;
}

export function RecentDropsTable({ rows }: { rows: readonly RecentTableRow[] }) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<RecentFilter>("ALL");
  const [newestFirst, setNewestFirst] = useState(true);

  const chips = useMemo(() => filterChips(rows), [rows]);
  const visible = useMemo(
    () => applyRecentFilterSort(rows, filter, newestFirst),
    [rows, filter, newestFirst],
  );

  const chipLabel = (f: RecentFilter): string =>
    f === "ALL" ? t("drops.list.filterAll") : t(`drops.list.state.${f}`);

  return (
    <s-stack direction="block" gap="base">
      {/* Filter chips (left) and the sort control (right) read as two distinct
        operations: chips narrow the set, the select reorders it. The grid pins
        the select to the trailing edge so it never looks like a 4th filter. */}
      <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="center">
        <s-stack direction="inline" gap="small-100" alignItems="center">
          {chips.map((f) => (
            <s-clickable-chip
              key={f}
              color={filter === f ? "strong" : "subdued"}
              onClick={() => setFilter(f)}
              accessibilityLabel={chipLabel(f)}
            >
              {chipLabel(f)}
            </s-clickable-chip>
          ))}
        </s-stack>

        <s-select
          label={t("drops.list.sortLabel")}
          labelAccessibilityVisibility="exclusive"
          value={newestFirst ? "newest" : "oldest"}
          onChange={(e) =>
            setNewestFirst(
              (e.target as HTMLSelectElement).value === "newest",
            )
          }
        >
          <s-option value="newest">{t("drops.list.sortNewest")}</s-option>
          <s-option value="oldest">{t("drops.list.sortOldest")}</s-option>
        </s-select>
      </s-grid>

      {visible.length === 0 ? (
        <s-text color="subdued">{t("drops.list.emptyFiltered")}</s-text>
      ) : (
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">
              {t("drops.list.colName")}
            </s-table-header>
            <s-table-header listSlot="inline">
              {t("drops.list.colDate")}
            </s-table-header>
            <s-table-header>{t("drops.list.colPhotos")}</s-table-header>
            <s-table-header>{t("drops.list.colStatus")}</s-table-header>
            <s-table-header>{t("drops.list.colTimeSaved")}</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {visible.map((row) => (
              <s-table-row key={row.id}>
                {/* s-table-row has no href prop — the link lives in the Name
                  cell so the row is still navigable to /summary. */}
                <s-table-cell>
                  <s-link href={`/app/drops/${row.id}/summary`}>
                    {row.name || t("drops.list.untitled")}
                  </s-link>
                </s-table-cell>
                <s-table-cell>{formatDate(row.completedAtIso)}</s-table-cell>
                <s-table-cell>{row.photoCount}</s-table-cell>
                <s-table-cell>
                  <s-badge
                    tone={row.state === "COMPLETED" ? "success" : undefined}
                  >
                    {t(`drops.list.state.${row.state}`)}
                  </s-badge>
                </s-table-cell>
                <s-table-cell>{row.hoursSaved}</s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
      )}
    </s-stack>
  );
}
