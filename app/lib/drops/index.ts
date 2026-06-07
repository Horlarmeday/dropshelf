// Drops service — public surface.
//
// Consumed by the wizard routes (#11, #12, #16, #18, #20) and the
// products/update webhook (#24). Persistence is encapsulated; routes
// never touch @prisma/client directly for Drop rows.

export { createDraftDrop } from "./createDraft";
export type { CreateDraftDropInput } from "./createDraft";
export { lockScope } from "./lockScope";
export type { LockScopeInput } from "./lockScope";
export { deriveName } from "./deriveName";
export type { DeriveNameConnectors, DeriveNameRow } from "./deriveName";
export { deriveStage, isAttentionStage } from "./deriveStage";
export type { DeriveStageInput, StageKey } from "./deriveStage";
export { formatRelativeTime } from "./formatRelativeTime";
export { applyRecentFilterSort } from "./recentFilterSort";
export type { RecentFilter } from "./recentFilterSort";
export { makeNameConnectors } from "./nameConnectors";
export {
  DropNotEditableError,
  DropNotFoundError,
  ProductLockConflictError,
} from "./errors";
export type { ProductLockConflict } from "./errors";

// Smart routing (issue #20) — single source of truth for "Open Drop".
export { routeForDrop } from "./routeForDrop";

// Post-Drop Summary (issue #20).
export {
  MINUTES_SAVED_PER_PHOTO,
  computeDropSummary,
  formatHoursSaved,
} from "./summary";
export type { DropSummary, DropSummaryAggregate } from "./summary";

// Summary aggregation + home-view queries (repository seam).
export {
  aggregateDropSummary,
  findHomeDrops,
  findDropsNeedingReview,
  findDropAssetCounts,
  findDropStageInfo,
  findDropThumbnailKeys,
  findDropPhotoCounts,
  IN_PROGRESS_STATES,
  RECENT_STATES,
} from "./repository";
export type {
  HomeDropRow,
  HomeAssetCounts,
  HomeStageInfo,
  HomeThumbnailKey,
} from "./repository";
