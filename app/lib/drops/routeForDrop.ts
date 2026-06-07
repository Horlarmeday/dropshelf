// routeForDrop — smart routing for "Open Drop" (issue #20, Q84).
//
// The single source of truth that maps a Drop's state (plus whether it has any
// PENDING_REVIEW binding) to the wizard URL the merchant belongs on. Consumed
// by:
//   - the home loader / in-progress cards ("Open Drop →")
//   - the summary route loader's state-routing (a still-processing Drop hitting
//     /summary bounces back here)
//
// It agrees with the existing per-route redirects in
// app.drops.$dropId.processing.tsx and app.drops.$dropId.review.tsx so a click
// never lands somewhere that immediately re-redirects.
//
// Reconciliation (issue body vs codebase): the issue writes the UPLOADING
// destination as /app/drops/:dropId/upload, but an existing Drop's upload step
// lives at /app/drops/new/upload?dropId=<id> (see DropWizardHeader.hrefFor and
// the app.drops.new.upload loader, which is keyed by the ?dropId query param).
// We route to the URL that actually exists.

import type { DropStateLiteral } from "./types";

export function routeForDrop(
  state: DropStateLiteral,
  dropId: string,
  hasPendingReview: boolean,
): string {
  switch (state) {
    case "DRAFT":
      return `/app/drops/new/scope?dropId=${dropId}`;
    case "SCOPED":
    case "UPLOADING":
      return `/app/drops/new/upload?dropId=${dropId}`;
    case "PROCESSING":
      return hasPendingReview
        ? `/app/drops/${dropId}/review`
        : `/app/drops/${dropId}/processing`;
    case "COMPLETED":
    case "ARCHIVED":
      return `/app/drops/${dropId}/summary`;
  }
}
