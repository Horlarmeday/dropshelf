You are implementing GitHub issue #5 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it, especially the `tdd:integration-first` workflow and the "Branching & PR convention" section.
2. The issue: run `gh issue view 5 -R Horlarmeday/dropshelf`. Read the full body including the `## TDD plan` section — it enumerates every test case.
3. `docs/prd-mvp.md` — the "R2 Storage module" section in "Modules to build" and the "Pipeline byte handoff" section (R2 sits between the browser, AI providers, and Shopify CDN).
4. `docs/prd-mvp.md` — "API contracts (internal)" section, specifically `/app/api/uploads/presign` and `/app/api/asset/:id/thumb-url`.
5. Confirm issues #2 and #6 are merged. This issue uses the test harness from #2 and may reference (but not require schema for) entities from #6.

This issue is **HITL** — it requires Cloudflare R2 credentials and a dedicated test bucket. Surface this in your plan summary.

## Band

Issue #5 is labeled `tdd:integration-first`. Follow the `tdd:integration-first` workflow in `AGENTS.md`:
- Write integration tests against a real R2 test bucket first.
- Do **not** mock the R2 SDK. The failure modes that matter (wrong content-type, wrong TTL, leaked URLs, missing bucket versioning) only show up against the real service.
- The TDD plan in the issue body lists the exact cases. Cover all of them.

## Scope of this issue (don't exceed it)

