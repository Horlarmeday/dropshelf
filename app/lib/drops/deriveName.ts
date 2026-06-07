// deriveName — builds a default human label for a Drop from its variant
// snapshot, computed once at scope-lock (DRAFT → SCOPED).
//
// PURE: no I/O, no prisma, no i18n, no shopify-client imports. Locale-specific
// connector strings are passed in by the caller (the scope action resolves them
// from the i18n singleton), so this file stays locale-agnostic and trivially
// unit-testable. See app/lib/drops/__tests__/deriveName.test.ts.
//
// Format (over DISTINCT productId, in snapshot order — the snapshot is already
// sorted by (productId, position), so first-seen order is productId order):
//   1 product   → "Hat"
//   2 products  → "Hat + Mug"          (connectors.join between the two)
//   3+ products → "Hat + 2 more"       (connectors.andMore(first, count-1))
// Each single product title is capped before composition. An empty or malformed
// snapshot yields "" — the UI's "Untitled Drop" fallback handles that; we never
// throw, because a name is a cosmetic default, not a correctness invariant.

// Minimal shape this helper needs from a snapshot row. Kept structural (not a
// re-import of VariantSnapshotRow) so the helper has zero coupling to the
// shopify projection module.
export interface DeriveNameRow {
  readonly productId: string;
  readonly productTitle: string;
}

export interface DeriveNameConnectors {
  // Joins exactly two product titles: `${a}${join}${b}`.
  readonly join: string;
  // Builds the "first + N more" label for 3+ products.
  readonly andMore: (first: string, count: number) => string;
}

// Single product titles longer than this are truncated with an ellipsis so a
// pathological Shopify title can't produce an unreadable drop name. The merchant
// can always rename.
export const MAX_TITLE_LENGTH = 60;

function capTitle(title: string): string {
  const trimmed = title.trim();
  if (trimmed.length <= MAX_TITLE_LENGTH) {
    return trimmed;
  }
  // Reserve one char for the ellipsis so the result stays within the cap.
  return `${trimmed.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…`;
}

export function deriveName(
  rows: readonly DeriveNameRow[],
  connectors: DeriveNameConnectors,
): string {
  if (!Array.isArray(rows) || rows.length === 0) {
    return "";
  }

  // Distinct products in first-seen order. Skip rows missing a usable title so
  // a malformed snapshot degrades gracefully rather than emitting empty pieces.
  const seen = new Set<string>();
  const titles: string[] = [];
  for (const row of rows) {
    if (row == null || typeof row.productId !== "string") continue;
    if (typeof row.productTitle !== "string" || row.productTitle.trim() === "") continue;
    if (seen.has(row.productId)) continue;
    seen.add(row.productId);
    titles.push(capTitle(row.productTitle));
  }

  if (titles.length === 0) {
    return "";
  }
  if (titles.length === 1) {
    return titles[0];
  }
  if (titles.length === 2) {
    return `${titles[0]}${connectors.join}${titles[1]}`;
  }
  return connectors.andMore(titles[0], titles.length - 1);
}
