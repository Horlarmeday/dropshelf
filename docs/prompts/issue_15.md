You are implementing GitHub issue #15 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This issue is **the seam between mock and reality on the AI side** — the mirror image of #14 (which did it for Shopify). After this slice, a real photo runs through real background removal (fal.ai/Replicate + Photoroom fallback), real variant classification (Gemini 2.5 Flash), and a real safety gate, with per-provider rate limiting and idempotency keys. **#13 defined the adapter contracts; #14 proved the swap pattern with `LiveShopifyBindAdapter`. This issue drops in three more live adapters behind the exact same interfaces.** Get the adapters right and not one line of any worker handler changes. The handlers are already provider-agnostic — your job is to make `AI_PROVIDER=live` (or the per-stage overrides) return real implementations that satisfy the contracts.

This slice is **HITL**: it requires API keys + billing approval for Gemini, fal.ai *or* Replicate, and Photoroom (and OpenAI for the outage fallback). CI keeps running against mocks via `AI_PROVIDER=mock`; the live path is exercised only by a separate **weekly** golden-set GitHub Actions workflow, never as a PR gate.

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. **Re-read the `tdd:integration-first` workflow section carefully.** This issue is `tdd:integration-first` with a `tdd:strict` sub-module for idempotency-key derivation. The strict sub-module's tests are written first and watched fail; the integration tests run real Postgres + real Redis with **mocked** providers; live providers are a weekly workflow, not a PR gate.
2. The issue: run `gh issue view 15 -R Horlarmeday/dropshelf`. Read the full body — the `## TDD plan` section names the test files and the exhaustive key-case list. Note the acceptance-criteria checkboxes you must tick.
3. The blocker: `gh issue view 13 -R Horlarmeday/dropshelf` and `docs/prompts/issue_13.md`. **#13 must be merged** (it is). This issue replaces `MockSafetyAdapter`, `MockBgRemovalAdapter`, and `MockVlmAdapter` with live impls; the contracts are whatever #13 shipped at `app/lib/ai/types.ts`. **Do not change them.**
4. The precedent: `docs/prompts/issue_14.md` and `app/lib/ai/live/shopifyBind.ts`. **This is the pattern to mirror.** #14 built `LiveShopifyBindAdapter` with a dependency-injection seam (`__setLiveBindDeps` / `__resetLiveBindDeps`) so the integration test can drive a fake transport without real network I/O, while the live path uses the real client. Your three live adapters follow the same DI-seam shape (`__set*Deps` / `__reset*Deps`) so the rate-limiter and HTTP transport are injectable in tests.
5. `docs/prd-mvp.md`:
   - §"Modules to build → AI Provider Adapters" — the three sibling interfaces (BG-removal, VLM, Safety) and what each provider is.
   - §"Modules to build → Idempotency module" — deterministic `{assetId}:{stage}` keys for Replicate/fal.ai; Shopify uses `Binding.shopifyMediaId` dedup (that's #14, not here).
   - §"Modules to build → Rate Limiting" — per-provider `bottleneck` wrappers; the Shopify cost-aware throttle is #14's (already shipped in `app/lib/shopify/throttle.ts`); this issue adds the *provider* limiters.
   - §"Cost Tracker" — `Asset.costCents` accrues BG-removal billing + VLM token-derived cost + Photoroom fallback cost when invoked.
   - §"Pipeline byte handoff" — the worker hands a signed R2 GET URL to providers; providers fetch from R2 directly. **`sharp` is the one exception** — it operates on bytes locally (resize / composite). Read the nuance: bytes for the *matting model* never traverse Fly (fal.ai/Replicate pull from R2), but `sharp`'s composite step does pull the matted cutout to compose onto the Brand Canvas, then re-uploads to R2. Document the exact byte path you implement.
   - §"Testing Decisions" — the `AI_PROVIDER=mock` default for tests; the **weekly** live golden-set workflow that is NOT a PR gate.
6. `docs/adr/0003-gemini-flash-as-primary-vlm.md` — Gemini 2.5 Flash is the **primary** VLM with `responseSchema` structured output; OpenAI (GPT-4o-mini) is a **circuit-breaker fallback only**, triggered on Gemini outage / sustained error rate, never the default. Alt-text comes from the same Gemini call.
7. `docs/adr/0004-serverless-open-bg-removal.md` — the BG-removal pipeline shape: **(1) `sharp` resize/normalize → (2) serverless matting via fal.ai or Replicate (BiRefNet or BRIA RMBG-2.0) → (3) `sharp` composite matted subject onto the Brand Canvas → (4) Photoroom fallback** invoked only when the primary returns a low-quality mask (alpha-coverage / edge-entropy heuristic) or errors. The provider choice (fal.ai vs Replicate) is yours, decided on latency/cost during build — pick one, document why, keep the other behind the same internal interface so swapping is a config change.
8. `docs/adr/0008-per-stage-bullmq-queues.md` — the per-stage queue concurrency/retry policies already wired in `app/lib/queues.ts` (bg-removal: 10 concurrency, 3 attempts + backoff; classify: 5, 3 attempts; bind-shopify: 2, 1 attempt). **Your rate limiters sit *inside* the adapters, beneath the queue concurrency.** The queue caps bound how many jobs run; the `bottleneck` limiter bounds how fast the adapter hits the provider API. Both layers coexist — document how they interact (e.g. bg-removal queue concurrency 10 but fal.ai limiter caps concurrent provider requests).
9. `docs/data-model.md`:
   - `Asset.costCents` (accrues per stage), `Asset.r2KeyProcessed` (the composed cutout the BG-removal adapter writes), `Asset.failureReason`.
   - `Shop.brandCanvasHex` / `Shop.brandCanvasR2Key` — the Brand Canvas the worker resolves into `BrandCanvas` and hands to `BgRemovalAdapter.remove`.
   - `ColorReference` — the optional ground-truth swatches the worker passes as `VlmInput.colorReferences` (ADR 0002).
10. `app/lib/ai/types.ts` — the four adapter interfaces. **Verbatim, do not edit.** Your live adapters implement `SafetyAdapter`, `BgRemovalAdapter`, `VlmAdapter`. (`ShopifyBindAdapter` is already live from #14.) The current shapes:
    ```ts
    interface SafetyAdapter {
      classify(imageUrl: string): Promise<{ allowed: boolean; reason?: string; costCents: number }>;
    }
    interface BrandCanvas { kind: "hex" | "image"; hex?: string; imageR2Key?: string; }
    interface BgRemovalAdapter {
      remove(imageUrl: string, canvas: BrandCanvas): Promise<{ processedUrl: string; processedR2Key: string; costCents: number }>;
    }
    interface VlmInput {
      imageUrl: string;
      variantTargets: Array<{ productShopifyId: string; variantShopifyId: string; productTitle: string; color: string; size?: string; position?: number }>;
      colorReferences?: Array<{ productShopifyId: string; colorLabel: string; imageR2Key: string }>;
    }
    interface VlmAdapter {
      classifyVariant(input: VlmInput): Promise<{ productShopifyId: string; variantShopifyId: string; color: string; role: "HERO" | "GALLERY"; confidence: number; altText: string; costCents: number }>;
    }
    ```
11. `app/lib/ai/index.ts` — the resolver from #13/#14. Today: `AI_PROVIDER=live` throws `NotImplementedError` for safety/bg-removal/vlm; `getShopifyBindAdapter` already returns the live impl via the `AI_PROVIDER_SHOPIFY_BIND` per-stage override. **Mirror that override pattern:** add `AI_PROVIDER_SAFETY`, `AI_PROVIDER_BG_REMOVAL`, `AI_PROVIDER_VLM` per-stage flags, each falling back to the global `AI_PROVIDER`. This lets the golden-set workflow flip one provider live at a time, and lets a partial outage degrade gracefully.
12. `app/lib/ai/mock/safety.ts`, `mock/bgRemoval.ts`, `mock/vlm.ts` — read all three. They define the deterministic success shapes and the cost defaults (safety: 0¢, bg-removal: 5¢, vlm: 2¢) and the test-override hooks (`__setSafetyVerdictFor`, `__setBgRemovalErrorFor`, `__setVlmResponseFor`). Your live adapters return the **same shapes** with real costs. The mocks remain the CI default; do not delete or modify them.
13. `app/lib/ai/errors.ts` — `NotImplementedError`, `ShopifyBindError`, `ShopifyUserError`. Add your typed provider errors here (`ProviderError` with a `statusCode` so the worker's retryable-vs-permanent branch keeps working — see point 16).
14. `app/lib/ai/live/shopifyBind.ts` — the reference live adapter. **Copy its structure:** module-level GraphQL/operation constants, a `LiveXxxDeps` interface, `__setXxxDeps`/`__resetXxxDeps` injection, a `resolveClient()`-style helper that uses injected deps in tests and real clients in production, typed response shapes, no `console.log`.
15. `worker/queues/bg-removal.ts` — the handler from #13. **Read it carefully and do not modify it** unless you find a genuine contract mismatch (then flag in PR). Note these load-bearing behaviors the live adapters must respect:
    - The handler calls `getSafetyAdapter().classify(rawUrl)` first; on `allowed === false` it transitions the asset to `REJECTED` via `SAFETY_REJECTED` **before any BG-removal cost** and does NOT debit credits. Your live safety adapter's `allowed`/`reason` contract drives this.
    - The handler's BG-removal `catch` branch checks `err.statusCode >= 500` to decide retryable (rethrow → BullMQ retries) vs permanent (throw `UnrecoverableError` → asset FAILED). **Your live BG-removal adapter must throw errors carrying a numeric `statusCode`** so this branch works unchanged: 5xx/429/network-timeout → `statusCode >= 500` (retryable); 4xx provider rejection → `statusCode < 500` (permanent). The Photoroom fallback is invoked *inside* the adapter, so a transient fal.ai failure should try Photoroom before surfacing an error to the handler.
    - The credit debit and `r2KeyProcessed` write happen in the handler's DB transaction after `remove()` returns — your adapter just returns `processedR2Key` + `processedUrl` + `costCents`.
16. `worker/queues/classify.ts` — the classify handler. Same retryable/permanent `statusCode` convention applies to `getVlmAdapter().classifyVariant(...)`. The handler maps `confidence >= VLM_AUTO_BIND_CONFIDENCE` (0.80) → AUTO_BOUND; below → PENDING_REVIEW. Your Gemini adapter returns a real `confidence` in `[0,1]`. **Read how it normalizes `Drop.variantSnapshot` into `variantTargets` and loads `ColorReference` rows into `colorReferences`** — your adapter consumes exactly that `VlmInput`.
17. `app/lib/r2/storage.ts` — `signGet(key, { ttlSeconds })` for provider pull URLs, `mintUploadUrl(...)` for the presigned PUT (but the BG-removal adapter writes the *processed* key, not a raw upload — confirm whether `sharp`'s composited output is written via the S3 client directly or via a new `putObject` helper you add; the existing module has no direct put-bytes helper, only presigned URLs and `purgePrefix`. **You will likely add a `putObject(key, bytes, contentType)` helper to `app/lib/r2/storage.ts`** for the composite step — flag it in the PR; it's a deliberate extension to the byte-handoff rule scoped to processed cutouts). `processedKey({ shopId, dropId, assetId, extension })` already builds the canonical processed key path.
18. `app/lib/idempotency/` — check whether #13 left a real `idempotencyKey({ assetId, stage })` or a `// TODO` stub. **This issue makes it real** (the `tdd:strict` sub-module): pure `${assetId}:${stage}` derivation, passed as a header to Replicate/fal.ai. Gemini has no native idempotency key — accept the small over-spend risk on retries (document).
19. `app/lib/queues.ts` — read the queue concurrency + retry policies (already correct per ADR 0008; no changes expected). Confirm `BgRemovalJobData` carries `sourceR2Key` (it does) — though the bg-removal handler currently reads `asset.r2KeyRaw` directly, not `job.data.sourceR2Key`. Don't change this; just be aware the adapter receives a signed URL minted by the handler, not a job-data field.
20. `worker/lib/jobLogger.ts` — the structured logger (`runWithJobLogger`). Use it for any adapter-side logging. **No `console.log`. No raw API keys in logs** — the same redaction discipline #14 applied to Shopify tokens applies to `GEMINI_API_KEY`, `FALAI_API_KEY`/`REPLICATE_API_TOKEN`, `PHOTOROOM_API_KEY`, `OPENAI_API_KEY`.
21. `package.json` — confirm `sharp` is NOT yet a dependency (it isn't) and neither is `bottleneck`, the Gemini SDK (`@google/genai` or `@google/generative-ai`), the fal.ai SDK (`@fal-ai/client`) or Replicate (`replicate`), nor the OpenAI SDK. **You add these.** The project uses **`pnpm`** (there's a `pnpm-lock.yaml`); add deps with `pnpm add`, not npm/yarn.
22. `.env.example` and `shopify.app.toml` — confirm where env vars are documented. You add `GEMINI_API_KEY`, `FALAI_API_KEY` **or** `REPLICATE_API_TOKEN`, `PHOTOROOM_API_KEY`, `OPENAI_API_KEY`, plus the per-provider rate-limit config (RPM / concurrency / TPS) and the per-stage `AI_PROVIDER_*` overrides.
23. `.github/workflows/` — read the existing workflows to match style/runner/secrets conventions. You add `live-golden-set.yml` (scheduled weekly) — it must NOT run on PRs.

## Band

Issue #15 is labeled `tdd:integration-first` with a `tdd:strict` sub-module for idempotency-key derivation. Follow the `tdd:integration-first` and `tdd:strict` workflows in `AGENTS.md`:

- **`tdd:strict` first — idempotency keys** (`app/lib/idempotency/__tests__/keys.test.ts`). Write the tests first, watch them fail, implement `idempotencyKey({ assetId, stage })` until green. Pure function — milliseconds, no Postgres/Redis. Cases: format stability across two derivations, uniqueness across stages, consistency across retries (same input → same key).
- **`tdd:integration-first` — rate limiting** (`app/lib/ai/__tests__/rate-limiting.test.ts`). Write first. Use a fake clock (Vitest `vi.useFakeTimers()`); assert the N-per-second / concurrency caps are honored under burst load. The limiters are testable in isolation without real providers.
- **`tdd:integration-first` — the adapter-swap regression** (`worker/__tests__/bg-removal.integration.test.ts`, `worker/__tests__/classify.integration.test.ts`). Real Postgres + real Redis + a **fixture-driven fake provider transport** injected via the `__set*Deps` seam (mirroring #14's `bind-shopify.integration.test.ts`). These prove the live adapters slot into the handlers and honor the retryable/permanent `statusCode` contract, the Photoroom-fallback path, and the cost accrual — without hitting a real provider.
- **The keystone tracer (`worker/__tests__/pipeline-tracer.integration.test.ts`) must stay green** at every commit, run with `AI_PROVIDER=mock`. This issue does not regress the mock path.
- **Live golden-set is HITL** — a separate weekly workflow, not part of the PR gate. You will NOT run it in CI; you wire it and document how to run it manually.

Mocking discipline: do NOT mock the adapter under test. Mock the underlying provider HTTP/SDK transport (the same way #14 mocks the GraphQL transport, not `clientForShop`). The adapter's job is to assemble the right request, parse the response, route the fallback, accrue cost — that's worth testing for real against a fake transport.

## Scope of this issue (don't exceed it)

What's in scope:

**Idempotency module** at `app/lib/idempotency/index.ts` (promote the #13 stub to real):

- `idempotencyKey({ assetId, stage }: { assetId: string; stage: 'safety' | 'bg-removal' | 'classify' | 'bind' }): string` → `${assetId}:${stage}`. Pure, deterministic.
- Consumed by `LiveBgRemovalAdapter` (passed as the idempotency header to fal.ai/Replicate). Gemini and Photoroom: document whether they accept a key; if not, the BullMQ `jobId` dedup + the handler's status-flip anchor (from #13) already prevent double-charges, and Gemini retries accept the small over-spend risk per the issue.

**Per-provider rate limiters** at `app/lib/ai/rate-limit.ts`:

- A `bottleneck`-backed limiter per provider, configured from env:
  - **Gemini** — RPM cap (requests/minute). Default from `GEMINI_RPM` (document the default you pick from Gemini's free/paid tier limits).
  - **fal.ai / Replicate** — concurrent-request cap. Default from `FALAI_MAX_CONCURRENCY` (or `REPLICATE_MAX_CONCURRENCY`).
  - **Photoroom** — TPS cap. Default from `PHOTOROOM_TPS`.
  - **OpenAI** (fallback) — RPM cap; only engaged on Gemini failover.
- Each adapter wraps its provider calls in `limiter.schedule(() => providerCall())`. The limiter is a module-level singleton per provider (keyed by provider name) so concurrency caps hold across all jobs in the worker process. **Injectable for tests** (the `__set*Deps` seam can override the limiter with a fake-clock one).
- Document how these interact with BullMQ queue concurrency (point 8): queue concurrency bounds in-flight jobs; the limiter bounds provider request rate. They are complementary, not redundant.

**`LiveSafetyAdapter`** at `app/lib/ai/live/safety.ts`:

- Implements `SafetyAdapter`. Per ADR 0003/issue: use **Gemini's built-in safety filter on the VLM call**, OR the **OpenAI moderation endpoint** as a separate cheap check — "whichever path costs the least." Pick one, document the cost reasoning. The safety check must run **before** BG-removal cost is incurred (the handler already calls it first).
- Returns `{ allowed, reason?, costCents }`. On obvious non-apparel → `allowed: false` with a `reason` (e.g. `'not_apparel'`, `'unsafe_content'`). `costCents` accrues even on reject (the handler increments it).
- Throws a typed `ProviderError` with `statusCode` on provider failure so the handler's retryable/permanent branch works. (Note: the bg-removal handler treats a *thrown* safety error as a permanent failure today — `safety_classification_failed`. Keep that behavior; don't make safety retry unless you also change the handler, which is out of scope.)
- DI seam: `__setLiveSafetyDeps({ transport, limiter, log })` / `__resetLiveSafetyDeps()`.

**`LiveBgRemovalAdapter`** at `app/lib/ai/live/bgRemoval.ts`:

- Implements `BgRemovalAdapter`. The full ADR 0004 pipeline as one `remove(imageUrl, canvas)` call:
  1. **`sharp` resize/normalize** — pull the raw bytes from the signed `imageUrl`, resize to the matting model's expected input, normalize format. (This pulls bytes into the process — document; it's the `sharp` exception to the byte-handoff rule.)
  2. **Serverless matting** — call fal.ai **or** Replicate (your choice; document) running BiRefNet or BRIA RMBG-2.0, passing the idempotency key as the provider's idempotency header. Wrapped in the fal.ai/Replicate `bottleneck` limiter.
  3. **Quality heuristic** — compute alpha-channel coverage (and/or edge entropy) on the returned mask. If below threshold → invoke the **Photoroom fallback** (TPS-limited). Document the threshold and how you derived it.
  4. **`sharp` composite** — composite the matted subject onto the Brand Canvas (`canvas.kind === 'hex'` → solid fill; `canvas.kind === 'image'` → pull the canvas image from `canvas.imageR2Key` via `signGet` and composite). Finalize to PNG.
  5. **Upload the composite to R2** at the processed key (add `putObject` to `app/lib/r2/storage.ts`); return `{ processedUrl: signGet(processedKey), processedR2Key, costCents }` where `costCents` sums the matting provider cost + Photoroom cost (if invoked).
- The adapter does NOT load Shop rows or touch Prisma/BullMQ — it receives the resolved `BrandCanvas` and the signed raw URL, returns the processed key + cost. (Same purity rule as #13's adapters.)
- Throws `ProviderError` with `statusCode` — 5xx/429/timeout from the primary that also fails Photoroom → `statusCode >= 500` (retryable); 4xx content rejection → permanent.
- DI seam: `__setLiveBgRemovalDeps({ mattingTransport, photoroomTransport, sharp, putObject, signGet, limiters, log })` / `__resetLiveBgRemovalDeps()`.

**`LiveVlmAdapter`** at `app/lib/ai/live/vlm.ts`:

- Implements `VlmAdapter`. Per ADR 0003: **Gemini 2.5 Flash primary** with `responseSchema` for structured output covering `{ productId, color, role, confidence, altText }` mapped to the contract's return shape (`productShopifyId`, `variantShopifyId`, `color`, `role`, `confidence`, `altText`, `costCents`). Gemini-RPM-limited.
- **OpenAI (GPT-4o-mini) fallback — outage only.** A circuit-breaker: invoked when Gemini errors out / sustained error rate, never as default (ADR 0003). Keep the fallback's prompt + schema in sync but emergency-only. Document the circuit-breaker trigger.
- Builds the prompt from `VlmInput.variantTargets` (the candidate variants the VLM must choose among) and the optional `colorReferences` (ground-truth swatches, ADR 0002). The VLM picks the best-matching variant and assigns HERO/GALLERY role with a `confidence` in `[0,1]`. Alt-text generated in the same call (compose per the Alt-text Template: `[Color] [Product title] — [Role]` + a VLM visual-attribute phrase).
- `costCents` is token-derived from the Gemini response usage metadata (document the cost formula).
- Throws `ProviderError` with `statusCode` for the handler's retryable/permanent branch.
- DI seam: `__setLiveVlmDeps({ geminiTransport, openaiTransport, limiters, log })` / `__resetLiveVlmDeps()`.

**Resolver extension** at `app/lib/ai/index.ts`:

- Add per-stage overrides `AI_PROVIDER_SAFETY`, `AI_PROVIDER_BG_REMOVAL`, `AI_PROVIDER_VLM` (each `'mock' | 'live'`, falling back to global `AI_PROVIDER`), mirroring the existing `AI_PROVIDER_SHOPIFY_BIND` pattern.
- `getSafetyAdapter()` / `getBgRemovalAdapter()` / `getVlmAdapter()`: when the resolved provider is `'live'`, dynamically import and return the live impl; otherwise the mock. Remove the `NotImplementedError` throws for these three (the throw was #13's placeholder).
- **`AI_PROVIDER` is still read in exactly one module** (`app/lib/ai/index.ts`). No `process.env.AI_PROVIDER*` reads anywhere else.

**Cost tracking:**

- Every live adapter returns a real `costCents`. The handlers already accrue it into `Asset.costCents`. No handler change needed; just populate the field accurately from provider billing/usage.

**Env + secrets + deps:**

- `.env.example`: `GEMINI_API_KEY`, `FALAI_API_KEY` **or** `REPLICATE_API_TOKEN`, `PHOTOROOM_API_KEY`, `OPENAI_API_KEY`, plus `GEMINI_RPM`, `FALAI_MAX_CONCURRENCY` (or Replicate), `PHOTOROOM_TPS`, `OPENAI_RPM`, and the `AI_PROVIDER_*` per-stage flags. Each with a documented default + comment.
- Fly secrets: document the `fly secrets set ...` commands in the PR (the human runs them — HITL). Do not commit real keys.
- `pnpm add` the SDKs: `sharp`, `bottleneck`, the Gemini SDK, the fal.ai or Replicate SDK, the OpenAI SDK. Pin sensible versions.

**Weekly live golden-set workflow** at `.github/workflows/live-golden-set.yml`:

- `on: schedule: - cron: '<weekly>'` (and `workflow_dispatch` for manual runs). **No `on: pull_request`.**
- Runs the live adapters (`AI_PROVIDER=live`) against a curated set of test images checked into the repo (e.g. `app/lib/ai/__tests__/golden/`), asserting classification accuracy / mask quality stays within tolerance.
- On failure: files a GitHub issue (use `gh issue create` or an action) — **does not block any PR**.
- Uses repo secrets for the provider keys (document which secrets the workflow needs).

**Test files:**

- `app/lib/idempotency/__tests__/keys.test.ts` (strict — write first).
- `app/lib/ai/__tests__/rate-limiting.test.ts` (integration, fake clock).
- `worker/__tests__/bg-removal.integration.test.ts` (integration, fake provider transport via DI seam).
- `worker/__tests__/classify.integration.test.ts` (integration, fake provider transport via DI seam).
- The keystone tracer (`worker/__tests__/pipeline-tracer.integration.test.ts`) must remain green — run after every commit.

What's NOT in scope:

- Any change to the worker handlers' control flow — they're provider-agnostic by #13's design. (Adding `statusCode` to your thrown errors is how you fit the existing branches; if you find a genuine mismatch, flag it as a #13 amendment.)
- The SSE channel / processing screen — that's #16. (Your adapters emit nothing; the handlers already `emit(...)` through `worker/lib/events.ts`.)
- The Review Queue UI — #18.
- Per-shop confidence-threshold setting — #21 (the threshold stays the `VLM_AUTO_BIND_CONFIDENCE = 0.80` constant).
- The daily cost-reconciliation alert — a later issue (you populate `Asset.costCents`; you do not build the alert).
- Real Shopify bind — already shipped in #14; do not touch `app/lib/ai/live/shopifyBind.ts` or `app/lib/shopify-client.ts`.
- Self-hosted GPU matting (Modal/RunPod) — explicitly out per ADR 0004; serverless only.

If you find yourself editing a worker handler's branch logic, building the SSE endpoint, touching the Shopify client, or making the confidence threshold per-shop, stop. **This issue is "three live AI adapters behind the #13 contracts + rate limiters + idempotency keys + the weekly golden-set workflow" — nothing else.**

## Test cases — explicit, PRD/issue-derived

### Idempotency keys (`app/lib/idempotency/__tests__/keys.test.ts`) — `tdd:strict`, write first

- `idempotencyKey({ assetId: 'a1', stage: 'bg-removal' })` is stable across two calls (deterministic).
- `{a1, bg-removal}` differs from `{a1, classify}` (stage uniqueness).
- `{a1, bg-removal}` differs from `{a2, bg-removal}` (asset uniqueness).
- Format is exactly `${assetId}:${stage}` (assert the literal `a1:bg-removal`).
- Same input across simulated retries → identical key (consistency).

### Rate limiting (`app/lib/ai/__tests__/rate-limiting.test.ts`) — fake clock

- Gemini limiter honors the RPM cap: schedule N+1 calls where N = RPM; assert the (N+1)th waits until the window rolls (advance fake clock; assert ordering/timing).
- fal.ai/Replicate limiter honors the concurrency cap: schedule more than the cap simultaneously; assert no more than `cap` run concurrently (track in-flight count).
- Photoroom limiter honors TPS: burst of calls; assert spacing ≥ 1/TPS.
- Limiters are independent: saturating Gemini's limiter does not delay fal.ai calls.

### Live BG-removal adapter via the bg-removal handler (`worker/__tests__/bg-removal.integration.test.ts`)

Setup: real Postgres seeded with Shop (brandCanvasHex), Drop in PROCESSING, Asset in UPLOADED with `r2KeyRaw`. Inject fake matting + Photoroom transports and a fake `sharp`/`putObject`/`signGet` via `__setLiveBgRemovalDeps`. Set `AI_PROVIDER_BG_REMOVAL=live` (others mock). Enqueue bg-removal.

- **Happy path — primary matting succeeds, good mask:** fake matting returns a high-alpha-coverage mask → no Photoroom call → composite onto canvas → `Asset.r2KeyProcessed` set, `Asset.pipelineStatus` walks to `BG_REMOVED`, `Asset.costCents` == matting cost (+ safety 0), exactly one `CreditTransaction` debit. Assert Photoroom transport called 0 times.
- **Photoroom fallback — low-quality mask:** fake matting returns a below-threshold mask → adapter invokes Photoroom → composite uses Photoroom's cutout → `costCents` == matting + Photoroom. Assert Photoroom called once.
- **Photoroom fallback — primary errors 5xx:** matting throws `statusCode: 503` → adapter falls back to Photoroom (does NOT surface a retryable error if Photoroom succeeds) → asset reaches `BG_REMOVED`.
- **Both providers fail (transient):** matting 503 + Photoroom 503 → adapter throws `ProviderError` with `statusCode >= 500` → handler rethrows → BullMQ retries (3 attempts). Assert exactly one `CreditTransaction` after eventual success (idempotency anchor from #13 holds).
- **Permanent 4xx:** matting returns a 4xx content rejection and Photoroom also 4xx → `ProviderError` `statusCode < 500` → handler throws `UnrecoverableError` → asset `FAILED`, `failureReason` set, **no debit**.
- **Brand Canvas image:** Shop has `brandCanvasR2Key` → adapter pulls the canvas image via `signGet` and composites onto it (assert the fake `signGet` was called for the canvas key).
- **Idempotency header:** assert the matting transport received the `${assetId}:bg-removal` idempotency key.
- **Cost accrual:** `Asset.costCents` reflects real returned cost (not the mock's hardcoded 5¢).

### Live VLM adapter via the classify handler (`worker/__tests__/classify.integration.test.ts`)

Setup: Asset in BG_REMOVED with `r2KeyProcessed`, Drop with a `variantSnapshot` of 2+ variants, optional ColorReference rows. Inject fake Gemini + OpenAI transports via `__setLiveVlmDeps`. Set `AI_PROVIDER_VLM=live`. Enqueue classify.

- **Happy path — Gemini high confidence:** fake Gemini returns structured output picking variant[1] with confidence 0.92, role HERO, alt-text → `Binding` created with those `proposed_*`/`final_*`, `reviewState: AUTO_BOUND`, bind-shopify job enqueued. No OpenAI call.
- **Low confidence → PENDING_REVIEW:** Gemini returns confidence 0.5 → `Binding.reviewState: PENDING_REVIEW`, no bind job, asset stays `CLASSIFIED`, Drop stays `PROCESSING`.
- **Gemini outage → OpenAI fallback:** Gemini transport throws (circuit-breaker trip) → adapter calls OpenAI → returns a valid classification → asset reaches CLASSIFIED. Assert OpenAI transport called once.
- **Color reference grounding:** with a ColorReference for the product, assert the adapter passed the swatch (resolved signed URL) into the Gemini request (inspect the fake transport's captured request).
- **Structured-output parse failure:** Gemini returns malformed JSON not matching `responseSchema` → adapter throws `ProviderError` (decide retryable vs permanent; document — likely permanent `statusCode < 500` since a re-call returns the same garbage, unless you treat it as transient model flake → 5xx + retry; pick one).
- **Cost accrual:** `Asset.costCents` reflects token-derived Gemini cost (not the mock's 2¢).
- **Alt-text:** assert the returned `altText` follows the Alt-text Template shape.

### Cross-cutting

- No `console.log` in any adapter, limiter, or idempotency module.
- TypeScript strict: zero `any`, zero `as unknown as X`.
- No raw API keys in logs (grep captured `jobLogger` output for the test keys — use sentinel values like `'GEMINI_TEST_KEY_DO_NOT_LOG'` and assert zero matches).
- `AI_PROVIDER` (and `AI_PROVIDER_*`) read only in `app/lib/ai/index.ts`. Grep: `grep -rn "process.env.AI_PROVIDER" --include="*.ts" app/ worker/ | grep -v "app/lib/ai/index.ts"` returns nothing.
- Adapters never import Prisma or BullMQ. Grep: `grep -rn "@prisma/client\|from 'bullmq'" app/lib/ai/live/` returns nothing.
- The keystone tracer test stays green with `AI_PROVIDER=mock`.

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout. **Strict mode on.** No `any`. No `as unknown as X`.
- Adapters are pure server-side; no Polaris, no React; no Prisma/BullMQ imports.
- Per ADR 0003: Gemini primary, OpenAI fallback **only** on outage — never a default or a router-by-complexity.
- Per ADR 0004: `sharp` is for resize/normalize/composite, NOT matting. The matting is always the serverless model (or Photoroom fallback). Never attempt `sharp`-only thresholding as the matte.
- Per ADR 0008: rate limiters live inside adapters, beneath queue concurrency. Document the interaction.
- Per the byte-handoff rule: the matting model pulls from R2; `sharp`'s composite is the documented local-bytes exception (cutout in, composite out, re-uploaded to R2).
- `pnpm` is the package manager. Use `pnpm add` / `pnpm test:unit` / `pnpm test:integration`.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-15-real-ai-providers-rate-limiting-idempotency`
- Commit only on this branch. Never commit to `main`.
- When done, push and open the PR with `gh pr create --base main --title "Real AI providers (Gemini + fal.ai/Replicate + Photoroom fallback) + rate limiting + idempotency (#15)" --body-file <path-to-pr-body>`. The PR body must include `Closes #15`.
- Do not merge the PR yourself — the human reviews and merges.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:unit app/lib/idempotency` — strict key tests pass.
2. `pnpm test:unit app/lib/ai` — rate-limiter + resolver unit tests pass.
3. `pnpm test:integration worker/__tests__/bg-removal.integration.test.ts` — every live BG-removal case passes (fake transports).
4. `pnpm test:integration worker/__tests__/classify.integration.test.ts` — every live VLM case passes (fake transports).
5. `pnpm test:integration worker/__tests__/pipeline-tracer.integration.test.ts` — the mocked keystone still passes (regression check).
6. `pnpm test:integration` — full integration suite green; nothing else broke.
7. `pnpm test:unit` — full unit suite green.
8. `pnpm typecheck` — clean.
9. `pnpm lint` — passes; no `console.log` survives.
10. **Live smoke (HITL — required before marking done):** with real keys set, run `AI_PROVIDER=live` (or per-stage `AI_PROVIDER_BG_REMOVAL=live AI_PROVIDER_VLM=live AI_PROVIDER_SAFETY=live`) and the worker locally; upload one real apparel photo via the #12 UI; observe in Postgres the asset walks `UPLOADED → BG_REMOVED → CLASSIFIED → BOUND` (bind still via #14's live adapter or mock), `Asset.r2KeyProcessed` populated, `Asset.costCents > 0` and realistic, the composited cutout visible in R2 on the Brand Canvas. Capture the processed image; paste in PR.
11. **Photoroom-fallback smoke (HITL):** feed an image that trips the low-quality-mask heuristic (a hard fabric — sheer/reflective) and observe the Photoroom fallback fire in the logs; cost reflects both providers.
12. **Safety-reject smoke (HITL):** upload an obvious non-apparel image; observe the asset goes straight to `REJECTED` with a `failureReason`, no BG-removal cost, no credit debit.
13. **Golden-set workflow:** trigger `live-golden-set.yml` via `workflow_dispatch`; observe it runs `AI_PROVIDER=live` against the curated set and reports accuracy. Confirm it has no `pull_request` trigger (it must never gate a PR).
14. Greps (must all return nothing):
    - `grep -rn "process.env.AI_PROVIDER" --include="*.ts" app/ worker/ | grep -v "app/lib/ai/index.ts"`
    - `grep -rn "@prisma/client\|from 'bullmq'" app/lib/ai/live/`
    - `grep -rn "console.log" app/lib/ai/ app/lib/idempotency/`
15. **TDD discipline check:** git history shows `keys.test.ts` and `rate-limiting.test.ts` committed *before* their implementations, failing for the right reason first.
16. **No-key-in-logs check:** intentionally log a key, run the test, confirm it catches it, revert.

Document every check in the PR description with output. Numbers, not adjectives.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:

- Did you run a real apparel photo through `AI_PROVIDER=live` and observe a matted cutout composited onto the Brand Canvas, uploaded to R2, with a realistic `Asset.costCents`?
- Did you observe the Photoroom fallback actually fire on a low-quality-mask image (not just unit-asserted)?
- Did you observe the safety classifier reject a non-apparel image **before** any BG-removal cost accrued and with no credit debit?
- Did you observe Gemini return structured output that produced an AUTO_BOUND binding, and a low-confidence response produce PENDING_REVIEW?
- Did you observe the OpenAI fallback engage when you forced a Gemini outage (e.g. a bad key / injected error)?
- Did you grep captured logs for the provider API keys and find zero matches?
- Did you confirm the mocked keystone tracer from #13 still passes unchanged — proving the live adapters slotted into the handlers without touching handler control flow?
- Did you confirm `live-golden-set.yml` has no `pull_request` trigger and never gates a PR?
- Would you bet $100 that flipping `AI_PROVIDER=live` in production processes a real Drop end-to-end (with #14's live bind) without any handler edits?

**This issue is the contract's final proof.** #13 defined the interfaces; #14 swapped Shopify; #15 swaps the three AI providers. If the live adapters don't fit the contracts cleanly — if a worker handler needs a tweak to accommodate a provider quirk — the contract was wrong and the fix belongs in #13, not in a handler hack. No "should work" claims.

## Deliverables

- A PR titled `Real AI providers (Gemini + fal.ai/Replicate + Photoroom fallback) + rate limiting + idempotency (#15)` targeting `main` from the `issue-15-real-ai-providers-rate-limiting-idempotency` branch.
- Files added/changed:
  - `app/lib/idempotency/index.ts` — real `idempotencyKey` (promoted from #13 stub).
  - `app/lib/ai/rate-limit.ts` — per-provider `bottleneck` limiters, env-configured, injectable.
  - `app/lib/ai/live/safety.ts` — `LiveSafetyAdapter`.
  - `app/lib/ai/live/bgRemoval.ts` — `LiveBgRemovalAdapter` (sharp → matting → heuristic → Photoroom fallback → composite → R2 put).
  - `app/lib/ai/live/vlm.ts` — `LiveVlmAdapter` (Gemini primary + OpenAI circuit-breaker fallback).
  - `app/lib/ai/index.ts` — resolver extended with `AI_PROVIDER_SAFETY` / `_BG_REMOVAL` / `_VLM` per-stage overrides; live impls returned; `NotImplementedError` throws removed for the three.
  - `app/lib/ai/errors.ts` — `ProviderError` (with `statusCode`).
  - `app/lib/r2/storage.ts` — `putObject` helper for the composite step (flagged extension).
  - `.env.example` — all new keys + rate-limit + per-stage flags, documented.
  - `package.json` / `pnpm-lock.yaml` — `sharp`, `bottleneck`, Gemini SDK, fal.ai-or-Replicate SDK, OpenAI SDK.
  - `.github/workflows/live-golden-set.yml` — weekly scheduled, `workflow_dispatch`, no `pull_request`.
  - `app/lib/ai/__tests__/golden/` — curated golden-set images + expected outputs.
  - The four test files listed under "Band".
- PR body that includes:
  - Verification command output (items 1–16).
  - The matting provider chosen (fal.ai vs Replicate) and why (latency/cost data).
  - The model chosen (BiRefNet vs BRIA RMBG-2.0) and why.
  - The Photoroom-fallback heuristic (alpha-coverage / edge-entropy threshold) and how you derived it.
  - The safety-check path chosen (Gemini built-in filter vs OpenAI moderation) and the cost reasoning.
  - The Gemini `responseSchema` (paste it) and the OpenAI fallback schema; the circuit-breaker trigger.
  - The cost formulas: matting cost, Photoroom cost, Gemini token-derived cost.
  - The rate-limiter defaults (Gemini RPM, fal.ai/Replicate concurrency, Photoroom TPS) and how they interact with BullMQ queue concurrency.
  - The idempotency story: which providers accept the `{assetId}:{stage}` header; how Gemini's lack of one is mitigated.
  - The byte-path documentation for the `sharp` composite step (the exception to the byte-handoff rule) and the `putObject` extension justification.
  - The `statusCode` convention on `ProviderError` and how it maps to the handlers' retryable/permanent branches.
  - The Fly secrets commands the human must run.
  - Live + Photoroom + safety smoke output and the processed-image screenshots.
- Issue #15's acceptance criteria checkboxes ticked.

## When you're stuck

- The bg-removal handler's retryable check is `err.statusCode >= 500` → your `ProviderError` MUST carry a numeric `statusCode`. Map provider HTTP codes through faithfully; for SDK errors without a clear code, classify network timeouts as 503 (retryable) and content/validation rejections as 422 (permanent). Document the mapping.
- `sharp` and the byte-handoff rule seem to conflict → they don't: the matting *model* pulls from R2 (no Fly bytes), but `sharp` legitimately needs the cutout bytes to composite. Pull the cutout, composite, re-upload via `putObject`. State this clearly; it's a sanctioned exception, not a violation.
- The `processedUrl` vs `processedR2Key` return → the handler persists `processedR2Key` to `Asset.r2KeyProcessed` and re-signs it later; `processedUrl` is a convenience signed URL. Build the key via `processedKey({ shopId, dropId, assetId, extension: 'png' })` — but the adapter doesn't get `shopId/dropId` in its signature. **Derive the processed key from the input raw URL's key**, or extend the adapter to take the key components. Check what `MockBgRemovalAdapter` does (it derives from input) and match — do NOT change the `BgRemovalAdapter` interface without flagging a #13 amendment.
- Gemini `responseSchema` support → use the Gemini SDK's structured-output / JSON-mode with a schema; validate the parsed response with a runtime check (zod is available via the `zod-validation-expert` skill patterns, but confirm zod is a dep first — if not, hand-validate). A schema mismatch is a real failure path, not an assertion.
- The OpenAI circuit-breaker → don't build a full circuit-breaker library; a simple "Gemini threw → try OpenAI once" per-call fallback satisfies ADR 0003 at MVP. Document that sustained-error-rate tripping is deferred.
- The fake transport seam → mirror `app/lib/ai/live/shopifyBind.ts`'s `LiveBindDeps` + `__setLiveBindDeps` exactly. The integration tests inject a fake transport + fake limiter (instant-resolve under fake timers) and assert the requests captured.
- The golden-set workflow filing an issue on failure → use `actions/github-script` or `gh issue create` in a final step gated on `failure()`. Keep it from ever running on PRs by omitting `pull_request` from `on:`.
- Provider SDK choice churns fast → pin exact versions in `package.json`; note in the PR which SDK version you integrated against so a future bump is a deliberate review.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 12–18 bullets:
   - The three live adapter signatures (one line each) confirming they match `app/lib/ai/types.ts` verbatim.
   - The BG-removal pipeline steps (sharp → matting → heuristic → Photoroom → composite → R2 put) and the byte path at each step.
   - The matting provider + model choice and the Photoroom-fallback heuristic threshold.
   - The VLM Gemini `responseSchema` shape and the OpenAI circuit-breaker trigger.
   - The safety-check path (Gemini filter vs OpenAI moderation) and cost reasoning.
   - The `ProviderError.statusCode` convention and how it maps to each handler's retryable/permanent branch.
   - The per-provider rate-limiter config and how it coexists with BullMQ queue concurrency.
   - The idempotency-key derivation and which providers consume it.
   - The resolver per-stage override flags you'll add.
   - The `putObject` R2 extension and its byte-handoff justification.
   - The DI seam shape (`__set*Deps`) for each live adapter.
   - The test file list with case counts per file.
   - The weekly golden-set workflow shape (triggers, secrets, failure handling).
   - Any PRD/ADR ambiguity spotted and how you'll resolve it (ADR wins; flag PRD).
3. Wait for confirmation.
4. **Write `app/lib/idempotency/__tests__/keys.test.ts` first (strict).** Run it, confirm it fails, implement `idempotencyKey`, watch it pass. Commit.
5. Write `app/lib/ai/__tests__/rate-limiting.test.ts`. Implement `app/lib/ai/rate-limit.ts` to green. Commit.
6. Write `worker/__tests__/bg-removal.integration.test.ts` against the DI seam (failing — no live adapter). Implement `LiveBgRemovalAdapter` + `putObject` + resolver override to green, case by case. Commit per case.
7. Write `worker/__tests__/classify.integration.test.ts`. Implement `LiveVlmAdapter` + resolver override to green, case by case. Commit per case.
8. Implement `LiveSafetyAdapter` + resolver override; cover it via the bg-removal handler's safety-reject path. Commit.
9. Run the keystone tracer (`AI_PROVIDER=mock`); confirm still green. Fix any contract drift (flag as #13 amendment if needed).
10. Add the `.github/workflows/live-golden-set.yml` + golden-set fixtures. Trigger via `workflow_dispatch`; confirm no PR trigger.
11. Update `.env.example` + `package.json`; document Fly secrets.
12. Live + Photoroom + safety smoke against real keys. Capture images. Document in PR.
13. Verify, open the PR.
