// Drop State Machine — typed errors.
//
// Mirrors the credit-ledger pattern: named classes so callers can
// `instanceof`-discriminate, with structured fields the wizard and worker
// surfaces consume to render specific UI messages.

import type { AssetPipelineStatus, DropState } from "./types";

export class IllegalTransitionError extends Error {
  readonly name = "IllegalTransitionError";
  constructor(
    readonly from: DropState | AssetPipelineStatus,
    readonly to: DropState | AssetPipelineStatus,
    readonly reason: string,
  ) {
    super(`illegal transition ${from} → ${to}: ${reason}`);
  }
}

export class ScopeLockedError extends Error {
  readonly name = "ScopeLockedError";
  constructor(
    readonly dropId: string,
    readonly lockedByAssetIds: readonly string[],
  ) {
    super(
      `scope is locked for drop ${dropId}: ${lockedByAssetIds.length} asset(s) ` +
        `have already begun upload (${lockedByAssetIds.join(", ")})`,
    );
  }
}
