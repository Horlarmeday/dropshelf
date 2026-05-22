// Drop State Machine — guards used both inline by the Drop transition table
// and standalone by callers (the wizard's scope-edit routes call
// `assertScopeMutationAllowed` directly without going through `transition`).
//
// Every function here is pure: world state comes in via parameters; nothing
// is read from the environment.

import { ScopeLockedError } from "./errors";
import type {
  AssetLike,
  AssetPipelineStatus,
  BindingLike,
  DropLike,
} from "./types";

export const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

// Scope is locked once any asset has progressed past PENDING_UPLOAD. The
// PENDING_UPLOAD state is "presigned URL minted, browser hasn't uploaded
// yet" — at that point the wizard can still safely re-scope without
// orphaning bytes.
function isScopeLockingAssetState(status: AssetPipelineStatus): boolean {
  return status !== "PENDING_UPLOAD";
}

export function assertScopeMutationAllowed(
  drop: DropLike,
  assets: readonly AssetLike[],
): void {
  const lockedByAssetIds = assets
    .filter((a) => isScopeLockingAssetState(a.pipelineStatus))
    .map((a) => a.id);

  if (lockedByAssetIds.length > 0) {
    throw new ScopeLockedError(drop.id, lockedByAssetIds);
  }
}

export function hasAtLeastOneAsset(assets: readonly AssetLike[]): boolean {
  return assets.length > 0;
}

export function hasNoPendingReviewBindings(
  bindings: readonly BindingLike[],
): boolean {
  return bindings.every((b) => b.reviewState !== "PENDING_REVIEW");
}

export function allAssetsTerminal(assets: readonly AssetLike[]): boolean {
  return assets.every(
    (a) =>
      a.pipelineStatus === "BOUND" ||
      a.pipelineStatus === "REJECTED" ||
      a.pipelineStatus === "FAILED",
  );
}

export function isArchiveEligible(
  drop: DropLike,
  now: Date,
  merchantInitiated: boolean,
): boolean {
  if (merchantInitiated) {
    return true;
  }
  return now.getTime() - drop.updatedAt.getTime() >= THIRTY_DAYS_MS;
}
