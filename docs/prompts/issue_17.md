You are implementing GitHub issue #17 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This issue is **the pipeline-hardening slice** that sits between "the wizard works for ten photos" (#12 + #16) and "the wizard works for the 200-photo Drop a real merchant brings". After this slice: the browser can stream 200 simultaneous uploads through a 6-way concurrency manager without janking, the merchant can leave mid-upload with their consent (no surprise data loss, no partial R2 objects), they can come back to a `PROCESSING` Drop and tack more photos on, and the worker retries transient failures three times before parking a permanent failure for human review. The pieces are mostly already drafted — `UploadController` already enforces 6-way concurrency (`app/components/UploadController.ts:12`), `app/lib/queues.ts:117-142` already declares the per-queue retry policy, and the state machine already exposes a `PROCESSING → UPLOADING` transition via the `ADD_MORE_PHOTOS` event. **Your job is to wire those existing pieces to the merchant's actual flow, prove they hold up at 200 photos, and close the failure-routing gap so persistent worker failures land in the Review Queue instead of stranding the Asset as FAILED.**

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. **Re-read the `tdd:test-after` and `tdd:integration-first` workflow sections.** This issue is `tdd:test-after` for the UI (Save-and-exit modal, Add-more-photos link) with `tdd:integration-first` *underneath* for retry-policy verification and the `PROCESSING → UPLOADING` re-entry. Write the integration tests first; the UI follows and surfaces its verification gaps.
2. The issue: run `gh issue view 17 -R Horlarmeday/dropshelf`. Read the full body — the `## TDD plan` names the test files (`app/lib/drops/__tests__/addMorePhotos.test.ts`, `worker/__tests__/retry-policy.test.ts`), the four acceptance buckets (concurrency smoke, save-and-exit modal, add-more-photos, retry policy + Review-Queue routing), and the explicit verification gap (Save-and-exit modal copy, resume UX, 200-photo smoke).
3. The blockers — both **must be merged** (they are): `gh issue view 12 -R Horlarmeday/dropshelf` (Upload step + UploadController) and `gh issue view 16 -R Horlarmeday/dropshelf` (SSE channel + processing screen). #12 establishes the upload flow this issue hardens; #16 establishes the processing screen this issue extends with "Add more photos".
4. `app/components/UploadController.ts` — **read in full.** Today's controller already does 6-way concurrency (`UPLOAD_CONCURRENCY = 6`), per-file `XMLHttpRequest` for progress, retry by restarting from presign, and clean teardown via `destroy()`. The Save-and-exit modal interacts with this controller — read the surfaces it exposes (`onStateChange`, the `UploadState` shape with `uploadingCount` / queued files / `blockedMessage`, `destroy()`, the React Strict Mode re-arm comment on `onStateChange`). **Do not change the concurrency number;** prove it at 200 photos, document the trade-offs (HTTP/1.1 6-per-origin browser limit), and surface the smoke evidence in the PR.
5. `app/routes/app.drops.new.upload.tsx` — **read the loader's state-routing block (lines ~37-78) and the page's render.** The loader currently redirects `PROCESSING → /app/drops/:dropId/processing` (`app.drops.new.upload.tsx:69-78`). For "Add more photos", the merchant must be able to re-enter this route while the Drop is in `PROCESSING`, the loader must transition `PROCESSING → UPLOADING` via the State Machine, and the upload page must render unchanged. **Decide the URL contract:** either (a) accept an explicit query flag (`?addMore=1`) that the loader interprets as "transition then render", or (b) wire a dedicated action endpoint that performs the transition and redirects back to `/app/drops/new/upload?dropId=...`. Option (b) is preferred — it keeps the loader idempotent and the transition explicit. Document the choice.
6. `app/components/DropWizardHeader.tsx` — the shared stepper. **The Save-and-exit button lives here** (per `docs/wireframes.md` §"DropWizardHeader (shared component)", lines ~626-630). Today it's a plain `<Form method="post" action="/app/drops">`. For mid-upload, that form must surface a confirmation modal instead of posting directly. Read the header's props; you'll widen it to accept an optional `onSaveAndExit` interceptor (or wire the modal at the upload-page level and skip the form entirely when uploads are in flight).
7. `app/routes/app.drops.$dropId.processing.tsx` — the processing screen from #16. Read it in full. The "Add more photos" link belongs in this screen (per the issue: "while Drop is in `PROCESSING`, an 'Add more photos' link on the processing screen routes back to `/app/drops/:dropId/upload`"). Decide where it sits in the layout (the wireframe at `docs/wireframes.md` §4 puts it as a secondary action; mirror that placement). The link must be visible only when `dropState === "PROCESSING"` (hide once the Drop reaches `COMPLETED`).
8. `app/lib/drop-state/index.ts` and `app/lib/drop-state/__tests__/transition.test.ts:92-96` — confirm the `ADD_MORE_PHOTOS` event already exists in the machine (it does: `PROCESSING → UPLOADING`). Reuse the machine's `transition(...)` — do NOT branch around it. The persistence side (writing the new `state` to `Drop` and recording the audit event, if any) must follow whatever pattern the existing transitions use (`gh grep "transition(.*ADD_MORE_PHOTOS\|kind:.*UPLOAD_COMPLETE" app/` shows the call sites if you need a model).
9. `app/lib/queues.ts:113-142` — the retry policy is already declared per queue:
   - `bg-removal`: `attempts: 3`, exponential backoff, 1s delay.
   - `classify`: `attempts: 3`, exponential backoff, 1s delay.
   - `bind-shopify`: `attempts: 1`, exponential backoff (irrelevant at 1 attempt).
   - `ops`: `attempts: 3`, exponential backoff.
   Confirm against the issue's spec — they match. **The retry-policy work is not "wire the policy" (it's wired). The work is (a) integration-test it with real BullMQ + real Postgres; (b) prove the "persistent 4xx → PENDING_REVIEW + failureReason" routing actually fires on `bind-shopify`.**
