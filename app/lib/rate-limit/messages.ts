// User-facing microcopy for the reject-rate guard (issue #54).
//
// Single source of truth in code; mirrored in docs/microcopy.md (the voice
// authority). Keep the two in sync. Strings follow the microcopy guide:
// blame-neutral, [what happened past tense] + [what to do imperative], no
// "Sorry"/"Oops"/"Please"/emojis.

// Shown when a shop has exceeded the per-shop reject-rate limit and the
// upload-complete entry point blocks further uploads (HTTP 429).
export const REJECT_RATE_LIMITED_MESSAGE =
  "Too many uploads couldn't be processed recently. Check your files are apparel photos and try again in a little while.";

// Machine-readable error code returned in the 429 body (mirrors the existing
// { code } error shape on this route).
export const REJECT_RATE_LIMITED_CODE = "reject_rate_limited";

// Per-reject reasons surfaced to the merchant in the upload-error state. Keyed
// by the enum #15 persists on Asset.failureReason and emits on
// asset.safety.rejected. A reason not in this map falls back to a generic
// blame-neutral line so a new enum never leaks a raw token to the merchant.
export const REJECT_REASON_MESSAGES: Record<string, string> = {
  not_apparel:
    "This doesn't look like an apparel photo. Upload a clear photo of the garment and retry.",
  unsafe_content:
    "This photo couldn't be processed. Upload a different apparel photo and retry.",
};

export const REJECT_REASON_FALLBACK_MESSAGE =
  "This photo couldn't be processed. Check it's a clear apparel photo and retry.";

export function rejectReasonMessage(reason: string | null | undefined): string {
  if (!reason) return REJECT_REASON_FALLBACK_MESSAGE;
  return REJECT_REASON_MESSAGES[reason] ?? REJECT_REASON_FALLBACK_MESSAGE;
}
