// Drop service typed errors. Callers (routes, the wizard) discriminate
// with `instanceof` and render specific UI messages.

import { IllegalTransitionError } from "../drop-state";

import type { DropStateLiteral } from "./types";

type DropState = DropStateLiteral;

export interface ProductLockConflict {
  readonly productGid: string;
  readonly dropId: string;
  readonly dropName: string | null;
  readonly dropState: DropState;
}

export class ProductLockConflictError extends Error {
  readonly name = "ProductLockConflictError";
  constructor(readonly conflicts: readonly ProductLockConflict[]) {
    super(
      `product lock conflict: ${conflicts.length} product(s) already in active drop(s)`,
    );
  }
}

export class DropNotFoundError extends Error {
  readonly name = "DropNotFoundError";
  constructor(readonly dropId: string) {
    super(`drop not found: ${dropId}`);
  }
}

// Wraps the State Machine's IllegalTransitionError for the route's purposes
// — the wizard cares about "this drop is no longer editable" rather than the
// machine's lower-level transition vocabulary.
export class DropNotEditableError extends Error {
  readonly name = "DropNotEditableError";
  readonly currentState: DropState;
  constructor(currentState: DropState, readonly cause: IllegalTransitionError) {
    super(`drop is not editable in state ${currentState}`);
    this.currentState = currentState;
  }
}
