// VLM confidence at/above which a classification auto-binds; below routes to
// PENDING_REVIEW (issue #13). #21 may later make this per-shop.
export const VLM_AUTO_BIND_CONFIDENCE = 0.8;

// Matting confidence (0..1) below which a BG-removal result — even after the
// Photoroom fallback — is too low-quality to auto-bind. The bg-removal worker
// still runs classify (the cutout is usable enough to attempt a match), but
// forces the resulting Binding to PENDING_REVIEW with reviewReason
// LOW_MATTING_CONFIDENCE regardless of VLM confidence (issue #15 policy
// comment). 0.60 is the launch default — generous enough that a slightly soft
// edge still auto-binds, strict enough that a genuinely poor cutout is caught.
// #21 may later make this per-shop alongside VLM_AUTO_BIND_CONFIDENCE.
export const MATTING_REVIEW_THRESHOLD = 0.6;
