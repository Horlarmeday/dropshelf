# Issue #17 — Multi-photo concurrency + Save-and-exit + add-more + retry policy

Branch: `issue-17-multi-photo-concurrency-save-exit-add-more-retry` (from `main` @ 42ef1d0).
Reference: `docs/prompts/issue_17.md`.

## Plan (TDD order)

### A. bind-shopify failure routing + retry policy (`tdd:integration-first`)

- [ ] **A.1** Write failing integration test `worker/__tests__/retry-policy.test.ts`
  - [ ] Case 1: bind-shopify 4xx → `Binding.reviewState = PENDING_REVIEW`, `Binding.failureReason` populated, Asset stays at `BINDING_TO_SHOPIFY`, Drop stays `PROCESSING`.
  - [ ] Case 2: bind-shopify `MissingShopAuthError` → Asset `FAILED` + `failureReason = "needs_reauth"`; Binding stays `AUTO_BOUND` (not PENDING_REVIEW).
  - [ ] Case 3: bind-shopify generic Error → Binding `PENDING_REVIEW` + `failureReason = error.message` (treat any non-auth error as a review-needed bind failure since `attempts: 1`).
  - [ ] (bg-removal transient/permanent retry already covered by tracer — skip duplication; cite tracer in PR.)
- [ ] **A.2** Run test — confirm it fails for the right reason (Asset goes FAILED, Binding NOT moved to PENDING_REVIEW).
- [ ] **A.3** Add `Binding.failureReason String?` migration (additive, nullable, reversible per `docs/migration-discipline.md`).
- [ ] **A.4** Change `worker/queues/bind-shopify.ts` catch block:
  - non-auth error → in `prisma.$transaction`: `binding.update({ reviewState: PENDING_REVIEW, failureReason })`; do NOT transition Asset; call `maybeCompleteDrop`.
  - `MissingShopAuthError` → keep current behavior (Asset FAILED, `failureReason = "needs_reauth"`).
  - Still emit `asset.failed` SSE for both branches.
  - Still throw `UnrecoverableError` to mark the BullMQ job failed.
- [ ] **A.5** Run retry-policy test green. Run keystone tracer green.
- [ ] **A.6** Commit per case.

### B. Add-more-photos (`tdd:integration-first`)

- [ ] **B.1** Write failing integration test `app/lib/drops/__tests__/addMorePhotos.test.ts`
  - [ ] Happy path: Drop PROCESSING with mixed-state assets → action transitions to UPLOADING; assets untouched.
  - [ ] Invalid transition: Drop COMPLETED → 409, state unchanged.
  - [ ] Cross-shop: session for shop B → 404 on shop A's Drop.
  - [ ] Re-process additivity: existing BOUND assets remain BOUND after add-more + process.
- [ ] **B.2** Implement `app/routes/app.api.drops.$dropId.add-more-photos.tsx` action.
- [ ] **B.3** Run B test green. Commit per case.

### C. Save-and-exit modal + discard-pending action (`tdd:test-after`)

- [ ] **C.1** Implement `app/routes/app.api.drops.$dropId.discard-pending.tsx` action (auth-gated, deletes only PENDING_UPLOAD assets).
- [ ] **C.2** Write `app/routes/__tests__/api.drops.discard-pending.test.ts` — auth + only-PENDING_UPLOAD guard + idempotency.
- [ ] **C.3** Build `app/components/SaveAndExitModal.tsx` (Polaris WC).
- [ ] **C.4** Wire modal into `app/routes/app.drops.new.upload.tsx`; intercept Save-and-exit when `uploadingCount > 0 || queued.length > 0`. Capture queued IDs snapshot AT MODAL OPEN.
- [ ] **C.5** "Wait for uploads to finish" → modal stays open, live count, on `uploadingCount === 0 && !queued`, call discard-pending then nav.
- [ ] **C.6** "Exit and discard pending" → call discard-pending immediately, navigate without aborting in-flight uploads.

### D. "Add more photos" link on processing screen (`tdd:test-after`)

- [ ] **D.1** Add link/button to `app/routes/app.drops.$dropId.processing.tsx`. Visible only when `dropState === "PROCESSING"` (via live SSE state).
- [ ] **D.2** Unit-test visibility rule.

### E. i18n strings

- [ ] **E.1** Add to `app/lib/i18n/locales/en.json`:
  - `drops.upload.saveAndExit.headline`, `.body`, `.waitButton`, `.discardButton`, `.waitingProgress`.
  - `drops.processing.addMorePhotosLink`.

### F. HITL smokes

- [ ] **F.1** Save-and-exit modal (both buttons), >6 photos so M > 0.
- [ ] **F.2** Add-more-photos round trip: 10 → processing → add 5 → COMPLETED.
- [ ] **F.3** 200-photo concurrency smoke: <2 min wall-clock, no console errors, no UI freeze. Capture screen recording + heap snapshots.
- [ ] **F.4** bind-failure routing in real shop: trigger 4xx via mock adapter env override; observe Binding in Postgres.

### G. Verification (items 1–14 of the prompt)

- [ ] **G.1** `pnpm test:integration worker/__tests__/retry-policy.test.ts`
- [ ] **G.2** `pnpm test:integration app/lib/drops/__tests__/addMorePhotos.test.ts`
- [ ] **G.3** `pnpm test:integration worker/__tests__/pipeline-tracer.integration.test.ts`
- [ ] **G.4** `pnpm test:integration` (full)
- [ ] **G.5** `pnpm test:unit`
- [ ] **G.6** `pnpm typecheck`
- [ ] **G.7** `pnpm lint`
- [ ] **G.8** Migration: `pnpm prisma migrate status`, deploy clean
- [ ] **G.9–12** HITL items above.
- [ ] **G.13** Greps for `@shopify/polaris` and `console.log` return nothing.
- [ ] **G.14** Git history shows tests committed before impl.

### H. PR

- [ ] **H.1** Open PR `Multi-photo concurrency + Save-and-exit modal + add-more-photos + retry policy (#17)` to `main`. Body per prompt's Deliverables section.

## Key decisions (record in PR)

- **Add-more URL contract**: dedicated action endpoint `app.api.drops.$dropId.add-more-photos.tsx` (option b). Keeps loader idempotent, transition explicit.
- **Asset pipelineStatus on bind failure**: leave at `BINDING_TO_SHOPIFY` (not FAILED). FAILED would leak the asset out of the Review-Queue filter; `BINDING_TO_SHOPIFY` is non-terminal per the `allAssetsTerminal` guard, so the Drop holds in PROCESSING and the Review Queue (#18) picks up the Binding.
- **`MissingShopAuthError` distinction**: stays Asset-FAILED with `needs_reauth`, Binding NOT moved to PENDING_REVIEW. Re-OAuth isn't a per-binding review decision.
- **Concurrency anchor**: `UPLOAD_CONCURRENCY = 6` (HTTP/1.1 6-per-origin browser limit). Not changed — proven at 200 photos.
- **Snapshot-at-modal-open gotcha**: capture queued asset IDs when the modal mounts, not at click time.