What's in scope:
- An R2 storage module at `app/lib/r2/storage.ts` exposing:
  - `mintUploadUrl({ shopId, dropId, assetId, contentType, maxSizeBytes }) → { presignedPutUrl, r2Key }` with 5-minute TTL.
  - `signGet(r2Key, { ttlSeconds }) → string` — short-lived signed GET URL for AI providers and Shopify CDN pulls.
  - `purgePrefix(prefix) → Promise<{ deletedCount }>` — bulk delete used by retention jobs (#27) and GDPR (#25).
  - Internal helper to enforce object size limits server-side before the presigned URL is minted.
- R2 key scheme: `shops/{shopId}/drops/{dropId}/assets/{assetId}/{raw|processed}.{ext}` (or the scheme the data-model documents — confirm against `docs/data-model.md`).
- A `POST /app/api/uploads/presign` route per PRD §"API contracts → /app/api/uploads/presign":
  - Accepts `{ dropId, files: [{ name, size, mime }] }`.
  - Returns `[{ assetId, presignedPutUrl, r2Key }]`.
  - Server-side enforces size and content-type limits before signing.
  - Only callable from an authenticated Shopify session.
- A `GET /app/api/asset/:id/thumb-url` route — refreshes a short-lived signed GET URL for processed thumbnails when the SSE-provided URL has expired (PRD §"API contracts").
- Bucket configuration:
  - **R2 versioning enabled** on the assets bucket (PRD §"Backup & DR").
  - CORS configured to allow direct browser PUT from the app's origin.
  - Document the bucket naming (`dropshelf-assets-prod`, `dropshelf-assets-test`) and how `R2_BUCKET` env switches between them.
- Integration tests at `app/lib/r2/__tests__/storage.test.ts` covering every case in the issue's TDD plan:
  - `mintUploadUrl` returns a PUT URL that succeeds with the declared content-type and rejects mismatches.
  - Presigned URL TTL is exactly 5 minutes — use clock-fake or actual timing; assert 4:59 works and 5:01 rejects.
  - `signGet` returns a URL fetchable unauthenticated.
  - `purgePrefix` deletes all objects under the prefix and is idempotent (second call is a no-op).
  - Object size limit is enforced server-side — oversized PUT rejected by the bucket policy / signed URL parameters.
  - R2 versioning is enabled on the bucket (assert via the SDK `GetBucketVersioning` call).
- An integration test for `/app/api/uploads/presign` and `/app/api/asset/:id/thumb-url` route handlers covering happy path, auth rejection, and validation errors (oversized file, unsupported mime).

What's NOT in scope:
- The upload UI (drop-zone, thumbnail grid) — that's #12.
- The `Asset.r2Key` write on upload completion — that's #12's `/api/uploads/:assetId/complete` endpoint.
- Pipeline workers reading R2 URLs — that's #13, #14, #15.
- R2 retention purge as a scheduled job — that's #27 (this issue exposes the `purgePrefix` function; #27 calls it on a cron).
- GDPR redact's bucket purge — that's #25 (same `purgePrefix` reused).

If you find yourself writing upload UI or pipeline logic, stop. This is the storage primitive only.

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout.
- Use the AWS S3 SDK v3 (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`) configured for R2's S3-compatible endpoint. Do not pull in a Cloudflare-specific SDK unless it's strictly better; document the choice.
- All R2 specifics live behind the module's public interface (`mintUploadUrl`, `signGet`, `purgePrefix`). No bucket name, no endpoint, no credentials referenced outside this module.
- Presigned PUT URLs: **5-minute TTL**, scoped to one object key, content-type enforced.
- Presigned GET URLs: configurable TTL, default 1 hour for AI provider pulls and Shopify CDN, 24 hours for data export (#28) only.
- Bytes never flow through the Fly web tier. The browser PUTs directly to R2; AI providers and Shopify pull directly from R2 via signed GET URLs. Tests must assert this — the module never reads/writes the bytes themselves except for `purgePrefix`'s metadata operations.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-5-foundation-r2-storage-module-presigned-url-endpoint`
- Commit only on this branch. Never commit to `main`.
- When done, push and open the PR with `gh pr create --base main --title "Foundation: R2 storage module + presigned URL endpoint (#5)" --body-file <path-to-pr-body>`. The PR body must include `Closes #5`.
- Do not merge the PR yourself — the human reviews and merges.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:integration app/lib/r2/__tests__/storage.test.ts` — all tests pass against the real test R2 bucket.
2. `pnpm test:integration app/routes/__tests__/api.uploads.presign.test.ts` — route handler tests pass.
3. `pnpm test:integration app/routes/__tests__/api.asset.thumb-url.test.ts` — thumb URL refresh route passes.
4. Smoke: manually mint a presigned URL via a one-off script; PUT a small fixture file via `curl`; confirm it lands in the bucket at the expected key.
5. Smoke: `curl` the signed GET URL; confirm the file is fetchable.
6. Smoke: `curl` the signed GET URL **after** the TTL expires; confirm rejection.
7. Smoke: mint a presigned URL with `contentType: 'image/jpeg'`; PUT with `Content-Type: image/png`; confirm rejection.
8. `aws s3api get-bucket-versioning --bucket dropshelf-assets-test --endpoint-url <R2-endpoint>` returns `Status: Enabled`.
9. Run `purgePrefix('shops/test-shop-redact/')` against fixture data; confirm objects are deleted and a second invocation is a clean no-op.
10. Plant a 100MB file PUT against a 10MB-limited presigned URL; confirm rejection at the bucket / signed-URL layer.
11. `grep -rE "R2_|BUCKET_|AWS_ACCESS_KEY" app/` — credentials never leak outside `app/lib/r2/` and env config.
12. Lint passes; planted `console.log` is caught.

Document every check in the PR description with the output.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:
- Did the integration tests pass against the real R2 test bucket (not a mock)?
- Did you observe a real PUT and a real GET round-trip with your own `curl`?
- Did you verify TTL expiry by waiting it out (or clock-faking deterministically)?
- Did you verify R2 versioning is enabled by querying the bucket config?
- Would you bet $100 that #12 (Upload step) can use this module without any changes to its public interface?

If you cannot verify something (e.g., you don't have a test bucket provisioned yet), surface it as HITL in the PR. Do not claim "should work."

## Deliverables

- A PR titled `Foundation: R2 storage module + presigned URL endpoint (#5)` targeting `main` from the `issue-5-foundation-r2-storage-module-presigned-url-endpoint` branch.
- Files added/changed:
  - `app/lib/r2/storage.ts` — public interface + implementation.
  - `app/lib/r2/__tests__/storage.test.ts` — integration tests.
  - `app/lib/r2/config.ts` (or equivalent) — env-driven config; not exported beyond the module.
  - `app/routes/api/uploads/presign.ts` — POST handler.
  - `app/routes/api/asset/$id.thumb-url.ts` — GET handler.
  - Route handler tests.
  - Documentation of the bucket key scheme, CORS config, and versioning setup.
- PR body that includes:
  - Verification command output (items 1–12).
  - The full R2 env-var list (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_ENDPOINT`).
  - The test bucket name and how it differs from production.
  - The chosen SDK (AWS S3 v3) with rationale.
  - Any deviations from `docs/data-model.md`'s key scheme (there should be none — flag if there are).
  - HITL items (what the human must provision: production R2 bucket, CORS rules, versioning toggle).
- Issue #5's acceptance criteria checkboxes ticked.

## When you're stuck

- The test R2 bucket isn't provisioned yet → surface as HITL; the human must create it before tests can run. Do not mock R2 to work around this.
- R2's S3-compatibility differs from real S3 on a specific feature (e.g., `Object Versioning` semantics) → document the difference in the PR. Use R2's behavior, not S3's.
- A bucket policy can't be tested via the SDK (e.g., size limit enforcement) → use a real PUT in the integration test; do not skip the assertion.
- An expected feature doesn't exist in R2 (e.g., S3-style lifecycle rules) → flag in the PR. Issue #27's retention job may need to compensate.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 8–12 bullets:
   - The module's public interface signatures.
   - The R2 key scheme (with one example per `raw` and `processed`).
   - The full env-var list and where each is read.
   - Each test case from the TDD plan with how you'll assert it.
   - HITL items needed before tests can run.
   - The SDK choice with reasoning.
3. Wait for confirmation **and** the R2 test bucket credentials.
4. Write the integration tests first. Watch them fail for the right reason. Implement until green. Add edge cases.
5. Verify, open the PR.
