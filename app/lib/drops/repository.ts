// Drops module — repository seam.
//
// Per the credit-ledger / shopify-billing pattern, this is the ONLY file
// in app/lib/drops that imports @prisma/client. The other files take a
// `db: PrismaClient` parameter (or the narrow interface below) and stay
// pure-DB-free at the type level.
//
// We don't ship an in-memory fake here because every drops test that
// would benefit from one is integration-style anyway (state lives in
// Postgres and the SM-via-Prisma-transaction atomicity is half the
// contract). If a unit-style consumer ever needs one, add it then.

import type {
  AssetPipelineStatus,
  Drop,
  DropState,
  Prisma,
  PrismaClient,
} from "@prisma/client";

import type { DropSummaryAggregate } from "./summary";

export type DropsDb = PrismaClient;
export type DropsTx = Prisma.TransactionClient;
// Re-export so non-repository files have one place to pull the Prisma row
// shape from without naming @prisma/client themselves.
export type DropRow = Drop;

export async function findDropById(
  db: DropsDb | DropsTx,
  dropId: string,
): Promise<Drop | null> {
  return db.drop.findUnique({ where: { id: dropId } });
}

// Returns active drops in the same shop whose scopedProductIds overlap
// with the supplied list, excluding the drop being locked itself.
//
// "Active" = any state except ARCHIVED. DRAFT counts as active to prevent
// merchants from spawning two parallel half-finished drops on the same
// product — see productLock.integration.test.ts for the rule.
export async function findActiveDropsByProductGids(
  db: DropsDb | DropsTx,
  shopId: string,
  productGids: readonly string[],
  excludeDropId: string,
): Promise<Array<Pick<Drop, "id" | "name" | "state" | "scopedProductIds">>> {
  if (productGids.length === 0) {
    return [];
  }
  return db.drop.findMany({
    where: {
      shopId,
      id: { not: excludeDropId },
      state: { not: "ARCHIVED" },
      scopedProductIds: { hasSome: [...productGids] },
    },
    select: {
      id: true,
      name: true,
      state: true,
      scopedProductIds: true,
    },
  });
}

export interface UpdateScopeAndStateInput {
  readonly dropId: string;
  readonly scopedProductIds: readonly string[];
  readonly variantSnapshot: unknown;
  readonly lastEditedByStaffId: string;
  readonly nextState: DropState;
  // Default name to stamp at scope-lock. Caller is responsible for the
  // never-clobber rule (pass `fresh.name ?? derived`); when omitted, the
  // column is left untouched. An empty string is treated as "nothing to
  // write" so a degenerate snapshot doesn't blank an existing name.
  readonly name?: string | null;
}

export async function updateScopeAndState(
  tx: DropsTx,
  input: UpdateScopeAndStateInput,
): Promise<Drop> {
  return tx.drop.update({
    where: { id: input.dropId },
    data: {
      scopedProductIds: [...input.scopedProductIds],
      variantSnapshot: input.variantSnapshot as Prisma.InputJsonValue,
      lastEditedByStaffId: input.lastEditedByStaffId,
      state: input.nextState,
      ...(input.name ? { name: input.name } : {}),
    },
  });
}

// ============================================================
// Post-Drop Summary aggregation (issue #20)
// ============================================================

// Assets that count as "photos processed" — the work the merchant can see
// landed somewhere terminal. FAILED is excluded (the photo never made it).
const PROCESSED_STATUSES = ["BOUND", "REJECTED"] as const;