10. `worker/queues/bind-shopify.ts` — **read in full.** Today, when the Shopify bind throws, the worker marks the **Asset** as FAILED and emits `asset.failed` (`worker/queues/bind-shopify.ts:72-110`). This **does not match issue #17 AC #5**: "Persistent failures (4xx or after retry exhaustion) result in `Binding.reviewState = PENDING_REVIEW` with a populated `failureReason` field". The current behavior strands the asset out of the Review Queue (which only surfaces `PENDING_REVIEW` bindings — see `prisma/schema.prisma:248` `@@index([dropId, reviewState])`). **You change this:** on a persistent bind failure, set the Binding (which already exists by the time bind-shopify runs — created in `classify.ts`) to `reviewState: PENDING_REVIEW` and populate a new `Binding.failureReason String?` field. The Asset can stay at a sensible terminal status, but the Binding is the queue-routing seam. Discuss the Asset's pipelineStatus choice in the PR (FAILED leaks it out of the Review-Queue loader filter; consider leaving it at `BINDING_TO_SHOPIFY` with `Drop` completion deferred, OR introducing a derived "needs review" path — see the `maybeCompleteDrop` interaction below).
11. `worker/queues/bg-removal.ts` and `worker/queues/classify.ts` — **read enough to confirm what "persistent 4xx" means per queue.** Today:
    - `bg-removal.ts:166-204` distinguishes `statusCode >= 500` (retryable, re-throw to let BullMQ retry per the policy) from "everything else" (`UnrecoverableError`, no retry). 4xx is treated as permanent. Confirm.
    - `classify.ts` — read for the same pattern. Document the per-queue 4xx-vs-5xx rule in the PR.
    - **Decision:** "persistent 4xx" → no retry, immediate permanent failure. "Transient (5xx/network)" → retry × attempts with exponential backoff. The integration test must cover both.
12. `prisma/schema.prisma:215-249` — the `Binding` model. Today it has `reviewState`, `reviewReason BindingReviewReason?`, and a comment that #18 may add further enum values. **You add `failureReason String?` to `Binding`** (mirroring `Asset.failureReason String?` on line 188). Free text, captures the bind error message. Migration per `docs/migration-discipline.md` (additive, nullable, no destructive ops).
13. `worker/lib/maybeCompleteDrop.ts` — read it. The Drop's `PROCESSING → COMPLETED` transition guards on all assets reaching a terminal state AND all bindings being non-PENDING. **Verify:** moving a Binding to `PENDING_REVIEW` from a persistent bind failure must NOT prematurely flip the Drop to COMPLETED. Today, a PENDING_REVIEW binding holds the Drop in PROCESSING (the Review Queue resolves it). Walk through the guards in `app/lib/drop-state/guards.ts` (or wherever) to confirm.
14. `docs/wireframes.md` §"DropWizardHeader (shared component)" (lines ~600-644) — the Save-and-exit affordance. The wireframe's comment on line 644 reads: *"The mid-upload confirmation modal lives in #17 and replaces this form's action when an asset has begun uploading."* **This is your spec.** Note: there is NO ASCII drawing of the modal in `wireframes.md` — only the prose. The issue body gives the copy:
    - Headline: "You have N photos uploading and M photos not yet uploaded."
    - Body: "If you exit now, the M unuploaded photos will be lost. (Their File handles only live in the current browser tab.)"
    - Buttons: "Wait for uploads to finish" / "Exit and discard pending"
    - Use **exactly** this copy. Add string keys to the existing i18n bundle (`app/i18n/locales/en.json` — confirm path via `find app -name "en.json"`); do not hardcode (project memory: react-i18next, never hand-rolled t()).
