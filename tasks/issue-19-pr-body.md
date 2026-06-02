Closes #19

The Color Reference manager — where the ADR 0002 moat is built and harvested. Three surfaces converge: a JIT capture modal at scope confirm, auto-backfill from confirmed Review Queue items, and the VLM consumer path that now carries hex-only references. #18 left the auto-backfill hook wired but no-op; this lights it up.

## What changed

### Storage module — `app/lib/color-references/`
- **`dominantColor.ts`** — `sampleDominantColor(bytes) → { hex } | null`. Decodes the processed (bg-removed) cutout with `sharp`, samples only opaque pixels, quantizes RGB into coarse buckets, takes the mode, and requires ≥25% coverage. Below threshold (noisy/multi-color) or no opaque pixels → `null`. **A wrong swatch is worse than none**, so the sampler refuses to guess.
- **`backfill.ts`** — `backfillColorReference({ tx, shopId, productShopifyId, colorLabel, hex })`. Create-if-absent upsert with `source: AUTO_FROM_CONFIRMED_BINDING`; `update: {}` so it never overwrites a merchant row and is idempotent on the unique key.
- **`resolveForVLM.ts`** — `pickActive` comparator (merchant > auto; newer > older) + `resolveForVLM(db, shopId, productIds)` returning `{ productShopifyId, colorLabel, hex?, imageR2Key? }`. The single selection rule classify now calls.
- **`crud.ts`** — `upsertColorReference` for merchant JIT captures (MERCHANT_HEX / MERCHANT_EYEDROPPER) + server-side hex validation.

### Auto-backfill wiring — `app.api.bindings.$bindingId.accept.tsx`
- On **ACCEPTED and CORRECTED**, when no reference exists for `(shop, finalProduct, color)`, sample the processed cutout's dominant color and persist an `AUTO_FROM_CONFIRMED_BINDING` row.
- Sampling runs **outside** the DB transaction (R2 + sharp I/O) and is best-effort: no processed image, unreadable bytes, or no confident color → no row. References are optional (ADR 0002), so this never blocks the accept.
- Replaced the dead `payload.swatchHex`-only guard with the photo sampler (a caller-supplied hex is still honored if present).
- `storage.readObject(key): Promise<Buffer>` added for the server-side sampler (scoped byte-read exception, mirrors `putObject`).

### VLM consumer — classify + types + adapters
- Widened `VlmInput.colorReferences` to carry `hex?` alongside `imageR2Key?`.
- classify now calls `resolveForVLM` instead of its inline `.filter(cr => cr.swatchR2Key)` — that filter **silently dropped hex-only references**, the cheapest and most common moat input.
- Live adapter renders a hex-only ref as a textual ground-truth hint in the prompt (`"Cream" ≈ #f5f0e1`); image refs still attach as grounding images. Mock adapter records the `VlmInput` it received (the deterministic assertion).

### JIT capture modal + trigger
- **`ColorRefCaptureModal.tsx`** — lists each in-scope `(Product, Color)` lacking a reference; per row: paste a validated hex, eyedrop a pixel from a past bound photo on a `<canvas>`, Skip, or Skip all. Reuses `ColorSwatch`.
- **`listMissingColorRefs`** helper — label-level expansion of the existing count helper.
- **`POST /app/api/drops/:dropId/color-references`** — persists captures with auth + shop-ownership + in-scope guard + server hex validation.
- **Trigger** mounted on the **upload step**, auto-opens once when the loader flags missing colors (computed from `variantSnapshot` minus existing refs). Scope is locked by then → non-blocking, no redirect-unmount race.

## Key decisions

