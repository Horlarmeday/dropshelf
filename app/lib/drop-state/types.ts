// Drop State Machine — shared types and value tables.
//
// All Prisma enums are imported as types only; this module ships zero
// runtime dependency on @prisma/client. The matching string-literal tuples
// (DROP_STATES, etc.) are exported so the noEnumDrift guard test can compare
// them against the Prisma-generated enums at runtime.

import type {
  AssetPipelineStatus as PrismaAssetPipelineStatus,
  BindingReviewState as PrismaBindingReviewState,
  DropState as PrismaDropState,
} from "@prisma/client";

export type DropState = PrismaDropState;
export type AssetPipelineStatus = PrismaAssetPipelineStatus;
export type BindingReviewState = PrismaBindingReviewState;

export const DROP_STATES = [
  "DRAFT",
  "SCOPED",
  "UPLOADING",
  "PROCESSING",
  "COMPLETED",
  "ARCHIVED",
] as const satisfies readonly DropState[];

export const ASSET_PIPELINE_STATES = [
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
] as const satisfies readonly AssetPipelineStatus[];

export const BINDING_REVIEW_STATES = [
  "AUTO_BOUND",
  "PENDING_REVIEW",
  "ACCEPTED",
  "CORRECTED",
  "REJECTED",
] as const satisfies readonly BindingReviewState[];

// Terminal asset states — no event resurrects an asset once it lands here.
export const TERMINAL_ASSET_STATES: ReadonlyArray<AssetPipelineStatus> = [
  "BOUND",
  "REJECTED",
  "FAILED",
];

// Structural views of the Prisma rows. The machine never reads fields beyond
// these, so callers can pass real Prisma rows or thin fixtures interchangeably.
export interface DropLike {
  readonly id: string;
  readonly state: DropState;
  readonly updatedAt: Date;
}

export interface AssetLike {
  readonly id: string;
  readonly pipelineStatus: AssetPipelineStatus;
}

export interface BindingLike {
  readonly id: string;
  readonly reviewState: BindingReviewState;
}

// Threaded by callers on every transition. The machine never constructs one
// itself — wall-clock time and the world state come in from the outside so
// the module stays pure.
//
// `drop` carries the row the caller is acting on. It is required by
// canTransition (for time-gated edges like COMPLETED → ARCHIVED) and is also
// the source for `transition`'s implicit identity — `transition`'s own
// `drop` argument and `ctx.drop` must reference the same row in production
// code, but the machine itself only reads `ctx.drop` from canTransition and
// `drop` from transition.
export interface DropTransitionContext {
  readonly now: Date;
  readonly drop: DropLike;
  readonly assets: readonly AssetLike[];
  readonly bindings: readonly BindingLike[];
}

export type DropEvent =
  | { kind: "LOCK_SCOPE" }
  | { kind: "MINT_FIRST_PRESIGN" }
  | { kind: "PROCESS_REQUESTED" }
  | { kind: "ALL_UPLOADS_DONE" }
  | { kind: "ADD_MORE_PHOTOS" }
  | { kind: "PIPELINE_DRAINED" }
  | { kind: "ARCHIVE"; merchantInitiated?: boolean };

export type DropEventKind = DropEvent["kind"];

export type AssetPipelineEvent =
  | { kind: "UPLOAD_COMPLETE" }
  | { kind: "BG_REMOVAL_STARTED" }
  | { kind: "BG_REMOVAL_DONE" }
  | { kind: "CLASSIFY_STARTED" }
  | { kind: "CLASSIFY_DONE" }
  | { kind: "BIND_STARTED" }
  | { kind: "BIND_DONE" }
  | { kind: "MERCHANT_REJECTED" }
  | { kind: "PERMANENT_FAILURE" }
  | { kind: "SAFETY_REJECTED" };

export type AssetPipelineEventKind = AssetPipelineEvent["kind"];
