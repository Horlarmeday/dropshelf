// Drop State Machine — derived UI computations.
//
// "Review Needed" is intentionally NOT a Drop state. It is a derived flag
// from the binding aggregate, valid only while the Drop is in PROCESSING.
// Persisting it would create a 7th DropState value and let drift creep in
// between the binding rows and the Drop row.

import type { BindingLike, DropLike } from "./types";

export function derivedNeedsReview(
  drop: DropLike,
  bindings: readonly BindingLike[],
): boolean {
  if (drop.state !== "PROCESSING") {
    return false;
  }
  return bindings.some((b) => b.reviewState === "PENDING_REVIEW");
}