15. `docs/microcopy.md` §"Voice/style" — the project's tone for merchant-facing strings. Calibrate the modal copy and the "Add more photos" link label to match.
16. `docs/prd-mvp.md` — search for "200-photo" and "add more photos". The PRD states the 200-photo target as the upper bound for a single Drop. **The acceptance criterion is "completes without browser crash, hangs, or UI stutter; total upload < 2 minutes on a typical broadband connection."** Capture exact numbers in the smoke evidence (start time, end time, peak browser memory, console errors).
17. `docs/adr/0008-per-stage-bullmq-queues.md` — the retry policy's source of truth. Confirms `bg-removal x3`, `classify x3`, `bind-shopify x1`. Cite in PR.
18. `docs/adr/0005-polaris-web-components-only.md` — **Polaris Web Components (`<s-*>`) only. Polaris React forbidden.** The modal is `<s-modal>` (or the WC equivalent — confirm the element exists in the Polaris WC catalog by checking other modals in the codebase: `grep -rn "<s-modal" app/`). If `<s-modal>` is not available, build a custom WC; do not reach for React Polaris.
19. `docs/migration-discipline.md` — the migration rules for adding `Binding.failureReason`. Additive, nullable, reversible.
20. `worker/__tests__/pipeline-tracer.integration.test.ts` — the keystone integration test. It runs the full pipeline with mocked AI. **Confirm it still passes** after your changes — especially the change to bind-shopify's failure path (the tracer's happy path should be unaffected; if the tracer covers a failure path, it must adapt).
21. `vitest.integration.config.ts` and `docker-compose.test.yml` — the integration substrate (real Postgres + real Redis). The retry-policy and add-more-photos tests run under `pnpm test:integration`. Confirm the substrate is up before writing tests.
22. Project memory you must respect:
    - **i18n:** react-i18next via `useTranslation()`; new strings go in `app/i18n/locales/en.json` and are translated through `t(...)`. No hand-rolled `t()` shim.
    - **Diagnose before fixing:** reproduce a problem before patching. For the 200-photo target, run it and capture the actual numbers BEFORE claiming the concurrency holds; if a stutter appears, name the root cause (DOM-node count? presign-endpoint serialization? React re-render?) in the PR before "fixing" anything.
    - **`AI_PROVIDER_SHOPIFY_BIND=mock` for integration tests** — the bind failures you simulate use the mock adapter, configured to throw 4xx (per-test fixture).

## Band

Issue #17 is labeled `tdd:test-after` (UI: Save-and-exit modal + Add-more-photos link) with `tdd:integration-first` underneath for the retry policy + Review-Queue routing + `PROCESSING → UPLOADING` re-entry. Follow both workflows in `AGENTS.md`:

- **`tdd:integration-first` — retry policy** (`worker/__tests__/retry-policy.test.ts`, write first). Real Postgres + real Redis + real BullMQ. Cover: `bg-removal` fails twice with a 5xx-shaped error then succeeds → Asset reaches `BG_REMOVED` and the pipeline continues; `bg-removal` throws an `UnrecoverableError` (4xx-shaped) → Asset goes FAILED on attempt 1, no retry; `bind-shopify` throws a 4xx → Binding ends `PENDING_REVIEW` with `failureReason` populated, Asset's pipelineStatus chosen per your decision in step 10, Drop stays in PROCESSING (does NOT complete) because of the PENDING_REVIEW guard. **The mock adapters are the fault injectors** — configure them per-test to throw the right shape. Document the exact fixture-driven fault injection in the PR.
- **`tdd:integration-first` — add-more-photos re-entry** (`app/lib/drops/__tests__/addMorePhotos.test.ts`, write first). Real Postgres. Cover: a Drop in `PROCESSING` with N bound assets → the add-more-photos action transitions the Drop to `UPLOADING`, leaves the existing bound assets alone, and allows new presigns; once the merchant clicks "Process N more", the new assets enter the pipeline and the Drop returns to `PROCESSING`; the existing bound assets are NOT re-processed (idempotency).
- **`tdd:test-after` — Save-and-exit modal + Add-more-photos link UI.** Build to spec; verify manually. The verification gap is: modal copy, both button paths' UX, the modal's behavior when uploads complete while the modal is open ("Wait for uploads to finish" → modal auto-closes and navigates away), and the "Add more photos" round trip. List these in the PR with screenshots/recording.
- The **200-photo concurrency smoke** is human-verified (HITL). Seed 200 dummy images, drop them on the upload zone, watch the browser, confirm < 2 minutes wall-clock and no stutter. Capture a screen recording. Document.
- The **keystone tracer** (`worker/__tests__/pipeline-tracer.integration.test.ts`) must stay green.

## Scope of this issue (don't exceed it)

What's in scope:

**Save-and-exit confirmation modal** in the upload flow:

