# Issue #54 — Per-shop reject-rate limit for safety-rejected uploads

**Band:** `tdd:integration-first` (limiter core optionally `tdd:strict` with injectable clock).
**Branch:** `issue-54-per-shop-reject-rate-limit-...`

## Decisions (documented for the PR)

- **HTTP status on block:** `429 Too Many Requests` — the honest code for a per-shop rate limit.
- **Asset state on block:** leave `PENDING_UPLOAD`, do not transition, do not enqueue. A retry after the
  window rolls can complete it. `maybeCompleteDrop` is unaffected (it only completes when every asset is
  terminal; a `PENDING_UPLOAD` asset keeps the Drop open, which is correct — the merchant hasn't finished).
- **Presign pre-check:** NOT added. The load-bearing gate is on `complete`; a presign pre-check is optional
  polish the issue explicitly marks non-load-bearing. Keep the surface area minimal.
- **Daily-total mechanism:** second Redis key `reject:daily:<shopId>:<YYYY-MM-DD>` with ~26h TTL, INCR on
  each reject alongside the rolling key. Schema-free, consistent with the rolling counter. Read both via
  `getRejectSignal(shopId)`.
- **#16 merge state:** OPEN (not merged). AC #5 ships the minimum: reason persisted on `Asset.failureReason`
  (already by #15) + emitted on `asset.safety.rejected`. Surface it in the upload-error state we can reach
  today; flag the richer per-photo SSE display as coordinating with #16/#18 in the PR.
- **Redis client:** reuse `buildRedisConnection()` (NOT a BullMQ Worker/QueueEvents connection). Lazy
  singleton so integration tests that mutate `REDIS_URL` in `beforeEach` get the right Redis.
- **Block semantics:** block when `count > REJECT_RATE_LIMIT` (i.e. once the shop *exceeds* the limit). The
  Nth reject (== limit) is still allowed through; the (N+1)th attempt is blocked. AC wording: "exceeds".

## Tasks

- [x] 1. `app/lib/rate-limit/__tests__/rejectRateLimiter.integration.test.ts` (real Redis :6380) — 10 cases.
- [x] 2. `app/lib/rate-limit/rejectRateLimiter.ts` — recordReject / isBlocked / getRejectSignal, env constants,
      lazy Redis singleton, Lua incr-and-set-TTL-on-first, `__setRedisForTests`/`__resetForTests`.
- [x] 3. `worker/__tests__/safety-reject-rate-limit.integration.test.ts` — 3 cases.
- [x] 4. Wired `recordReject(shopId)` into bg-removal safety-reject branch (swallow+log on counter failure).
- [x] 5. `app/routes/__tests__/api.uploads.complete.reject-gate.integration.test.ts` — 4 cases.
- [x] 6. Added `isBlocked` gate to the complete route (429, no transition, no enqueue).
- [x] 7. `UploadController.ts` 429 → `blockedMessage` paused state (not per-file fail) + `drain()` pause;
      `app.drops.new.upload.tsx` renders the paused banner + per-reject reason banner; en.json keys added;
      `messages.ts` holds the microcopy; loader maps `failureReason` → human message.
- [x] 8. `.env.example` block added; `docs/microcopy.md` section added.
- [x] 9. Full suites + lint (new code clean) + typecheck (clean); demonstrated gate live with limit=2.

## Review section

### Summary
- **New `app/lib/rate-limit/`**: `rejectRateLimiter.ts` (Redis rolling-window counter + gate + #27 signal),
  `messages.ts` (microcopy constants, mirrored in docs/microcopy.md).
- **Worker** `worker/queues/bg-removal.ts`: `recordReject(shopId)` in the `if (!safetyResult.allowed)` branch
  only, after REJECTED is persisted; counter failure swallowed + logged (never strands the asset).
- **Gate** complete route: `isBlocked(shop.id)` after ownership/idempotency, before transition+enqueue →
  429 + friendly body; asset stays PENDING_UPLOAD.
- **Client** `UploadController.ts`: 429 → screen-level `blockedMessage`; file held queued; `drain()` pauses
  while blocked; explicit `retry()` clears it.
- **Upload screen**: warning banner (paused) + critical banner (per-reject reasons from loader-mapped
  `failureReason`). Docs/config: `.env.example`, `docs/microcopy.md`, `en.json`.

### #16 OPEN → AC #5 ships the reachable surface (loader reason on upload screen); richer live per-photo SSE
display deferred to #16/#18.

### Testing evidence
limiter 10/10 · worker reject 3/3 · gate 4/4 · existing complete 7/7 · loader 6/6 · unit 373/373.
Live demo limit=2: #1,#2 (==limit) not blocked, #3 (>limit) blocks; signal {rollingCount,dailyTotal};
window roll resets rolling, daily persists.

### Pre-existing, left out of scope (one-logical-change):
- `worker/__tests__/pipeline-tracer.integration.test.ts` — 5 happy-path/cap/retry tests time out on a CLEAN
  baseline (verified by stashing all #54 changes). The safety-reject test there PASSES. Environmental.
- `app/components/__tests__/UploadController.test.ts` — 4 pre-existing lint errors (dead vars) present before
  this branch; untouched.

### Verification gap (Always Works™): embedded Shopify app needs interactive OAuth I can't complete as an
agent, so I could not click the rendered banner in a live browser. The 429 path IS exercised end-to-end via
the integration test calling the real route action against real Postgres+Redis; gate semantics demonstrated
live against real Redis. A human should click-verify the banner renders on the upload screen.