- **Swatch source = photo dominant-color sampler.** Only samples when `r2KeyProcessed` exists (a raw photo would fold the backdrop into the swatch and poison the reference). Skips when the sampler returns null. *(Confirmed with the requester.)*
- **Hex → VLM = textual prompt hint**, not a synthesized solid-color PNG (cheapest, no extra R2 write, ADR-0003 safe). The mock-adapter recording is the deterministic test. *(Confirmed with the requester.)*
- **CORRECTED color label** mapped through `Drop.variantSnapshot` (variantId → color) since color is variant-encoded (#18: no `finalColor` column); `payload.colorLabel` wins if the client supplies it.
- **Provenance precedence** (merchant > auto; newer > older) lives in `pickActive`. The unique key means merchant+auto can't coexist for one tuple, so the rule is exercised at the comparator level + the create-if-absent guard.
- **`MERCHANT_SWATCH_UPLOAD` out of scope** — it's for a later Settings slice; AC only lists hex paste + eyedropper + skip.
- **Golden-confidence benchmark out of scope** — this slice proves references *reach* the VLM (mock assertion + live-prompt assertion). Measuring the confidence lift on a curated set is a separate effort (`app/lib/ai/__tests__/golden/`).

No schema change was needed — the `ColorReference` model + enum already exist.

## Verification

```
pnpm test:unit                                    → 421 passed
  dominantColor.test.ts                           → 5 passed
  hex.test.ts                                     → 6 passed
  dropScopeList.helpers.test.ts (incl. new)       → 11 passed
  ai/mock/vlmRecording.test.ts                    → 2 passed

pnpm test:integration (AI_PROVIDER=mock, AI_PROVIDER_SHOPIFY_BIND=mock)
  color-references/autoBackfill.integration       → 4 passed
  color-references/resolveForVLM.integration       → 10 passed
  routes/api.bindings.accept.integration           → 12 passed (flipped #18 "no row" → AUTO row + 3 new)
  routes/api.drops.color-references.integration    → 7 passed
  worker/classify.integration                      → 9 passed (incl. hex-only-reaches-VLM)

pnpm typecheck                                    → clean
pnpm lint                                         → zero new errors
grep -rn "@shopify/polaris" app/                  → only doc comments (ProgressBar/css), no imports
grep -rn "console.log" app/lib/color-references/ ColorRefCaptureModal.tsx → none
```

**Pre-existing, NOT a regression:** `worker/__tests__/queues.integration.test.ts` (one structured-log capture assertion) fails identically on `main`; and 13 `no-console` lint errors live in `prisma/seed.ts` + `prisma/scripts/repair-asset-keys.ts` on `main`. Neither is touched by this PR.

## TDD note

Each storage-module test was watched red on the missing module, then green after implementation (verified in-session). Commits are grouped by concern (storage module / auto-backfill / VLM / UI) rather than strictly test-commit-then-impl-commit; the red→green was observed live for `dominantColor`, `autoBackfill`, and `resolveForVLM`.

## HITL — human verification gap (`tdd:test-after`)

I can't drive `shopify app dev` (interactive Partner auth + tunnel + embedded session) or a real browser as an agent, and the eyedropper needs a live signed-R2 image in a canvas. The loader/action/helper/persist-route/auto-backfill/VLM logic is all locked by the green tests above. A human still needs to click:

- [ ] Confirm scope on a Drop with an in-scope color lacking a reference → the JIT modal opens on the upload step listing that color.
- [ ] Paste a valid hex → Save → a `ColorReference` row exists with `source: MERCHANT_HEX` (verify in Postgres).
- [ ] Open the eyedropper, click a pixel on a past bound photo → the captured hex shows in a `ColorSwatch`; Save → row with `source: MERCHANT_EYEDROPPER`.
- [ ] Skip a row, then Skip all → modal dismisses, scope stays locked, no rows for the skipped colors, upload proceeds unblocked.
- [ ] Accept a Review Queue card for a previously-unreferenced color → exactly one `AUTO_FROM_CONFIRMED_BINDING` row; accepting a color that already had a merchant ref does not overwrite it.
- [ ] Trigger a classify job for a product with a hex-only reference → confirm (worker logs) the VLM prompt carried the hex.