- A `<s-modal>` (or equivalent WC; confirm catalog) wired into `app/routes/app.drops.new.upload.tsx` (or extracted to `app/components/SaveAndExitModal.tsx` and rendered from the upload route).
- Intercepts the DropWizardHeader's Save-and-exit form submit **only when** `UploadController.uploadingCount > 0` **or** there are `queued` files with state `queued`. When neither is true, fall through to the existing direct post — no modal interruption.
- Headline copy: `"You have {{uploading}} photos uploading and {{pending}} photos not yet uploaded."` Body: `"If you exit now, the {{pending}} unuploaded photos will be lost. (Their File handles only live in the current browser tab.)"` Buttons: `"Wait for uploads to finish"` (primary), `"Exit and discard pending"` (critical/destructive).
- "Wait for uploads to finish":
    - Modal stays open with a live count ("Waiting for N uploads to finish…").
    - When `UploadController` reports `uploadingCount === 0` and no `queued` files remain, **delete the `Asset` rows** for the M files that never started (`status === "queued"` at the moment the modal opened — capture the set when the modal opens, not at click time; otherwise a file that transitions queued→uploading mid-wait could be mistakenly deleted). Then perform the Save-and-exit nav (`POST /app/drops` or whatever the existing flow does).
    - Use a small server action (new route `app/routes/app.api.drops.$dropId.discard-pending.tsx`) that accepts an array of `assetId`s and deletes the matching `Asset` rows (auth-gated; shop must own the Drop). Only deletes assets at status `PENDING_UPLOAD` (don't delete uploaded ones; defensive guard).
- "Exit and discard pending":
    - Immediately call the same `discard-pending` action with the M `queued` asset IDs.
    - Do NOT abort in-flight uploads (`UploadController.destroy()` is NOT called here). The in-flight uploads continue in the background; the merchant's `/app/drops` list page will reflect them when they complete. (Aborting wastes bandwidth and risks partial R2 objects — issue spec.)
    - Navigate to `/app/drops`.
- All copy lives in `en.json` and is rendered via `useTranslation()`.

**"Add more photos" round trip:**

- An "Add more photos" link or button on `app/routes/app.drops.$dropId.processing.tsx`, visible only when `dropState === "PROCESSING"` (NOT when COMPLETED/ARCHIVED). Wire it through `useEventSource`'s live `dropState`.
- The link target is a server action (new route `app/routes/app.api.drops.$dropId.add-more-photos.tsx`) that:
    - Authenticates the admin session; confirms `Drop.shopId === session shop's id`.
    - Loads the Drop, calls `transition(drop, {kind: "ADD_MORE_PHOTOS"}, ctx)` from `app/lib/drop-state/index.ts`. If the transition is invalid (e.g. Drop is COMPLETED), 409 with a clear message.
    - Persists the new state (`UPLOADING`).
    - Redirects to `/app/drops/new/upload?dropId=<id>`.
- The upload route loader **already** handles `state === "UPLOADING"` — it renders the upload UI. Existing `Asset` rows on the Drop (those that were processing) remain in their pipelineStatus; the worker's idempotent no-op guards (e.g. `bg-removal.ts:53`'s PAST_BG_REMOVAL check) handle them. New photos go through the pipeline fresh.
- When the merchant clicks "Process N more" on the upload screen, the existing `app.api.drops.$dropId.process.tsx` action transitions back to `PROCESSING` and enqueues `bg-removal` for the new assets only (it already filters on `pipelineStatus === "UPLOADED"`; confirm).
- **Test:** the integration test in `app/lib/drops/__tests__/addMorePhotos.test.ts` walks this full loop on a real Postgres.

**`Binding.failureReason` field + bind-shopify failure routing:**

- Migration: add `failureReason String?` to `Binding` (mirrors `Asset.failureReason`).
- Change `worker/queues/bind-shopify.ts`'s catch block:
    - On any error (4xx or after retry exhaustion — at `attempts: 1`, any throw is exhaustion), in the existing `prisma.$transaction`:
        - `binding.update({ where: { id: binding.id }, data: { reviewState: "PENDING_REVIEW", failureReason: <error.message or stable code> } })`
        - The Asset's `pipelineStatus`: **leave at `BINDING_TO_SHOPIFY`** (a binding-failed Asset isn't terminally Failed — it's awaiting human review of the binding). Document this choice; alternatives are FAILED (excludes from Review Queue) or a new status (out of scope). Confirm `maybeCompleteDrop` doesn't treat `BINDING_TO_SHOPIFY` as terminal — it shouldn't, by the state machine.
    - Continue to emit `asset.failed` for the SSE so the processing screen reflects something; OR (cleaner) emit a new event variant — out of scope. Stick with `asset.failed` for this slice and document.
    - The `MissingShopAuthError` ("needs_reauth") branch keeps its current behavior (Asset FAILED with `failureReason = "needs_reauth"`) — auth errors aren't bind-quality issues and don't belong in the Review Queue (the merchant must re-OAuth, not pick a different variant). Document this distinction.
