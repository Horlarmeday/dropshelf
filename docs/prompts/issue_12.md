You are implementing GitHub issue #12 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This issue ships the **single-photo tracer end of the upload step** — the seam where browser bytes become R2 objects and then BG-removal jobs. The two API endpoints (`/api/uploads/presign`, `/api/uploads/:assetId/complete`) become the contract every later upload-related slice depends on: multi-photo concurrency hardening (#17), add-more-photos (#17), the full pipeline tracer (#13), and the SSE channel (#16). Get the contract right; the UI polish is layered on top.

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. **Re-read both the `tdd:test-after` workflow (for the UI) AND the `tdd:integration-first` workflow (for the API endpoints).** This issue is split-band: the issue label is `tdd:test-after`, but the two endpoints inside it follow `tdd:integration-first` — write the API tests first, then build the UI on top and verify it manually.
2. The issue: run `gh issue view 12 -R Horlarmeday/dropshelf`. Read the full body — the `## TDD plan` section explicitly carves the split and lists the key cases for the endpoints.
3. `docs/prd-mvp.md` — §"Photo Upload" (user stories 15–21), §"Modules to build → Upload Surface", §"Modules to build → R2 Storage module", §"API contracts" (the exact shapes of `/api/uploads/presign` and `/api/uploads/:assetId/complete`), §"Pipeline byte handoff" (the "Fly never sees the upload bytes" rule).
4. `CONTEXT.md` — §"Byte handoff" (already encoded above), §"Job Queue Topology" (the `bg-removal` queue this issue enqueues to).
5. `docs/wireframes.md` — §2 "Upload Step" (the empty-state and populated-state ASCII, and the component tree with `<s-file-picker>`, `<s-thumbnail-grid>`, the "Process N photos" button). This is your visual spec.
6. `docs/microcopy.md` — the upload-step copy: drop-zone text, per-photo state badges, the credit-estimate sentence, the failure-retry button. Use the voice/style guide for every user-facing string.
7. `docs/data-model.md` — the `Asset` model:
   - `pipelineStatus: AssetPipelineStatus` (transitions `PENDING_UPLOAD → UPLOADED` on completion; the state machine's `transitionAsset` from #9 governs this).
   - `r2KeyRaw: String` (the R2 object key set when presign mints the URL).
   - `dropId`, `shopId`, `mimeType`, `bytes` (size).
   - `id` — CUID; reused as the asset's identity in the presign response.
8. `app/lib/drop-state/` — the asset state machine from #9. Public surface to consume: `transitionAsset`, `canTransitionAsset`. The completion endpoint calls `transitionAsset(asset, { kind: 'UPLOAD_COMPLETE' }, ctx)` and persists the new state. Drop-level transition (`SCOPED → UPLOADING` on first presign) goes through the Drop machine's `transition` with `{ kind: 'MINT_FIRST_PRESIGN' }`.
9. `app/lib/r2/storage.ts` — the R2 module from #5. Public surface to consume: `mintUploadUrl`, `rawKey`, `MAX_OBJECT_SIZE_BYTES`, `SUPPORTED_MIME_TYPES`. **These constants are authoritative; the route validates against them, do not duplicate.** Confirm 50 MB and JPG/PNG match the wireframe.
10. `app/lib/queues.ts` — the queue helpers from #7. Public surface to consume: `enqueueBgRemoval`. The completion endpoint enqueues a job per asset.
11. `app/lib/credit-ledger/` — the credit-estimate computation. The "Estimated cost: N credits (you have M)" sentence is purely client-side at this slice (no debit happens until the worker runs); the loader returns the current balance and the client computes `N = ready_to_process_count`.
12. `app/lib/drops/` — #11's surface. The loader fetches the drop and confirms it's in `SCOPED` or `UPLOADING`. The completion endpoint must NOT advance the drop state — drop-level state on this slice goes `SCOPED → UPLOADING` on the first *presign* (per the wireframe and CONTEXT), not on the first completion.
13. Confirm issues #5 (R2 module), #6 (Prisma), #7 (BullMQ + Redis), #9 (state machines), #11 (drop scaffolding) are merged. This issue stands on all of them.

## Band

Issue #12 is labeled `tdd:test-after` overall (the UI is the dominant scope), but the two API endpoints follow `tdd:integration-first`. Concretely:

- **API endpoints (`tdd:integration-first`):** write the integration tests first; they fail; implement until green. Real Postgres + real Redis (BullMQ queue) + a fake R2 client (the R2 module already abstracts the S3 client; fake the inner S3 client, not the module — this preserves the real signing logic). Real Drop State Machine.
- **Upload UI (`tdd:test-after`):** build the drop-zone, thumbnail grid, per-photo progress, 6-way concurrency, "Process N photos" button first. Then lock visual behavior with tests **only where automated coverage is cheap and meaningful** — e.g., the loader returns the right initial state; the "Process N photos" button is disabled vs enabled based on the asset list. Drag-and-drop, real PUTs to R2, browser progress events are **manual verification only** — surface a checklist in the PR.

Do NOT attempt browser e2e tests for the upload UI. The PRD's testing section explicitly rules out Playwright for this app at MVP (Shopify embedded apps are too flaky in iframes).

## Scope of this issue (don't exceed it)

What's in scope:

**API endpoint — `POST /api/uploads/presign`** at `app/routes/api.uploads.presign.tsx`:

- Accepts `{ dropId: string, files: Array<{ name: string, size: number, mime: string }> }`.
- Returns `Array<{ assetId: string, presignedPutUrl: string, r2Key: string, expiresAt: string }>` — one entry per requested file, in input order.
- Per file:
  - Validates `mime ∈ SUPPORTED_MIME_TYPES` (`image/jpeg`, `image/png`). 400 with `{ code: 'unsupported_mime', file: <name> }` if not.
  - Validates `size <= MAX_OBJECT_SIZE_BYTES` (50 MB). 400 with `{ code: 'file_too_large', file: <name> }` if not.
  - Generates the `Asset` row inside a Prisma transaction: `id = cuid()`, `pipelineStatus = PENDING_UPLOAD`, `r2KeyRaw = rawKey({ shopId, dropId, assetId })`, `mimeType = mime`, `bytes = size`.
  - Calls `mintUploadUrl({ key: r2KeyRaw, contentType: mime, contentLength: size })` → returns presigned PUT URL with 5-minute TTL.
  - Adds the result to the response array.
- Drop guards:
  - Loads the drop; 404 if not found or belongs to another shop.
  - Drop must be in `SCOPED` or `UPLOADING`. If in `DRAFT`, return 409 with `{ code: 'scope_not_locked' }`. If in `PROCESSING`/`COMPLETED`/`ARCHIVED`, return 409 with `{ code: 'drop_not_accepting_uploads' }`.
  - If drop is in `SCOPED`, transition it to `UPLOADING` via the State Machine (`transition(drop, { kind: 'MINT_FIRST_PRESIGN' }, ctx)`) inside the same Prisma transaction as the Asset insert. This is the first-presign-flips-state behavior.
- Atomicity: if any one file fails validation, **no Asset rows are written and no presign URLs are minted** — the request is rejected wholesale. Document this choice; the alternative (per-file success/failure) is messier client-side and the wireframe doesn't show a "partial failure" affordance.
- Auth: wrapped by `requireActiveSubscription` from #10. Also requires session staff identity for the eventual `lastEditedByStaffId` audit (don't backfill it on every presign — let `lockScope` + `completion` do their thing).
- Idempotency: not strictly required at presign (the browser only calls once per file). Document that the API does not deduplicate; if the same `{file.name, file.size, file.mime}` is sent twice, two Asset rows are written. This is consistent with how 6-way concurrent uploads work — the browser is the source of truth for file identity.

**API endpoint — `POST /api/uploads/:assetId/complete`** at `app/routes/api.uploads.$assetId.complete.tsx`:

- Accepts no body (or an empty `{}`). Path param: `assetId`.
- Looks up the Asset. 404 if not found or its Drop belongs to another shop.
- Transitions the Asset via `transitionAsset(asset, { kind: 'UPLOAD_COMPLETE' }, ctx)`:
  - If currently `PENDING_UPLOAD` → flips to `UPLOADED`, persists, enqueues `bg-removal` job for `{ assetId, shopId, dropId }`. Returns 200 with `{ assetId, pipelineStatus: 'UPLOADED' }`.
  - If already `UPLOADED` (browser-side retry of the completion ping) → no-op. Returns 200 with the same body. Idempotent.
  - If at any other state → 409 with the current state in the body. The client should not be calling complete on a `BG_REMOVING`/`BG_REMOVED`/etc. asset.
- The BG-removal job enqueue is idempotent on its own (BullMQ deduplication via `jobId: assetId` is recommended — confirm with #7's queue helper signature; if `enqueueBgRemoval` accepts a `jobId`, pass `assetId`). Multiple completion pings for the same asset must produce at most one job in the queue. Test this.
- Auth: same `requireActiveSubscription` wrap.
- **Does NOT advance the Drop state.** The Drop is already in `UPLOADING` (from the first presign). It moves to `PROCESSING` only when the merchant clicks the "Process N photos" button (a separate action in this issue, OR deferred to #13 — see below).

**The "Process N photos" action** at `app/routes/api.drops.$dropId.process.tsx` (or the upload route's action):

- Transitions the Drop `UPLOADING → PROCESSING` via the State Machine (`transition(drop, { kind: 'PROCESS_REQUESTED' }, ctx)`).
- Guards: all assets in the drop must be `UPLOADED` (or beyond — defensively). If any asset is still `PENDING_UPLOAD`, the State Machine's `UPLOADING → PROCESSING` rule's "at least one asset" guard passes, but you want the stronger "no PENDING_UPLOAD assets" guard. Implement that as a route-level pre-check: if any asset is `PENDING_UPLOAD`, return 409.
- Returns 200 with `{ dropId, state: 'PROCESSING' }` and a redirect hint to `/app/drops/:dropId/processing` (the route lives in #16; for this issue it can be a placeholder like the one #11 left for `/app/drops/new/upload`).
- **Optional alternative:** if it's cleaner, this action lives in #13's keystone tracer issue instead. The wireframe shows the button on the upload page, but the action handler can live wherever — confirm with the implementation plan and document. **Recommendation: implement here.** It's the natural pair to the completion endpoint, and #13 wants to *call* this, not own it.

**Upload UI route** at `app/routes/app.drops.new.upload.tsx` (replacing the #11 placeholder):

- Loader:
  - Reads `dropId` from query string or session.
  - Verifies the drop is in `SCOPED` or `UPLOADING`. If `DRAFT`, redirect to `/app/drops/new/scope?dropId=<id>`. If beyond `UPLOADING`, redirect to `/app/drops/:dropId/processing` (placeholder OK).
  - Returns `{ drop, assets, currentBalance }`. `assets` is whatever uploaded-so-far for this drop (empty on first visit; populated if the merchant returns to the upload step).
  - `currentBalance` from the Credit Ledger (`computeBalance` or the cached `Shop.creditBalanceCache` — either is fine for display).
- Page renders the wireframe from `docs/wireframes.md` §2:
  - `DropWizardHeader` at "Upload" (from #11).
  - `<s-file-picker accept="image/jpeg,image/png" multiple>` as the drop-zone. Empty state shows full-size; populated state shows compact ("Drop more photos here, or click to add").
  - Scope summary banner: "Drop scope: N Products · M variants".
  - When assets exist: stats row (`N photos uploaded · M uploading · K failed`), credit estimate line, the thumbnail grid, the "Process N photos" primary button.
  - `<s-thumbnail-grid columns={10}>` with one `UploadThumb` per asset. Per-thumb state: `↑NN%` while uploading, `✓` done, `⚠ Retry` failed.
- Client-side upload orchestrator (`app/components/UploadController.ts` — plain TS, no React state thrashing inside React):
  - Maintains a local queue of files. Polls a max-concurrency of 6 (configurable constant `UPLOAD_CONCURRENCY = 6`).
  - For each file picked up from the queue:
    1. POSTs to `/api/uploads/presign` with `{ dropId, files: [{ name, size, mime }] }`. (Single-file per presign call is fine here; the endpoint accepts an array for batching, but the client can batch in groups of 6 or do one-at-a-time — pick one and document. Recommendation: one-at-a-time keeps the client logic dead simple at the cost of slight latency; batch in groups of 6 if perf is provably bad.)
    2. PUTs the file bytes to the returned `presignedPutUrl` with `Content-Type: mime`. Uses `fetch` with `signal: AbortController` for save-and-exit cancellation (deferred to #17, but the controller exposes the API now).
    3. Listens to upload progress via `XMLHttpRequest`'s `upload.onprogress` (fetch doesn't support upload progress; you need `XMLHttpRequest` here OR a streaming Request body with progress — `XMLHttpRequest` is the boring-correct choice). Updates the per-asset state.
    4. On PUT success: POSTs to `/api/uploads/:assetId/complete`. Marks asset as ✓.
    5. On PUT failure (network, 4xx, 5xx): marks asset as ⚠ with a retry button. Retry restarts from step 1 (a fresh presign — the 5-min TTL may have expired, so a fresh URL is safer than retrying the same PUT).
  - Concurrency: the controller never has more than 6 in-flight PUTs. As one finishes, the next file in the queue starts.
- Local thumbnails: each asset row holds a `URL.createObjectURL(file)` blob for instant rendering. Revoke the URL when the component unmounts or when the asset is removed (memory hygiene).
- The "Process N photos" button:
  - Disabled while any asset is `uploading` or `failed`.
  - Enabled when every asset is `done` (i.e., the server says `UPLOADED`).
  - Click POSTs to the process action route. On 200 with redirect hint, navigate.

**Test files** (write the integration tests for the endpoints first; UI tests after the visual is stable):

- `app/routes/__tests__/api.uploads.presign.test.ts` — integration tests against real Postgres + fake S3. Cover all the cases below.
- `app/routes/__tests__/api.uploads.complete.test.ts` — integration tests against real Postgres + real BullMQ (Redis). Cover all the cases below.
- `app/routes/__tests__/api.drops.process.test.ts` — integration test for the `UPLOADING → PROCESSING` action.
- `app/routes/__tests__/app.drops.new.upload.loader.test.ts` — loader-level tests (state-based redirects, balance returned).
- `app/components/__tests__/UploadController.test.ts` — unit tests for the concurrency-capped queue and the retry flow. Mock `fetch` and the `XMLHttpRequest` progress events. **This is the only piece of the UI worth testing in isolation; the rest is verified manually.**

Manual verification checklist (for the PR description; you cannot drive a browser):

- Drag-drop a single JPG → see thumbnail appear, progress bar fill, ✓ badge, "Process 1 photo" button enable.
- Drag-drop 20 photos at once → see 6 in `↑NN%` state, others queued, count progress as PUTs complete.
- Drag a PDF → see client-side rejection before presign call (the file picker's `accept` filters most; add a JS guard for the drag-drop path).
- Drag a 60 MB JPG → see client-side rejection.
- Unplug network mid-upload → see ⚠ badge appear, retry button restores the file to the queue.
- Refresh the page mid-upload → in-flight uploads abort, page reloads showing the assets that completed (this is OK; the save-and-exit modal that prevents accidental refresh is #17).
- On mobile (< 768px), the upload step shows a "Desktop only for bulk upload" banner. **The mobile-blocking message is required even at this slice** — the issue's "out of scope" note in the PRD calls out that mobile bulk upload is desktop-only.

What's NOT in scope:

- The Save-and-exit confirmation modal (in-flight vs pending) — that's #17.
- The full processing screen — that's #16. The redirect target after "Process N photos" can be a placeholder route.
- The actual BG-removal worker logic — that's #15. This issue only *enqueues* the `bg-removal` job; the worker that drains it is later.
- Multi-photo concurrency hardening / add-more-photos (`PROCESSING → UPLOADING` backward edge) — that's #17.
- The SSE channel and real-time thumbnail updates — that's #16. The thumbnail-grid in this issue updates from the client-side state, not from server pushes.
- Real-time cost-tracker accuracy beyond the simple "ready_count credits" estimate — that's #22 (Plan & Billing settings).
- The mobile responsive polish across the rest of the app — that's #34. This issue ships the mobile-blocking banner on the upload step only.

If you find yourself implementing the processing screen, the SSE channel, the BG-removal worker, or the save-and-exit modal, stop. **This issue is "drop files in, R2 objects out, bg-removal jobs queued, drop in `UPLOADING` state" — and the bare minimum UI to do it manually — nothing else.**

## Test cases — explicit, PRD/CONTEXT-derived

### `POST /api/uploads/presign`

- Valid request with 1 file → 200 with one entry; one Asset row written with `pipelineStatus = PENDING_UPLOAD`; `r2KeyRaw` matches `rawKey({...})`'s output; presign URL is non-empty.
- Valid request with 6 files → 200 with six entries, in input order; six Asset rows written; six distinct `assetId`s.
- Drop in `DRAFT` → 409 with `code: 'scope_not_locked'`; zero Asset rows written.
- Drop in `PROCESSING` → 409 with `code: 'drop_not_accepting_uploads'`; zero rows written.
- Drop in `SCOPED`, first presign call → Drop transitions to `UPLOADING` in the same transaction; loader on the next request returns the new state.
- Drop in `UPLOADING`, subsequent presign → Drop state stays `UPLOADING`; no extra state transition fires.
- File with `mime: 'image/gif'` → 400 with `code: 'unsupported_mime'`; zero rows written; **state stays in `SCOPED` if it was `SCOPED`** (no partial transition).
- File with `size: 60 * 1024 * 1024` (60 MB) → 400 with `code: 'file_too_large'`; zero rows written.
- Request for a drop belonging to another shop → 404 (do not leak existence by returning 403).
- Authentication: request without a session → 401 (covered by `requireActiveSubscription`, but assert it).
- Request with shop in `subscriptionStatus = NONE` → redirects to onboarding (also via the guard).
- Concurrency: two parallel presign requests for the same drop in `SCOPED` → only one wins the state transition; the second observes `UPLOADING` and proceeds without error. (Test by spawning two `presign` calls in `Promise.all`; assert exactly one row had the transition's audit signal and both succeed.)
- Atomicity: a request with 5 valid files + 1 invalid → 400; **zero Asset rows written**, no presigns minted. (Plant a spy on `mintUploadUrl` to confirm it was not called.)

### `POST /api/uploads/:assetId/complete`

- Asset in `PENDING_UPLOAD` → 200 with `pipelineStatus: 'UPLOADED'`; one new BullMQ job on the `bg-removal` queue with `data: { assetId, shopId, dropId }`.
- Asset in `UPLOADED` already (browser-side retry) → 200 with `pipelineStatus: 'UPLOADED'`; **no new BullMQ job** is enqueued (use `jobId = assetId` for BullMQ-level dedup OR check the queue with `getJob(assetId)` before enqueuing).
- Asset in `BG_REMOVING` / `BG_REMOVED` / etc. → 409 with `{ pipelineStatus: <current> }`.
- Asset not found → 404.
- Asset's Drop belongs to another shop → 404.
- Three completion pings for the same asset in rapid succession → exactly one BG-removal job exists; assert by querying the queue.
- Drop state during completion: regardless of Asset transition, the Drop state does NOT change. (Test by creating a Drop in `UPLOADING` with one Asset, completing it, and asserting `Drop.state === 'UPLOADING'`.)

### `POST /api/drops/:dropId/process` (the "Process N photos" action)

- Drop in `UPLOADING` with all assets at `UPLOADED` → 200 with `state: 'PROCESSING'`; Drop row updated.
- Drop in `UPLOADING` with at least one asset at `PENDING_UPLOAD` → 409 with `{ code: 'uploads_in_flight' }`; Drop stays in `UPLOADING`.
- Drop in `SCOPED` → 409 (state machine rejects `SCOPED → PROCESSING` directly).
- Drop in `PROCESSING` already → 409 (idempotent-ish: don't transition again).
- Drop belongs to another shop → 404.
- Empty drop (zero assets) → 409 with `{ code: 'no_assets' }` (the state machine's "at least one asset" guard).

### Upload UI loader (`app/routes/app.drops.new.upload.tsx`)

- Drop in `SCOPED`, no assets → returns `{ drop, assets: [], currentBalance }`; renders empty drop-zone.
- Drop in `UPLOADING` with 3 assets → returns the 3 assets.
- Drop in `DRAFT` → redirects to `/app/drops/new/scope?dropId=<id>`.
- Drop in `PROCESSING` → redirects to `/app/drops/:dropId/processing`.
- Drop belongs to another shop → 404.

### `UploadController` (component unit tests)

- Add 10 files. Assert no more than 6 are `uploading` at any tick. (Use a fake `fetch` that delays its resolution; tick through promises.)
- File presign returns 400 (unsupported MIME) → controller marks the file `failed` and moves on; the next file in the queue starts.
- File PUT returns 500 → controller marks `failed`. Retry button calls back into the controller with the same file → controller re-presigns and re-PUTs; on success, marks `done`.
- Completion ping returns 409 (asset already in `BG_REMOVING`) → controller treats it as `done`. (The asset is already past the upload state; the controller's job is finished.)
- "Process N photos" enable rule: 5 files all `done` → enabled. 5 files, 1 `uploading` → disabled. 5 files, 1 `failed` → disabled.

### Cross-cutting

- All endpoints are wrapped by `requireActiveSubscription`. One redirect test on each endpoint for a shop in `subscriptionStatus = NONE`.
- All endpoints return JSON content-type. The route renderer (RR7) is JSON-only for `/api/*` routes.
- All endpoints return 500 only when the underlying infrastructure is down (DB, Redis). Every business-logic error returns a 4xx with a typed `code`.

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout. **Strict mode on.** No `any`. No `as unknown as X`.
- Polaris Web Components everywhere (`<s-page>`, `<s-file-picker>`, `<s-banner>`, `<s-button>`, `<s-thumbnail-grid>`). No Polaris React (ADR 0005). For the per-photo thumbnail, use a thin custom React component that renders a host element (e.g., `<div class="upload-thumb">`) styled to match Polaris tokens. If you need a Polaris WC that doesn't exist yet, build a tiny custom Web Component — do not reach for React-Polaris.
- The R2 module is the only place that touches `@aws-sdk/client-s3`. The presign route imports from `app/lib/r2/storage.ts` only.
- The BullMQ enqueue is the only place that touches `bullmq` directly from the web layer (via the helpers in `app/lib/queues.ts`).
- The State Machine is imported, not re-implemented. (`grep -r "case 'PENDING_UPLOAD'" app/routes/api.uploads.*.tsx` should return nothing.)
- No `console.log` in routes or components. Structured logger if needed.
- i18n: every user-facing string is keyed (per the project's `react-i18next` choice). No hand-rolled `t()`.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-12-upload-step-drop-zone-direct-to-r2-thumbnail-grid-single-photo-tracer`
- Commit only on this branch. Never commit to `main`.
- When done, push and open the PR with `gh pr create --base main --title "Upload step: drop-zone + direct-to-R2 + thumbnail grid (single-photo tracer) (#12)" --body-file <path-to-pr-body>`. The PR body must include `Closes #12`.
- Do not merge the PR yourself — the human reviews and merges.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:integration app/routes/__tests__/api.uploads.*` — every presign and complete test passes.
2. `pnpm test:integration app/routes/__tests__/api.drops.process.test.ts` — passes.
3. `pnpm test:unit app/components/__tests__/UploadController.test.ts` — passes.
4. `pnpm test:integration app/routes/__tests__/app.drops.new.upload.loader.test.ts` — passes.
5. Run the full `pnpm test:unit` and `pnpm test:integration` suites — nothing else broke.
6. Manual smoke (document in PR; the reviewer must close the loop):
   - With a dev store and a drop in `SCOPED` (use #11 to create it), visit `/app/drops/new/upload?dropId=<id>`.
   - Drag a single JPG. Observe progress, then ✓. Inspect Postgres: `Asset` row at `UPLOADED`, `Drop` at `UPLOADING`.
   - Inspect BullMQ (`docker exec ... redis-cli LRANGE bull:bg-removal:waiting 0 10` or equivalent): one job for that asset.
   - Drag 20 photos. Observe 6 concurrent uploads, the rest queue. Total time roughly matches single-photo latency × ceil(20/6) plus per-presign roundtrips.
   - Drag a PDF. Observe client-side rejection (no presign call fired — check Network tab).
   - Drag a 60 MB JPG. Observe server-side rejection (presign returns 400; thumbnail shows ⚠ with the error message).
   - Click "Process N photos". Observe redirect to `/app/drops/:dropId/processing` (placeholder banner saying #16 lands the real screen). Inspect Postgres: `Drop.state === 'PROCESSING'`.
   - Resize to 375px. Observe the mobile-blocking banner.
7. Open the test files and verify by hand:
   - Every test case enumerated above is present.
   - The atomicity test on `presign` (mixed valid/invalid files → zero rows) is present.
   - The dedup test on `complete` (three pings → one BullMQ job) is present.
   - The State Machine is imported, not re-implemented (grep above).
8. TypeScript: `pnpm typecheck` is clean.
9. `grep -r "@aws-sdk/client-s3" app/routes/ app/components/` returns nothing.
10. `grep -r "from 'bullmq'" app/routes/ app/components/ | grep -v "from '~/lib/queues'"` returns nothing.
11. Lint passes. No `console.log` survives.
12. **TDD discipline check (API endpoints):** the git history shows `api.uploads.presign.test.ts`, `api.uploads.complete.test.ts`, and `api.drops.process.test.ts` committed *before* the route implementations. The UI commits can be order-flexible (band is `tdd:test-after`), but tests for the API contract come first.

Document every check in the PR description with output. Numbers, not adjectives.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:

- Did you run every integration test and observe it pass against real Postgres + real Redis + fake S3?
- Did you manually drag-drop a JPG end-to-end and observe (1) Postgres row at `UPLOADED`, (2) BullMQ job enqueued, (3) Drop in `UPLOADING`?
- Did you observe the 6-way concurrency cap in a 20-file drag-drop test? (Network tab shows no more than 6 PUTs in-flight at any moment.)
- Did you confirm the completion endpoint is idempotent — three pings produce one BullMQ job?
- Did you confirm the presign endpoint's atomicity — a mixed valid/invalid request writes zero rows?
- Did you confirm the mobile-blocking banner appears at 375px and the drop-zone is hidden?
- Did you confirm the "Process N photos" button transitions the Drop to `PROCESSING` only when every asset is `UPLOADED`?
- Would you bet $100 that #13 (pipeline tracer with mocked AI) can pick up a `bg-removal` job enqueued by this issue and run it end-to-end without modification to anything here?

**This issue is the byte-handoff contract.** If presign is wrong, no photos move. If completion doesn't enqueue, no photos process. If the Drop state doesn't flip, the wizard hangs. No "should work" claims.

## Deliverables

- A PR titled `Upload step: drop-zone + direct-to-R2 + thumbnail grid (single-photo tracer) (#12)` targeting `main` from the `issue-12-upload-step-drop-zone-direct-to-r2-thumbnail-grid-single-photo-tracer` branch.
- Files added/changed:
  - `app/routes/api.uploads.presign.tsx`, `api.uploads.$assetId.complete.tsx`, `api.drops.$dropId.process.tsx`.
  - `app/routes/app.drops.new.upload.tsx` (replaces #11's placeholder).
  - `app/components/UploadController.ts` — the client-side orchestrator.
  - `app/components/UploadThumb.tsx` — the per-photo thumbnail component.
  - `app/components/MobileBlocker.tsx` — the < 768px banner (or inlined; one file is fine).
  - All test files listed above.
- PR body that includes:
  - Verification command output (items 1–12).
  - The atomicity decision on presign (all-or-nothing; document the reasoning).
  - The dedup mechanism on completion (BullMQ `jobId = assetId` OR `getJob` precheck; cite the chosen approach).
  - The presign batching decision (one-at-a-time from the client vs batches of 6) and the reasoning.
  - The decision on whether the "Process N photos" action lives in this issue or defers to #13 (recommendation: here).
  - Manual smoke steps (item 6) for the reviewer to run on a dev store.
  - The XMLHttpRequest-vs-fetch note for upload progress, with the chosen approach.
- Issue #12's acceptance criteria checkboxes ticked.

## When you're stuck

- The Polaris `<s-file-picker>` component doesn't expose a JS API for drag-drop interception → confirm by reading Polaris WC docs (the shopify-dev-mcp tools if available, otherwise public docs). If the component doesn't bubble a `drop` event you can hook, add a transparent `<div>` overlay with `ondragover/ondrop` handlers. Cite in the PR.
- The `<s-thumbnail-grid>` component doesn't exist in Polaris WC → check before assuming the wireframe is gospel. If absent, build a custom WC `<upload-thumbnail-grid>` or render a `<s-stack direction="horizontal" wrap>` with each `UploadThumb` as a child. Cite the choice.
- `XMLHttpRequest` is "old-school" — should you use the fetch API with `ReadableStream` for upload progress? → No. Browser support for upload-progress on fetch is patchy (Chrome only as of 2026 last-checked; verify). `XMLHttpRequest`'s `upload.onprogress` is the boring-correct choice. Document.
- The presign returns a URL the browser can't reach due to CORS → R2 needs CORS configured on the bucket. Check the R2 module's setup (or coordinate with #5). If the module's `mintUploadUrl` already sets the right CORS allowlist, you're fine; if not, surface it as a follow-up issue and confirm manually that the CORS preflight passes in dev.
- The BullMQ enqueue helper from #7 doesn't accept a `jobId` parameter → either add it to the helper (small follow-up; flag in PR) or precheck with `bgRemovalQueue.getJob(assetId)` before enqueuing. Either works; document the choice.
- The Drop State Machine's `MINT_FIRST_PRESIGN` event isn't in #9's event vocabulary → check `app/lib/drop-state/types.ts`. If absent, this is a #9 PRD gap; comment on issue #9 and propose adding it. Use `MINT_FIRST_PRESIGN` as the event name; the legal edge `SCOPED → UPLOADING` is already in the table.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 10–15 bullets:
   - The presign endpoint's contract (request shape, response shape, every 4xx code).
   - The completion endpoint's contract (idempotency mechanism).
   - The "Process N photos" action's home (this issue's recommendation: here).
   - The 6-way client-side concurrency strategy.
   - The XMLHttpRequest-for-progress decision and why.
   - The mobile-blocking banner at < 768px.
   - The State Machine events you'll dispatch (`MINT_FIRST_PRESIGN`, `UPLOAD_COMPLETE`, `PROCESS_REQUESTED`).
   - The full test file list with the case count per file.
   - Any PRD/CONTEXT/data-model ambiguity you spotted and how you plan to resolve it.
3. Wait for confirmation.
4. **Write every API endpoint integration test first.** Run the suite. Confirm each test fails for the right reason ("route does not exist" / "404" / "not implemented"). Commit the tests.
5. Implement the endpoints until green. Commit per route. Refactor with tests as safety net.
6. Build the UI (drop-zone, thumbnail grid, controller, mobile blocker). Manually verify against the checklist above.
7. Add the `UploadController.test.ts` unit test for the concurrency cap and retry flow. Commit.
8. Manual smoke on a dev store. Document the steps in the PR.
9. Verify, open the PR.