// Gathers every summary count for a single Drop. Caller passes the count
// straight into computeDropSummary (pure). Credits are read from the Credit
// Ledger (BG_REMOVAL_DEBIT debits), not Asset.costCents — see summary.ts.
export async function aggregateDropSummary(
  db: DropsDb | DropsTx,
  dropId: string,
): Promise<DropSummaryAggregate> {
  const [drop, photosProcessed, bindings, creditAgg, altTextsGenerated, corrections] =
    await Promise.all([
      db.drop.findUnique({ where: { id: dropId }, select: { name: true } }),
      db.asset.count({
        where: { dropId, pipelineStatus: { in: [...PROCESSED_STATUSES] } },
      }),
      db.binding.findMany({
        where: { dropId },
        select: {
          finalRole: true,
          finalVariantShopifyId: true,
          finalProductShopifyId: true,
          reviewState: true,
        },
      }),
      db.creditTransaction.aggregate({
        where: { dropId, reason: "BG_REMOVAL_DEBIT" },
        _sum: { delta: true },
      }),
      db.binding.count({ where: { dropId, altText: { not: null } } }),
      db.binding.count({ where: { dropId, reviewState: "CORRECTED" } }),
    ]);

  // A rejected binding never reaches Shopify — it binds no variant and updates
  // no product, so both tallies skip REJECTED bindings.
  //   variantsBound:   distinct finalVariantShopifyId across non-REJECTED HERO
  //                    bindings.
  //   productsUpdated: distinct finalProductShopifyId across non-REJECTED
  //                    bindings.
  const heroVariants = new Set<string>();
  const updatedProducts = new Set<string>();
  for (const b of bindings) {
    if (b.reviewState === "REJECTED") continue;
    if (b.finalRole === "HERO" && b.finalVariantShopifyId !== null) {
      heroVariants.add(b.finalVariantShopifyId);
    }
    if (b.finalProductShopifyId !== null) {
      updatedProducts.add(b.finalProductShopifyId);
    }
  }

  // Debits are negative deltas; creditsUsed is their absolute total.
  const creditsUsed = Math.abs(creditAgg._sum.delta ?? 0);

  return {
    dropName: drop?.name ?? "",
    photosProcessed,
    variantsBound: heroVariants.size,
    productsUpdated: updatedProducts.size,
    creditsUsed,
    altTextsGenerated,
    corrections,
  };
}

// ============================================================
// Drops list home view (issue #20)
// ============================================================

// In-progress states (cards) vs recent states (table).
export const IN_PROGRESS_STATES: readonly DropState[] = [
  "SCOPED",
  "UPLOADING",
  "PROCESSING",
];
export const RECENT_STATES: readonly DropState[] = ["COMPLETED", "ARCHIVED"];

// Assets that count toward a Drop's progress "done" tally — mirrors the
// Processing screen's terminal set (BOUND/FAILED/REJECTED).
const TERMINAL_ASSET_STATUSES = ["BOUND", "FAILED", "REJECTED"] as const;

export interface HomeDropRow {
  readonly id: string;
  readonly name: string | null;
  readonly state: DropState;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly completedAt: Date | null;
}

export interface HomeAssetCounts {
  readonly total: number;
  readonly processed: number;
}

// Stage info for an in-progress Drop's card. `dominantStatus` is the single
// pipeline status the most assets currently sit in — it drives the merchant-
// facing stage label (deriveStage). `hasFailure` is surfaced separately because
// a single FAILED/REJECTED asset warrants a "needs attention" treatment even
// when it isn't the dominant status. `total` mirrors HomeAssetCounts.total so
// the card can show "N of M" alongside the stage.
export interface HomeStageInfo {
  readonly total: number;
  readonly dominantStatus: AssetPipelineStatus | null;
  readonly hasFailure: boolean;
}

// One representative asset's storage key per Drop — the processed image when
// present, else the raw upload (mirrors the Review screen's thumbnail fallback).
// Drives the active-card thumbnail. Null when the Drop has no assets yet.
export interface HomeThumbnailKey {
  readonly r2Key: string;
  readonly isProcessed: boolean;
}

