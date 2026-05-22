// Drop State Machine — public surface.
//
// Single source of truth for Drop lifecycle and Asset pipeline rules.
// Consumed by the wizard routes (#11, #12, #16, #20), the SSE channel (#16),
// the pipeline workers (#13/#15), the Review Queue (#18), and the ops
// archival cron (#27). All transitions go through this module; no direct
// DropState/AssetPipelineStatus writes live elsewhere in the codebase.

export { canTransition, transition } from "./dropMachine";
export { canTransitionAsset, transitionAsset } from "./assetMachine";
export { derivedNeedsReview } from "./derived";
export { assertScopeMutationAllowed } from "./guards";
export { IllegalTransitionError, ScopeLockedError } from "./errors";
export type {
  AssetLike,
  AssetPipelineEvent,
  AssetPipelineEventKind,
  AssetPipelineStatus,
  BindingLike,
  BindingReviewState,
  DropEvent,
  DropEventKind,
  DropLike,
  DropState,
  DropTransitionContext,
} from "./types";
export {
  ASSET_PIPELINE_STATES,
  BINDING_REVIEW_STATES,
  DROP_STATES,
  TERMINAL_ASSET_STATES,
} from "./types";
