You are implementing GitHub issue #13 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This issue is **the keystone integration of the project** — the single-photo pipeline tracer that runs an asset from `UPLOADED` all the way to `BOUND` using deterministic mock AI adapters. After this slice, every later AI issue (#14 real Shopify bind, #15 real BG-removal + VLM + Safety) is replacing one mock at a time. **The adapter contract you define here is the contract every real provider has to fit.** Get the interface shape right; the mocks themselves are throwaway. The integration test you write here is the single keystone end-to-end test the whole pipeline regresses against from now on.

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. **Re-read the `tdd:integration-first` workflow section carefully.** This issue is `tdd:integration-first` end-to-end; the keystone test gates the PR.
2. The issue: run `gh issue view 13 -R Horlarmeday/dropshelf`. Read the full body — the `## TDD plan` section names the test file (`worker/__tests__/pipeline-tracer.test.ts`) and the exhaustive key-case list.
3. `docs/prd-mvp.md`:
   - §"Pipeline Processing" (user stories around safety → BG-removal → classify → bind).
   - §"Modules to build → AI Provider Adapters" (the three sibling interfaces + the `AI_PROVIDER` env switch).
   - §"Modules to build → Pipeline Workers" (the "thin glue" rule: pull job, call adapter, persist `Asset.pipelineStatus` and `Asset.costCents`, enqueue next stage).
   - §"State machine summary" (the `PROCESSING → COMPLETED` rule: all assets terminal AND no `PENDING_REVIEW` bindings).
   - §"Pipeline byte handoff" (no upload bytes traverse Fly — the worker hands signed R2 URLs to providers).
   - §"Integration tests → Full pipeline integration with mocked AI" (this is the spec for the keystone test; cover every error path it names).
4. `CONTEXT.md` — §"Job Queue Topology" (the three per-stage queues), §"Pipeline byte handoff" (already covered above), §"Credit Ledger" (debit happens on successful BG-removal; not on safety-reject; not on later failures).
5. `docs/adr/0003-gemini-flash-as-primary-vlm.md` — confirms VLM adapter shape (structured output with confidence). The mock returns deterministic high-confidence by default.
6. `docs/adr/0004-serverless-open-bg-removal.md` — confirms the BG-removal pipeline shape: `sharp` resize → serverless matting → `sharp` composite onto Brand Canvas. The adapter abstracts all three steps as one `remove(imageUrl, canvas)` call so #15 can swap fal.ai/Replicate without changing the worker.
7. `docs/adr/0008-per-stage-bullmq-queues.md` — confirms retry policies (BG-removal/classify: 3 attempts + exponential backoff; bind-shopify: 1 attempt). Idempotency keys come from `{assetId}:{stage}`.
8. `docs/data-model.md`:
   - `Asset.pipelineStatus` enum and the legal transitions encoded in #9's `assetMachine.ts`.
   - `Asset.costCents` field (accrues per stage).
   - `Asset.failureReason` field (string; the worker populates on permanent failure).
   - `Binding` model — the fields the classify worker writes (`proposed_*`, `final_*`, `confidence`, `reviewState`, `altText`) and the field the bind worker writes (`shopifyMediaId`).
   - `Shop.brandCanvasHex` / `Shop.brandCanvasR2Key` — the Brand Canvas inputs the BG-removal adapter consumes.
9. `app/lib/drop-state/`:
   - Public surface to consume: `transitionAsset`, `canTransitionAsset`, `transition`, `canTransition`, `derivedNeedsReview`, `TERMINAL_ASSET_STATES`.
   - Asset events you dispatch: `BG_REMOVAL_STARTED`, `BG_REMOVAL_DONE`, `CLASSIFY_STARTED`, `CLASSIFY_DONE`, `BIND_STARTED`, `BIND_DONE`, `MERCHANT_REJECTED`, `PERMANENT_FAILURE`.
   - Drop events you dispatch: `PIPELINE_DRAINED` (PROCESSING → COMPLETED when all guards pass).