// Loads the shop's in-progress and recent Drops in a single pair of ordered
// queries. Recent is capped (no historical dashboards at MVP — CONTEXT.md);
// the cap is generous enough that a normal merchant never hits it.
export async function findHomeDrops(
  db: DropsDb | DropsTx,
  shopId: string,
  recentLimit: number,
): Promise<{
  readonly inProgress: readonly HomeDropRow[];
  readonly recent: readonly HomeDropRow[];
  readonly totalCount: number;
}> {
  const select = {
    id: true,
    name: true,
    state: true,
    createdAt: true,
    updatedAt: true,
    completedAt: true,
  } as const;

  const [inProgress, recent, totalCount] = await Promise.all([
    db.drop.findMany({
      where: { shopId, state: { in: [...IN_PROGRESS_STATES] } },
      select,
      orderBy: { updatedAt: "desc" },
    }),
    db.drop.findMany({
      where: { shopId, state: { in: [...RECENT_STATES] } },
      select,
      orderBy: [
        { completedAt: { sort: "desc", nulls: "last" } },
        { updatedAt: "desc" },
      ],
      take: recentLimit,
    }),
    db.drop.count({ where: { shopId } }),
  ]);

  return { inProgress, recent, totalCount };
}

// Which of the given Drop ids have at least one PENDING_REVIEW binding — a
// single grouped query (no N+1). Returns a Set of dropIds that need review.
export async function findDropsNeedingReview(
  db: DropsDb | DropsTx,
  dropIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (dropIds.length === 0) return new Set();
  const groups = await db.binding.groupBy({
    by: ["dropId"],
    where: { dropId: { in: [...dropIds] }, reviewState: "PENDING_REVIEW" },
    _count: { _all: true },
  });
  return new Set(groups.map((g) => g.dropId));
}

// Per-Drop asset progress (terminal / total) for the given Drop ids — a single
// grouped query (no N+1). Returns a Map keyed by dropId.
export async function findDropAssetCounts(
  db: DropsDb | DropsTx,
  dropIds: readonly string[],
): Promise<ReadonlyMap<string, HomeAssetCounts>> {
  const result = new Map<string, HomeAssetCounts>();
  if (dropIds.length === 0) return result;

  const groups = await db.asset.groupBy({
    by: ["dropId", "pipelineStatus"],
    where: { dropId: { in: [...dropIds] } },
    _count: { _all: true },
  });

  const terminal: ReadonlySet<string> = new Set(TERMINAL_ASSET_STATUSES);
  for (const g of groups) {
    const prev = result.get(g.dropId) ?? { total: 0, processed: 0 };
    const count = g._count._all;
    result.set(g.dropId, {
      total: prev.total + count,
      processed: prev.processed + (terminal.has(g.pipelineStatus) ? count : 0),
    });
  }
  return result;
}

// Statuses that mark a Drop as needing merchant attention on its card.
const FAILURE_ASSET_STATUSES = ["FAILED", "REJECTED"] as const;

// Per-Drop stage info for active cards — the dominant pipeline status (most
// assets), a total, and whether any asset failed. One grouped query (no N+1),
// the same groupBy `findDropAssetCounts` runs; we just keep the full per-status
// breakdown instead of collapsing to terminal/total. Returns a Map by dropId.
//
// Dominant = the status with the highest asset count; ties break by the
// pipeline's natural order (earliest-stage wins) so the label reflects the
// work still gating the Drop rather than whatever sorted first.
const PIPELINE_ORDER: readonly AssetPipelineStatus[] = [
  "PENDING_UPLOAD",
  "UPLOADED",
  "BG_REMOVING",
  "BG_REMOVED",
  "CLASSIFYING",
  "CLASSIFIED",
  "BINDING_TO_SHOPIFY",
  "BOUND",
  "FAILED",
  "REJECTED",
];

