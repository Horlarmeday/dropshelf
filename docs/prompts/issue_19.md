You are implementing GitHub issue #19 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This issue is **the Color Reference manager — where the ADR 0002 moat is actually built and harvested.** Three surfaces converge: (a) a **JIT capture modal** that opens after "Confirm scope" when in-scope colors lack a `ColorReference`, letting the merchant paste a hex, eyedrop a pixel from a past bound photo, or skip; (b) **auto-backfill** that, when a Review Queue item is `ACCEPTED` or `CORRECTED` for a (Product, Color) pair with no existing reference, captures a swatch and persists a `ColorReference` with `source: AUTO_FROM_CONFIRMED_BINDING`; and (c) the **VLM consumer** path that passes the relevant Product's references into the classify-job payload as ground truth. The moat compounds: every confirmed binding strengthens future matches. **#18 left the auto-backfill hook wired but no-op (no swatch source). This issue lights it up.**

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. **Re-read the `tdd:test-after` and `tdd:integration-first` workflow sections.** This issue is `tdd:test-after` for the UI (JIT modal, eyedropper canvas, scope-picker badge) with `tdd:integration-first` *underneath* for the auto-backfill rule, the reference resolver, and the storage CRUD. **Write the integration tests first** — the JIT modal and eyedropper are the visual verification gap; the rules that govern *when* a reference exists and *what* the VLM receives are deterministic and testable.
2. The issue: run `gh issue view 19 -R Horlarmeday/dropshelf`. Read the full body — the `## TDD plan` names the test files (`app/lib/color-references/__tests__/autoBackfill.test.ts`, `app/lib/color-references/__tests__/resolveForVLM.test.ts`, both integration, written first), the AC list (JIT modal opens when an in-scope color lacks a reference; hex paste / eyedropper / per-row skip / "Skip all"; correct `source` provenance persisted; auto-backfill produces exactly one row for a previously-unreferenced (Product, Color); classify payload includes the references), and the verification gap (JIT modal, eyedropper interaction, scope-picker badges — all human-verified).
3. The blockers: `gh issue view 11 -R Horlarmeday/dropshelf` and `gh issue view 18 -R Horlarmeday/dropshelf`. **Both must be merged** (#18 is — it's on this branch's history; #11 established `Drop.variantSnapshot` + `scopedProductIds` + `lockScope`). Read `docs/prompts/issue_18.md` end-to-end — it is the immediate predecessor and it explicitly hands you the auto-backfill baton:
    - `app/routes/app.api.bindings.$bindingId.accept.tsx` already has the `ColorReference` `upsert` hook (lines ~137–167) **guarded on `payload.swatchHex`**. Today nothing supplies `swatchHex`, so the row never materializes. **Your job is to make a swatch source flow through this hook** (see Scope below) — do NOT duplicate the upsert in a new place; reuse or extend the existing one.
    - The `accept` endpoint folds in Correct (ACCEPTED = no edits, CORRECTED = any chip diffs proposed_*). The auto-backfill must fire for **both** ACCEPTED and CORRECTED, per the issue AC and ADR 0002 ("a confirmed binding may auto-populate the reference").
4. `docs/adr/0002-color-grounding-via-optional-reference.md` — **the moat. Read in full.** Key constraints your code must honor:
    - Reference is **per-Product, not per-store** — "Sage" on Product A ≠ "Sage" on Product B. The unique key is `(shopId, productShopifyId, colorLabel)`. Never borrow a swatch across products.
    - Reference is **optional** — skipping the JIT prompt must NOT block scope-lock or any pipeline step. A product with no reference falls back to label-only inference (lower confidence ceiling).
    - "A confirmed binding (after merchant review) may auto-populate the reference for that color/Product **if none exists**." → auto-backfill is **create-if-absent**, never overwrite a merchant-provided reference. **Provenance precedence:** merchant-provided (`MERCHANT_HEX | MERCHANT_SWATCH_UPLOAD | MERCHANT_EYEDROPPER`) wins over `AUTO_FROM_CONFIRMED_BINDING`; among equals, newer wins over older. This is the `resolveForVLM` contract.
5. `prisma/schema.prisma` lines 293–315 — the `ColorReference` model and `ColorReferenceSource` enum. **The model already exists** (created in an earlier slice). Fields: `id`, `shopId`, `productShopifyId`, `colorLabel`, `hex String?`, `swatchR2Key String?`, `source`, `createdAt`, `updatedAt`. `@@unique([shopId, productShopifyId, colorLabel])`. Enum values: `MERCHANT_HEX | MERCHANT_SWATCH_UPLOAD | MERCHANT_EYEDROPPER | AUTO_FROM_CONFIRMED_BINDING`. **No schema change should be needed** — confirm before adding any migration; if you do add one, follow `docs/migration-discipline.md` (additive + reversible).
6. `worker/queues/classify.ts` lines 115–139 — **the VLM consumer is ALREADY wired.** classify loads `ColorReference` rows for `scopedProductIds`, filters to those with a `swatchR2Key`, and maps them into `colorReferences: [{ productShopifyId, colorLabel, imageR2Key }]` passed to `vlmAdapter.classifyVariant`. **Read this carefully** — it currently passes *only swatch-image references* (filters `cr.swatchR2Key`), so a **hex-only** reference (the dominant JIT capture path — paste a hex) is silently dropped. The `VlmInput.colorReferences` shape in `app/lib/ai/types.ts` only carries `imageR2Key`, not `hex`. **This is the gap to resolve** — see "VLM consumer" in Scope. Confirm whether the VLM adapter can consume a hex (read `app/lib/ai/live/vlm.ts` and `app/lib/ai/mock/vlm.ts`).
7. `app/lib/ai/types.ts` — `VlmInput.colorReferences?: Array<{ productShopifyId; colorLabel; imageR2Key }>`. Decide (and document) how a hex-only reference reaches the VLM: either (a) widen the contract to `{ productShopifyId; colorLabel; imageR2Key?; hex? }` and have the adapter render the hex into its prompt, or (b) keep references image-only and out-of-scope the hex→VLM path for this slice (the hex still drives the scope-picker badge and the merchant-facing swatch). **Recommended: (a)** — a pasted hex is the cheapest, most common moat input; dropping it from the VLM defeats the AC "classify payload includes the relevant Product's references." Confirm the adapters can use it; if the live adapter can't yet, wire the contract and have the live adapter render the hex as a small inline color chip or a textual hint, and make the mock adapter assert it received the references (the testable part).
8. `docs/wireframes.md` §2 "Scope Picker" (lines 121–273) — **the badge surface.** Line 159–161 show the `[ Missing color refs (N) ]` badge per product row. Lines 269–273 ("Out of scope") explicitly say: *"The Color Reference capture modal triggered when a merchant clicks the missing-color-refs badge: #19. This wireframe only surfaces the badge."* **So #18/#11 already render the badge; you build the modal it opens AND the post-confirm auto-trigger.** Read `app/components/DropScopeList.tsx` and `app/components/dropScopeList.helpers.ts` — `computeMissingColorRefCount` already computes the distinct-missing-color count per product (a Red on 5 variants counts as 1). Reuse it; do not re-derive.
9. `app/routes/app.drops.new.scope.tsx` — **the scope route.** Read the whole file:
    - The loader already loads `ColorReference` rows for `scopedProductIds` and threads them to `DropScopeList` as `colorReferences`.
    - The **action** calls `lockScope` and `return redirect("/app/drops/new/upload?dropId=...")` on success. **This is the scope-confirm moment.** The JIT modal must open *after* a successful confirm. Decide the trigger: the cleanest is **client-side** — the Resource Picker confirm flow stages products, the action locks scope, and on the redirect to `/upload` (or on the populated scope view when products are present but some colors lack refs) the JIT modal mounts. **Re-read the AC:** "After scope confirm, if any in-scope color lacks a `ColorReference`, the JIT modal opens." Skipping must not block scope-lock — so the modal is non-blocking: scope is already locked by the time it shows. Pick a concrete trigger point and document it (recommended: the modal lives on the **upload** step's loader-fed flag `missingColorRefs.length > 0`, OR on the scope step's populated view immediately after the `lockScope` redirect — whichever avoids a redirect race; spike both and choose).
10. `app/components/ColorSwatch.tsx` — **already built** (filled square for a known hex, hollow placeholder for missing). Reuse it in the modal and badge. Do NOT build a second swatch component.
11. `app/routes/app.api.bindings.$bindingId.accept.tsx` — the auto-backfill hook (read in full). The `upsert` is gated on `typeof payload.swatchHex === "string" && payload.swatchHex.length > 0`. **Two options for the swatch source on accept/correct:**
    - (a) **Eyedropper on the processed photo's dominant non-background color** at accept time — requires a server-side pixel-sampling utility (load the processed image bytes from R2, find the dominant non-transparent/non-background color, return a hex). This is the ADR's "capture a swatch from the photo."
    - (b) **Use the VLM's returned color metadata** — but the VLM returns a color *label*, not a pixel value (read `VlmAdapter.classifyVariant`'s return shape in `app/lib/ai/types.ts` — `color: string`, no hex). So (b) gives no swatch hex today.
    - **Recommended: (a)** — implement a small, well-tested dominant-color sampler (e.g. with `sharp`, already a dep — confirm via `package.json`) under `app/lib/color-references/`, call it inside the accept transaction when no reference exists for the (Product, Color), and feed the resulting hex into the existing upsert. Keep the sampler pure-ish (bytes in, hex out) so it's unit-testable without R2. **Document the dominant-color algorithm and its limits** (it's a heuristic; a wrong swatch is worse than none, so guard: only persist when the sampler returns a confident single dominant color, else skip — provenance stays clean).