10. `app/lib/credit-ledger/`:
    - Public surface to consume: `applyTransaction`, `computeBalance`.
    - The `BG_REMOVAL_DEBIT` `CreditReason` is the only reason this issue writes (`delta = -1`).
    - **Idempotency:** the debit must fire exactly once per asset per successful BG-removal, even across BullMQ retries. The ledger's `applyTransaction` doesn't enforce idempotency by default; either pass an idempotency-keyed metadata blob and pre-check, or wrap the debit in the same DB transaction that flips `pipelineStatus` to `BG_REMOVED` (the status flip is the natural idempotency anchor — if it's already past `BG_REMOVED`, skip the debit). Pick one and document.
11. `app/lib/queues.ts` — public surface to consume: `enqueueBgRemoval`, `enqueueClassify`, `enqueueBindShopify`, `BgRemovalJobData`, `ClassifyJobData`, `BindShopifyJobData`. **The job-data shapes are already defined; this issue may extend them (e.g., add `dropId` to all three for SSE keying in #16) — extend deliberately and update every enqueue site.**
12. `worker/queues/bg-removal.ts`, `worker/queues/classify.ts`, `worker/queues/bind-shopify.ts` — currently no-op stubs (`return { ok: true, assetId }`). This issue replaces all three bodies with real handlers that call adapters and chain to the next stage.
13. `worker/index.ts` — confirm how the worker process boots Workers and which connection it uses. The keystone test will likely instantiate Workers directly (not boot the full process) for fine-grained control.
14. `app/lib/r2/storage.ts` — public surface to consume: `signedReadUrl` (or whatever the read-side helper is called). The BG-removal adapter receives a signed R2 GET URL for the raw upload; the bind-shopify adapter receives a signed R2 GET URL for the processed cutout. The worker mints these URLs; adapters do not touch R2 directly.
15. `app/lib/shopify-client.ts` — currently a stub (`export {};`). The bind-shopify adapter's `live` implementation is #14's problem; in this issue, the `mock` returns a deterministic fake `shopifyMediaId` and never reaches the real Shopify client. **Do not implement `clientForShop` here.** Add a `// TODO(#14):` comment if you need to reference the eventual factory shape.
16. Confirm issues #7 (BullMQ + Redis), #11 (drop scaffolding + variant snapshot), and #12 (upload step) are merged. This issue picks up where #12 left off (the `bg-removal` job enqueued at completion).

## Band

Issue #13 is labeled `tdd:integration-first`. Follow the `tdd:integration-first` workflow in `AGENTS.md`:

- **Write the keystone integration test first** (`worker/__tests__/pipeline-tracer.test.ts`). Real Postgres + real BullMQ (Redis) + `AI_PROVIDER=mock` swapping every adapter. The test must fail with "adapter contract not implemented" or "handler is a no-op" before any production code lands.
- Implement the adapter contracts + mocks until the happy-path test goes green.
- Layer in each error-path test (low-confidence VLM, transient 5xx retry, persistent 4xx, safety reject, cap-exceeded) one at a time; commit per case.
- Per-adapter unit tests are welcome but not the gate. The integration test is.

The fixture-driven mocks must be deterministic — same input, same output, every run. No `Math.random()`, no `Date.now()` outside of timestamps that go through the test clock. Test flake here means flake in every later AI issue too.

## Scope of this issue (don't exceed it)

What's in scope:

**AI Provider Adapter contracts** at `app/lib/ai/types.ts`:

```ts
export interface BrandCanvas {
  // Resolved from Shop.brandCanvasHex / Shop.brandCanvasR2Key by the worker
  // before calling the adapter. The adapter does not load Shop rows.
  kind: 'hex' | 'image';
  hex?: string;             // when kind === 'hex'
  imageR2Key?: string;      // when kind === 'image'
}

export interface SafetyAdapter {
  classify(imageUrl: string): Promise<{
    allowed: boolean;
    reason?: string;        // populated when allowed === false
    costCents: number;      // accrues to Asset.costCents even on reject
  }>;
}

export interface BgRemovalAdapter {
  remove(imageUrl: string, canvas: BrandCanvas): Promise<{
    processedUrl: string;   // signed R2 GET URL for the composed cutout
    processedR2Key: string; // the worker persists this to Asset.r2KeyProcessed
    costCents: number;
  }>;
}

export interface VlmInput {
  imageUrl: string;                  // signed R2 GET URL for the cutout
  variantTargets: Array<{
    productShopifyId: string;
    variantShopifyId: string;
    productTitle: string;
    color: string;
    size?: string;
    position?: number;
  }>;                                // from Drop.variantSnapshot
  colorReferences?: Array<{
    productShopifyId: string;
    colorLabel: string;
    imageR2Key: string;              // resolved to signed URL by the adapter
  }>;                                // optional ground truth (ADR 0002)
}

export interface VlmAdapter {
  classifyVariant(input: VlmInput): Promise<{
    productShopifyId: string;
    variantShopifyId: string;
    color: string;
    role: 'HERO' | 'GALLERY';
    confidence: number;              // 0..1
    altText: string;                 // SEO alt-text from the same call
    costCents: number;
  }>;
}

export interface BindInput {
  shopId: string;
  processedR2Key: string;            // adapter mints signed read URL itself
  productShopifyId: string;
  variantShopifyId: string;
  role: 'HERO' | 'GALLERY';
  altText: string;
  existingShopifyMediaId?: string;   // idempotency: if set, reconcile not re-bind
}

export interface ShopifyBindAdapter {
  bind(input: BindInput): Promise<{
    shopifyMediaId: string;
    costCents: number;               // 0 for the MVP — Shopify doesn't bill per media
  }>;
}
```

The exact interface above is the contract every future real provider must fit. If you change a field name or signature, you're changing #14's and #15's contract too — flag the change in the PR with reasoning.

**Adapter resolver** at `app/lib/ai/index.ts`:

- `getSafetyAdapter()`, `getBgRemovalAdapter()`, `getVlmAdapter()`, `getShopifyBindAdapter()` — each reads `AI_PROVIDER` (env var; defaults to `'mock'`) and returns the corresponding implementation.
- `AI_PROVIDER=mock` → returns the mock impls from `app/lib/ai/mock/`.
- `AI_PROVIDER=live` → throws `NotImplementedError` for SafetyAdapter, BgRemovalAdapter, VlmAdapter (real impls land in #15) and throws `NotImplementedError` for ShopifyBindAdapter (real impl lands in #14). **Do NOT silently fall back to mock in `live` mode** — explicit failure is safer than a silent test-data ship.
- Single source of resolution; never read `process.env.AI_PROVIDER` outside this module.

**Mock implementations** at `app/lib/ai/mock/`:

- `mock/safety.ts` — `MockSafetyAdapter` returns `{ allowed: true, costCents: 0 }` by default. A module-level `__setSafetyVerdictFor(assetId, verdict)` test helper lets a single test override the response per asset (e.g., to assert the safety-reject path). Resetting between tests is the test's responsibility (expose `__resetSafetyOverrides()`).
- `mock/bgRemoval.ts` — `MockBgRemovalAdapter` returns `{ processedUrl: <fixture>, processedR2Key: <derived from input>, costCents: 5 }`. Test helpers: `__setBgRemovalErrorFor(assetId, error)` (transient or permanent), `__setBgRemovalDelayFor(assetId, ms)`.
- `mock/vlm.ts` — `MockVlmAdapter` defaults to binding to the first variant in `variantTargets` with `confidence: 0.95`, `role: 'HERO'`, `altText: <deterministic from product title + color>`, `costCents: 2`. Test helpers: `__setVlmResponseFor(assetId, partialResponse)` (lets a test override per-asset).
- `mock/shopifyBind.ts` — `MockShopifyBindAdapter` returns `{ shopifyMediaId: 'gid://shopify/MediaImage/mock-<assetId>', costCents: 0 }`. Test helpers: `__setBindErrorFor(assetId, error)`.
- Each mock asserts the input matches the contract (rough shape check) to catch worker-side regressions early.

**Worker handlers** — replace the no-op stubs at `worker/queues/bg-removal.ts`, `worker/queues/classify.ts`, `worker/queues/bind-shopify.ts`:

- **`bg-removal` handler:**
  1. Load `Asset`, its `Drop`, the `Shop`. Resolve `BrandCanvas` from the shop. Mint a signed R2 GET URL for `asset.r2KeyRaw`.
  2. Transition `Asset` to `BG_REMOVING` via `transitionAsset(..., { kind: 'BG_REMOVAL_STARTED' }, ctx)`. (If already past, no-op idempotently.)
  3. Call `getSafetyAdapter().classify(rawUrl)`. Accrue `costCents` to `Asset.costCents` regardless of verdict.
     - If `allowed === false`: transition `Asset` to `REJECTED` via `MERCHANT_REJECTED` (or define a new `SAFETY_REJECTED` event if the existing event vocabulary doesn't fit — flag in PR; if you add one, update `app/lib/drop-state/types.ts` and the asset machine table). Persist `failureReason`. **Do not debit the credit ledger.** Stop.
  4. Call `getBgRemovalAdapter().remove(rawUrl, canvas)`. Accrue `costCents`.
  5. In one DB transaction: set `Asset.r2KeyProcessed`, transition `Asset` to `BG_REMOVED` via `BG_REMOVAL_DONE`, debit 1 credit (`applyTransaction({ shopId, delta: -1, reason: 'BG_REMOVAL_DEBIT', assetId, dropId })`). The status-flip-to-`BG_REMOVED`-already-happened check is the idempotency anchor for the debit — read fresh inside the transaction.
  6. Enqueue the next stage: `enqueueClassify({ assetId, cutoutR2Key: asset.r2KeyProcessed, dropId, shopId })` with `jobId: <assetId>:classify`.

- **`classify` handler:**
  1. Load `Asset`, its `Drop` (for `variantSnapshot`), the `Shop`, the `ColorReference` rows for the scoped products. Mint a signed R2 GET URL for `asset.r2KeyProcessed`.
  2. Transition `Asset` to `CLASSIFYING` via `CLASSIFY_STARTED`.
  3. Call `getVlmAdapter().classifyVariant({ imageUrl, variantTargets, colorReferences })`. Accrue `costCents`.
  4. In one DB transaction: create the `Binding` row with `proposed_* = final_* = <VLM response>`, `confidence`, `altText`, and:
     - `reviewState = 'AUTO_BOUND'` if `confidence >= CONFIDENCE_THRESHOLD` (constant in `app/lib/ai/thresholds.ts`; default `0.80` — flag for #21 to make merchant-configurable later).
     - `reviewState = 'PENDING_REVIEW'` otherwise. **Stop here** — do not enqueue bind-shopify. The bind job is enqueued from the Review-accept flow (#18) for PENDING_REVIEW; from this handler for AUTO_BOUND.
  5. Transition `Asset` to `CLASSIFIED` via `CLASSIFY_DONE`.
  6. If `AUTO_BOUND`: `enqueueBindShopify({ assetId, cutoutR2Key, shopId, productVariantId, dropId })` with `jobId: <assetId>:bind`.

- **`bind-shopify` handler:**
  1. Load `Asset`, `Binding`, `Shop`.
  2. Transition `Asset` to `BINDING_TO_SHOPIFY` via `BIND_STARTED`.
  3. Call `getShopifyBindAdapter().bind({ shopId, processedR2Key, productShopifyId, variantShopifyId, role, altText, existingShopifyMediaId: binding.shopifyMediaId ?? undefined })`. Accrue `costCents`.
  4. In one DB transaction: set `Binding.shopifyMediaId`, transition `Asset` to `BOUND` via `BIND_DONE`.
  5. After the asset transitions to a terminal state, evaluate the Drop: if every asset is terminal (`BOUND | REJECTED | FAILED`) AND no `Binding.reviewState === 'PENDING_REVIEW'` remains, transition the Drop from `PROCESSING → COMPLETED` via `PIPELINE_DRAINED`. **The same check fires from the `bg-removal` handler's reject path and the `classify` handler's PENDING_REVIEW path** — extract to a helper `maybeCompleteDrop(dropId, ctx)` and call from all three handlers.

**Idempotency module** at `app/lib/idempotency/index.ts` (PRD user story 62):

- `idempotencyKey({ assetId, stage }: { assetId: string; stage: 'safety' | 'bg-removal' | 'classify' | 'bind' }): string` — pure function returning `${assetId}:${stage}`.
- The adapter contracts above don't take an idempotency key directly (the live impls in #14/#15 generate it themselves from the input). The mocks ignore it. This module exists as a pure stub now and is consumed by #14 and #15 when they wire real providers.
- **If this is too premature to land here**, leave it as a one-line `// TODO(#14, #15)` stub file and document. The PRD story is satisfied by the BullMQ-level dedup (`jobId = <assetId>:<stage>`) in this issue.

**Thresholds module** at `app/lib/ai/thresholds.ts`:

- `export const VLM_AUTO_BIND_CONFIDENCE = 0.80;` — single source. The classify handler reads this. #21 will turn this into a per-shop setting; for now it's a constant.

**Worker concurrency** — confirm the per-queue defaults in `app/lib/queues.ts` are honored (bg-removal: 10, classify: 5, bind-shopify: 2). No code changes needed if the worker boot in `worker/index.ts` already wires `resolveConcurrency` per queue.

**Pipeline progress events** (PRD story: every stage emits progress events on the internal event bus that #16 consumes). The bus itself lands in #16. **In this issue, emit through a thin abstraction (`worker/lib/events.ts` if it exists, otherwise add) so #16 can replace the in-memory publisher with a real pub/sub without touching handler code.** Don't build the SSE channel; just don't paint #16 into a corner.

**Test file:**

- `worker/__tests__/pipeline-tracer.test.ts` — the keystone integration test. Spins up real Postgres (via `app/lib/test/integration-setup.ts`) and a real BullMQ Worker per queue against real Redis. Sets `AI_PROVIDER=mock`. Walks an asset from `UPLOADED` to `BOUND` and asserts every intermediate state, every cost accrual, every ledger entry, and the final Drop transition.

What's NOT in scope:

- Real fal.ai / Replicate / Gemini / OpenAI / Photoroom integration — that's #15.
- Real Shopify GraphQL `stagedUploadsCreate` + `productVariantAppendMedia` — that's #14.
- The SSE channel and the real-time processing screen — that's #16.
- The Review Queue UI — that's #18.
- The cost-tracker daily reconciliation alert — that's #25 (or whichever issue owns it; do not implement here).
- Per-shop confidence-threshold setting — that's #21.
- Photoroom fallback path — that's #15 (mocks always return success unless a test override forces an error).
- A `clientForShop` factory — that's #14.

If you find yourself implementing the real Shopify client, the real Gemini call, the SSE endpoint, the Review Queue, or per-shop settings, stop. **This issue is "mock adapters + real worker handlers + real ledger debit + real state transitions, end-to-end through Postgres and Redis" — nothing else.**

## Test cases — explicit, PRD/issue-derived (keystone integration suite)

Every case below lives in `worker/__tests__/pipeline-tracer.test.ts` unless noted. Use the integration setup helper for fresh DB state per test; use real BullMQ Workers wired to the same Redis instance the test uses.

### Happy path

- **End-to-end mocked pipeline:**
  1. Seed a `Shop` (with `brandCanvasHex`), a `Drop` in `PROCESSING` with one `Asset` in `UPLOADED` and a `variantSnapshot` containing one variant. Enqueue a `bg-removal` job for the asset.
  2. Boot Workers for `bg-removal`, `classify`, `bind-shopify`. Wait until the asset reaches `BOUND` (poll with timeout; assert within 10s).
  3. Assert:
     - `Asset.pipelineStatus` walked through `UPLOADED → BG_REMOVING → BG_REMOVED → CLASSIFYING → CLASSIFIED → BINDING_TO_SHOPIFY → BOUND` (capture every intermediate state by polling; see "state-transition capture" gotcha).
     - `Asset.r2KeyProcessed` is set.
     - `Asset.costCents` accrued (sum of safety + bg-removal + vlm + bind).
     - Exactly one `CreditTransaction` row with `reason: 'BG_REMOVAL_DEBIT'`, `delta: -1`, `assetId` matching.
     - `Binding` row exists with `reviewState: 'AUTO_BOUND'`, `proposed_*` and `final_*` populated, `shopifyMediaId` starting with `gid://shopify/MediaImage/mock-`.
     - `Drop.state === 'COMPLETED'`.

### Low-confidence VLM

- Override `MockVlmAdapter` for the asset to return `confidence: 0.5`. Enqueue `bg-removal`. Wait until the asset reaches `CLASSIFIED`.
- Assert: `Binding.reviewState === 'PENDING_REVIEW'`; no `bind-shopify` job ever enqueued (assert by `getJob(assetId + ':bind')` returns undefined); `Asset.pipelineStatus === 'CLASSIFIED'` (terminal-ish until the merchant reviews); `Drop.state === 'PROCESSING'` (not COMPLETED — review pending).

### Transient 5xx from BG-removal — retry succeeds

- Override `MockBgRemovalAdapter` to fail with a 5xx on the first call, succeed on the second. (BullMQ retry policy is 3 attempts + backoff per #7.)
- Assert: the asset eventually reaches `BOUND`; **exactly one** `CreditTransaction` row exists (the debit fired once, not per retry); `Asset.pipelineStatus` never lingers at `BG_REMOVING` after success.
- The mechanism: the status-flip-to-`BG_REMOVED` is the natural idempotency anchor (or whichever mechanism you chose; document).

### Persistent 4xx from BG-removal — permanent failure

- Override `MockBgRemovalAdapter` to fail with a non-retryable error on every call (BullMQ semantics for non-retryable: throw a typed `UnrecoverableError` from `bullmq`; confirm the import in #7's helper).
- Assert: asset transitions to `FAILED` (via `PERMANENT_FAILURE`); `Asset.failureReason` populated; **no credit debit** (the debit is gated on successful `BG_REMOVED` flip); the Drop's other assets (seed two — one good, one bad) still complete; `Drop.state === 'COMPLETED'` once both terminal.

### Safety classifier rejects non-apparel

- Override `MockSafetyAdapter` to return `{ allowed: false, reason: 'not_apparel', costCents: 0 }` for the asset.
- Assert: asset transitions to `REJECTED`; **no BG-removal call made** (assert by spy on `MockBgRemovalAdapter.remove`); **no credit debit**; `Asset.costCents === 0`; `Drop.state === 'COMPLETED'` (REJECTED is terminal).

### Cap-exceeded mid-Drop

- Seed a Shop with `creditBalanceCache: 1`. Seed a Drop with 3 assets in `UPLOADED`. Enqueue `bg-removal` for all three.
- The credit ledger should refuse the debit when the balance would go negative. Either:
  - **(a)** the BG-removal handler checks balance before debiting; on insufficient credit, transitions asset to `FAILED` with `failureReason: 'cap_exceeded'` and *also* flags the Drop (add `Drop.flags` JSON or a derived check — see "cap-exceeded Drop flag" gotcha).
  - **(b)** the ledger's `applyTransaction` throws on negative balance and the handler catches and surfaces the same outcome.
- Pick one and document. PRD says "pipeline pauses; Drop is flagged; in-flight jobs complete but no new ones start" — the "pauses" semantics are tricky in BullMQ; for MVP, treat each over-cap asset as a permanent failure (don't pause the queue). The "Drop is flagged" surfaces as a derived UI state in #20.
- Assert: first asset processed → debit succeeds, balance now 0; second asset → debit fails, asset goes to `FAILED` with `cap_exceeded` reason; third asset → same; **no Shopify bind calls fired**; `Drop.state === 'COMPLETED'` (all assets terminal, two failed + one bound).

### Pipeline progress events

- Subscribe to the in-memory event bus (`worker/lib/events.ts`).
- Walk one asset to `BOUND`.
- Assert: at minimum, events fire on each `Asset.pipelineStatus` transition, keyed by `dropId` and carrying `{ assetId, status, costCents }`. #16 will hang the SSE channel off this bus.

### Drop completion guard

- Seed a Drop with two assets: one walks to `BOUND` (high-confidence), one walks to `CLASSIFIED` with `PENDING_REVIEW` binding (low-confidence override).
- Assert: `Drop.state` stays `PROCESSING` (the pending review blocks completion); `derivedNeedsReview(drop, bindings) === true`.

### Cross-cutting

- No `console.log` in any handler or adapter. Use `worker/lib/jobLogger.ts` (already exists per the file listing) for structured logs.
- TypeScript strict: zero `any`, zero `as unknown as X`.
- The state-machine module is imported, not re-implemented. Grep: `grep -r "pipelineStatus = 'BG_REMOVED'" worker/` should return nothing — every write goes through `transitionAsset`.
- The credit-ledger module is imported, not re-implemented. Grep: `grep -r "CreditTransaction" worker/ | grep -v "import"` should return nothing — only `applyTransaction` writes.
- `AI_PROVIDER` is read in exactly one place (`app/lib/ai/index.ts`). Grep: `grep -r "AI_PROVIDER" --include="*.ts" app/ worker/ | grep -v "app/lib/ai/index.ts"` should return nothing.

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout. **Strict mode on.** No `any`. No `as unknown as X`.
- The worker handlers and adapters are pure server-side; no Polaris, no React.
- Adapter modules never import Prisma or BullMQ directly — they take inputs, return outputs. The worker is the only seam that talks to DB + queue.
- The mock adapters live alongside the live adapters under `app/lib/ai/`; they are real production code (the test harness uses them), not test fixtures. The test-only override hooks (`__setVlmResponseFor`, etc.) are exported but prefixed `__` to mark them.
- Per ADR 0008, `bind-shopify` is `attempts: 1` (no auto-retry on Shopify mutations). The handler catches the failure, transitions to `FAILED`, and surfaces in the Review Queue for manual reconciliation.
- Per ADR 0003/0004, the adapter interfaces hide all provider-specific concerns (request shape, auth, throttling). The worker is provider-agnostic.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-13-pipeline-tracer-mock-ai-adapters`
- Commit only on this branch. Never commit to `main`.
- When done, push and open the PR with `gh pr create --base main --title "Pipeline tracer: mock AI adapters end-to-end (bg-removal → classify → bind) (#13)" --body-file <path-to-pr-body>`. The PR body must include `Closes #13`.
- Do not merge the PR yourself — the human reviews and merges.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:integration worker/__tests__/pipeline-tracer.test.ts` — every keystone case passes.
2. `pnpm test:unit app/lib/ai` — adapter resolver + mock unit tests pass.
3. `pnpm test:integration` — the full integration suite is green; nothing else broke.
4. `pnpm test:unit` — full unit suite green.
5. Boot the worker locally with `AI_PROVIDER=mock` (default), then trigger an upload via #12's UI; observe in Postgres that an asset walks from `UPLOADED` to `BOUND` end-to-end without manual intervention. Inspect:
   - `Asset.pipelineStatus = 'BOUND'`
   - `Asset.r2KeyProcessed` populated
   - `Asset.costCents > 0`
   - `Binding` row with `shopifyMediaId` starting `gid://shopify/MediaImage/mock-`
   - `CreditTransaction` row with `reason = 'BG_REMOVAL_DEBIT'`, `delta = -1`
   - `Drop.state = 'COMPLETED'`
6. Set `AI_PROVIDER=live` and boot the worker; observe `NotImplementedError` thrown when a job runs (this is the contract — live impls land in #14/#15).
7. TypeScript: `pnpm typecheck` is clean.
8. Lint: `pnpm lint` passes. No `console.log` survives.
9. Greps (must all return nothing):
   - `grep -rn "pipelineStatus *= *'" worker/` — no direct writes; everything goes through `transitionAsset`.
   - `grep -rn "from 'bullmq'" app/lib/ai/` — adapters never import BullMQ.
   - `grep -rn "@prisma/client" app/lib/ai/` — adapters never import Prisma.
   - `grep -rn "process.env.AI_PROVIDER" --include="*.ts" app/ worker/ | grep -v "app/lib/ai/index.ts"` — single read-site.
10. **TDD discipline check:** the git history shows `worker/__tests__/pipeline-tracer.test.ts` committed *before* any handler implementation. The earliest test commit fails for the right reason (handler is a no-op / adapter throws); subsequent commits make it green case-by-case.
11. The `idempotencyKey` / BullMQ dedup story is documented in the PR: which mechanism prevents the BG-removal debit from firing twice on a retry, and the corresponding test that proves it (the "transient 5xx → retry succeeds" case must assert exactly one `CreditTransaction` row).
12. The "where the bind job is enqueued" decision is documented: AUTO_BOUND → from `classify` handler; PENDING_REVIEW → deferred to #18's Review-accept handler. This issue's keystone test covers the AUTO_BOUND path only; the PENDING_REVIEW path's bind enqueue is #18's responsibility.

Document every check in the PR description with output. Numbers, not adjectives.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:

- Did you run the keystone integration test against real Postgres + real Redis + mocked adapters and observe an asset walk to `BOUND` end-to-end?
- Did you observe **exactly one** `CreditTransaction` row in the retry-after-5xx case, proving the debit is idempotent?
- Did you observe **zero** credit debit in the safety-reject case and the persistent-4xx case?
- Did you observe `Drop.state` transition to `COMPLETED` only after every asset is terminal AND no `PENDING_REVIEW` bindings remain?
- Did you observe the low-confidence path leave the asset at `CLASSIFIED` with `PENDING_REVIEW` and **no bind job in the queue**?
- Did you confirm `AI_PROVIDER=live` throws `NotImplementedError` rather than falling back to mock?
- Would you bet $100 that #14 (real Shopify bind) can drop in a `LiveShopifyBindAdapter` that satisfies the `ShopifyBindAdapter` interface and have the keystone test pass against a Shopify dev store without changing a line of the bind-shopify handler?
- Would you bet $100 that #15 (real BG-removal + VLM + Safety) can drop in `LiveSafetyAdapter`, `LiveBgRemovalAdapter`, `LiveVlmAdapter` and have the keystone test pass against real providers without changing a line of any handler?

**This issue is the contract.** Every later AI issue is a single-adapter swap. If the interfaces are wrong, every later issue has to renegotiate them. No "should work" claims.

## Deliverables

- A PR titled `Pipeline tracer: mock AI adapters end-to-end (bg-removal → classify → bind) (#13)` targeting `main` from the `issue-13-pipeline-tracer-mock-ai-adapters` branch.
- Files added/changed:
  - `app/lib/ai/types.ts` — the four adapter interfaces, `BrandCanvas`, `VlmInput`, `BindInput`.
  - `app/lib/ai/index.ts` — the resolver.
  - `app/lib/ai/mock/safety.ts`, `mock/bgRemoval.ts`, `mock/vlm.ts`, `mock/shopifyBind.ts` — deterministic mock impls with test-override hooks.
  - `app/lib/ai/thresholds.ts` — `VLM_AUTO_BIND_CONFIDENCE`.
  - `app/lib/ai/errors.ts` — `NotImplementedError` and any other typed errors.
  - `app/lib/idempotency/index.ts` — pure `idempotencyKey` helper (or stubbed `// TODO`).
  - `worker/queues/bg-removal.ts`, `worker/queues/classify.ts`, `worker/queues/bind-shopify.ts` — real handlers replacing the no-op stubs.
  - `worker/lib/maybeCompleteDrop.ts` — the shared drop-completion helper.
  - `worker/lib/events.ts` — extended (if it exists) or added to publish per-stage progress events; the keystone test asserts events fire.
  - Possibly extended fields on `BgRemovalJobData`/`ClassifyJobData`/`BindShopifyJobData` in `app/lib/queues.ts` to carry `dropId` and `shopId` consistently. Update every enqueue call site if so.
  - `worker/__tests__/pipeline-tracer.test.ts` — the keystone integration test covering every case above.
- PR body that includes:
  - Verification command output (items 1–12).
  - The idempotency mechanism for the BG-removal debit (status-flip-as-anchor vs ledger-side key) and the test that proves it.
  - The decision on where the bind job gets enqueued (classify handler for AUTO_BOUND only; #18 owns the PENDING_REVIEW path).
  - The decision on the cap-exceeded "pause" semantics (per-asset FAILED with `cap_exceeded` reason; no actual queue pause at MVP).
  - The decision on whether a new asset-machine event (`SAFETY_REJECTED`) was needed; if so, the addendum to #9's event vocabulary and the migration to `app/lib/drop-state/types.ts`.
  - The adapter contract — paste the final interfaces verbatim. #14 and #15 will quote them.
  - The "what `AI_PROVIDER=live` does today" note: throws `NotImplementedError` for every adapter.
- Issue #13's acceptance criteria checkboxes ticked.

## When you're stuck

- The asset state machine doesn't have a `SAFETY_REJECTED` event → check `app/lib/drop-state/types.ts`. If the existing `MERCHANT_REJECTED` carries the wrong semantics (the merchant didn't reject — the safety classifier did), add a new event kind. Update the asset machine table to allow `BG_REMOVING → REJECTED` on `SAFETY_REJECTED`. Flag the addition in the PR.
- The credit ledger's `applyTransaction` doesn't take an idempotency key → use the status-flip-to-`BG_REMOVED` as the natural anchor: inside the same Prisma transaction, check the current `pipelineStatus`; if it's already `BG_REMOVED` or beyond, skip the debit (a retry is replaying a successful run). Document.
- BullMQ's `UnrecoverableError` import path → confirm with the BullMQ docs (it's `import { UnrecoverableError } from 'bullmq'` as of v5; verify against the version in `package.json`). Throwing this from a handler skips retries.
- The "state-transition capture" for the test → polling the DB and checking `pipelineStatus` won't catch intermediate states between two fast transitions. Either subscribe to the event bus (`worker/lib/events.ts`) and capture every event, or add a per-asset `pipelineStatusHistory` audit table (out of scope here; use the event bus). The test asserts the *set* of states visited, not the exact ordering of the rapid transitions.
- The `Drop.state === 'COMPLETED'` check after every asset finishes is racy if multiple handlers try simultaneously → wrap the `maybeCompleteDrop` helper in `SELECT ... FOR UPDATE` (advisory lock on `dropId`) or use Postgres `pg_advisory_xact_lock`. Document the choice.
- The worker test setup → `app/lib/test/integration-setup.ts` handles Postgres. For BullMQ, the test must boot real Workers (`new Worker(name, processor, { connection })`) and `await worker.close()` in teardown. Tests must not share a connection between BullMQ Worker and the test's IORedis client (BullMQ's blocking commands deadlock shared clients per the `app/lib/queues.ts` comments).
- The `Asset.r2KeyProcessed` field schema check → confirm it exists in `prisma/schema.prisma` (it does per the data-model read). If not, add a migration in this issue; flag in PR.
- The mock VLM "first variant of the first scoped Product" default — confirm the `Drop.variantSnapshot` structure matches what the mock reads. The snapshot's shape is `[{ productId, variantId, productTitle, color, size, position }]` per #11. The mock reads `variantTargets[0]`.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 12–18 bullets:
   - The four adapter interfaces (paste each signature in one line).
   - The mock test-override hooks (one line per adapter).
   - The three handler flows (bg-removal, classify, bind-shopify) in 3–4 bullets each, including the DB-transactional units.
   - The credit-debit idempotency mechanism you chose and why.
   - The asset-machine event vocabulary you'll dispatch (and any new event you'll add, e.g. `SAFETY_REJECTED`).
   - The Drop-completion guard's lock strategy.
   - The cap-exceeded handling decision (per-asset FAILED vs queue pause).
   - The where-to-enqueue-bind decision (classify for AUTO_BOUND; #18 for PENDING_REVIEW).
   - The job-data shape extensions you'll make in `app/lib/queues.ts` (e.g., adding `dropId`).
   - The keystone test case list (count per scenario).
   - Any PRD/data-model ambiguity you spotted and how you plan to resolve it.
3. Wait for confirmation.
4. **Write the keystone integration test first.** Run it. Confirm it fails for the right reason (handlers no-op; adapters not implemented). Commit the test.
5. Add `app/lib/ai/types.ts`, `index.ts`, mocks, thresholds. Commit per logical chunk.
6. Implement the `bg-removal` handler. Run the happy-path test. Commit when green.
7. Implement the `classify` handler. Run happy-path + low-confidence. Commit.
8. Implement the `bind-shopify` handler + `maybeCompleteDrop`. Run the full happy-path. Commit.
9. Layer in each error-path test (safety reject, transient 5xx, persistent 4xx, cap-exceeded). Commit per case.
10. Wire the event bus extension. Add the events test. Commit.
11. Manual smoke against a real upload flow from #12. Document in PR.
12. Verify, open the PR.