export async function findDropStageInfo(
  db: DropsDb | DropsTx,
  dropIds: readonly string[],
): Promise<ReadonlyMap<string, HomeStageInfo>> {
  const result = new Map<string, HomeStageInfo>();
  if (dropIds.length === 0) return result;

  const groups = await db.asset.groupBy({
    by: ["dropId", "pipelineStatus"],
    where: { dropId: { in: [...dropIds] } },
    _count: { _all: true },
  });

  const failure: ReadonlySet<string> = new Set(FAILURE_ASSET_STATUSES);
  const orderOf = (s: AssetPipelineStatus): number => PIPELINE_ORDER.indexOf(s);

  // Accumulate per-drop: total, running-best dominant status, any failure.
  const best = new Map<
    string,
    { total: number; status: AssetPipelineStatus; count: number; hasFailure: boolean }
  >();
  for (const g of groups) {
    const count = g._count._all;
    const prev = best.get(g.dropId);
    const hasFailure = failure.has(g.pipelineStatus);
    if (!prev) {
      best.set(g.dropId, {
        total: count,
        status: g.pipelineStatus,
        count,
        hasFailure,
      });
      continue;
    }
    const winsByCount = count > prev.count;
    const tiesAndEarlier =
      count === prev.count && orderOf(g.pipelineStatus) < orderOf(prev.status);
    best.set(g.dropId, {
      total: prev.total + count,
      status: winsByCount || tiesAndEarlier ? g.pipelineStatus : prev.status,
      count: winsByCount || tiesAndEarlier ? count : prev.count,
      hasFailure: prev.hasFailure || hasFailure,
    });
  }

  for (const [dropId, b] of best) {
    result.set(dropId, {
      total: b.total,
      dominantStatus: b.status,
      hasFailure: b.hasFailure,
    });
  }
  return result;
}

// One representative thumbnail key per Drop — the most-recently-updated asset
// that has a processed image, else the most-recent raw upload. Two ordered
// queries (processed-first, then raw fallback for drops still without one),
// both bounded by dropIds; no N+1. Returns a Map by dropId.
export async function findDropThumbnailKeys(
  db: DropsDb | DropsTx,
  dropIds: readonly string[],
): Promise<ReadonlyMap<string, HomeThumbnailKey>> {
  const result = new Map<string, HomeThumbnailKey>();
  if (dropIds.length === 0) return result;

  // Processed images first — newest per drop wins. We over-fetch (all processed
  // assets for these drops) but only keep the first seen per drop; the set is
  // small (active drops only) and this avoids a correlated per-drop subquery.
  const processed = await db.asset.findMany({
    where: {
      dropId: { in: [...dropIds] },
      r2KeyProcessed: { not: null },
    },
    select: { dropId: true, r2KeyProcessed: true },
    orderBy: { updatedAt: "desc" },
  });
  for (const a of processed) {
    if (result.has(a.dropId) || a.r2KeyProcessed === null) continue;
    result.set(a.dropId, { r2Key: a.r2KeyProcessed, isProcessed: true });
  }

  // Raw fallback only for drops still without a processed image.
  const missing = dropIds.filter((id) => !result.has(id));
  if (missing.length > 0) {
    const raw = await db.asset.findMany({
      where: { dropId: { in: [...missing] } },
      select: { dropId: true, r2KeyRaw: true },
      orderBy: { updatedAt: "desc" },
    });
    for (const a of raw) {
      if (result.has(a.dropId)) continue;
      result.set(a.dropId, { r2Key: a.r2KeyRaw, isProcessed: false });
    }
  }

  return result;
}

// Photo count (processed assets: BOUND + REJECTED) per Drop id — drives the
// recent-table "Photos" column and its time-saved label. One grouped query.
export async function findDropPhotoCounts(
  db: DropsDb | DropsTx,
  dropIds: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  const result = new Map<string, number>();
  if (dropIds.length === 0) return result;

  const groups = await db.asset.groupBy({
    by: ["dropId"],
    where: {
      dropId: { in: [...dropIds] },
      pipelineStatus: { in: [...PROCESSED_STATUSES] },
    },
    _count: { _all: true },
  });
  for (const g of groups) {
    result.set(g.dropId, g._count._all);
  }
  return result;
}
