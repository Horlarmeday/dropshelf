# Issue #15 — Real AI providers + rate limiting + idempotency

**Branch:** `issue-15-real-ai-providers-rate-limiting-idempotency`
**Band:** `tdd:integration-first` (with `tdd:strict` sub-module for idempotency keys)

Swap the three mock AI adapters (Safety, BG-removal, VLM) for live providers behind
the #13 contracts, mirroring #14's `LiveShopifyBindAdapter` DI-seam pattern. One
sanctioned contract amendment (`BgRemovalAdapter` return grows `mattingConfidence` +
`degenerateMask`) and the low-matting-confidence review routing (the policy comment).

## Confirmed decisions

- **Matting provider:** fal.ai + BiRefNet (Replicate kept behind the same internal `MattingTransport`).
- **Safety path:** Gemini built-in safety filter on a cheap Gemini call (no separate SKU).
- **Low-matting signal carrier:** `ClassifyJobData.lowMattingConfidence?: boolean` (job data; no extra migration).
- **`Binding.reviewReason`:** `BindingReviewReason` enum with `LOW_MATTING_CONFIDENCE` (nullable).
- **`MATTING_REVIEW_THRESHOLD`:** `0.60`.
- **Degenerate bands:** alpha coverage `<2%` or `>98%` → degenerate.
- **`ProviderError.statusCode`:** 503 for transient (5xx/429/timeout), 422 for permanent (4xx/parse).
- **Gemini structured output:** hand-validated (zod is NOT a dep).
- **OpenAI breaker:** simple "Gemini threw → try OpenAI once"; sustained-rate tripping deferred.

## Tasks

### Phase 1 — strict idempotency (write tests first)
- [ ] `app/lib/idempotency/__tests__/keys.test.ts` — 5 cases (stability, stage uniqueness, asset uniqueness, literal format, retry consistency). Run → watch fail.
- [ ] Confirm `idempotencyKey` impl green. Commit (tests-before-impl visible in history).

### Phase 2 — rate limiters
- [ ] `app/lib/ai/__tests__/rate-limiting.test.ts` — 4 cases (Gemini RPM, fal.ai concurrency, Photoroom TPS, independence) with fake clock. Run → fail.
- [ ] `app/lib/ai/rate-limit.ts` — bottleneck singletons per provider, env-configured, injectable. Green. Commit.

### Phase 3 — contract amendment + threshold + migration (keep tracer green)
- [ ] `app/lib/ai/types.ts` — widen `BgRemovalAdapter.remove` return (`mattingConfidence`, `degenerateMask`).
- [ ] `app/lib/ai/mock/bgRemoval.ts` — defaults `1.0`/`false` + `__setBgRemovalMattingFor`.
- [ ] `app/lib/ai/thresholds.ts` — `MATTING_REVIEW_THRESHOLD = 0.60`.
- [ ] `prisma/schema.prisma` + migration — `BindingReviewReason` enum + nullable `Binding.reviewReason`.
- [ ] `app/lib/ai/errors.ts` — `ProviderError` with `statusCode`.
- [ ] Run keystone tracer (`AI_PROVIDER=mock`) → still green. Commit.

### Phase 4 — live BG-removal + handler routing
- [ ] `app/lib/r2/storage.ts` — `putObject(key, bytes, contentType)` helper.
- [ ] `worker/__tests__/bg-removal.integration.test.ts` — ~11 cases via DI seam. Write → fail.
- [ ] `app/lib/ai/live/bgRemoval.ts` — sharp → fal.ai matting → heuristic → Photoroom → confidence/degeneracy → composite → putObject.
- [ ] `worker/queues/bg-removal.ts` — degenerate short-circuit + low-matting signal on classify enqueue.
- [ ] `app/lib/queues.ts` — `ClassifyJobData.lowMattingConfidence?`; update enqueue sites.
- [ ] Resolver: `AI_PROVIDER_BG_REMOVAL`. Green case-by-case. Commit per case.

### Phase 5 — live VLM + classify handler
- [ ] `worker/__tests__/classify.integration.test.ts` — ~7 cases via DI seam. Write → fail.
- [ ] `app/lib/ai/live/vlm.ts` — Gemini primary (responseSchema, hand-validate) + OpenAI breaker.
- [ ] `worker/queues/classify.ts` — force PENDING_REVIEW + LOW_MATTING_CONFIDENCE on low-matting signal.
- [ ] Resolver: `AI_PROVIDER_VLM`. Green. Commit.

### Phase 6 — live safety
- [ ] `app/lib/ai/live/safety.ts` — Gemini safety filter; covered via bg-removal safety-reject path.
- [ ] Resolver: `AI_PROVIDER_SAFETY`. Remove the three NotImplementedError throws. Commit.

### Phase 7 — workflow, env, deps, verify
- [ ] `.github/workflows/live-golden-set.yml` — weekly + workflow_dispatch, no pull_request, files issue on failure.
- [ ] `app/lib/ai/__tests__/golden/` — curated fixtures + expected outputs.
- [ ] `.env.example` — all new keys + rate-limit + per-stage flags.
- [ ] `package.json` — `pnpm add` sharp, bottleneck, @google/genai, @fal-ai/client, openai (pinned).
- [ ] Run all verification commands (1–17 in the issue). Document in PR.
- [ ] Re-run keystone tracer; confirm green.
- [ ] Open PR (do not merge).

## Review section

### Implemented
- Idempotency keys (strict TDD, red→green), per-provider bottleneck limiters (fake clock).
- `BgRemovalAdapter` return widened (`mattingConfidence`, `degenerateMask`); mock updated; `ProviderError`; `BindingReviewReason` enum + nullable `Binding.reviewReason` migration (additive).
- `LiveBgRemovalAdapter` (fal.ai BiRefNet → alpha heuristic → Photoroom fallback → confidence/degeneracy → sharp composite → putObject), `LiveVlmAdapter` (Gemini + OpenAI breaker, hand-validated structured output), `LiveSafetyAdapter` (Gemini filter).
- Low-matting routing in both handlers; degenerate short-circuits the VLM; credit debit fires on all review paths.
- Resolver per-stage overrides; `putObject` R2 helper; `.env.example`; weekly golden-set workflow (no PR trigger) + fixtures/runner.

### Verification (all green)
- `pnpm test:unit` 372/372; `pnpm test:integration` 194/194 (incl. keystone tracer 7/7, bg-removal 12/12, classify 8/8).
- `pnpm typecheck` clean; my files lint-clean (3 pre-existing lint errors on main untouched: shopifyBind.ts, UploadController.test.ts, seed.ts).
- Greps clean (no AI_PROVIDER reads outside index.ts except test-harness writes; no Prisma/BullMQ in live adapters; no console.log in ai/idempotency).
- TDD discipline visible: `(red)` test commits precede `(green)` impls for idempotency + rate-limit.
- No-key-leak guard proven (injected a leak, test failed, reverted).

### HITL remaining (documented in PR)
- Live smoke runs (real keys), Photoroom-fallback smoke, low-matting-review smoke, safety-reject smoke — require API keys + Fly secrets, run by the human.
- Golden-set images: `images/` is `.gitkeep`-seeded; the human adds real photos + fills manifest `expect` values.

### Environment note
- Local `.env` has `AI_PROVIDER_SHOPIFY_BIND=live` (for #14 manual smoke); it leaks into integration tests via dotenv and must be `mock` for the suite. Run `AI_PROVIDER_SHOPIFY_BIND=mock pnpm test:integration`. Not a code issue (CI has no such `.env`).
