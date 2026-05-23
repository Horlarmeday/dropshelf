You are implementing GitHub issue #14 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This issue is **the seam between mock and reality on the Shopify side**. After this slice, a real dev-store Product receives real images bound to its variants via the Shopify Admin GraphQL API. This is the first real outbound call to Shopify from a worker process — every later Shopify-touching worker (write-back operations, webhook reconciliation, product-sync) reuses the `clientForShop(shopId)` factory you build here. **The factory contract is load-bearing for every future worker → Shopify call site.** Get the auth + throttle + retry middleware right; the bind logic is the easy part.

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. **Re-read the `tdd:integration-first` workflow section carefully.** This issue is `tdd:integration-first`; the bind-shopify worker tests gate the PR. Live Shopify calls are smoke-tested manually, not in CI.
2. The issue: run `gh issue view 14 -R Horlarmeday/dropshelf`. Read the full body — the `## TDD plan` section names the test files (`app/lib/shopify/__tests__/clientForShop.test.ts`, `worker/__tests__/bind-shopify.test.ts`) and the exhaustive key-case list. Pay special attention to "tokens never appear in BullMQ job payloads or logs" — that's a hard security constraint.
3. The blocker: `gh issue view 13 -R Horlarmeday/dropshelf` and `docs/prompts/issue_13.md`. **#13 must be merged first.** This issue replaces the `MockShopifyBindAdapter` with the live impl; the contract is whatever #13 shipped at `app/lib/ai/types.ts`.
4. `docs/prd-mvp.md`:
   - §"Modules to build → Shopify Client Factory" — the canonical spec: "reads the offline access token from `Session`, configures a GraphQL client with retry middleware and cost throttling, returns it. Workers never read `Session` directly. Missing/expired token → typed error → worker marks Drop as `needs_reauth`. Tokens never appear in job payloads or logs."
   - §"Modules to build → Rate Limiting" — `bottleneck` wrappers + Shopify cost-aware self-throttle reading `extensions.cost.throttleStatus`.
   - §"Pipeline byte handoff" — Shopify pulls bytes from R2 via `stagedUploadsCreate`; bytes never traverse Fly.
   - §"Modules covered by tests → Shopify Bind worker" — the test spec.