12. `app/lib/r2/storage.ts` — `signGet(key, { ttlSeconds })`, `mintUploadUrl(...)`, `putObject(...)`, `getObject`/byte-fetch helpers. The eyedropper-from-past-photo needs to (a) list recent bound assets for the shop (their `r2KeyProcessed`), (b) sign GET URLs so the browser canvas can load them, and (c) capture a clicked pixel client-side and POST the hex. The dominant-color sampler (item 11a) needs to read processed image bytes server-side — confirm the byte-read helper (`getObject` or equivalent; if absent, add a thin `readObject(key): Promise<Buffer>` to `storage.ts`, in scope).
13. `app/routes/app.api.uploads.presign.ts` and `app/routes/app.api.uploads.$assetId.complete.tsx` — the existing presigned-PUT upload pattern. **If** you support `MERCHANT_SWATCH_UPLOAD` (uploading a swatch image file) in the JIT modal, mirror this pattern (presign → browser PUT → persist `swatchR2Key`). **The issue AC only lists hex paste + eyedropper + skip** — swatch *file* upload is NOT in the AC. Out-of-scope it unless trivial; the enum value `MERCHANT_SWATCH_UPLOAD` exists for a Settings surface (a later slice), not this one. Document the decision.
14. `app/lib/i18n/locales/en.json` — all new strings go here under a new `drops.colorRefs.*` (or similar) namespace; render via `useTranslation()` (project memory: **react-i18next, never hand-rolled `t()`**). Read `docs/microcopy.md` for voice — no "please", no "oops", no celebratory adjectives; meaningful link labels; the error-message template.
15. `docs/data-model.md` — search "ColorReference" for canonical field semantics.
16. `app/lib/test/factories.ts` — `makeColorReference(prisma, shopId, productShopifyId, colorLabel, overrides)` (defaults `source: MERCHANT_HEX`), `makeBinding`, `makeAsset`, `makeDrop`, `makeShop`. **Reuse in tests.** The auto-backfill test seeds a Drop + PENDING_REVIEW Binding with a `proposedColor`, hits the accept endpoint, and asserts exactly one `ColorReference` row with `source: AUTO_FROM_CONFIRMED_BINDING`.
17. `vitest.integration.config.ts` and `docker-compose.test.yml` — integration substrate (real Postgres + real Redis, `AI_PROVIDER=mock`). Project memory: **run worker integration tests with `AI_PROVIDER_SHOPIFY_BIND=mock`** (a `bind=live` `.env` breaks integration tests). The auto-backfill test exercises the accept endpoint → confirm it doesn't require a live Shopify bind.
18. Project memory you must respect:
    - **i18n via react-i18next** — never hand-rolled.
    - **Polaris Web Components only (ADR 0005)** — `<s-modal>`, `<s-text-field>`, `<s-button>`, etc. No Polaris React. The eyedropper canvas is the one place you need a raw `<canvas>` (or an `<s-image>` with a click-to-sample overlay) — document the escape hatch like `ColorSwatch.tsx` documents its inline-style hatch.
    - **Diagnose before fixing** — for the auto-backfill, reproduce the "no reference exists → exactly one row created; reference already exists → no duplicate, no overwrite" behavior in a test you watch go red then green. Don't ship the create-if-absent guard untested.

