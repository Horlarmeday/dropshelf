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

import type { Drop, DropState, Prisma, PrismaClient } from "@prisma/client";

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
      // completedAt is the canonical recency key for finished Drops; some
      // legacy rows may have null completedAt, so updatedAt is the tiebreaker.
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
