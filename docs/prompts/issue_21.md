You are implementing GitHub issue #21 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This issue builds **the Brand Canvas section in Settings** at `/app/settings` — the shop-wide background canvas that every processed photo is composited onto. The merchant picks a solid hex color (default `#FFFFFF`) **or** uploads a texture image, sees a live preview of a sample subject composited onto that canvas, and saves via the App Bridge Save Bar. **The worker side already exists** — the BG-removal pipeline already reads the configured canvas and composites onto it with `sharp`. Your job is the Settings UI + the texture-upload persistence path + the audit write, and to *verify* (not rebuild) the existing worker composite. After this slice, a merchant can configure their brand background once in Settings and have it applied to every photo the pipeline finalizes.

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. **Re-read the `tdd:test-after` and `tdd:integration-first` workflow sections.** This issue is `tdd:test-after` for the Settings UI (hex/texture controls, live preview, Save Bar) with `tdd:integration-first` *underneath* for the composite worker — but **the composite worker is already implemented** (see items 4–6). So in practice your test-first work is the **save action** (persistence + mutual exclusion + audit) as an integration test, and you only *add* a worker composite test if one is missing. The hex/texture/preview UI is the visual verification gap.
2. The issue: run `gh issue view 21 -R Horlarmeday/dropshelf`. Read the full body — the AC list (mutually-exclusive hex/texture, live preview, persist hex clearing R2 key or vice-versa, Save Bar + Discard, texture type/size validation + R2 key scheme, default `#FFFFFF`, audit log on save, worker composites via `sharp`), the `## TDD plan` (names `worker/__tests__/canvas-composite.test.ts`, calls the composite deterministic / image-hash testable, calls the settings UI a visual verification gap), and the **`Blocked by #6`** note (the Prisma schema — merged, it's this branch's history; `Shop.brandCanvasHex` / `Shop.brandCanvasR2Key` already exist).
3. `CONTEXT.md` line 69 §"Brand Canvas": *"Shop-wide background canvas configured in Settings. Either a hex color (default `#FFFFFF`) or an uploaded texture image. `sharp` composites the matted subject onto this canvas during pipeline finalization. Per-Product or per-Drop overrides are deferred."* This is canonical: **one canvas per shop, two mutually-exclusive kinds, overrides are out of scope.** Also read CONTEXT.md line 366 (audit log captures "canvas changes") and line 384 (the per-shop brand-canvas cache is a *deferred* optimization — do **not** build it here).
4. **The worker composite is ALREADY BUILT — read it to confirm, do not rebuild it.** `worker/queues/bg-removal.ts` — the BG-removal processor already loads `shop.brandCanvasHex` / `shop.brandCanvasR2Key` (the `prisma.shop.findUniqueOrThrow({ select: { brandCanvasHex, brandCanvasR2Key } })` call), resolves a `canvas` object (`brandCanvasR2Key ? { kind: "image", imageR2Key } : { kind: "hex", hex: brandCanvasHex ?? "#FFFFFF" }`), and passes it to `bgRemovalAdapter.remove(rawUrl, canvas)`. The default-`#FFFFFF`-when-null behavior the AC asks for is **already implemented here.**
5. `app/lib/ai/live/bgRemoval.ts` — the live adapter. Read **steps 5–6** of the `remove()` method and the `composite()` + `defaultSharpSurface.compositeOnCanvas()` helpers: the matted cutout is composited onto the Brand Canvas via `sharp` (hex → `sharp({ create: { background: hexToRgba(hex) } })`; image → fetch the signed canvas URL, `resize(width, height, { fit: "cover" })`, `composite([...])`), finalized to PNG, and written to the processed key via `putObject`. `app/lib/ai/types.ts` defines `BrandCanvas` = `{ kind: "hex" | "image"; hex?; imageR2Key? }`. **The AC's "worker reads the configured canvas and composites via `sharp` before writing `r2KeyProcessed`" is satisfied by this code.** Your only worker obligation is to confirm a test covers hex + texture compositing (item 6) and add one if it doesn't.
6. `worker/__tests__/` and `app/lib/ai/**/__tests__/` — **check whether the composite is already tested** (grep for `compositeOnCanvas`, `brandCanvas`, `canvas`, `hex`, `compositeOnCanvas` fakes via the `SharpSurface` seam). The live adapter exposes `__setLiveBgRemovalDeps` / `__resetLiveBgRemovalDeps` so a test injects a fake `sharp` surface. If hex-canvas and texture-canvas compositing are already asserted, **do not duplicate**; reference the existing test in the PR. If coverage is missing, add `worker/__tests__/canvas-composite.test.ts` per the issue's TDD plan: hex canvas composited at the configured color; texture canvas composited from the uploaded image; the worker resolves `null` fields to `#FFFFFF`. Use the injected-fake-sharp seam (no real native `sharp` decode in CI).
7. `app/routes/app.settings._index.tsx` — **the current Settings page.** Read the whole file. It has **no loader/action** (the loader returns `null`) and renders three placeholder `<s-section>`s: Brand Canvas, Plan & Billing, Color Library — each just a `<s-paragraph>` of a `…placeholder` i18n key. **You replace the Brand Canvas section** (loader: return the shop's current canvas config; action: persist + audit; component: the hex/texture controls + live preview + Save Bar). **Leave Plan & Billing and Color Library placeholders untouched** — they're separate issues. The header comment explains the auth boundary: *"Auth boundary is the parent layout (`app/routes/app.tsx`). Child loaders do not re-call `authenticate.admin` — see app._index.tsx for the why."* Keep that — the loader does **not** re-auth; the **action does** call `authenticate.admin` (form POSTs don't run parent loaders).
8. `docs/wireframes.md` §"Settings Page — `/app/settings`" (line 648) — the layout spec: *"three stacked `<s-card heading="...">` sections; 1. Brand Canvas — `<s-color-picker>` for hex (default `#FFFFFF`), or `<s-file-picker>` for texture upload (single file). Preview of canvas displayed to the right."* **Reconciliation you must make:** the wireframe and the issue both name `<s-color-picker>` and `<s-file-picker>`. Confirm against the installed Polaris Web Components version whether these elements actually exist/are stable (grep the app + `node_modules/@shopify/polaris*` types). If `<s-color-picker>` is not available, fall back to a text input with hex validation + a swatch preview div; if `<s-file-picker>` is not available, use a native file input / the affordance other upload surfaces use. **Document the chosen affordance and why** in the PR. Do not assume the WC exists because the spec names it.
9. `app/routes/app.drops.new.scope.tsx` and `app/routes/app.drops.new.upload.tsx` — **the App Bridge Save Bar precedent.** These already wire `useAppBridge()` from `@shopify/app-bridge-react` and a save-bar/contextual-save flow. Read how they surface the bar on dirty state and revert on discard, and mirror that exactly. Also read `app/components/SaveAndExitModal.tsx` for the existing dirty-state/confirm pattern. **Do not invent a Save Bar mechanism** — reuse the project's.
10. `app/lib/r2/storage.ts` — the R2 module. Read `putObject(key, bytes, contentType)`, `mintUploadUrl(params)`, `SUPPORTED_MIME_TYPES` (`["image/jpeg", "image/png"]`), and `MAX_OBJECT_SIZE_BYTES` (50 MB). **Reconciliations:** (a) the brand-canvas size cap is **5 MB** (issue AC) — stricter than the module's 50 MB; enforce the 5 MB cap in the action, not in `storage.ts`. (b) The processed-key scheme uses `shops/{shopId}/…`; the brand-canvas key is `shops/{shopId}/brand-canvas/{shortHash}.png` (issue AC). There is **no existing `shortHash` helper** in `app/lib` (only `app/lib/events/channelToken.ts` hashes) — derive a short content hash inline (e.g. `createHash("sha256").update(bytes).digest("hex").slice(0, 12)`) and document the length. (c) Decide the byte path: the worker uses `putObject` for server-side writes; the Settings action runs in the web process — either accept the upload in the action and `putObject` it, or presign via `mintUploadUrl` and complete client-side. **Pick the one that keeps validation server-authoritative** (the 5 MB + mime cap must be enforced server-side, not just client-side) and document it.
11. `prisma/schema.prisma` `model Shop` — the persistence target. `brandCanvasHex String?` and `brandCanvasR2Key String?` already exist (added in #6). **No migration needed.** The mutual-exclusion invariant ("hex set ⇒ R2 key null, and vice-versa") is enforced in the **action**, not the schema. `model AuditLog` (fields: `shopId, staffId?, action, targetType?, targetId?, metadata?, createdAt`) is the audit target — read it.
12. `app/lib/shopify-billing/skipTrial.ts` — **the audit-write precedent.** It writes a direct `db.auditLog.create({ data: { shopId, action: "subscription.skipped_trial", targetType, targetId, metadata, createdAt } })`. Mirror this shape: write one `AuditLog` row on save with a clear action string (e.g. `"settings.brand_canvas_updated"`), `targetType: "Shop"`, `targetId: shop.id`, and metadata recording the new kind (hex value or R2 key). **There is no `recordAuditLog` helper** — the direct `create` is the established pattern.
13. `app/routes/app.drops.new.scope.tsx` — **the `staffId` extraction precedent.** It has a `staffIdFromSession(session)` helper reading `session.onlineAccessInfo?.associated_user?.id`. Reuse the same logic to populate `AuditLog.staffId`.
14. `app/lib/i18n/locales/en.json` — the `settings.brandCanvas` block currently has `heading` + `placeholder`. **Replace `placeholder`** with the real labels/help/CTA strings (radio labels for "Solid color" / "Texture", hex field label + validation message, upload help text + size/type limit, save/discard copy). Render via `useTranslation()` (**project memory: react-i18next, never hand-rolled `t()`**). The Settings-exit save copy per `docs/microcopy.md` line 77 is `Save and exit` for the wizard — but the Save Bar's own buttons are App-Bridge-provided ("Save"/"Discard"); use the standard Save Bar labels and only add custom strings where you render your own controls.
15. Project memory you must respect:
    - **i18n via react-i18next** — never hand-rolled `t()`.
    - **Polaris Web Components only (ADR 0005)** — `<s-page>`, `<s-section>`/`<s-card>`, `<s-stack>`/`<s-grid>`, `<s-text-field>`, `<s-button>`, etc. No Polaris React. (This is what forces the `<s-color-picker>`/`<s-file-picker>` availability check in item 8.)
    - **Polaris layout rules** — action slots take a bare `<s-button slot="...">` (not a `<Form>` wrapper); use `<s-stack>` in the body; every action button gets per-fetcher loading state to block double-clicks. Read the `project_polaris_layout_rules` memory.
    - **Diagnose before fixing** — verify the live preview and the worker composite with your own eyes on a real run, not on logic.

## Band

Issue #21 is labeled `tdd:test-after` (UI) with `tdd:integration-first` underneath for the composite worker. Follow both workflows in `AGENTS.md`:

- **`tdd:integration-first` — the save action** (write first). Real Postgres. Assert: saving a hex sets `Shop.brandCanvasHex` and **clears** `brandCanvasR2Key`; saving a texture sets `brandCanvasR2Key` and **clears** `brandCanvasHex` (mutual exclusion); an invalid hex / oversize / wrong-mime upload is rejected with a typed error and persists nothing; one `AuditLog` row is written per successful save with the right `action`/`targetId`/`staffId`. Put this under `app/routes/__tests__/` or `app/lib/settings/__tests__/` depending on where the save logic lives (extract a pure/testable save function if the action grows — mirror the `app/lib/drops/` repository-seam convention).
- **`tdd:integration-first` — the composite worker** (verify-or-add, do not rebuild). Confirm `app/lib/ai/live/bgRemoval.ts`'s composite is tested for hex + texture via the `SharpSurface` fake seam. If a test exists, cite it. If not, add `worker/__tests__/canvas-composite.test.ts` per the issue's TDD plan and assert: hex canvas → subject composited onto the configured color; texture canvas → subject composited onto the uploaded image; null fields → `#FFFFFF`. Deterministic via the injected fake sharp (the issue suggests image-hash; with the fake seam, assert the canvas argument passed to `compositeOnCanvas` and the resulting `putObject` call rather than decoding real bytes in CI).
- **`tdd:test-after` — the Settings UI.** Build to the wireframe; verify manually. The verification gap is: the hex control + swatch preview; the texture upload control; the **live preview** of a sample subject composited onto the chosen canvas; the Save Bar appearing on dirty state and Discard reverting. List these in the PR with screenshots/recording.

## Scope of this issue (don't exceed it)

What's in scope:

**Brand Canvas section** of `app/routes/app.settings._index.tsx` (replace the placeholder section; add a loader + action to this route):

- **Loader:** return the shop's current `brandCanvasHex` / `brandCanvasR2Key` (default → `#FFFFFF` solid when both null), plus a signed URL for the current texture (if set) and a signed URL for the sample-subject preview asset. Do **not** re-call `authenticate.admin` (parent boundary).
- **Action:** `authenticate.admin`; resolve the shop by `session.shop`; branch on the submitted kind: hex → validate `#RRGGBB`, set `brandCanvasHex`, null `brandCanvasR2Key`; texture → validate mime ∈ {jpeg,png} + size ≤ 5 MB, `putObject` to `shops/{shopId}/brand-canvas/{shortHash}.png`, set `brandCanvasR2Key`, null `brandCanvasHex`. Write the `AuditLog` row. Return success/validation-error data the component reads off the fetcher.
- **Component:** mutually-exclusive "Solid color" / "Texture" controls; hex input + swatch preview; texture upload (single file) with type/size hints; **live preview to the right** showing a sample processed subject on the chosen canvas; App Bridge Save Bar on dirty state with working Discard. Polaris WC only.

**Sample-subject preview** — pick a real seed-script processed asset (find one via the seed script / existing fixtures) and sign its URL in the loader; the preview composites it (client-side overlay over the chosen canvas color/image is sufficient for the *preview* — the authoritative composite is the worker's). **No hardcoded fake asset URL.**

**Worker composite verification** — confirm-or-add the test per the Band; no production worker changes (the composite already works).

**i18n** — replace `settings.brandCanvas.placeholder` with the real strings.

**Audit write** — one `AuditLog` row per successful save.

What's NOT in scope:

- **Plan & Billing and Color Library sections** — separate issues; leave their placeholders untouched.
- **Any change to the BG-removal worker / `bgRemoval.ts` composite logic** — it already reads the canvas and composites. (If you find a genuine bug, raise it separately; don't fold a worker rewrite into this UI slice.)
- **The per-shop brand-canvas cache** (CONTEXT.md line 384) and the **single-decode** refactor (line 383) — deferred optimizations.
- **Per-Product / per-Drop canvas overrides** — CONTEXT.md says deferred.
- **The "Export my data" / "Activity log" page-header buttons** (wireframe line 656) — separate surfaces.
- **The AuditLog *viewer*** — this issue *writes* an audit row; viewing it is elsewhere.

If you find yourself editing `bgRemoval.ts`'s composite, building the canvas cache, adding override scopes, or building the audit-log viewer, stop. **This issue is "Brand Canvas Settings UI + texture persistence + audit write + worker-composite verification" — nothing else.**

## Test cases — explicit, PRD/issue/wireframe-derived

### Save action — integration, real Postgres, write first

- **Hex save:** POST a valid `#1A2B3C` → `brandCanvasHex = "#1a2b3c"` (document case normalization), `brandCanvasR2Key = null`; one `AuditLog` row (`action="settings.brand_canvas_updated"`, `targetId=shop.id`, `staffId` from session).
- **Texture save:** POST a 200 KB PNG → `brandCanvasR2Key = "shops/{shopId}/brand-canvas/{hash}.png"`, `brandCanvasHex = null`; bytes landed in R2 (assert via the test bucket / a `getObject`); one `AuditLog` row.
- **Mutual exclusion:** a shop with an existing texture that saves a hex ends with `brandCanvasR2Key = null`; and vice-versa.
- **Invalid hex:** `#GGGGGG` / `red` / `#FFF` (decide whether 3-digit is allowed; document) → typed validation error, nothing persisted, no audit row.
- **Oversize upload:** 6 MB file → rejected (>5 MB), nothing persisted, no audit row.
- **Wrong mime:** `image/gif` / `application/pdf` → rejected, nothing persisted.
- **Default:** a shop with both fields null → loader returns the `#FFFFFF` solid default (no row mutation required to read the default).

### `worker/__tests__/canvas-composite.test.ts` — integration, verify-or-add (fake sharp seam)

- **Hex canvas:** worker resolves `{ kind: "hex", hex }` and the adapter composites the subject onto that color; assert the canvas passed to `compositeOnCanvas` and the `putObject` to the processed key.
- **Texture canvas:** `brandCanvasR2Key` set → `{ kind: "image", imageR2Key }`; the adapter signs the canvas URL and composites onto it.
- **Null → default:** both fields null → `{ kind: "hex", hex: "#FFFFFF" }`.
- (If these are already asserted elsewhere, cite that test and skip — do not duplicate.)

### Cross-cutting

- No `console.log` in any added file.
- TypeScript strict: zero `any`, zero `as unknown as X`.
- Polaris Web Components only — `grep -rn "@shopify/polaris" app/` returns nothing new.
- All new strings in `app/lib/i18n/locales/en.json`; rendered via `useTranslation()`.
- The 5 MB + mime validation is **server-authoritative** (enforced in the action), not client-only.

### Manual verification (per `tdd:test-after`)

- Open `/app/settings` → Brand Canvas section renders both options, mutually exclusive; the current config (or `#FFFFFF` default) is reflected.
- Change the hex / upload a texture → the **live preview** updates to show the sample subject on the new canvas.
- Make a change → the App Bridge Save Bar appears; click **Discard** → the controls revert to the persisted state and the bar dismisses.
- Click **Save** → it persists (re-load the page; the new config is shown); the `AuditLog` row exists (query Postgres).
- Upload a >5 MB file and a non-JPG/PNG → both are rejected with a clear message; nothing persists.
- Run a Drop with a configured **hex** canvas and a configured **texture** canvas → the processed images show the subject on the configured background (worker composite, end-to-end).

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout. Strict mode on. No `any`. No `as unknown as X`.
- Polaris Web Components (`<s-*>`) only; Polaris React forbidden (ADR 0005). Confirm `<s-color-picker>`/`<s-file-picker>` availability before using; fall back + document otherwise.
- React Router 7 loaders/actions.
- i18n via react-i18next; no hand-rolled `t()`.
- App Bridge Save Bar via `@shopify/app-bridge-react` (reuse the scope/upload precedent).
- R2 writes via `app/lib/r2/storage.ts`; server-authoritative validation.
- `pnpm` is the package manager.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention":

- Branch from `main`: `git checkout main && git pull && git checkout -b issue-21-brand-canvas-settings-section`
- Commit only on this branch. Never commit to `main`.
- PR title: `Brand Canvas settings section + worker composite verification (#21)`. Body: `Closes #21`, verification output, HITL evidence.
- Open the PR via `gh pr create --base main --title "..." --body-file <path>`. Do not merge.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:integration <the save-action test>` — every case passes.
2. `pnpm test:integration worker/__tests__/canvas-composite.test.ts` (if added) — every case passes; or cite the existing composite coverage.
3. `pnpm test:integration` — full integration suite green (`AI_PROVIDER=mock`, `AI_PROVIDER_SHOPIFY_BIND=mock` — per project memory, `bind=live` breaks integration tests).
4. `pnpm test:unit` — full unit suite green.
5. `pnpm typecheck` — clean.
6. `pnpm lint` — passes; no `console.log`.
7. **Settings UI smoke (HITL):** boot the app; open `/app/settings`; set a hex, see the live preview update, Save, reload, confirm persisted; query Postgres for the `AuditLog` row.
8. **Texture upload smoke (HITL):** upload a valid PNG → preview + Save + reload persists the R2 key; the object exists in R2; then upload a >5 MB / non-image and confirm rejection.
9. **Save Bar smoke (HITL):** make a change → bar appears; Discard reverts; Save persists.
10. **End-to-end composite smoke (HITL):** run a Drop with a hex canvas and again with a texture canvas (`AI_PROVIDER=mock` or the live adapter per your setup) → the processed images show the configured background.
11. Greps (must all return nothing):
    - `grep -rn "@shopify/polaris" app/`
    - `grep -rn "console.log" app/routes/app.settings._index.tsx`

Document every check in the PR description with output. Numbers, not adjectives. For UI items, paste screenshots/recording.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:

- Did you open `/app/settings` and **see with your own eyes** the Brand Canvas section render both mutually-exclusive options with the current config reflected?
- Did you change the canvas and watch the **live preview** of the sample subject update?
- Did you click Save, reload, and confirm the value persisted — and query Postgres to confirm the `AuditLog` row was written with the right action/staffId?
- Did you upload a >5 MB file and a non-JPG/PNG and watch **both get rejected server-side** with nothing persisted?
- Did you make a change and watch the App Bridge Save Bar appear, then click Discard and watch the controls revert?
- Did you run a Drop with a **hex** canvas and a **texture** canvas and see the processed photos composited onto the configured background?
- Did you confirm you did **not** modify the worker composite (it already worked) and that hex+texture compositing is covered by a test?
- Would you bet $100 that a merchant configuring their brand background once in Settings sees it applied to every photo the pipeline produces?

**This issue makes the brand background a real, merchant-controlled setting.** If Save silently keeps both fields, or the worker ignores the config, the canvas feels broken. No "should work" claims — watch it run.

## Deliverables

- A PR titled `Brand Canvas settings section + worker composite verification (#21)` targeting `main` from the `issue-21-...` branch.
- Files added/changed:
    - `app/routes/app.settings._index.tsx` — Brand Canvas section rewritten (loader + action + component); Plan & Billing / Color Library placeholders untouched.
    - A testable save module if extracted (e.g. `app/lib/settings/brandCanvas.ts`) + its `__tests__`.
    - `worker/__tests__/canvas-composite.test.ts` (only if composite coverage was missing).
    - `app/lib/i18n/locales/en.json` — real `settings.brandCanvas.*` strings (placeholder removed).
- PR body that includes:
    - Verification command output (items 1–11).
    - Screenshots/recording for HITL items 7–10.
    - **The explicit statement that the worker composite was already implemented** (`bgRemoval.ts` steps 5–6 + `bg-removal.ts` canvas resolution) and was verified, not rebuilt — with the test citation.
    - The `<s-color-picker>` / `<s-file-picker>` availability finding + the chosen control affordance.
    - The byte-path decision (action `putObject` vs presign) + why validation is server-authoritative.
    - The `shortHash` derivation (algorithm + length) and the final R2 key form.
    - The hex normalization decision (case, 3- vs 6-digit) and the mutual-exclusion enforcement point.
- Issue #21's acceptance criteria checkboxes ticked.

## When you're stuck

- **`<s-color-picker>` doesn't exist / isn't stable** — fall back to `<s-text-field>` with a `#RRGGBB` pattern + a swatch `<div style="background: <hex>">` preview. Document it; the AC says "(or text input + swatch preview)".
- **`<s-file-picker>` doesn't exist** — use the affordance other upload surfaces use (check `app.drops.new.upload.tsx`) or a native `<input type="file">` wired into the form; keep validation server-side.
- **Save Bar wiring** — reuse the `useAppBridge()` save-bar flow from `app.drops.new.scope.tsx` / the `SaveAndExitModal` dirty-state pattern; don't hand-roll a dirty-state bar.
- **Where to enforce 5 MB** — in the action (`storage.ts`'s cap is 50 MB and shared); reject before `putObject`. Client-side check is UX only; the server check is the gate.
- **Sample preview subject** — use a seed-script processed asset's signed URL from the loader; never hardcode a URL. If the seed has none, document how you sourced the sample.
- **Composite already tested?** — grep `app/lib/ai/**/__tests__` and `worker/__tests__` for `compositeOnCanvas` / `brandCanvas` before writing a new test; cite-don't-duplicate.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 10–14 bullets:
    - That the worker composite is already built (cite `bg-removal.ts` + `bgRemoval.ts` steps 5–6) and your plan to verify-not-rebuild.
    - The Settings loader's auth boundary + what it returns (current config + signed texture URL + sample-subject URL + default).
    - The action's branch logic: hex (validate, set hex, null R2 key) vs texture (validate mime/size, `putObject`, set R2 key, null hex) + mutual exclusion.
    - The R2 key scheme + `shortHash` derivation + the byte-path decision.
    - The `<s-color-picker>`/`<s-file-picker>` availability finding + chosen controls.
    - The Save Bar reuse plan + Discard revert.
    - The live-preview approach + the sample-subject source.
    - The audit write shape (action/targetType/targetId/staffId/metadata).
    - The composite-test verify-or-add decision.
    - Any wireframe/issue/CONTEXT discrepancy.
3. Wait for confirmation.
4. **Write the save-action integration test first.** Run it (failing). Implement the action + persistence + mutual exclusion + audit. Commit per case.
5. Verify-or-add the composite test. Commit.
6. Build the Brand Canvas component (controls + live preview + Save Bar). Confirm with seeded data + a real save. Commit.
7. Live HITL smokes (items 7–10). Capture evidence.
8. Verify (items 1–11), open the PR with the evidence.
