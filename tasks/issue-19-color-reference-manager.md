# Issue #19 — Color Reference manager: JIT capture modal + auto-backfill

Branch: `issue-19-color-reference-manager-jit-capture-modal-auto-backfill-from-confirmed-reviews`

Band: `tdd:test-after` (UI) with `tdd:integration-first` underneath (rules).

Confirmed decisions:
- Sampler guard: **skip backfill unless `asset.r2KeyProcessed` exists** (sampling a raw photo would include background → corrodes the moat).
- Hex→VLM: **textual prompt hint** in `buildPrompt` (no synthesized PNG). Mock adapter asserts it received the references.

Naming note: integration test files use the `.integration.test.ts` suffix (the vitest
integration config keys on it). The issue prose said `__tests__/autoBackfill.test.ts`;
the real files are `autoBackfill.integration.test.ts` / `resolveForVLM.integration.test.ts`.

## Tasks

### Storage module — `app/lib/color-references/`
- [ ] `dominantColor.ts` — `sampleDominantColor(bytes): { hex } | null` (sharp; opaque-only; quantized mode; ≥25% coverage threshold else null).
- [ ] `resolveForVLM.ts` — comparator (merchant>auto; newer>older) + `resolveForVLM(db, shopId, productShopifyIds)` returning `{ productShopifyId, colorLabel, hex?, imageR2Key? }`.
- [ ] `backfill.ts` — `backfillColorReference({ tx, shopId, productShopifyId, colorLabel, hex })` create-if-absent, never overwrites merchant.
- [ ] `crud.ts` — `upsertColorReference` for hex/eyedropper captures (correct source).
- [ ] `index.ts` — public surface.

### Tests (write first, watch fail)
- [ ] `__tests__/dominantColor.test.ts` (unit) + fixture PNGs.
- [ ] `__tests__/autoBackfill.integration.test.ts`.
- [ ] `__tests__/resolveForVLM.integration.test.ts`.
- [ ] Extend classify coverage: mock VLM receives a hex-only reference.

### Auto-backfill wiring — `app.api.bindings.$bindingId.accept.tsx`
- [ ] Replace `swatchHex`-only guard with photo-sampler source (both ACCEPTED + CORRECTED).
- [ ] CORRECTED color label via `Drop.variantSnapshot` (variantId→color), payload `colorLabel` wins.
- [ ] Flip existing `api.bindings.accept.integration.test.ts` "no-row" assertion to assert the AUTO row.

### VLM consumer — classify + types + adapters
- [ ] Widen `VlmInput.colorReferences` to carry `hex?` + optional `imageR2Key?`.
- [ ] classify calls `resolveForVLM` (single selection rule; keeps hex-only).
- [ ] live `buildPrompt` renders hex as a textual ground-truth hint; mock records references.

### JIT modal + persistence + trigger
- [ ] `dropScopeList.helpers.ts` — add `listMissingColorRefs`.
- [ ] `ColorRefCaptureModal.tsx` — hex paste / eyedropper / per-row skip / Skip all; reuse `ColorSwatch`.
- [ ] `app.api.drops.$dropId.color-references.tsx` — persist captures.
- [ ] Upload step loader flag `missingColorRefs` + mount modal when >0.
- [ ] `r2/storage.ts` — `readObject(key): Promise<Buffer>`.
- [ ] en.json `drops.colorRefs.*` strings.

### Verify
- [ ] integration + unit suites green, typecheck, lint, greps.

## Review

### Implemented
- Storage module `app/lib/color-references/` (dominantColor, backfill, resolveForVLM, crud, hex, index).
- Auto-backfill wired into `accept.tsx` (ACCEPTED + CORRECTED; photo sampler source; snapshot variant→color map; skip-when-unsure + skip-when-no-processed-image guards).
- VLM consumer: widened `VlmInput.colorReferences` (hex?), classify calls `resolveForVLM`, live adapter renders hex as prompt hint, mock records refs.
- JIT modal `ColorRefCaptureModal.tsx`, persist route, `listMissingColorRefs`, upload-step trigger, en.json strings.

### Verification (numbers)
- Unit: 421 passed (incl. dominantColor 5, hex 6, listMissingColorRefs 4, mock recording 2).
- Integration (issue-19 files): autoBackfill 4, resolveForVLM 10, accept 12, color-references route 7, classify 9 — all green.
- typecheck clean; lint adds zero errors (13 pre-existing no-console in prisma/ scripts, unchanged on main).
- 1 pre-existing integration failure (`queues.integration.test.ts` log-capture) reproduces identically on main — not a regression.

### Decisions
- Sampler guard: skip backfill unless `r2KeyProcessed` exists + sampler returns a confident color (≥25% coverage).
- Hex→VLM: textual prompt hint, not a synthesized PNG.
- CORRECTED label via `Drop.variantSnapshot` (payload.colorLabel wins if supplied).
- Modal trigger on upload step (loader flag), not scope step (avoids redirect-unmount race).
- `MERCHANT_SWATCH_UPLOAD` out of scope (later Settings slice).

### Verification gap (HITL)
JIT modal open-on-confirm, eyedropper canvas pixel-click, and badge count-drop require a running embedded app + browser; documented in the PR for a human to click.