- The Review Queue loader filter (`reviewState: PENDING_REVIEW`) — confirm it surfaces the new bindings; out-of-scope to verify the UI here (#18 owns the UI).

**Retry-policy integration tests:**

- `worker/__tests__/retry-policy.test.ts` — three real-BullMQ tests:
    1. `bg-removal` transient fail × 2 then success → Asset BG_REMOVED.
    2. `bg-removal` 4xx-shaped throw → Asset FAILED on attempt 1, no retry.
    3. `bind-shopify` 4xx-shaped throw → Binding `PENDING_REVIEW` + `failureReason` set; Drop stays in PROCESSING.
- Fault injection via the mock adapters (`getBgRemovalAdapter()` and `getShopifyBindAdapter()` — see `app/lib/ai/index.ts` for the mock wiring). Add a per-test fixture that lets the test arm a counter ("fail the first 2 calls then succeed") and a per-test fixture that throws with a specific shape (e.g. `Object.assign(new Error("400 bad variant"), { statusCode: 400 })`).
- Time control: with exponential backoff at 1s starting delay, three attempts is ~3-7s — acceptable for an integration test, or use `jest.useFakeTimers()`-equivalent + `await queue.drain()` patterns established elsewhere in the repo (confirm via `grep -rn "fakeTimers\|drain()" worker/__tests__/`).

**`PROCESSING → UPLOADING` re-entry tests:**

- `app/lib/drops/__tests__/addMorePhotos.test.ts` — real Postgres:
    1. Drop in PROCESSING with mixed-state assets (some BOUND, some still BG_REMOVING). Call the add-more-photos action. Drop transitions to UPLOADING; existing assets' pipelineStatus untouched. Loader for `/app/drops/new/upload?dropId=...` succeeds.
    2. Drop in COMPLETED → action returns 409 (no state mutation).
    3. Cross-shop access → 404 (no existence leak).

**Test files:**

- `app/lib/drops/__tests__/addMorePhotos.test.ts` (integration, write first).
- `worker/__tests__/retry-policy.test.ts` (integration, write first).
- Save-and-exit modal: covered by component-level logic where automatable (e.g. the `discard-pending` action's behavior — auth, only-deletes-PENDING_UPLOAD, idempotency); the modal's UX (which button is highlighted, the "waiting…" copy update) is human-verified.
- Add-more-photos link: visibility logic (only when `dropState === "PROCESSING"`) is unit-testable on the processing-screen render; the click round trip is human-verified.

What's NOT in scope:

- The Review Queue UI — #18.
- Changing `UPLOAD_CONCURRENCY` from 6 — the issue explicitly anchors on 6.
- A new SSE event variant for `binding.review-needed` — out of scope; the existing `asset.failed` + the Review Queue's eventual visibility on completion is enough for MVP.
- Per-asset progress in the Save-and-exit modal beyond the headline count — keep it simple.
- An auto-retry button on the Review Queue for failed bindings — #18 (or later).
- Aborting in-flight uploads on "Exit and discard pending" — the issue explicitly forbids this.
- A 200-photo automated test — verified manually.

If you find yourself rewriting the upload concurrency, building Review Queue cards, or changing the SSE wire shape, stop. **This issue is "Save-and-exit modal + Add-more-photos round trip + Binding.failureReason field + bind-shopify routing + retry-policy integration tests + 200-photo smoke" — nothing else.**

## Test cases — explicit, PRD/issue-derived

### Retry policy (`worker/__tests__/retry-policy.test.ts`) — integration, real BullMQ, write first

- **`bg-removal` transient retry:** mock adapter armed to throw a `statusCode: 503` error twice, then succeed. Enqueue the job. After backoff, the Asset reaches `BG_REMOVED`, `classify` is enqueued (assert via `queue.getJobs(['waiting','active','completed'])` on the classify queue), `job.attemptsMade === 3` on completion.
- **`bg-removal` permanent fail:** mock adapter throws a non-statusCode-500 error (e.g. plain `new Error("bad input")`). Asset goes FAILED on attempt 1; `job.attemptsMade === 1`; no classify enqueued.
- **`classify` transient retry:** mirror of bg-removal #1 on the classify queue.
- **`bind-shopify` 4xx → PENDING_REVIEW:** mock adapter throws `Object.assign(new Error("variant not found"), { statusCode: 404 })`. Assert: `Binding.reviewState === "PENDING_REVIEW"`, `Binding.failureReason === "variant not found"` (or whatever stable string you choose), Asset's pipelineStatus is the one you decided (document), Drop's state is still `PROCESSING` (does not auto-complete past a PENDING binding). `job.attemptsMade === 1` (bind-shopify has attempts: 1).
- **`bind-shopify` MissingShopAuthError still goes FAILED:** mock throws `new MissingShopAuthError("...")`. Asset FAILED with `failureReason = "needs_reauth"`; Binding is NOT moved to PENDING_REVIEW. (Re-OAuth is not a Review-Queue concern.)
- The keystone tracer (`worker/__tests__/pipeline-tracer.integration.test.ts`) still green.

### Add-more-photos (`app/lib/drops/__tests__/addMorePhotos.test.ts`) — integration, real Postgres

- **Happy path:** Drop in PROCESSING with mixed assets (some BOUND, some BG_REMOVING). Action handler runs; Drop is `UPLOADING`; existing assets unchanged. The integration test asserts only the persistence layer + state machine; the redirect target is asserted in a separate route-level test (`app/routes/__tests__/api.drops.add-more-photos.test.ts` if you choose to add it).
- **Invalid transition:** Drop COMPLETED → 409, Drop state unchanged.
- **Cross-shop:** session for shop B → 404 on shop A's Drop; no state mutation.
- **Re-process is additive:** after add-more-photos + new upload + Process N more, the Drop is PROCESSING again; existing BOUND assets remain BOUND (no re-enqueue) — assert via `tx.asset.findMany({ where: { dropId, pipelineStatus: "BOUND" }})` count is unchanged across the transition.

### Save-and-exit modal — partial automation + human verification

- Automated: `app/routes/__tests__/api.drops.discard-pending.test.ts` (or similar) — the `discard-pending` action only deletes `Asset` rows where `pipelineStatus === "PENDING_UPLOAD"`; never an UPLOADED one. Auth-gated. Returns 200 with the deleted count.
- Human-verified: modal appears when uploads are in flight; both buttons behave correctly; "Wait" updates the live count; "Exit and discard" navigates to `/app/drops` and the in-flight uploads continue (verify in DB after they settle).

### 200-photo concurrency smoke (HITL — issue acceptance criterion)

- Seed 200 valid image files locally (a `bin/seed-200-photos.sh` helper or a docs note — confirm by running it).
- Open the upload screen on a fresh Drop. Drop all 200 files at once.
- Watch the browser tab: no crashes, no UI freeze (>500ms unresponsive), no console errors.
- Total wall-clock time < 2 minutes on a typical broadband connection. **Capture the start/end timestamps; paste in PR.**
- DevTools Performance tab: confirm no long task >100ms during the upload (or document any and explain).
- Memory: heap snapshot at start and end; document peak.

### Cross-cutting

- No `console.log` in any added file.
- TypeScript strict: zero `any`, zero `as unknown as X`.
- Polaris Web Components only — `grep -rn "@shopify/polaris" app/` returns nothing.
- All new strings in `en.json`; rendered via `useTranslation()`. No hand-rolled `t()`.
- Migration is additive + reversible; `pnpm prisma migrate status` clean.

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout. Strict mode on. No `any`. No `as unknown as X`.
- Polaris Web Components (`<s-*>`) only; Polaris React forbidden (ADR 0005).
- All routes are React Router 7 loaders/actions; no Express, no custom server.
- BullMQ retry policy from `app/lib/queues.ts:RETRY_POLICIES` is the source of truth — don't shadow it per-job.
- Migrations follow `docs/migration-discipline.md`.
- `pnpm` is the package manager.
- i18n via react-i18next; no hand-rolled `t()`.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-17-multi-photo-concurrency-save-exit-add-more-retry`
- Commit only on this branch. Never commit to `main`.
- PR title: `Multi-photo concurrency + Save-and-exit modal + add-more-photos + retry policy (#17)`. Body includes `Closes #17`, the verification command output, and the HITL items (modal click-through, 200-photo smoke evidence).
- Open the PR via `gh pr create --base main --title "..." --body-file <path>`. Do not merge — the human reviews and merges.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:integration worker/__tests__/retry-policy.test.ts` — every retry case passes.
2. `pnpm test:integration app/lib/drops/__tests__/addMorePhotos.test.ts` — every case passes.
3. `pnpm test:integration worker/__tests__/pipeline-tracer.integration.test.ts` — keystone tracer still green.
4. `pnpm test:integration` — full integration suite green; nothing else broke.
5. `pnpm test:unit` — full unit suite green.
6. `pnpm typecheck` — clean (note: `react-router typegen` runs first).
7. `pnpm lint` — passes; no `console.log`.
8. **Migration applies cleanly:** `pnpm prisma migrate deploy` (or dev equivalent) adds `Binding.failureReason` without data loss; `pnpm prisma migrate status` clean.
9. **Save-and-exit modal smoke (HITL):**
    - Boot web + worker with `AI_PROVIDER=mock`.
    - Create a Drop, scope it, drop ~10 photos. While they're uploading, click Save and exit.
    - Modal appears with the exact copy. "Wait for uploads to finish": modal stays open, live count ticks down, on completion the M unstarted (none in this case, since 10 < 6 concurrency batch) Asset rows are deleted (or none exist), navigation fires to `/app/drops`. Re-test with > 6 photos so M > 0.
    - Repeat with "Exit and discard pending": navigation is immediate, the M `PENDING_UPLOAD` Asset rows are deleted in Postgres, the in-flight uploads complete in the background (verify via Postgres polling).
10. **Add-more-photos smoke (HITL):**
    - Process a 10-photo Drop. Land on the processing screen mid-pipeline.
    - Click "Add more photos". Lands on the upload screen with the same Drop ID. Drop state in Postgres: UPLOADING.
    - Add 5 more photos, click "Process N more". Drop returns to PROCESSING. Existing assets unchanged; new assets go through the pipeline. Final Drop state on completion: COMPLETED.
11. **200-photo smoke (HITL — issue acceptance criterion):**
    - Seed 200 valid images (a `bin/seed-200-photos.sh` or doc note).
    - Drop them all at once on the upload screen.
    - Observe with your own eyes: no browser freeze; total time < 2 min on broadband; zero console errors; the screen remains responsive (you can scroll the thumbnail list).
    - Capture a screen recording or before/after screenshots + the wall-clock numbers. Paste in PR.
12. **Retry behavior smoke (HITL or scripted):**
    - With the mock bind adapter configured to throw 4xx for a specific Drop, run a small Drop through the pipeline.
    - Observe in Postgres: `Binding.reviewState = 'PENDING_REVIEW'`, `Binding.failureReason` populated, Drop state = `PROCESSING` (not COMPLETED).
13. Greps (must all return nothing):
    - `grep -rn "@shopify/polaris" app/`
    - `grep -rn "console.log" app/components/SaveAndExitModal.* app/routes/app.api.drops.\$dropId.discard-pending.* app/routes/app.api.drops.\$dropId.add-more-photos.* worker/queues/bind-shopify.ts`
14. **TDD discipline check:** git history shows `retry-policy.test.ts` and `addMorePhotos.test.ts` committed *before* their implementations, failing for the right reason first.

Document every check in the PR description with output. Numbers, not adjectives. For the UI items you can't automate, **state plainly that they were human-verified** (per `tdd:test-after` discipline) and paste the evidence.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:

- Did you run a real 200-photo upload on the upload screen and watch it complete in < 2 minutes with no console errors and no UI freeze?
- Did you trigger the Save-and-exit modal mid-upload and click both buttons, confirming the in-flight uploads continue ("Exit and discard pending") OR drain to completion ("Wait for uploads to finish") with the M `PENDING_UPLOAD` rows gone from Postgres?
- Did you click "Add more photos" on a real `PROCESSING` Drop and watch it round-trip through upload → process → COMPLETED with both batches of assets bound?
- Did you force a `bind-shopify` 4xx (via the mock adapter) and observe the Binding land at `PENDING_REVIEW` with `failureReason` populated in Postgres, AND the Drop staying in PROCESSING?
- Did you force a transient `bg-removal` 5xx-shaped error twice and watch BullMQ retry the job and the Asset reach BG_REMOVED on the third attempt?
- Did you confirm the keystone tracer test still passes — proving the bind-shopify routing change didn't break the happy path?
- Did you confirm the migration applies cleanly and is reversible?
- Would you bet $100 that a merchant who drops 200 photos and walks away (with the modal asking to wait) returns to a fully-processed Drop and never a half-uploaded one?

**This issue is the pipeline's first real load test.** If concurrency stutters at 200, a real merchant's Drop hangs. If the modal aborts in-flight uploads, R2 ends up with partial objects. If a 4xx bind-failure strands the Asset out of the Review Queue, the merchant never sees it and never fixes it. No "should work" claims — watch it run.

## Deliverables

- A PR titled `Multi-photo concurrency + Save-and-exit modal + add-more-photos + retry policy (#17)` targeting `main` from the `issue-17-multi-photo-concurrency-save-exit-add-more-retry` branch.
- Files added/changed:
    - `app/components/SaveAndExitModal.tsx` (new) — the modal.
    - `app/routes/app.drops.new.upload.tsx` — wires the modal in.
    - `app/components/DropWizardHeader.tsx` — accept an optional `onSaveAndExit` interceptor OR document why the integration lives only in the upload route.
    - `app/routes/app.api.drops.$dropId.discard-pending.tsx` (new) — discard-pending action.
    - `app/routes/app.api.drops.$dropId.add-more-photos.tsx` (new) — add-more action; transitions PROCESSING → UPLOADING, redirects to upload route.
    - `app/routes/app.drops.$dropId.processing.tsx` — adds the "Add more photos" link (visible only when `dropState === "PROCESSING"`).
    - `worker/queues/bind-shopify.ts` — failure routing change (Binding → PENDING_REVIEW + failureReason).
    - `prisma/schema.prisma` + a migration — adds `Binding.failureReason String?`.
    - `app/lib/drops/__tests__/addMorePhotos.test.ts` — integration.
    - `worker/__tests__/retry-policy.test.ts` — integration.
    - `app/routes/__tests__/api.drops.discard-pending.test.ts` (optional but recommended) — auth + only-PENDING_UPLOAD guard.
    - `app/i18n/locales/en.json` — new strings for the modal copy + "Add more photos" label.
- PR body that includes:
    - Verification command output (items 1–14).
    - The 200-photo smoke evidence (timestamps, screen recording or screenshots, browser memory note).
    - The Save-and-exit modal copy (rendered) + click-through evidence for both buttons.
    - The add-more-photos round-trip evidence (Postgres state snapshots before/during/after).
    - The bind-shopify failure routing change — explicit before/after of Binding + Asset state on a 4xx; rationale for leaving Asset at `BINDING_TO_SHOPIFY`.
    - The `Binding.failureReason` migration (per migration-discipline) and reversibility note.
    - The choice on add-more URL contract (dedicated action vs query flag) and why.
    - The exact concurrency number anchor (6) and the HTTP/1.1-origin-limit rationale.
    - The retry-policy fixtures (how the mock adapters were armed for the four fault-injection scenarios).
- Issue #17's acceptance criteria checkboxes ticked.

## When you're stuck

- **The Save-and-exit modal's "Wait" path needs the queued-set snapshot at modal-open, not at click-time** — capture `files.filter(f => f.status === 'queued').map(f => f.id)` when the modal mounts; if you re-derive at click time, a file that transitions queued→uploading during the wait is mis-categorized.
- **`<s-modal>` availability** — `grep -rn "<s-modal" app/` to see if Polaris WC has one in this stack; if not, build a small wrapper using `<s-banner tone="warning">` + an absolutely-positioned `<s-box>`, or pull in the Polaris WC catalog version (confirm via `node_modules/@shopify/...`). Document the choice.
- **Bind-failure routing — what `pipelineStatus` for the Asset?** Three options: (a) leave at `BINDING_TO_SHOPIFY`, (b) move to FAILED, (c) introduce a new status. (a) is simplest and keeps the asset within the active pipeline view (the Review Queue will pick up the Binding). (b) leaks the asset out of the Review Queue filter. (c) is out of scope. Pick (a); document in the PR.
- **`maybeCompleteDrop` guards** — re-read the file and the state-machine guards. A Drop with one `PENDING_REVIEW` binding and N BOUND assets must stay in PROCESSING. Confirm via integration test (#9 should already cover this; if not, add a small assertion in the retry-policy test).
- **Retry-policy integration test timing** — exponential backoff at 1s base means 1s + 2s = 3s between retries. Three attempts is ~3-4s; acceptable. If the test substrate uses fake timers elsewhere (`grep -rn "useFakeTimers" worker/`), follow that pattern; otherwise, accept the few-second integration cost.
- **The mock adapter fault injection** — confirm `app/lib/ai/index.ts` exposes a way to swap the bind-shopify adapter per-test. If not, you'll add a small `__test__/setMockBindBehavior(fixture)` seam. Keep it test-only.
- **The Drop-state machine's `ADD_MORE_PHOTOS` event already exists** (confirmed via `app/lib/drop-state/__tests__/transition.test.ts:92-96`). Use it directly — do not branch around the machine.
- **i18n key naming** — follow the existing convention in `en.json` (likely nested keys like `drops.upload.saveAndExit.modalHeadline`). Mirror neighbors; don't invent a new pattern.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 12–18 bullets:
    - The Save-and-exit modal copy + the "snapshot queued IDs at open" gotcha.
    - The add-more URL contract (action vs query flag) and why.
    - The `Binding.failureReason` migration and the bind-shopify routing change.
    - The Asset-pipelineStatus choice on bind failure and why.
    - The retry-policy table (3/3/1/3) and the per-queue 4xx-vs-5xx rule.
    - The four fault-injection test cases and the mock-adapter seam you'll use.
    - The Drop-state guard that keeps a PENDING-binding Drop in PROCESSING.
    - The 200-photo smoke plan (seed script, what to capture, expected numbers).
    - The processing-screen "Add more photos" link placement + visibility rule.
    - The keystone tracer's status (must still pass).
    - Any PRD/wireframe ambiguity (especially around the modal's exact layout — there's no ASCII drawing, only prose).
3. Wait for confirmation.
4. **Write `worker/__tests__/retry-policy.test.ts` first.** Run it (failing). Implement the `Binding.failureReason` migration + bind-shopify routing change. Confirm the keystone tracer still passes. Commit per case.
5. **Write `app/lib/drops/__tests__/addMorePhotos.test.ts`.** Run it (failing). Implement the add-more-photos action. Commit per case.
6. Build the Save-and-exit modal + the `discard-pending` action. Add the action's auth + only-PENDING_UPLOAD test. Commit.
7. Add the "Add more photos" link to the processing screen. Commit.
8. Add i18n strings. Commit.
9. Live HITL smokes: Save-and-exit (both buttons), Add-more-photos round trip, 200-photo concurrency, bind-failure routing. Capture evidence.
10. Verify (items 1-14), open the PR with the evidence.
