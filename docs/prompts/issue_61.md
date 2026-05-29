You are implementing GitHub issue #61 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This is a **silent correctness bug, not a UI bug.** The full pipeline reports success — 4/4 assets reach `pipelineStatus: BOUND`, every stage bar fills, the SSE channel emits `BG_REMOVED` with a signed `processedUrl` and the loader hands the merchant the same URL — but opening any of those signed URLs returns `R2 <Error><Code>NoSuchKey</Code></Error>`. The DB row carries `r2KeyProcessed`. The object behind that key was never written. **Somewhere on the BG-removal happy or near-happy path, the worker stamps `r2KeyProcessed` onto the asset without `putObject(...)` actually putting bytes at that key.** The merchant sees broken-image placeholders on every thumbnail of a "successful" Drop.

The signing layer is fine (a missing object yields `NoSuchKey`, not `SignatureDoesNotMatch`; both `app/lib/r2/storage.ts` `signGet` and `putObject` already work — see the `bg-removal.integration.test.ts` cases that assert `captured.putObjectCalls` has the expected key + `image/png` content-type). The SSE layer is fine (#16 just merged with the channel-token fix). The keystone tracer passes. **The defect is internal to the BG-removal worker's three write sites for `r2KeyProcessed`, or in a branch of `LiveBgRemovalAdapter.remove()` that returns `processedR2Key` without going through `deps.putObject(procKey, composedBytes, ...)` first.** Your job is to find which write site is putting cart before horse, prove it with an integration test that fails today, fix it, and add a defensive invariant the rest of the codebase respects.

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. This issue is labeled **`tdd:integration-first`**. Re-read that band's workflow section: write the integration test against real Postgres + real Redis before any code change; only AI provider transports + `sharp` + `putObject` + `signGet` are faked through the adapter's existing `__setLiveBgRemovalDeps` seam — *not* the adapter itself. The fakes already track every `putObject` call (`captured.putObjectCalls`); your new test asserts on that record.

2. The issue: run `gh issue view 61 -R Horlarmeday/dropshelf`. Read the full body — the `## Symptom` (404 NoSuchKey on a `BOUND` asset's `processedUrl`), the `## Evidence` (4/4 reproduction, signing config is fine, `pipelineStatus: BOUND` rules out a `FAILED`/cap-exceeded branch), the `## Suspect` (the **three sites** in `worker/queues/bg-removal.ts` that write `r2KeyProcessed` — lines 238, 291, 312 — and the bg-removal adapter's `remove()` call at line 165 that returns the key), the `## Reproduction`, the `## Acceptance` (a new integration assertion in `worker/__tests__/bg-removal.integration.test.ts` — **note**: the issue body says `worker/queues/__tests__/bg-removal.integration.test.ts`, that path does **not** exist; the real test file is `worker/__tests__/bg-removal.integration.test.ts`. Use the real path; flag the typo in the PR), and `## Related` (ADR 0004 byte-handoff, `app/lib/r2/storage.ts:126-140` `putObject` definition, commit `4203b13` which touched the degenerate-mask classify-emit on this same code path).

3. The blocker history:
   - **#16 SSE channel-token fix is merged** (branch `issue-16-sse-progress-channel-processing-screen` you are currently on, commit `611583c` + the branch is merged onto main per `2e76250`). The processing screen now successfully streams `BG_REMOVED` with the signed `processedUrl` — which is how this bug surfaces visibly. The bug existed before #16; #16 just made it visible.
   - **#15 matting-quality routing is merged**: the worker has three review branches — *degenerate mask*, *low matting confidence*, *good mask* — that all eventually want `r2KeyProcessed` on the row. Read `docs/prompts/issue_15.md`'s "policy comment" section for the routing intent.
   - **Commit `4203b13`** (`git show 4203b13`) — the most recent change on the bg-removal hot path. It fixed the **degenerate branch's missing classify SSE events**, not the `putObject`. But it touched the same `if (degenerate)` block that the issue flags as a prime suspect. **Read the diff line by line.** Confirm whether the degenerate branch *does* go through `bgRemovalAdapter.remove()` first (and therefore does get a `putObject` in the adapter) or whether some assumption in that branch lets `r2KeyProcessed` flow without bytes.

4. `worker/queues/bg-removal.ts` — **the heart of the bug.** Read in full. The three `r2KeyProcessed` write sites the issue calls out:
   - **Line ~238: the idempotent-replay branch.** Inside the `prisma.$transaction` block, when `fresh.pipelineStatus` is already in `PAST_BG_REMOVAL` (`BG_REMOVED | CLASSIFYING | CLASSIFIED | BINDING_TO_SHOPIFY | BOUND | REJECTED | FAILED`), it `update`s `r2KeyProcessed: bgResult.processedR2Key` and returns. **Is this branch safe?** The asset is already past BG-removal — by definition someone already ran the adapter and `putObject` already happened on the original run. But: (a) is there *any* case where `bgResult.processedR2Key` here differs from the key the original run wrote? (b) what if R2 lifecycle / retention / a prior `purgePrefix` (#25/#27) deleted the object between the original run and this replay — should we even be overwriting `r2KeyProcessed` here? Document your finding.
   - **Line ~291: the degenerate-mask branch.** Inside the same transaction, `if (degenerate)` updates `r2KeyProcessed: bgResult.processedR2Key`. The adapter ran. **Did the adapter's degenerate path go through `deps.putObject(procKey, composedBytes, "image/png")`?** Re-read `app/lib/ai/live/bgRemoval.ts` lines ~265-284: step 5 (`composite onto the Brand Canvas. Even a degenerate mask gets a best-effort composite so the merchant has something to review.`) and step 6 (`upload the composed PNG to the processed key`). The comment claims degenerate masks *do* composite + putObject. **Verify by tracing the code path** — is there any short-circuit before step 6 when `degenerateMask` is true or when `cutoutBytes` is too small/empty to composite? The integration test `bg-removal live adapter — low-matting review routing — degenerate mask` (line ~414) uses a 0%-coverage fake cutout — does that fake's `compositeOnCanvas` return real bytes, and does `putObject` get called? **Re-read the test fakes** (lines ~73-117): `composite` returns `Buffer.from("composited-png")` unconditionally, and `putObject` records the call unconditionally. So the existing test would catch *adapter-level* skipping of putObject — but **only if the assertion `expect(captured.putObjectCalls).toHaveLength(1)` is in the degenerate test**. Check: it is **not** there (only the good-mask test at line 277 asserts it). That's likely your test gap.
   - **Line ~312: the normal success branch.** Updates `r2KeyProcessed: bgResult.processedR2Key, pipelineStatus: "BG_REMOVED"`. The adapter ran; step 6 ran. This is the path the issue's `## Evidence` *most likely* exercises (4/4 reaching BOUND means bind ran, which means classify ran, which means the worker took the good-mask branch — not degenerate, not idempotent-replay, not cap-exceeded). **This is the primary suspect.**

5. `app/lib/ai/live/bgRemoval.ts` — **the adapter that owns `putObject`.** Read in full. Trace `remove()` end-to-end:
   - Line ~198: `const procKey = deriveProcessedKey(imageUrl);` — derived from the raw URL by `/raw/ → /processed/` and forcing `.png` extension. **Confirm this derivation matches the bucket layout** (`app/lib/r2/storage.ts:67` `processedKey()` produces `shops/{shopId}/drops/{dropId}/processed/{assetId}.{ext}`). The two derivations must agree for the key the worker thinks it has to match what `putObject` wrote.
   - Lines ~205-263: primary matting → quality scoring → Photoroom fallback. Any branch here that throws before step 5/6 *should* surface as a `ProviderError` to the worker's catch (lines 166-204) and never reach the DB update with `bgResult.processedR2Key`. **Verify by reading the catch.**
   - Lines ~270-275: the smoking gun. `step 5: composite → composedBytes`. `step 6: deps.putObject(procKey, composedBytes, "image/png")`. **Is there any branch — sharp throwing, putObject silently swallowing, an early `return` in a refactor — that returns the result object with `processedR2Key: procKey` *without* awaiting `deps.putObject`?** Look closely at every `await` — a missing `await` on `deps.putObject` would cause the function to return before the upload completes, then the worker would commit `r2KeyProcessed` to the DB while the upload is still in flight (or never happens if the process exits). **The line reads `await deps.putObject(procKey, composedBytes, "image/png");` — verify it does have the `await`. If it does, the smoking gun is elsewhere; if it doesn't, you found it.**
   - **Bucket mismatch hypothesis** (issue's suspect #1): `app/lib/r2/config.ts` reads `R2_*` env vars. Both `dropshelf-web` and `dropshelf-worker` Fly apps need to point at the same bucket. **Check both Fly apps' env**: `fly secrets list -a dropshelf-web | grep R2`, `fly secrets list -a dropshelf-worker | grep R2`. If `R2_BUCKET` differs, the worker writes to bucket A and the web app signs against bucket B → 404. Document the result of this check in the PR. (You won't be able to mutate prod secrets in this slice; report drift if found, and file a follow-up.)
   - **Key-shape hypothesis** (issue's suspect #2): `deriveProcessedKey` forces `.png`; the asset row's `r2KeyProcessed` written in the worker is `bgResult.processedR2Key` (= the adapter's `procKey`). Both should be the same string. Verify they are byte-equal at every call site. Watch for: a raw upload that was `.jpg` whose `raw/` key has `.jpg`, then `processedKey(...)` *elsewhere* in the codebase (e.g. the loader for the processing screen) building the key as `.jpg` instead of `.png` → 404. Grep: `grep -rn "processedKey\|r2KeyProcessed" app/ worker/ | grep -v __tests__`. Compare the shapes.

6. `app/lib/r2/storage.ts` — the R2 surface. Read `putObject` (lines 126-140), `signGet` (142-153), `processedKey` (61-68). Confirm:
   - `putObject` calls the real `S3Client.send(new PutObjectCommand(...))` — synchronous in the sense that the awaited promise resolves only after R2 acks. **Verify in `app/lib/r2/config.ts`** that production R2 isn't accidentally pointed at a stub (e.g. `R2_ENDPOINT=https://example.com` from a forgotten `.env.local`). If you find such a thing locally, that explains the bug; if not, the bug is upstream of `putObject`.
   - `signGet` uses the same `{ bucket }` that `putObject` writes to. So a bucket-mismatch would have to come from env drift across the **two Fly apps**, not within one module.

7. `worker/__tests__/bg-removal.integration.test.ts` — **the precedent for your new test.** Read it in full. Note the `Captured` struct (lines 66-71) tracks every `putObjectCall` with its key + content-type. The fakes (lines 100-110) make `putObject` a no-throw recorder. The good-mask test (line 260, "composites the primary cutout, sets r2KeyProcessed, BG_REMOVED, debits once") already asserts `expect(captured.putObjectCalls).toHaveLength(1)` and the content-type. The degenerate-mask test (line 414) does **not** assert on `putObjectCalls`. **Your new assertions tighten the invariant** for every branch that writes `r2KeyProcessed`:
   - For the normal success branch: the asset's persisted `r2KeyProcessed` is byte-equal to `captured.putObjectCalls[0].key`.
   - For the degenerate-mask branch: same — `r2KeyProcessed` equals exactly one recorded `putObjectCall.key` (assert `toHaveLength(1)` and key-equality).
   - For the idempotent-replay branch: if the original run already called `putObject` once, a re-run (same asset, status already `BG_REMOVED`) must **not** stamp a new `r2KeyProcessed` that lacks a `putObject` — either it calls `putObject` again with the same key (defensible) or it asserts the key is the same as what was already on the row and skips the write entirely (preferred — no redundant byte upload). Pick one and document.

8. ADR 0004 (`docs/adr/0004-serverless-open-bg-removal.md`) — the canonical statement that **BG-removal is the one place the worker calls `putObject` directly** and that the composed PNG byte handoff happens at step 6. Cite it in the PR. The invariant your test enforces is the operational form of ADR 0004: *if the row carries `r2KeyProcessed`, the adapter must have called `putObject` for that exact key in the same `remove()` call.*

9. `app/routes/app.drops.$dropId.processing.tsx` — the surface where the bug becomes visible. Read the loader's thumbnail-URL signing (search `signGet`) and the SSE `BG_REMOVED` event payload assembly. Confirm both use `asset.r2KeyProcessed` as-is (no string mangling). If they do, the URL the browser opens is exactly the URL `signGet(r2KeyProcessed)` produces — and the 404 is purely the R2 object missing. No client-side bug to chase.

10. `app/routes/app.api.drops.$dropId.events.ts` (or wherever the SSE event handler signs URLs — `grep -rn "asset.bg-removal.completed\|signGet" app/routes/` to find it) — confirm it signs against the *same* `r2KeyProcessed` the DB stores. Sanity-check.

11. Project memories you must respect:
    - **Bind=live in `.env` breaks integration tests** — your new integration assertions run under `AI_PROVIDER_SHOPIFY_BIND=mock` (set in `beforeAll`). Mirror the existing `bg-removal.integration.test.ts` setup.
    - **Diagnose before fixing** — *do not* skip ahead to "add a `try`/`catch` around `putObject`" or "always re-upload on idempotent replay." Reproduce the 404 in a test first; identify which of the three write sites (or which adapter path) is putting the cart before the horse; *then* surgically fix that path. Do not ship a sweeping "always upload defensively" patch.
    - **No `console.log`** in any added file. Use `logger` from `app/lib/logger.ts` (pino) if you need diagnostic output during the test debug.

12. `docs/data-model.md` §`Asset.r2KeyProcessed` and §"BG-removal stage" — confirm the documented contract: `r2KeyProcessed` is set **only after** the processed PNG has been written to R2 at that key. Your fix preserves this contract; the test enforces it.

## Band

Issue #61 is labeled **`tdd:integration-first`**. Follow `AGENTS.md`:

- **Write the integration test FIRST** in `worker/__tests__/bg-removal.integration.test.ts` (extend the existing file; do not create a new one — the seed/fixture machinery is already there). Tighten the existing "composites the primary cutout, sets r2KeyProcessed, BG_REMOVED, debits once" test with a new assertion that **`asset.r2KeyProcessed === captured.putObjectCalls[0].key`** (currently the test asserts both exist independently but never asserts they match). Add a parallel assertion in the degenerate-mask test (line ~414) — same key-equality. Add a new test case **"idempotent re-run does not stamp r2KeyProcessed without putObject"**: seed an asset already at `BG_REMOVED` with `r2KeyProcessed` set; enqueue bg-removal again with a fake whose `putObject` throws (or whose `processedR2Key` differs); assert either (a) the worker no-ops without changing `r2KeyProcessed`, or (b) the worker calls `putObject` with the matching key — whichever the fix path chose. Document the choice.
- **Then add a failing reproduction that today actually fails** — the bug is real and the issue claims 4/4 assets hit it, so a faithful repro must surface in the test before your fix. If you cannot make a test fail against today's worker, the bug is environmental (the Fly bucket-mismatch hypothesis), not code. In that case, document the environmental finding, and ship the *tightened* assertions (key-equality + degenerate-branch coverage + idempotent-replay coverage) as a regression guard against future code-side regressions.
- **Then fix the code.** The fix is whichever of these the failing test reveals:
  - A missing `await` on `deps.putObject(...)` in `app/lib/ai/live/bgRemoval.ts` — add the await.
  - A degenerate-branch short-circuit in the adapter that skips step 5/6 — remove the short-circuit (the existing comment says degenerate masks *do* composite + upload).
  - An idempotent-replay branch in `bg-removal.ts:238` that overwrites `r2KeyProcessed` without checking the object exists — change it to leave the row untouched (no-op), or to re-upload using cached `bgResult`. Pick one and document.
  - Key-shape drift between `deriveProcessedKey` (adapter, `.png`-forced) and any other call site — align them.
  - An environmental bucket-mismatch — file a follow-up issue with the diagnosis and fix the env in Fly.

## The "where exactly is the bug" decision matrix (read twice)

The `## Evidence` says 4/4 BOUND assets all 404. **4/4 strongly implies the normal success branch** (line ~312), not the degenerate or idempotent-replay branches (those are rare). So:

| Path | Likelihood | Where to look |
|------|-----------|---------------|
| `LiveBgRemovalAdapter.remove()` missing `await` on `deps.putObject` | **high** | `app/lib/ai/live/bgRemoval.ts:274` |
| Adapter returns `procKey` from an error path before `putObject` | medium | the `cutoutBytes === null` throw at 259-262; the Photoroom-failure paths 244-256 |
| Worker writes `r2KeyProcessed: bgResult.processedR2Key` before the adapter resolves | low (synchronous control flow) | `bg-removal.ts:312` |
| Bucket mismatch between web and worker Fly apps | medium (env drift is real) | `fly secrets list` for both apps |
| `deriveProcessedKey` `.png` vs `processedKey()` `.jpg` drift | medium | grep for both, compare shapes |
| Idempotent-replay branch over-writing a key whose object was purged | low (#25/#27 not yet built) | `bg-removal.ts:238` |
| R2 client misconfig in worker (endpoint pointed at a stub) | low | `app/lib/r2/config.ts` + worker Fly env |

Investigate top-down. **Stop and check the actual `await deps.putObject(...)` line in `app/lib/ai/live/bgRemoval.ts` before doing anything else.** If the `await` is missing, the test will fail today (the no-await means `putObject` may or may not have completed by the time `remove()` resolves; under load + concurrency the bytes may never make it before the row is committed and the SSE event fires; sharp's PNG encode and the R2 upload are both async and the race is observable).

## Acceptance criteria (tick every box in the PR)

- [ ] A failing integration test exists that exercises the exact bug: a BG-removal pipeline run lands `pipelineStatus: BOUND` (or `BG_REMOVED` at minimum) with `r2KeyProcessed` set, and the fake `putObject` recorder shows a call with a key byte-equal to `asset.r2KeyProcessed`. Pre-fix, this test fails (either the equality check fails because keys diverge, or the count-of-`putObject`-calls is zero, or the worker proceeds with no recorded put). Post-fix, it passes.
- [ ] The same key-equality assertion is added to the degenerate-mask test (line ~414 of `worker/__tests__/bg-removal.integration.test.ts`).
- [ ] A new test case covers the idempotent-replay branch (`bg-removal.ts:238`) and documents what that branch does with `r2KeyProcessed` when called against an asset already past BG_REMOVAL (no-op or re-upload).
- [ ] If the root cause is in `app/lib/ai/live/bgRemoval.ts` (missing await, short-circuit, error-path return), the fix is surgical to that file. If the root cause is in `worker/queues/bg-removal.ts`, the fix is surgical to that file. Avoid sweeping changes; explain the choice in the PR.
- [ ] If a bucket-mismatch or key-shape-drift is found, file a follow-up issue with the diagnosis and link it in this PR. Do not silently change Fly secrets.
- [ ] The keystone tracer test still passes (`worker/__tests__/pipeline-tracer.integration.test.ts`).
- [ ] The existing bg-removal tests still pass (the degenerate-mask test continues to verify the classify-events emit; #16's invariant holds).
- [ ] PR body includes a manual verification: a real Drop processed end-to-end whose processing-screen thumbnails actually render (no broken-image placeholders) and whose `signGet(asset.r2KeyProcessed)` returns 200 + PNG bytes. **30-second reality check from CLAUDE.md applies — observe the thumbnails in the browser, not just in a test.**

## Out of scope (do not build)

- A retention / R2 purge job (#25, #27) — not yet built; if you find evidence the idempotent-replay branch is overwriting `r2KeyProcessed` over a purged object, file the gap as a follow-up under #25/#27. Don't pre-build the purge logic here.
- A defensive runtime check ("on every read of `r2KeyProcessed`, HEAD the object and re-process if missing") — the issue body explicitly flags this as too brittle. The fix is upstream (the write site), not downstream (every read).
- A schema change adding a `r2KeyProcessedAt` timestamp or a `processedUploadVerified` boolean — the invariant is enforced by the worker contract + test; no DB column needed.
- Changing the `processedKey` derivation rules or the `.png`-forced extension. If you find a `.jpg` drift somewhere, align the *other* site to `.png`, not the other way around.
- Touching the SSE channel-token code (#16) — that's the surrounding branch's work, already merged.

## Implementation order (suggested)

1. Re-read `app/lib/ai/live/bgRemoval.ts:274` and `bg-removal.ts:312` with one question: does the `await` chain guarantee `putObject` resolves before the row's `r2KeyProcessed` is committed? Trace it. If the `await` is missing or there's a swallowed catch, you've found it.
2. **Write the tightened key-equality assertion** in the existing good-mask test (line ~260). Run it: `pnpm test:integration worker/__tests__/bg-removal.integration.test.ts -t "composites the primary cutout"`. If it passes (today), the bug is *not* in that path. If it fails, you've reproduced.
3. **Write the new idempotent-replay test case.** Seed an asset with `pipelineStatus: BG_REMOVED, r2KeyProcessed: <oldKey>`. Run bg-removal again. Assert the behavior (no-op or re-upload). If the implementation today silently overwrites without putObject, the test fails — you've reproduced.
4. **Add the key-equality assertion to the degenerate-mask test** (line ~414). Run. Confirm pass/fail.
5. If none of the above reproduces in tests, **check env drift between Fly apps**: `fly secrets list -a dropshelf-web | grep R2`, `fly secrets list -a dropshelf-worker | grep R2`. If `R2_BUCKET` differs, that's the bug — document and file a follow-up; the code-side tests still ship as regression guards.
6. Fix the surfaced code-side bug. The fix is one of: add a missing `await`; close a short-circuit; change the idempotent-replay branch's write behavior. **Surgical, one file, one diff.**
7. Re-run all four affected tests (the three above + the keystone tracer). Green.
8. Manually verify: with `AI_PROVIDER_BG_REMOVAL=mock` (or live, with real keys), upload a real Drop, walk to BOUND, open the processing screen, observe thumbnails render, click through to `processedUrl` in DevTools and confirm 200.
9. Run `pnpm test:integration` (full suite), `pnpm test:unit`, `pnpm typecheck`, `pnpm lint`.

## Always Works™ / verification (state results in the PR)

- Did you run the *failing* test that proves the bug exists today? Paste the failure output (the assertion message that mentions key-equality or putObject-count).
- Did you run the *passing* test after the fix? Paste it.
- Did you open a real Drop's processing screen in a browser, **see thumbnails actually render** (not broken-image placeholders), and confirm `processedUrl` returns 200 (not `NoSuchKey`)? Paste the network-tab evidence (status + content-type + size).
- Did you confirm the keystone tracer (`worker/__tests__/pipeline-tracer.integration.test.ts`) still passes?
- Did you check both Fly apps' R2 secrets for bucket drift and document the result?
- Would you bet $100 that a fresh Drop processed today renders all thumbnails on the processing screen?

## When you're stuck

- Branch + PR per `AGENTS.md` "Branching & PR convention." One issue = one branch = one PR. Branch name: `issue-61-bound-assets-r2-404-nosuchkey-worker-writes-key-without-bytes`.
- If a decision isn't pinned by the issue (idempotent-replay no-op vs re-upload; whether to swallow a `putObject` failure or surface it as a retryable ProviderError; whether to add a single defensive sanity-log when the adapter returns `processedR2Key` without a recorded putObject), pick the lightest correct option, **document it in the PR**, and keep going — don't stall.
- Use the `code-review-graph` MCP tools (`query_graph` callers_of `putObject`, `semantic_search_nodes` for "processedR2Key", `get_impact_radius` for changes to `bgRemovalProcessor`) before Grep when tracing the write sites.
- Real Redis for the integration tests is the `docker-compose.test.yml` instance (`docs/dev-setup.md`). Real Postgres is the same compose. The R2 `putObject` is *faked* via the adapter's test seam — your test never touches real R2.
- **The 4/4 reproduction in the issue's `## Reproduction` is your acceptance bar.** A fresh Drop must not produce any 404'd thumbnails. If you can't reproduce 4/4 locally, the bug is environmental; report and add the regression-guard assertions anyway.

## Start instructions

1. Do the required reading in order. Pay special attention to `app/lib/ai/live/bgRemoval.ts:265-284` (the composite + putObject lines) and `worker/queues/bg-removal.ts:312` (the normal success branch's `r2KeyProcessed` write).
2. Summarize back in 10-14 bullets:
    - The three write sites for `r2KeyProcessed` in `worker/queues/bg-removal.ts` and which is the most likely culprit given the 4/4 BOUND reproduction.
    - The adapter's claim that step 6 `putObject` runs on every non-error path (including degenerate).
    - The existing integration test's assertion gap (key-equality not asserted; degenerate branch never asserts on `putObjectCalls`).
    - The bucket-mismatch hypothesis and how you plan to check it (fly secrets diff).
    - The key-shape `.png` vs `.jpg` hypothesis and your grep results.
    - The idempotent-replay branch's chosen behavior post-fix (no-op vs re-upload) and why.
    - The fix you're 80% sure is the right one *before* writing the test (your prior on which suspect lands).
    - Any PRD/issue ambiguity (e.g. should the worker `HEAD` the object after `putObject` as a self-check? — recommend no, it doubles the R2 cost; the adapter awaiting `putObject` and the test asserting it ran is enough).
3. Wait for confirmation.
4. **Write the tightened key-equality assertion** in the existing good-mask test. Run it. Reproduce or not.
5. **Write the new idempotent-replay test case.** Run it. Reproduce or not.
6. **Add the key-equality assertion to the degenerate test.** Run. Confirm.
7. If any of the above failed pre-fix: write the surgical fix, re-run, green.
8. If none failed pre-fix: check Fly env drift; file follow-up; ship the regression-guard assertions.
9. Manually verify the processing screen renders thumbnails (CLAUDE.md 30-second reality check).
10. Open the PR with verification output + the diagnosis narrative.