## Band

Issue #19 is labeled `tdd:test-after` (UI) with `tdd:integration-first` underneath for the rules. Follow both workflows in `AGENTS.md`:

- **`tdd:integration-first` — auto-backfill** (`app/lib/color-references/__tests__/autoBackfill.test.ts`, write first). Real Postgres. Cover: a confirmed binding (ACCEPTED **and** CORRECTED) for a (Product, Color) with no prior reference creates exactly one `ColorReference` row with `source: AUTO_FROM_CONFIRMED_BINDING`; a confirmed binding for a (Product, Color) that **already has** a reference creates **no** new row and does **not** overwrite the existing one (provenance preserved); the unique-key idempotency holds under a double accept (no duplicate-key crash). Whether you test this at the endpoint level (hit `accept.tsx`) or extract a pure `backfillColorReference({ tx, shopId, productShopifyId, colorLabel, hex })` helper and test that directly — **prefer the extracted helper** (pure, fast, reused by the endpoint), with one endpoint-level integration test that proves the wiring.
- **`tdd:integration-first` — resolveForVLM** (`app/lib/color-references/__tests__/resolveForVLM.test.ts`, write first). `resolveForVLM(dropId)` (or `(shopId, productShopifyIds)`) returns the **active** reference per (Product, Color): merchant-provided wins over auto-backfilled; among same provenance, newer wins. Cover: only-auto → returns auto; merchant + auto for same pair → returns merchant; two auto rows (shouldn't happen given the unique key, but test the comparator) → newer; a pair with no reference → absent from the result. This resolver is what classify should call (or its logic must match what classify does today). **Reconcile with `worker/queues/classify.ts`** — either classify calls this resolver, or the resolver encodes the same selection classify already does; do not let two divergent selection rules exist.
- **`tdd:test-after` — JIT modal + eyedropper + scope badge.** Build to spec; verify manually. The verification gap is: the modal opening after scope confirm, the three entry methods (hex paste validated, eyedropper canvas pixel-click, per-row skip, "Skip all"), the persisted provenance, and the scope-picker badge. List these in the PR with screenshots/recording.

## Scope of this issue (don't exceed it)

What's in scope:

**Color Reference storage module** at `app/lib/color-references/`:

- `index.ts` — public surface.
- `backfill.ts` — `backfillColorReference(args)`: create-if-absent a `ColorReference` with `source: AUTO_FROM_CONFIRMED_BINDING`. Idempotent on the unique key; never overwrites a merchant row. Pure-ish (takes a Prisma tx client + the tuple + hex). Called by the accept endpoint.
- `resolveForVLM.ts` — `resolveForVLM(...)`: returns the active reference per (Product, Color) honoring provenance precedence (merchant > auto; newer > older). Returns a shape the classify payload consumes (`{ productShopifyId, colorLabel, hex?, imageR2Key? }`).
- `dominantColor.ts` — `sampleDominantColor(bytes): { hex } | null`: server-side dominant non-background color from a processed (background-removed) image. Returns null when no confident single color (skip backfill rather than persist a wrong swatch). Pure (bytes in, hex out) — unit-testable with a fixture PNG.
- `crud.ts` (or fold into `index.ts`) — create/read/list `ColorReference` rows for the JIT modal's persistence (hex paste, eyedropper). Upserts on the unique key with the correct `source`.

**JIT capture modal** (component, e.g. `app/components/ColorRefCaptureModal.tsx`):

- A `<s-modal>` listing each in-scope color **without** an associated `ColorReference` (computed via `computeMissingColorRefCount` / a per-color expansion of it — you need the *labels*, not just the count; add a `listMissingColorRefs(snapshot, references): Array<{ productShopifyId, productTitle, colorLabel }>` helper alongside the existing count helper, in `dropScopeList.helpers.ts` or the color-references module).
- Per missing color, three entry options:
    - **Paste hex:** an `<s-text-field>` validated as a hex (`#RGB` / `#RRGGBB`); on save, persist `ColorReference { hex, source: MERCHANT_HEX }`.
    - **Eyedrop from a past photo:** opens a photo picker showing recent bound assets (their signed processed thumbnails); clicking a pixel on a `<canvas>` reads that pixel's RGB → hex; on save, persist `ColorReference { hex, source: MERCHANT_EYEDROPPER }`.
    - **Skip** (per row) and **Skip all** (dismiss the modal). Skipping persists nothing and does NOT block.
- Renders the `ColorSwatch` next to each captured/typed value.
- The trigger: opens after a successful scope confirm when missing colors exist (see required-reading item 9 — pick a concrete, race-free trigger and document it).

**Auto-backfill wiring** in `app/routes/app.api.bindings.$bindingId.accept.tsx`:

- Inside the existing accept transaction, when no `ColorReference` exists for `(shopId, finalProductShopifyId, colorLabel)`, call `sampleDominantColor` on the asset's processed image bytes; if it returns a confident hex, call `backfillColorReference`. This **replaces the `payload.swatchHex`-only guard** — the hex now comes from the photo, not the request body. Fire for both ACCEPTED and CORRECTED. Keep the `swatchHex` payload path too if it's free (a future caller could still pass one), but the photo-sampler is the live source.
- The `colorLabel` is `binding.proposedColor` (ACCEPTED) or the corrected color. **Note the #18 decision:** color is variant-encoded (no `finalColor` column) — a color correction comes in as a different `finalVariantShopifyId`. So to know the *corrected color label* for backfill, you must map `finalVariantShopifyId` → color via `Drop.variantSnapshot`. Read the snapshot in the endpoint (or pass the label explicitly from the client). Document the mapping.

**VLM consumer** in `worker/queues/classify.ts` + `app/lib/ai/types.ts`:

- Ensure hex-only references reach the VLM (widen `VlmInput.colorReferences` to carry `hex?` alongside `imageR2Key?`, OR have classify call `resolveForVLM` and pass whatever each reference has). Update the mock VLM adapter to record/assert it received the references (the testable hook). Update the live adapter to use them (render hex as a chip/hint or pass the swatch image) — keep within ADR 0003 (Gemini Flash) and the cost envelope.
- **Confirm classify already loads references** (it does, lines 115–139) — your change is making hex-only ones flow and aligning with `resolveForVLM`.

**Scope-picker badge** (already rendered by #11/#18) — verify it shows the distinct-missing count and that the count drops after the JIT modal captures references. If the badge is click-to-open-modal, wire that click here.

What's NOT in scope:

- **Settings-page Color Reference management** (full CRUD grid, swatch *file* upload via `MERCHANT_SWATCH_UPLOAD`) — a later slice. The enum value exists; this issue does not build that surface.
- **Re-classifying already-processed photos** when a reference is added mid-Drop — the reference helps *future* classify jobs; no retroactive re-run.
- **A confidence-improvement benchmark harness** — the issue says "confidence improves measurably on a curated test set"; building/curating that golden set is `app/lib/ai/__tests__/golden/` territory (a separate effort). For this slice, prove the references *reach* the VLM (mock adapter assertion) and document the golden-set follow-up.
- **Editing/deleting references from inside the Review Queue or the modal after save** — capture-only this slice.
- **Cross-product swatch borrowing** — forbidden by ADR 0002; never implement.

If you find yourself building the Settings color-reference grid, a re-classify trigger, or the golden benchmark harness, stop. **This issue is "storage module + JIT modal + auto-backfill wiring + VLM hex path + badge verification" — nothing else.**

## Test cases — explicit, PRD/issue/ADR-derived

### `app/lib/color-references/__tests__/autoBackfill.test.ts` — integration, real Postgres, write first

- **No prior reference → exactly one auto row:** seed Shop + Drop (PROCESSING) + Asset (processed) + PENDING_REVIEW Binding with `proposedColor: "Sage"`, `proposedProductShopifyId: P`. Accept (no edits). Assert exactly one `ColorReference` for `(shop, P, "Sage")` with `source: AUTO_FROM_CONFIRMED_BINDING` and a non-null `hex` (from the sampler — use a fixture image with a known dominant color; assert the hex is within tolerance of expected).
- **CORRECTED also backfills:** accept with a corrected variant whose snapshot color is "Cream". Assert the auto row is created for `(shop, P, "Cream")`.
- **Reference already exists → no new row, no overwrite:** pre-seed `makeColorReference(... "Sage", { source: "MERCHANT_HEX", hex: "#9CAF88" })`. Accept a Sage binding. Assert still exactly one row, `source` still `MERCHANT_HEX`, `hex` unchanged.
- **Idempotent double-accept:** the unique key prevents a duplicate; a re-accept (409 from the endpoint, or a direct double-call of `backfillColorReference`) leaves exactly one row, no crash.
- **Sampler returns null → no row:** feed a fixture with no confident dominant color (e.g. fully transparent or multi-color noise); assert no `ColorReference` is created (clean provenance — better none than wrong).

### `app/lib/color-references/__tests__/resolveForVLM.test.ts` — integration, write first

- **Only auto → returns auto:** one `AUTO_FROM_CONFIRMED_BINDING` row for (P, Sage). `resolveForVLM` includes it.
- **Merchant beats auto:** a `MERCHANT_HEX` and an `AUTO_FROM_CONFIRMED_BINDING` for the same (P, Sage) — resolver returns the merchant one. (Given the unique key, both can't coexist for the same tuple — so construct this across the precedence comparator with two tuples, or test the comparator directly with in-memory rows. Document how you exercise precedence given the unique constraint.)
- **Newer beats older** among same provenance (comparator-level).
- **No reference → absent:** a (P, Color) with no row doesn't appear in the result.
- **Hex-only reference is included** (the gap classify currently drops) — a `MERCHANT_HEX` row with `hex` but null `swatchR2Key` appears in the resolved set the VLM receives.
- **Scope filter:** only references for the Drop's `scopedProductIds` are returned.

### `app/lib/color-references/__tests__/dominantColor.test.ts` — unit, write first

- Fixture PNG with a flat sage region on transparent background → returns a hex within tolerance of #9CAF88.
- Fully transparent PNG → returns null.
- Multi-color noisy PNG with no clear dominant → returns null (or the documented behavior; pick and assert).

### VLM payload test (extend existing classify coverage)

- A classify job for a Drop whose scoped product has a **hex-only** `ColorReference` → the mock VLM adapter receives `colorReferences` including that reference (assert via a recording mock). This proves AC "classify payload includes the relevant Product's references."

### Cross-cutting

- No `console.log` in any added file.
- TypeScript strict: zero `any`, zero `as unknown as X`.
- Polaris Web Components only — `grep -rn "@shopify/polaris" app/` returns nothing.
- All new strings in `app/lib/i18n/locales/en.json`; rendered via `useTranslation()`.
- Hex validation rejects malformed input (`"green"`, `"#12"`, `"#12345"`); accepts `#RGB` and `#RRGGBB` (case-insensitive). Test the validator.
- Migration only if you genuinely need a schema change (you shouldn't) — additive + reversible.

### Manual verification (per `tdd:test-after`)

- Confirm scope on a Drop with an in-scope color lacking a reference → the JIT modal opens listing that color.
- Paste a valid hex → save → the `ColorReference` row exists with `source: MERCHANT_HEX`; the scope-picker missing-refs badge count drops by one.
- Open the eyedropper, click a pixel on a past bound photo → the captured hex appears in a `ColorSwatch`; save → row with `source: MERCHANT_EYEDROPPER`.
- Skip one row, then "Skip all" → modal dismisses, scope stays locked, no rows written for the skipped colors, the merchant proceeds to upload unblocked.
- Accept a Review Queue card for a previously-unreferenced color → a `ColorReference` row appears with `source: AUTO_FROM_CONFIRMED_BINDING` (verify in Postgres).
- Trigger a classify job (mock) for a product with a hex-only reference → confirm (logs / mock assertion) the VLM received it.

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout. Strict mode on. No `any`. No `as unknown as X`.
- Polaris Web Components (`<s-*>`) only; Polaris React forbidden (ADR 0005). The eyedropper `<canvas>` is a documented escape hatch.
- React Router 7 loaders/actions.
- i18n via react-i18next; no hand-rolled `t()`.
- `sharp` for image sampling if already a dependency (confirm in `package.json`); otherwise pick a tiny, well-maintained sampler and justify it.
- Migrations (if any) follow `docs/migration-discipline.md`.
- `pnpm` is the package manager.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention":

- Branch from `main`: `git checkout main && git pull && git checkout -b issue-19-color-reference-manager-jit-capture-modal-auto-backfill-from-confirmed-reviews`
- Commit only on this branch. Never commit to `main`.
- PR title: `Color Reference manager: JIT capture modal + auto-backfill from confirmed reviews (#19)`. Body: `Closes #19`, verification output, HITL evidence.
- Open the PR via `gh pr create --base main --title "..." --body-file <path>`. Do not merge.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:integration app/lib/color-references/__tests__/autoBackfill.test.ts` — every case passes.
2. `pnpm test:integration app/lib/color-references/__tests__/resolveForVLM.test.ts` — every case passes.
3. `pnpm test:unit app/lib/color-references/__tests__/dominantColor.test.ts` — every case passes.
4. `pnpm test:integration` — full integration suite green (use `AI_PROVIDER=mock`, `AI_PROVIDER_SHOPIFY_BIND=mock`).
5. `pnpm test:unit` — full unit suite green.
6. `pnpm typecheck` — clean.
7. `pnpm lint` — passes; no `console.log`.
8. **Migration status** (if you added one): `pnpm prisma migrate status` clean.
9. **JIT modal smoke (HITL):** boot web + worker with `AI_PROVIDER=mock`; create a Drop, scope a product whose colors have no references, confirm scope → modal opens; paste a hex, eyedrop a pixel, skip a row, "Skip all"; confirm the persisted rows + provenance in Postgres and the badge count drop.
10. **Auto-backfill smoke (HITL):** hand-walk a Drop to PROCESSING with a PENDING_REVIEW binding for a previously-unreferenced color; Accept it; confirm one `AUTO_FROM_CONFIRMED_BINDING` row in Postgres.
11. **VLM payload smoke (HITL):** seed a hex-only reference; trigger classify; confirm the VLM received it (worker logs / mock recording).
12. Greps (must all return nothing):
    - `grep -rn "@shopify/polaris" app/`
    - `grep -rn "console.log" app/lib/color-references/ app/components/ColorRefCaptureModal.tsx`
13. **TDD discipline check:** git history shows the `autoBackfill`, `resolveForVLM`, and `dominantColor` test files committed *before* their implementations, failing for the right reason first.

Document every check in the PR description with output. Numbers, not adjectives. For UI items, paste screenshots/recording.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:

- Did you confirm scope on a real Drop with a missing color reference and **see with your own eyes** the JIT modal open?
- Did you paste a hex, save, and confirm in Postgres a `ColorReference` row with `source: MERCHANT_HEX`?
- Did you eyedrop a pixel from a past photo and confirm the captured hex matches what you clicked + persists with `source: MERCHANT_EYEDROPPER`?
- Did you Skip all and confirm scope stays locked and the merchant proceeds unblocked (the reference is optional, per ADR 0002)?
- Did you Accept a Review Queue card for a previously-unreferenced color and confirm **exactly one** `AUTO_FROM_CONFIRMED_BINDING` row appeared — and that accepting a color that *already* had a merchant reference did **not** overwrite it?
- Did you confirm a hex-only reference actually reaches the VLM (not silently dropped by the `swatchR2Key` filter)?
- Did you confirm the keystone tracer test still passes?
- Would you bet $100 that the moat compounds — that the second Drop for a product classifies its colors more reliably because the first Drop's confirmations seeded the references?

**This issue is where the moat is built and harvested.** If the JIT modal never opens, merchants never seed references. If auto-backfill overwrites a merchant swatch, the moat corrodes. If hex-only references are dropped before the VLM, the cheapest moat input is wasted. No "should work" claims — watch it run.

## Deliverables

- A PR titled `Color Reference manager: JIT capture modal + auto-backfill from confirmed reviews (#19)` targeting `main` from the `issue-19-...` branch.
- Files added/changed:
    - `app/lib/color-references/index.ts`, `backfill.ts`, `resolveForVLM.ts`, `dominantColor.ts`, `crud.ts` (new module).
    - `app/components/ColorRefCaptureModal.tsx` (new) — the JIT modal.
    - `app/components/dropScopeList.helpers.ts` — add `listMissingColorRefs` (the label-level expansion of the existing count helper).
    - `app/routes/app.api.bindings.$bindingId.accept.tsx` — wire the photo-sampler swatch source into the existing auto-backfill upsert (both ACCEPTED + CORRECTED).
    - `worker/queues/classify.ts` + `app/lib/ai/types.ts` + `app/lib/ai/mock/vlm.ts` + `app/lib/ai/live/vlm.ts` — hex-only references reach the VLM.
    - `app/routes/app.drops.new.scope.tsx` (and/or the upload route) — JIT modal trigger after scope confirm.
    - `app/lib/r2/storage.ts` — `readObject(key): Promise<Buffer>` if absent (for the server-side sampler).
    - API route(s) for persisting captured references from the modal (hex / eyedropper), e.g. `app/routes/app.api.drops.$dropId.color-references.tsx` — mirror the existing route auth + shop-ownership pattern.
    - `app/lib/color-references/__tests__/autoBackfill.test.ts`, `resolveForVLM.test.ts`, `dominantColor.test.ts`.
    - `app/lib/i18n/locales/en.json` — new `drops.colorRefs.*` strings.
    - A fixture image under the color-references test dir for the dominant-color sampler.
- PR body that includes:
    - Verification command output (items 1–13).
    - Screenshots/recording for HITL items 9–11.
    - The JIT-modal trigger-point decision (where it mounts; why race-free).
    - The auto-backfill swatch-source decision (photo dominant-color sampler; the confidence guard that skips rather than persists a wrong swatch).
    - The variant→color mapping for CORRECTED backfill (no `finalColor` column; via `variantSnapshot`).
    - The hex→VLM contract decision (widened `VlmInput.colorReferences` vs `resolveForVLM` selection) and how the live adapter uses a hex.
    - The provenance-precedence rule (merchant > auto; newer > older) and how `resolveForVLM` reconciles with classify's existing selection.
    - The `MERCHANT_SWATCH_UPLOAD` out-of-scope note (Settings, later slice).
    - The golden-confidence-benchmark follow-up note (references reach the VLM now; measuring the lift is a separate effort).
- Issue #19's acceptance criteria checkboxes ticked.

## When you're stuck

- **JIT modal trigger race** — `lockScope` returns a `redirect`. If you mount the modal on the scope page, it may unmount mid-redirect. Safer: gate the modal on a loader flag on the **upload** step (`missingColorRefs.length > 0`), computed from `variantSnapshot` minus existing references. Spike both; document the choice.
- **CORRECTED color label** — the binding stores `finalVariantShopifyId`, not a color. Map it through `Drop.variantSnapshot` (`{ variantId → color }`). If the client already knows the corrected label, pass it in the accept payload's `colorLabel` (the endpoint already accepts that field) — simplest path; document it.
- **Dominant-color heuristic** — background-removed images have transparent pixels; sample only opaque pixels, bucket by quantized RGB, take the mode; require the mode to exceed a coverage threshold (e.g. ≥ 25% of opaque pixels) else return null. Tune against the fixture; a wrong swatch is worse than none.
- **Hex → VLM** — if the live Gemini adapter can't consume a hex chip cleanly, render a tiny solid-color PNG from the hex server-side and pass it as the swatch image (reuse `sharp`), OR include the hex in the textual prompt as ground truth. Keep the mock adapter's assertion on the structured `colorReferences` it receives — that's the deterministic test.
- **Precedence under the unique key** — `(shopId, productShopifyId, colorLabel)` is unique, so merchant + auto can't both exist for one tuple. The precedence rule matters for the *comparator* (and for the create-if-absent guard: an existing merchant row blocks the auto create). Test the comparator in isolation; test the guard at the endpoint.
- **Optional means non-blocking** — every skip path (per-row, Skip all, modal dismiss) must leave scope locked and the wizard advancing. If a missing reference ever blocks the merchant, you've broken ADR 0002.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 12–18 bullets:
    - The auto-backfill rule (create-if-absent, both ACCEPTED + CORRECTED, never overwrite merchant) and where it wires into the existing `accept.tsx` hook.
    - The swatch source (photo dominant-color sampler) + the skip-when-unsure guard.
    - The CORRECTED color-label mapping (variant → snapshot color).
    - The `resolveForVLM` precedence rule and its reconciliation with classify's current selection.
    - The hex→VLM contract decision.
    - The JIT modal's three entry methods + the trigger point.
    - The scope badge reuse (`computeMissingColorRefCount` + new `listMissingColorRefs`).
    - The storage module shape (`backfill`, `resolveForVLM`, `dominantColor`, `crud`).
    - Why skipping never blocks (ADR 0002 optional).
    - The `MERCHANT_SWATCH_UPLOAD` out-of-scope decision.
    - Any PRD/wireframe/ADR ambiguity.
3. Wait for confirmation.
4. **Write `dominantColor.test.ts` + `autoBackfill.test.ts` + `resolveForVLM.test.ts` first.** Run them (failing). Implement the storage module case by case. Commit per case.
5. Wire the auto-backfill into `accept.tsx`. Confirm the endpoint-level integration test goes green. Commit.
6. Wire the hex→VLM path in classify + the adapters. Confirm the mock-adapter assertion. Commit.
7. Build the JIT modal + the persistence API route + the trigger. Confirm with seeded data. Commit.
8. Wire the eyedropper canvas + the past-photo picker. Capture a pixel; confirm the hex. Commit.
9. Live HITL smokes (items 9–11). Capture evidence.
10. Verify (items 1–13), open the PR with the evidence.
