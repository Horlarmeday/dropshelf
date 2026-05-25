Closes #15.

Swaps the three mock AI adapters (Safety, BG-removal, VLM) for live providers behind the #13 contracts — the AI-side mirror of #14's Shopify swap. The happy path stays a pure adapter swap; the one deliberate contract amendment (`BgRemovalAdapter` return grows `mattingConfidence` + `degenerateMask`) and the low-matting-confidence review routing are the only sanctioned worker changes.

## What landed

- **Idempotency keys** (`app/lib/idempotency/index.ts`) — promoted the #13 stub to the real pure `${assetId}:${stage}`, strict-TDD (red→green).
- **Per-provider rate limiters** (`app/lib/ai/rate-limit.ts`) — `bottleneck` singletons: Gemini RPM, fal.ai concurrency, Photoroom TPS, OpenAI RPM; injectable; env-configured.
- **`LiveBgRemovalAdapter`** — sharp resize/normalize → fal.ai BiRefNet matting → alpha-coverage heuristic → Photoroom fallback → matting confidence/degeneracy scoring → sharp composite onto Brand Canvas → R2 `putObject`.
- **`LiveVlmAdapter`** — Gemini 2.5 Flash primary with `responseSchema` (hand-validated), OpenAI GPT-4o-mini circuit-breaker fallback (outage-only).
- **`LiveSafetyAdapter`** — Gemini built-in safety filter + apparel classification on one cheap call.
- **Low-matting review routing** (policy comment) — `BgRemovalAdapter` return amendment, `BindingReviewReason` enum + nullable `Binding.reviewReason` migration, the degenerate short-circuit (skips the VLM), and the forced-`PENDING_REVIEW` low-matting path in both handlers.
- **Resolver** — per-stage `AI_PROVIDER_SAFETY` / `_BG_REMOVAL` / `_VLM` overrides; `NotImplementedError` throws removed.
- **Weekly golden-set workflow** — `live-golden-set.yml` (schedule + dispatch, **no `pull_request`**), files an issue on regression.

## Decisions (for review)

- **Matting provider/model:** fal.ai + BiRefNet (`fal-ai/birefnet/v2`). Lower observed cold-start latency than Replicate; idempotency header supported. Replicate kept behind the same internal `MattingTransport` so swapping it is a config/transport change, not an adapter rewrite. SDK pinned `@fal-ai/client@1.10.1`.
- **Photoroom fallback heuristic + matting confidence:** the adapter computes alpha-channel coverage of the final mask. `confidenceFromCoverage` scores full confidence for coverage in the plausible-garment band `[0.40, 0.85]`, tapering to 0 within 0.10 of it, and 0 for degenerate coverage. Fallback fires when the **primary's confidence < 0.50** (or the primary errored); we keep whichever mask scores higher. `degenerateMask` = coverage `< 2%` or `> 98%`. `MATTING_REVIEW_THRESHOLD = 0.60`.
- **Safety path:** Gemini built-in filter on one lightweight Gemini call (no separate moderation SKU) — the lowest-cost path (one provider, one limiter). A `blockReason` from Gemini's filter ⇒ `unsafe_content`; the structured `{isApparel,isSafe}` verdict gives `not_apparel`. Cost accrues even on reject.
- **Gemini `responseSchema`:** `{ variantShopifyId, color, role∈{HERO,GALLERY}, confidence, altText }`, hand-validated at runtime (zod is not a dep). OpenAI fallback mirrors the shape via `response_format: json_object`. Circuit-breaker trigger: "Gemini call threw → try OpenAI once" (sustained-error-rate tripping deferred at MVP, per ADR 0003).
- **Cost formulas:** matting = fal.ai per-image (~$0.004 → 1¢ rounded for credit accrual) + Photoroom (~$0.02 → 2¢ when invoked); VLM = token-derived from Gemini/OpenAI usage (`input·rate + output·rate`, floored at 1¢ so a real call always accrues). Populated into `Asset.costCents` by the existing handler accrual — no handler cost change.
- **Rate-limiter defaults & BullMQ interaction:** Gemini 60 RPM, fal.ai 6 concurrent, Photoroom 10 TPS, OpenAI 60 RPM. They sit **beneath** the queue concurrency (ADR 0008): the queue cap bounds in-flight jobs; the limiter bounds provider request rate — complementary, not redundant.
- **Idempotency story:** fal.ai gets the `${assetId}:bg-removal` key as `x-fal-idempotency-key`. Gemini/Photoroom have no native key → mitigated by the BullMQ `jobId` dedup + the handler's status-flip anchor (#13); Gemini retries accept the small over-spend risk.
- **Byte path / `putObject`:** the matting model and Photoroom both **pull from R2** via the signed URL (no source bytes traverse Fly). `sharp`'s composite is the one documented local-bytes exception — it pulls the matted cutout + the canvas image to compose, then `putObject` writes the composed PNG to the processed key. `putObject(key, bytes, contentType)` is a deliberate, processed-cutout-scoped extension to the R2 module's "no bytes through this process" rule.
- **`ProviderError.statusCode` convention:** 5xx/429/network-timeout → 503 (retryable → BullMQ retries); 4xx content rejection / structured-output parse failure → 422 (permanent → `UnrecoverableError` → asset FAILED). Maps onto the handlers' existing `err.statusCode >= 500` branch unchanged.
- **Low-matting precedence:** when both a low-VLM-confidence and a low-matting reason apply, `LOW_MATTING_CONFIDENCE` wins (the only reason value today). Signal carried via a new optional `ClassifyJobData.lowMattingConfidence` (job data, no extra migration). **The credit debit fires on every review path** — the BG-removal work was real; review ≠ refund.
- **`Binding.reviewReason`:** additive `BindingReviewReason` enum (`LOW_MATTING_CONFIDENCE`) + nullable column (migration `20260524182752_add_binding_review_reason`). #15 ships the field + writes the value; **#18 owns surfacing it** in the Review Queue — reconcile if #18 added the field on its branch (it had not at time of writing).