5. `CONTEXT.md` — §"Shopify Auth" (offline token storage on `Session`), §"Pipeline byte handoff" (already covered), §"Job Queue Topology" (bind-shopify is `attempts: 1` per ADR 0008 — no auto-retry on Shopify mutations).
6. `docs/adr/0008-per-stage-bullmq-queues.md` — confirms bind-shopify is single-attempt by design; the worker catches Shopify failures and surfaces them to the Review Queue rather than blindly retrying.
7. `docs/data-model.md`:
   - `Session` table fields: `id`, `shop`, `accessToken`, `expires`, `refreshToken`, `refreshTokenExpires`, `scope`. Offline tokens have `isOnline = false`.
   - `Binding.shopifyMediaId` — the idempotency anchor for this worker.
   - `Asset.r2KeyProcessed` — the cutout the bind reads (mints signed R2 URL, hands to Shopify).
   - `Drop.state` and the "needs_reauth" derived UI state (no DB field — it's derived from "drop in PROCESSING with assets failing on `MissingShopAuthError`" or similar; flag if you add an explicit field).
8. Shopify Admin GraphQL API docs (use the `shopify-dev-mcp` tools if available — `mcp__shopify-dev-mcp__search_docs_chunks`, `mcp__shopify-dev-mcp__introspect_graphql_schema`):
   - `stagedUploadsCreate` mutation — request shape, response shape (`stagedTargets` with `url`, `resourceUrl`, `parameters`).
   - `productCreateMedia` mutation — for uploading media bound to a Product.
   - `productVariantAppendMedia` mutation — for attaching existing media to a specific variant (used for HERO role).
   - `extensions.cost.throttleStatus` — the response extension shape: `maximumAvailable`, `currentlyAvailable`, `restoreRate`. Self-throttle when `currentlyAvailable < safetyMargin`.
   - Confirm the "HERO is variant featured image, GALLERY is product media gallery" semantics: HERO uses `productVariantAppendMedia` (which appends media to a variant); GALLERY uses `productCreateMedia` only (media lands on the Product, available across variants). **Verify with the docs**; the API surfaces around variant-vs-product media have shifted in recent Shopify versions.
   - `media(id: ID)` query for the idempotency check: given a known `shopifyMediaId`, query Shopify to confirm the media still exists before attempting a re-bind.
9. `@shopify/shopify-api` (or whichever Shopify SDK is in `package.json`) — confirm the supported transport. The app uses GraphQL Admin; check `package.json` for the exact dependency and version.
10. `app/lib/shopify-client.ts` — currently a one-line stub (`export {};`). This issue fully implements it.
11. `app/lib/ai/types.ts` — the `ShopifyBindAdapter` contract from #13:
    ```ts
    interface ShopifyBindAdapter {
      bind(input: BindInput): Promise<{
        shopifyMediaId: string;
        costCents: number;
      }>;
    }
    interface BindInput {
      shopId: string;
      processedR2Key: string;
      productShopifyId: string;
      variantShopifyId: string;
      role: 'HERO' | 'GALLERY';
      altText: string;
      existingShopifyMediaId?: string;
    }
    ```
    This issue ships `LiveShopifyBindAdapter` implementing this exact interface. **Do not change the contract.** If you must, that's a #13 amendment and you have to update the keystone test there.
12. `app/lib/ai/mock/shopifyBind.ts` — the mock from #13. Read it to understand the cost-zero "always succeeds" baseline; the live impl matches in success shape but does real network I/O.
13. `app/lib/ai/index.ts` — the resolver from #13. After this issue:
    - `AI_PROVIDER=mock` → returns `MockShopifyBindAdapter` (unchanged).
    - `AI_PROVIDER=live` → returns `LiveShopifyBindAdapter` (this issue). Safety/BgRemoval/Vlm still throw `NotImplementedError` (those are #15).
14. `app/lib/r2/storage.ts` — public surface to consume: `signedReadUrl({ key, expiresSeconds })`. The live bind adapter mints a short-lived signed URL (recommend 10-minute TTL — Shopify's `stagedUploadsCreate` typically pulls within seconds; pad for cold-start clock skew) for the processed cutout and hands it to Shopify.
15. `worker/queues/bind-shopify.ts` — the handler from #13. Already calls `getShopifyBindAdapter().bind(...)` through the resolver. This issue only changes which adapter the resolver returns when `AI_PROVIDER=live`. **Do not modify the handler unless you discover a contract mismatch with the live adapter (then flag in PR).**
16. `worker/__tests__/pipeline-tracer.test.ts` — the keystone test from #13. It runs with `AI_PROVIDER=mock`. **It must continue passing unchanged** — this issue does not regress the mock tracer. CI keeps the mocked tracer as the gate; live Shopify is HITL.
17. Confirm issue #13 is merged. This issue stands on it.

## Band

Issue #14 is labeled `tdd:integration-first`. Follow the `tdd:integration-first` workflow in `AGENTS.md`:

- **Write the `clientForShop` integration test first** (`app/lib/shopify/__tests__/clientForShop.test.ts`). Real Postgres for `Session` storage. The Shopify GraphQL client is mocked at the transport level (a fixture-driven fake that returns shaped responses). Confirm the factory reads the right token, attaches the right headers, surfaces typed errors on missing/expired tokens.
- **Write the `bind-shopify` worker integration test next** (`worker/__tests__/bind-shopify.test.ts`). Real Postgres + the same fixture-driven transport fake. Walk an asset through the bind: assert `stagedUploadsCreate` → `productCreateMedia` → `productVariantAppendMedia` (for HERO) call sequence; assert `Binding.shopifyMediaId` persists; assert idempotency on retry.
- Implement until both suites pass.
- The keystone tracer test (#13) must remain green at every commit.
- **Smoke test (HITL):** one real round-trip against a dev partner store, documented in the PR with screenshots of the bound media in the Shopify admin. Not a CI gate.

Mocking discipline: do NOT mock the `clientForShop` factory in the worker test. Mock the underlying GraphQL transport. The factory's job is to assemble the client correctly — that's worth testing for real. If you mock the factory, you'd be asserting the worker calls something you stubbed, which is circular.

## Scope of this issue (don't exceed it)

What's in scope:

**`clientForShop(shopId)` factory** at `app/lib/shopify-client.ts`:

```ts
export class MissingShopAuthError extends Error {
  constructor(public readonly shopId: string, public readonly reason: 'no_session' | 'token_expired' | 'refresh_failed') {
    super(`Shop ${shopId}: ${reason}`);
    this.name = 'MissingShopAuthError';
  }
}

export interface ShopifyAdminClient {
  query<T>(query: string, variables?: Record<string, unknown>): Promise<{
    data: T;
    extensions?: { cost?: ShopifyCostExtension };
  }>;
  mutate<T>(mutation: string, variables?: Record<string, unknown>): Promise<{
    data: T;
    extensions?: { cost?: ShopifyCostExtension };
  }>;
}

export interface ShopifyCostExtension {
  requestedQueryCost: number;
  actualQueryCost: number;
  throttleStatus: {
    maximumAvailable: number;
    currentlyAvailable: number;
    restoreRate: number;
  };
}

export async function clientForShop(shopId: string): Promise<ShopifyAdminClient>;
```

The factory:

1. Loads the `Shop` row to resolve `shopifyDomain` (the actual `myshopify.com` host) from `shopId` (the internal CUID).
2. Queries the `Session` table for the offline session: `where: { shop: shopifyDomain, isOnline: false }`, ordered by `expires` desc, take 1. (Shopify writes a new Session row on every OAuth dance; offline sessions don't expire on a fixed clock but can be revoked.)
3. If no session row exists → throws `MissingShopAuthError(shopId, 'no_session')`.
4. If `session.expires` is set and in the past → attempt refresh using `refreshToken` if `refreshTokenExpires` is in the future; on failure throws `MissingShopAuthError(shopId, 'token_expired')` or `MissingShopAuthError(shopId, 'refresh_failed')`. (Offline tokens generally don't expire; this branch is defensive.)
5. Builds a GraphQL client (use whatever the project's `@shopify/shopify-api` version exposes — `shopify.clients.Graphql` typically — or a thin custom client around `fetch` with the right headers). Wires:
   - `X-Shopify-Access-Token: <accessToken>` header.
   - Endpoint: `https://<shopifyDomain>/admin/api/<API_VERSION>/graphql.json` where `API_VERSION` is whatever's in `shopify.app.toml` (read once, cached). **Do not hardcode the version in this module.**
6. Wraps the client with:
   - **Cost-aware throttle middleware:** before every call, check the last-seen `throttleStatus.currentlyAvailable`; if below `THROTTLE_SAFETY_MARGIN` (constant; default `100` — the safety floor below the typical 1000-point Admin API bucket), `await` until `currentlyAvailable >= safetyMargin + estimatedCallCost` based on `restoreRate`. After every call, update the cached `throttleStatus` from the response. **Cache is keyed by `shopId`** — different shops have independent buckets.
   - **Retry middleware:** on transient errors (`5xx`, `429`, `THROTTLED` GraphQL `userErrors`), retry with exponential backoff (base 500ms, max 3 attempts). On permanent errors (`4xx` other than 429, `userErrors` other than throttle), surface to the caller.
   - **Token redaction in logs:** any log line that touches the client must redact the access token. Build a logger wrapper that filters `accessToken` / `X-Shopify-Access-Token` from logged objects. **No raw token strings in BullMQ job data, no raw tokens in `worker/lib/jobLogger.ts` output.**
7. Returns the wrapped client.

**`LiveShopifyBindAdapter`** at `app/lib/ai/live/shopifyBind.ts`:

The adapter implements the `ShopifyBindAdapter` interface from #13. It:

1. Loads the `clientForShop(input.shopId)` (one client per call — the factory caches internally if it wants to; the adapter doesn't try to be clever).
2. **Idempotency precheck:** if `input.existingShopifyMediaId` is set, query Shopify with `media(id: $id)` for that media. If it exists, return `{ shopifyMediaId: input.existingShopifyMediaId, costCents: 0 }` immediately. (This is the retry-safety path: a previous attempt succeeded but the worker died before persisting; on replay, we reconcile rather than re-bind.)
3. **Stage the upload:**
   - Call `r2.signedReadUrl({ key: input.processedR2Key, expiresSeconds: 600 })` to get a public-by-token URL Shopify can pull from.
   - Call `stagedUploadsCreate` with `{ resource: IMAGE, filename: <derived from R2 key>, mimeType: 'image/png', httpMethod: 'POST' }`. **Or** — and this is the variant the PRD/issue uses — `httpMethod: 'PUT'` with `source: <signed R2 URL>` so Shopify pulls directly from R2. **Verify with shopify-dev-mcp** which pattern is supported; the "pull from R2" path may require `httpMethod: PUT` and a `source` parameter, or it may require a two-step (1) get staged target, (2) tell Shopify "fetch from this URL" mutation. Document the exact wire calls in the PR.
   - Capture the `resourceUrl` from the staged target — that's the Shopify-internal handle for the bytes.
4. **Create the media on the Product:**
   - Call `productCreateMedia` with `{ productId: input.productShopifyId, media: [{ alt: input.altText, mediaContentType: IMAGE, originalSource: <resourceUrl> }] }`.
   - Capture the `Media.id` from the response. **Wait for `MediaImage.status === READY`** if the response indicates async processing — poll with backoff up to a budgeted timeout (e.g., 30 seconds). On timeout, throw a typed error that the worker catches.
   - If `userErrors.length > 0`, throw a typed `ShopifyBindError` with the error details.
5. **Attach to variant for HERO role:**
   - If `input.role === 'HERO'`: call `productVariantAppendMedia` (or equivalent — confirm the exact mutation name with shopify-dev-mcp; the variant-image API has moved across versions) with `{ productId, variantMedia: [{ variantId: input.variantShopifyId, mediaIds: [mediaId] }] }`.
   - If `input.role === 'GALLERY'`: no additional call. The media is on the Product's gallery, shared across variants.
6. Return `{ shopifyMediaId: mediaId, costCents: 0 }`. (Shopify doesn't bill per media for MVP; if a future surface adds a metered cost, propagate via `extensions.cost` calculation.)

**Worker integration with `MissingShopAuthError`:**

The `bind-shopify` handler from #13 catches `MissingShopAuthError`:

1. Sets `Asset.failureReason = 'needs_reauth'`.
2. Transitions `Asset` to `FAILED` via `PERMANENT_FAILURE`.
3. **Does NOT call `maybeCompleteDrop`** for this asset's drop — leave the Drop in `PROCESSING` so the UI can surface the "needs reauth" affordance. (Or: complete the drop anyway and let the UI compute "needs reauth" from any asset's `failureReason`. Pick one and document — the PRD says "marks Drop as needs_reauth", which reads as the latter.)
4. The derived "needs reauth" UI state is computed from `Asset.failureReason === 'needs_reauth'` aggregated to the Drop. Confirm with #20's owner; this issue ships only the worker-side flag.

**The "tokens never in payloads or logs" assertion:**

This is a hard test, not a code review note:

- Spy on every BullMQ job's `.data` and assert `JSON.stringify(data)` contains no `Session.accessToken` substring.
- Spy on every `jobLogger` call and assert no log entry contains the access token. Use a test access token like `'shpat_test_DO_NOT_LOG_THIS'` and grep for it in captured logs.
- Both assertions live in `worker/__tests__/bind-shopify.test.ts`.

**Test files:**

- `app/lib/shopify/__tests__/clientForShop.test.ts` — integration tests for the factory. Real Postgres for `Session` storage. Fixture-driven fake GraphQL transport.
- `worker/__tests__/bind-shopify.test.ts` — integration tests for the worker + live adapter. Real Postgres + same fake transport. Covers the live bind path end-to-end.
- The mocked tracer (`worker/__tests__/pipeline-tracer.test.ts` from #13) must remain green. Run it after every commit.

What's NOT in scope:

- Real fal.ai / Replicate / Gemini integration — that's #15.
- The "needs reauth" UI affordance on the Drop summary — that's #20 (this issue ships the flag the UI reads).
- A re-OAuth-from-the-UI flow — that's the auth issue (#3 or wherever the OAuth callback lives). This issue assumes the merchant must re-install the app via the existing Shopify auth flow.
- `products/update` webhook handling — that's a future issue.
- Shopify Bulk Operations API — not used at MVP (per-photo binding is fast enough at the SLO).
- Photoroom fallback for bg-removal — #15.
- Per-shop cost-throttle safety-margin tuning — constant for now.
- A goroutine/queue-level pause when a shop hits `needs_reauth` for *every* asset — the per-asset `FAILED + needs_reauth` flag is enough at MVP; the queue keeps draining and every asset fails the same way (predictable, observable).

If you find yourself implementing real Gemini/fal.ai, the re-OAuth UI, or webhook reconciliation, stop. **This issue is "real Shopify client + real bind adapter + idempotency + throttling + missing-auth error path" — nothing else.**

## Test cases — explicit, PRD/issue-derived

### `clientForShop` (`app/lib/shopify/__tests__/clientForShop.test.ts`)

- **Reads the offline access token:** seed a `Shop` and a `Session` row with `isOnline: false`, `accessToken: 'shpat_test_abc'`, `expires: null`. Call `clientForShop(shopId)`. Issue a query via the returned client. Assert the request carried `X-Shopify-Access-Token: shpat_test_abc`.
- **Missing session → typed error:** seed a `Shop`, no `Session`. Call `clientForShop(shopId)`. Assert `MissingShopAuthError` with `reason: 'no_session'`.
- **Expired session without refresh → typed error:** seed a `Session` with `expires` in the past and no `refreshToken`. Assert `MissingShopAuthError` with `reason: 'token_expired'`.
- **Expired session with successful refresh:** seed a `Session` with `expires` in the past, valid `refreshToken`. Stub the refresh transport to return a fresh `accessToken`. Assert the returned client uses the refreshed token; assert the `Session` row is updated with the new token + new `expires`.
- **Expired session with failed refresh:** same setup but stub the refresh transport to 401. Assert `MissingShopAuthError` with `reason: 'refresh_failed'`.
- **Shopify domain resolution:** seed `Shop.shopifyDomain = 'cool-merch.myshopify.com'`. Issue a query. Assert the endpoint URL targets `cool-merch.myshopify.com`.
- **Cost-aware throttle:** mock the transport to return `extensions.cost.throttleStatus = { currentlyAvailable: 50, restoreRate: 50, maximumAvailable: 1000 }` (below the 100 safety margin). Issue a second call back-to-back. Assert the second call waits (measure elapsed time; should be ≥ 1 second for restoreRate 50 to refill 50 points). Assert the second call eventually succeeds.
- **Throttle cache is per-shop:** issue calls for two different shops; the throttle state for shop A does not delay shop B's calls.
- **Transient 5xx retry:** transport fails with 500 on first call, succeeds on second. Assert the client retries and the final result is the success response. Assert exactly 2 transport calls.
- **`THROTTLED` GraphQL userError retry:** transport returns a 200 with `userErrors: [{ code: 'THROTTLED' }]`. Assert retry. Assert success on the second call.
- **Permanent 4xx surfaces:** transport returns 401 with `{ errors: [{ message: 'Unauthorized' }] }`. Assert the client does NOT retry. Assert the error propagates to the caller (caller decides to throw `MissingShopAuthError` or `ShopifyBindError`).
- **Token redaction in logs:** issue a call that logs the request via the jobLogger wrapper. Capture log output. Assert no log line contains the token substring (`'shpat_test_'`).

### `bind-shopify` worker + live adapter (`worker/__tests__/bind-shopify.test.ts`)

Setup for these tests: real Postgres seeded with a `Shop`, `Session` (offline, valid token), `Drop` in `PROCESSING`, `Asset` in `CLASSIFIED` (cutout in R2 — use a fake R2 module or the integration test's R2 stub), `Binding` in `AUTO_BOUND` with `proposed_*` / `final_*` populated, no `shopifyMediaId`. Set `AI_PROVIDER=live`. Enqueue a `bind-shopify` job.

- **Happy path — HERO role:**
  - Transport receives `stagedUploadsCreate` with `resource: IMAGE` and `source` matching the signed R2 URL.
  - Transport receives `productCreateMedia` with the staged target's `resourceUrl` as `originalSource`.
  - Transport receives `productVariantAppendMedia` (or equivalent) with `variantId: <binding.finalVariantShopifyId>` and `mediaIds: [<created media id>]`.
  - DB: `Binding.shopifyMediaId` set; `Asset.pipelineStatus === 'BOUND'`.
- **Happy path — GALLERY role:**
  - Transport receives `stagedUploadsCreate` and `productCreateMedia`.
  - **No** `productVariantAppendMedia` call (assert by spy: that mutation count === 0).
  - DB: same as above.
- **Idempotency — `existingShopifyMediaId` is set, Shopify confirms media exists:**
  - Re-enqueue a bind job for an asset whose `Binding.shopifyMediaId` is already set.
  - Transport receives the `media(id: $id)` query and returns the media.
  - **Zero** `stagedUploadsCreate`, `productCreateMedia`, `productVariantAppendMedia` calls.
  - DB: `Asset.pipelineStatus === 'BOUND'` (unchanged or freshly written; either is fine).
- **Idempotency — `existingShopifyMediaId` is set but media missing on Shopify:**
  - Transport's `media(id)` returns null.
  - Adapter proceeds to a fresh bind (staged → create → append). DB ends with the new `shopifyMediaId` overwriting the stale one.
- **Missing auth — `MissingShopAuthError`:**
  - Delete the `Session` row before the worker picks up the job.
  - Worker handler catches; `Asset.pipelineStatus === 'FAILED'`; `Asset.failureReason === 'needs_reauth'`.
  - **No** transport calls (other than the one the factory would attempt and immediately abort on `no_session`).
- **Tokens never in job payloads:**
  - After the job completes, fetch the BullMQ job state (`job.data`, `job.returnvalue`).
  - Assert `JSON.stringify(job.data)` does not contain `'shpat_test_'`.
  - Assert `JSON.stringify(job.returnvalue)` does not contain `'shpat_test_'`.
- **Tokens never in logs:**
  - Capture all `jobLogger` output during the job.
  - Assert no log entry contains `'shpat_test_'`.
- **`stagedUploadsCreate` userErrors → typed failure:**
  - Transport returns `userErrors: [{ field: 'source', message: 'invalid url' }]` from `stagedUploadsCreate`.
  - Asset transitions to `FAILED` with `failureReason: 'shopify_bind_error: <message>'`.
  - No `productCreateMedia` call attempted.
  - BullMQ does NOT retry (per ADR 0008 `attempts: 1`).
- **`productCreateMedia` userErrors → typed failure:**
  - Same shape: asset goes to `FAILED`; no `productVariantAppendMedia` call; no retry.
- **`productVariantAppendMedia` userErrors → typed failure:**
  - Same shape: asset goes to `FAILED`; but the `productCreateMedia` already created media on the product; document the rollback decision (PRD doesn't require Shopify-side cleanup of orphan media at MVP — the merchant can delete from admin; flag as a follow-up issue).
- **Cost-aware throttle in worker context:**
  - Transport returns low `currentlyAvailable` on the first bind. The second asset's bind waits for restoration. Assert elapsed time between the two binds includes the throttle delay. Assert both eventually succeed.
- **Mocked tracer still green:**
  - At the end of the suite (or as a separate CI step), run `pnpm test:integration worker/__tests__/pipeline-tracer.test.ts` (with `AI_PROVIDER=mock`). Must pass.

### Cross-cutting

- No `console.log` in `app/lib/shopify-client.ts` or `app/lib/ai/live/shopifyBind.ts`. Structured logger only, with token redaction.
- TypeScript strict: zero `any`, zero `as unknown as X`.
- The `Session` table is read in exactly one place: `clientForShop`. Grep: `grep -rn "prisma.session.findFirst\|prisma.session.findUnique" worker/ app/ | grep -v "app/lib/shopify-client.ts" | grep -v "app/lib/auth"` should return nothing. (Auth handlers are exempt; the worker layer is not.)
- The adapter never imports `@shopify/shopify-api` directly — it goes through `clientForShop`. Grep: `grep -rn "@shopify/shopify-api" app/lib/ai/live/` should return nothing.

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout. **Strict mode on.** No `any`. No `as unknown as X`.
- The `Shopify Client Factory` is the single seam between the worker layer and Shopify GraphQL. No direct `fetch` calls to `*.myshopify.com` outside this module.
- `bind-shopify` queue is `attempts: 1` per ADR 0008. The handler must not catch-and-rethrow in a way that defeats this.
- Per the PRD's "Pipeline byte handoff" rule: bytes flow from R2 → Shopify directly via the signed URL. **Bytes do not pass through the worker process.** No `fetch(r2Url).then(buffer => upload(buffer))`. If your transport choice can't avoid this, flag it loudly in the PR.
- Per ADR 0005, no Polaris React anywhere (irrelevant here — server-only issue — but worth restating).
- All GraphQL operations are written as `.graphql` files or inline templated strings with codegen-friendly tags if the project uses Shopify GraphQL codegen (`.graphqlrc.ts` exists). Verify whether codegen is wired and follow the existing pattern.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-14-real-shopify-bind-and-clientforshop-factory`
- Commit only on this branch. Never commit to `main`.
- When done, push and open the PR with `gh pr create --base main --title "Real Shopify CDN binding + clientForShop factory (#14)" --body-file <path-to-pr-body>`. The PR body must include `Closes #14`.
- Do not merge the PR yourself — the human reviews and merges.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:integration app/lib/shopify/__tests__/clientForShop.test.ts` — every factory case passes.
2. `pnpm test:integration worker/__tests__/bind-shopify.test.ts` — every worker case passes.
3. `pnpm test:integration worker/__tests__/pipeline-tracer.test.ts` — the mocked keystone still passes (regression check).
4. `pnpm test:integration` — full integration suite green; nothing else broke.
5. `pnpm test:unit` — full unit suite green.
6. **Live smoke (HITL — required before marking done):**
   - On a Shopify dev partner store, install the app, complete OAuth (offline session lands in `Session`).
   - Create a Drop with a 1-product scope and upload one photo via the #12 UI.
   - Set `AI_PROVIDER=mock` for the bg-removal + classify stages (since #15 isn't shipped) and `AI_PROVIDER=live` for the bind stage. **If the resolver doesn't support per-adapter override**, add it (small extension to #13's resolver: read `AI_PROVIDER_SHOPIFY_BIND` with fallback to `AI_PROVIDER`). Flag in PR.
   - Watch the asset walk to `BOUND`.
   - Open the dev-store admin, navigate to the bound Product, verify the image appears as the variant's featured image (HERO) or in the Product's media gallery (GALLERY).
   - Capture a screenshot. Paste in PR.
7. **Idempotency smoke (HITL):**
   - Kill the worker after the `stagedUploadsCreate` but before `Binding.shopifyMediaId` persists (or use a test injection point). Restart. Verify the asset still completes and **no duplicate media** appears on the Product in the admin.
   - If you can't reliably kill at the right moment, document the integration test that proves it instead (the "existingShopifyMediaId set, media exists" case).
8. TypeScript: `pnpm typecheck` is clean.
9. Lint: `pnpm lint` passes. No `console.log` survives.
10. Greps (must all return nothing):
    - `grep -rn "prisma.session.findFirst\|prisma.session.findUnique" worker/ app/lib/ai/ | grep -v "app/lib/shopify-client"` — single read-site.
    - `grep -rn "@shopify/shopify-api" app/lib/ai/live/` — adapter never imports the SDK directly.
    - `grep -rn "myshopify.com" app/lib/ | grep -v "shopify-client"` — single network seam.
11. **TDD discipline check:** the git history shows `clientForShop.test.ts` and `bind-shopify.test.ts` committed *before* the live implementations. The earliest test commits fail for the right reasons (factory not implemented; live adapter throws `NotImplementedError`); subsequent commits make them green case-by-case.
12. The "tokens never in payloads/logs" tests fail loudly when you intentionally regress (e.g., insert `console.log(accessToken)` and re-run; the test must catch it). Run this check once, then revert.

Document every check in the PR description with output. Numbers, not adjectives.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:

- Did you run the `clientForShop` integration suite against real Postgres and observe every case (missing session, expired, refresh, throttle, retry, redaction) pass?
- Did you run the `bind-shopify` worker integration suite and observe HERO routes to `productVariantAppendMedia` and GALLERY does not?
- Did you observe the idempotency precheck: a retry with `Binding.shopifyMediaId` already set issues a `media(id)` query and skips re-binding?
- Did you observe the `MissingShopAuthError` path: deleting the `Session` row mid-job marks the asset `FAILED` with `failureReason: 'needs_reauth'`?
- Did you grep the captured BullMQ job payloads and logs for the test access token substring and find zero matches?
- Did you complete the live smoke against a real Shopify dev store and see the media in the admin?
- Did you confirm the mocked tracer test from #13 still passes — meaning #13's contract held and the live adapter slotted in without changing the worker?
- Would you bet $100 that #15 (real BG-removal + VLM + Safety) can drop in live adapters and not need to touch any of the Shopify-side code you wrote?

**This issue is the first real outbound write to a third-party from a worker.** If `clientForShop` leaks tokens, every future Shopify-touching worker leaks them too. If the throttle middleware is missing or buggy, the first burst of bindings 429s and the keystone SLO blows up. No "should work" claims.

## Deliverables

- A PR titled `Real Shopify CDN binding + clientForShop factory (#14)` targeting `main` from the `issue-14-real-shopify-bind-and-clientforshop-factory` branch.
- Files added/changed:
  - `app/lib/shopify-client.ts` — full implementation replacing the stub. `clientForShop`, `MissingShopAuthError`, `ShopifyAdminClient` interface, throttle + retry middleware.
  - `app/lib/shopify/throttle.ts` — the cost-aware throttle implementation (extracted for testability).
  - `app/lib/shopify/retry.ts` — the retry middleware (extracted).
  - `app/lib/shopify/logger.ts` — the token-redacting logger wrapper.
  - `app/lib/shopify/graphql/` — `.graphql` files (or string constants) for `stagedUploadsCreate`, `productCreateMedia`, `productVariantAppendMedia`, `media(id)`.
  - `app/lib/ai/live/shopifyBind.ts` — `LiveShopifyBindAdapter` implementing `ShopifyBindAdapter`.
  - `app/lib/ai/index.ts` — extended resolver returning `LiveShopifyBindAdapter` when `AI_PROVIDER=live` (or `AI_PROVIDER_SHOPIFY_BIND=live`).
  - `app/lib/ai/errors.ts` — `ShopifyBindError` typed error.
  - `worker/queues/bind-shopify.ts` — extended to catch `MissingShopAuthError` and set `Asset.failureReason = 'needs_reauth'`. The happy path is unchanged.
  - `app/lib/shopify/__tests__/clientForShop.test.ts` — every factory case.
  - `worker/__tests__/bind-shopify.test.ts` — every worker case.
- PR body that includes:
  - Verification command output (items 1–12).
  - The exact Shopify GraphQL mutations used (paste the operations) and the version chosen, with shopify-dev-mcp citations.
  - The `stagedUploadsCreate` flow decision: `httpMethod: PUT + source: <signed R2 URL>` (Shopify pulls) vs the alternative; cite the docs and explain why.
  - The "wait for `MediaImage.status === READY`" budget and timeout strategy.
  - The HERO vs GALLERY routing decision and the exact mutations called for each.
  - The idempotency precheck flow and the test that proves "no duplicate `productCreateMedia` on retry".
  - The token-redaction approach (where the redactor lives, what fields it filters).
  - The throttle safety-margin constant and how the wait-time is computed from `restoreRate`.
  - The `MissingShopAuthError` semantics and the worker's catch behavior; the resulting derived UI state on the Drop.
  - Per-adapter `AI_PROVIDER` override decision (one global `AI_PROVIDER=live` flips all adapters; or per-stage env vars). Recommendation: per-stage override (`AI_PROVIDER_SHOPIFY_BIND`) so this issue can go live in isolation before #15 ships.
  - Manual smoke output and screenshots of the bound media in the dev-store admin.
  - The "what happens to orphan media when `productVariantAppendMedia` fails after `productCreateMedia` succeeded" decision (rollback or leave; flag follow-up).
- Issue #14's acceptance criteria checkboxes ticked.

## When you're stuck

- The exact GraphQL mutation for "append media to a variant" has changed across Shopify Admin API versions → use `mcp__shopify-dev-mcp__introspect_graphql_schema` against the version in `shopify.app.toml`. The mutation is currently `productVariantAppendMedia` on recent versions; verify and cite.
- The `stagedUploadsCreate` response shape varies by `resource` enum → for `IMAGE`, the typical response includes `stagedTargets[].resourceUrl` (the Shopify-internal handle to pass to `productCreateMedia`) and `stagedTargets[].url` (the upload endpoint if `httpMethod: POST`). For the "Shopify pulls from R2" pattern, you may not need to PUT/POST at all — `resourceUrl` may be derivable directly from the signed source URL. Read the docs; verify with a one-off live call against the dev store.
- The throttle math: `restoreRate` is points-per-second. After a call costs `actualQueryCost`, `currentlyAvailable` decreases by that amount; it refills at `restoreRate`. If `currentlyAvailable - estimatedNextCost < safetyMargin`, wait `(safetyMargin + estimatedNextCost - currentlyAvailable) / restoreRate` seconds. Estimate `nextCost = 10` (typical mutation cost) if you have no better signal.
- The `Session` table is owned by `@shopify/shopify-api`'s session storage adapter — confirm what the project uses (`PrismaSessionStorage` likely). Reading rows directly with Prisma is correct; just don't bypass the storage adapter on writes (OAuth callback handles that).
- The dev-store smoke needs a real R2 bucket with a publicly-fetchable signed URL → confirm CORS / bucket policy allows Shopify's IPs. If the smoke 4xxs with "URL not reachable", the bucket is wrong (or the URL TTL is too short).
- The "tokens in logs" test needs a capture mechanism → either monkey-patch `jobLogger` in the test setup, or use a test-only logger transport that buffers entries. Avoid grepping stdout — it's flaky.
- BullMQ's `attempts: 1` means even transient 5xx on Shopify side surfaces as `FAILED` to the asset → that's the intended ADR 0008 behavior, but it conflicts with the throttle/retry middleware *inside* `clientForShop` which DOES retry on 5xx. Resolve: the middleware retries fast (3 attempts in seconds); only after middleware exhaustion does the handler see the failure and BullMQ records it as a single attempt. Document.
- The `productCreateMedia` returns a `Media` that may be `MediaContentType: IMAGE` but `status: PROCESSING` → adapter must poll for `READY` before `productVariantAppendMedia`, or the variant-append may fail with "media not ready". Build the poll loop with a budget; surface as `ShopifyBindError` on timeout.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 12–18 bullets:
   - The `clientForShop` factory's flow (session load → token check → client build → middleware wrap → return), with the typed errors at each branch.
   - The exact GraphQL mutations you'll use, with API version, citing shopify-dev-mcp.
   - The `stagedUploadsCreate` flow choice (Shopify pulls from R2 via PUT+source) and the docs citation.
   - The HERO vs GALLERY mutation routing.
   - The idempotency precheck flow.
   - The throttle middleware's wait formula.
   - The retry middleware's policy (which errors retry, which don't).
   - The token-redaction approach (where, what fields).
   - The `MissingShopAuthError` handling in the worker.
   - The `AI_PROVIDER` per-stage override decision.
   - The "wait for `MediaImage.status === READY`" budget.
   - The test plan: file list, case counts per file.
   - Any PRD/API ambiguity spotted (e.g., the exact variant-media mutation name on this Shopify API version) and how you'll resolve it.
3. Wait for confirmation.
4. **Write `clientForShop.test.ts` first.** Run it. Confirm every case fails for the right reason. Commit.
5. Implement `clientForShop` and its middleware until the factory suite is green. Commit per logical chunk (factory body, throttle, retry, redaction).
6. **Write `bind-shopify.test.ts`** (the worker test). Run it. Confirm failures (no live adapter). Commit.
7. Implement `LiveShopifyBindAdapter`. Wire into the resolver. Run the worker suite to green. Commit.
8. Run the mocked tracer test from #13. Confirm still green. (If not, fix the contract drift; flag in PR.)
9. Live smoke against a Shopify dev store. Capture screenshots. Document in PR.
10. Verify, open the PR.