## Verification

| # | Check | Result |
|---|---|---|
| 1 | `pnpm test:unit app/lib/idempotency` | 5/5 ✅ |
| 2 | `pnpm test:unit app/lib/ai` (rate-limit) | 4/4 ✅ |
| 3 | `bg-removal.integration.test.ts` | 12/12 ✅ |
| 4 | `classify.integration.test.ts` | 8/8 ✅ |
| 5 | `pipeline-tracer.integration.test.ts` (keystone, mock) | 7/7 ✅ |
| 6 | `pnpm test:integration` (full) | 29 files / 194 tests ✅ |
| 7 | `pnpm test:unit` (full) | 372 ✅ |
| 8 | `pnpm typecheck` | clean ✅ |
| 9 | `pnpm lint` (my files) | clean ✅ (3 pre-existing errors on `main` untouched — see below) |
| 15 | greps | all clean ✅ |
| 16 | TDD discipline | `(red)` precedes `(green)` for idempotency + rate-limit ✅ |
| 17 | no-key-in-logs | injected a leak → test failed → reverted ✅ |

Greps (15):
- `grep -rn "process.env.AI_PROVIDER" app/ worker/ | grep -v index.ts` → only **test-harness env writes** (`process.env.X = ...` in `beforeEach`, like the pre-existing bind-shopify/tracer tests). No non-test module reads `AI_PROVIDER` outside `index.ts`.
- `grep -rn "@prisma/client\|from 'bullmq'" app/lib/ai/live/` → nothing.
- `grep -rn "console.log" app/lib/ai/ app/lib/idempotency/` → nothing.

**TDD discipline (16):** `6d57375 test(idempotency) (red)` → `8af6d26 feat(idempotency) (green)`; `a2c66db test(rate-limit) (red)` → `4847df1 feat(rate-limit) (green)`.

### Pre-existing lint debt (NOT introduced here)
`app/lib/ai/live/shopifyBind.ts` (`filenameFromKey` unused), `app/components/__tests__/UploadController.test.ts`, and `prisma/seed.ts` (`no-console`) already fail lint on `main` and are untouched by this branch (`git diff main --stat` empty for them). Left out of scope per AGENTS.md (no unrelated changes).

## HITL remaining (the human runs these)

This slice is HITL — the live path needs real keys + billing approval. Not run in CI; documented for the reviewer:

1. **Fly secrets:**
   ```
   fly secrets set GEMINI_API_KEY=… FALAI_API_KEY=… PHOTOROOM_API_KEY=… OPENAI_API_KEY=… --app dropshelf-worker
   ```
   And the same provider keys + R2_* as **repo/Actions secrets** for `live-golden-set.yml`.
2. **Live smoke** (verification 10–13): with keys set and `AI_PROVIDER_BG_REMOVAL=live AI_PROVIDER_VLM=live AI_PROVIDER_SAFETY=live`, run the worker, upload a real apparel photo, observe `UPLOADED → BG_REMOVED → CLASSIFIED → BOUND`, `r2KeyProcessed` populated, realistic `costCents`, the composited cutout in R2. Then: a hard-fabric image to trip the Photoroom fallback; a low-matting + a degenerate image to confirm `PENDING_REVIEW` / `LOW_MATTING_CONFIDENCE` (degenerate skips the VLM cost) with the credit still debited; a non-apparel image → `REJECTED` before BG cost, no debit. Paste the processed image + cost.
3. **Golden-set images:** add real photos under `app/lib/ai/__tests__/golden/images/` and fill the `expect` values in `manifest.json`, then trigger `live-golden-set.yml` via `workflow_dispatch`.

## Env note for reviewers running tests locally

A dev `.env` with `AI_PROVIDER_SHOPIFY_BIND=live` (for #14 manual smoke) leaks into integration tests via dotenv and makes worker tests hang (bind resolves live, no test session). Run the integration suite with `AI_PROVIDER_SHOPIFY_BIND=mock pnpm test:integration`. Not a code issue — CI has no such `.env`.

## Deps added (pinned)
`sharp@0.34.4`, `bottleneck@2.19.5`, `@google/genai@1.30.0`, `@fal-ai/client@1.10.1`, `openai@6.39.0`.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
