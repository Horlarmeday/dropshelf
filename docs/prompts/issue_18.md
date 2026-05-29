You are implementing GitHub issue #18 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This issue is **the merchant's correction surface** — the Review Queue at `/app/drops/:dropId/review`. After this slice, low-confidence VLM matches that the worker landed at `reviewState = PENDING_REVIEW` (per #15's matting/confidence routing and, after #17 lands, persistent bind failures) surface as one large card per row, sorted lowest-confidence first, with editable Product/Color/Role chips and swatch-decorated color dropdowns that **render the ADR 0002 moat at its highest-leverage moment** (the merchant looks at the photo, looks at the reference swatch beside the chosen color, and either confirms or corrects). Accept and Reject buttons resolve each card with optimistic UI; "Finish Drop" stays disabled until all PENDING_REVIEW bindings are resolved; clicking it triggers the State Machine's `PIPELINE_DRAINED` event and routes to `/app/drops/:dropId/summary`. **The Review Queue is also where ADR 0002's auto-backfill fires** — a `CORRECTED` binding that reveals a new color↔swatch pairing creates a `ColorReference` row with `source: AUTO_FROM_CONFIRMED_BINDING`, compounding accuracy across future Drops.

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. **Re-read the `tdd:test-after` and `tdd:integration-first` workflow sections.** This issue is `tdd:test-after` for the UI (Review Queue cards, swatch-decorated dropdowns, optimistic accept/reject animations) with `tdd:integration-first` *underneath* for the three accept/reject/correct API endpoints. Write the endpoint tests first; the UI follows and surfaces its verification gaps.
2. The issue: run `gh issue view 18 -R Horlarmeday/dropshelf`. Read the full body — the `## TDD plan` names the test files (`app/routes/__tests__/api.bindings.accept.test.ts`, `app/routes/__tests__/api.bindings.reject.test.ts`, `app/routes/__tests__/api.bindings.correct.test.ts`), the AC list (sort order, scope-bound dropdowns, swatch-decorated options with `▢` placeholder, optimistic UI rollback, Finish-Drop gating), and the verification gap (swatch dropdowns, side-by-side photo vs reference card, optimistic animation, the rollback banner — all human-verified).
3. The blocker: `gh issue view 16 -R Horlarmeday/dropshelf` and `docs/prompts/issue_16.md`. **#16 must be merged** (it is). #16 establishes the wizard's processing-step → review-step navigation; the Review Queue is the next wizard step. The `app.drops.$dropId.processing.tsx` route already redirects `COMPLETED → /app/drops/:dropId/review` (see `app/routes/app.drops.$dropId.processing.tsx:92-94`). **Your job is to build that destination.**
4. The sister issue: `gh issue view 17 -R Horlarmeday/dropshelf`. **If #17 has not landed when you start, coordinate.** #17 adds `Binding.failureReason` and routes persistent `bind-shopify` failures to `PENDING_REVIEW`. The Review Queue should surface those failure-driven PENDING_REVIEW bindings too — render the `failureReason` in the card when present (the merchant sees "Shopify said: variant not found" alongside the chips). If #17 isn't merged yet, scope the failure-reason rendering as a follow-up and call it out in the PR; don't block on #17.
5. `docs/wireframes.md` §5 "Review Queue Screen — `/app/drops/:dropId/review`" (lines 473–596). **This is the layout spec.** Read the ASCII drawing, the component tree (`<s-page>`, `DropWizardHeader currentStep="review"`, the `<s-stack>` of `ReviewCard`s, the `Finish Drop` button), and the `ReviewCard` composition (photo on left, chips on right, `ColorSwatch` beside the Color select, Reject/Accept buttons aligned to the right). The wireframe is canonical — match it tightly. Note the comment on line 596: *"Optimistic UI: clicking Accept/Reject immediately removes the card with a fade-out; mutation runs in the background; rollback shows an inline error banner with a 'retry' button if it fails."* — this is your UX spec.
6. `docs/microcopy.md` — the voice/style guide. Pull the exact strings for the Review screen (the page heading "Review {N} matches", subheading "Sorted by confidence — lowest first.", chip labels "Product:" / "Color:" / "Role:", "Accept ✓" / "Reject", "Finish Drop →", the disabled-state helper "Resolve all items first."). Add new strings to `app/i18n/locales/en.json`; render via `useTranslation()` (project memory: react-i18next, never hand-rolled `t()`).
7. `docs/adr/0002-color-grounding-via-optional-reference.md` — **the moat.** Read in full (4 sections, 25 lines). The Review Queue is where this ADR meets the merchant: confirmed bindings auto-populate `ColorReference` rows for the (Product, Color) pair when none exists. **Your endpoint is the trigger.** Cite the ADR in code comments.
8. `docs/adr/0005-polaris-web-components-only.md` — **Polaris Web Components (`<s-*>`) only. Polaris React forbidden.** Cards are `<s-card>` (or `<s-box>` with border), selects are `<s-select>`, buttons `<s-button>`, banners `<s-banner>`. The `ColorSwatch` is a tiny custom Web Component (per the wireframe note line 594: *"a filled square showing `hex` with the hex code as tooltip"*). Build the WC under `app/components/ColorSwatch.tsx` (a thin React wrapper around the `<s-box>` primitive, OR a true custom-element — whichever the codebase precedent favors; `grep -rn "customElements.define" app/`).
9. `prisma/schema.prisma` lines 215–298:
    - `Binding` model — `reviewState`, `reviewReason`, `proposedProductShopifyId`, `proposedVariantShopifyId`, `proposedRole`, `proposedColor`, `confidence`, `finalProductShopifyId`, `finalVariantShopifyId`, `finalRole`, `altText`, `shopifyMediaId`. **The Accept/Correct flow writes the `final_*` fields** (mirrors `proposed_*` if no edits, mirrors merchant edits if any). The `bind-shopify` worker reads `final_*` (confirmed in `worker/queues/bind-shopify.ts:30-37`).
    - `BindingReviewState` enum — `AUTO_BOUND | PENDING_REVIEW | ACCEPTED | CORRECTED | REJECTED`. **You set ACCEPTED / CORRECTED / REJECTED.**
    - `ColorReference` model + `ColorReferenceSource` enum — `MERCHANT_HEX | MERCHANT_SWATCH_UPLOAD | MERCHANT_EYEDROPPER | AUTO_FROM_CONFIRMED_BINDING`. The last value is what your auto-backfill writes. Unique on `(shopId, productShopifyId, colorLabel)` — your insert must be idempotent (use `upsert` or guard).
    - `Drop.variantSnapshot Json?` and `Drop.scopedProductIds String[]` — drive the chip dropdown contents. The variant snapshot was captured in #11; read it to render Product/Color/Variant options.
10. `app/routes/app.drops.$dropId.processing.tsx` — the screen the merchant came from. The processing screen redirects to `/app/drops/:dropId/review` once the Drop is COMPLETED (`processing.tsx:92-94`). **Watch:** the Drop is in PROCESSING (not COMPLETED) while PENDING_REVIEW bindings remain — the merchant's manual `Finish Drop` click is what transitions it. The processing-screen redirect to `/review` happens only when COMPLETED, which is AFTER the review step. **So how does the merchant get to the Review Queue while the Drop is still in PROCESSING?** Re-read the wizard header: `app/components/DropWizardHeader.tsx` enables the Review step once Drop state ≥ PROCESSING per the table in `docs/wireframes.md:633-642` ("State `PROCESSING` → Highest enabled step: Review"). So the merchant clicks "Review" in the stepper. Confirm by reading `DropWizardHeader.tsx`'s `highestEnabledIndex` logic.
11. `app/lib/drop-state/dropMachine.ts:70-92` — the `PROCESSING` row of the transition table. `PIPELINE_DRAINED` event with guards: `allAssetsTerminal(ctx.assets) && hasNoPendingReviewBindings(ctx.bindings)`. **The "Finish Drop" button's server action is what fires `PIPELINE_DRAINED`.** Confirm the existing transition helper handles this — do NOT branch around it.
12. `app/lib/drop-state/guards.ts` (find via `grep -n "hasNoPendingReviewBindings\|allAssetsTerminal" app/lib/drop-state/`) — confirms what counts as "terminal" (BOUND, REJECTED, FAILED — and crucially **NOT** `BINDING_TO_SHOPIFY`, which is the state #17 leaves a bind-failed asset in; see #17's discussion). If #17 has merged and bind-failures leave the asset at `BINDING_TO_SHOPIFY`, the `Finish Drop → PIPELINE_DRAINED` transition will FAIL with the "asset still in-flight" guard. **You'll need to resolve this** — either:
    - On Accept of a failure-driven PENDING_REVIEW binding, re-enqueue `bind-shopify` (covered below); when it succeeds, the asset reaches BOUND and the guard passes.
    - On Reject, transition the asset to REJECTED (matches the issue's "Reject → asset transitions to REJECTED. No bind-shopify enqueued.").
    Either path resolves the guard. Document in the PR.
13. `worker/queues/bind-shopify.ts` — confirm what enqueueing `bind-shopify` does. It reads `Binding.final_*`, calls the adapter, transitions the Asset to BOUND. The Accept flow enqueues this job; the same idempotency that protects re-runs in #16 still applies (BOUND asset → no-op).
14. `worker/queues/index.ts` and `app/lib/queues.ts` — confirm the `enqueueBindShopify(data, opts)` helper signature. Use `jobId: \`${assetId}--bind-shopify\`` for idempotency (matches the convention in `bg-removal.ts:371`).
15. `app/routes/app.drops.$dropId.processing.tsx` loader — pattern for auth + shop-ownership + Drop fetch + redirect-by-state. **Mirror this** in your review-route loader (auth → load Drop → confirm shop ownership → load bindings + variant snapshot + ColorReferences → render).
16. `app/components/DropWizardHeader.tsx` — read its props. Render with `currentStep="review"`. The header's "Save and exit" form already works at this step.
17. `app/lib/r2/storage.ts` `signGet(key, { ttlSeconds })` — the loader signs the processed thumbnail URL for each card (1h TTL per project convention; matches `processing.tsx:38` `THUMB_TTL_SECONDS = 60 * 60`).
18. Auto-backfill logic — there is none yet. **You write it.** Trigger: when an Accept arrives with a `proposedColor` that has no existing `ColorReference` for `(shopId, finalProductShopifyId, colorLabel)`, **AND the merchant did not change the color** (so the proposed match is confirmed), create a `ColorReference` row with `source: AUTO_FROM_CONFIRMED_BINDING`. The `hex` and `swatchR2Key` fields come from... where? **The proposed binding has no swatch attached** — the auto-backfill cannot synthesize a swatch out of thin air. Re-read ADR 0002: *"A confirmed binding (after merchant review) may auto-populate the reference for that color/Product if none exists."* The ADR doesn't specify the swatch source. Two pragmatic choices: (a) skip the backfill for plain Accept (no edit) when no swatch exists — there's nothing to write; (b) crop a swatch from the processed photo's dominant non-background color region (out of scope here — would need a sampling utility). **Pick (a) for this slice and document.** The real backfill value lands when a Correct fixes a color and the corrected color *has* an existing ColorReference for a different (Product, Color) — that's still per-Product, so no cross-Product borrowing. **Net result:** the auto-backfill in this slice is a no-op for plain Accept (no swatch); for Correct, the corrected (Product, Color) might already have a reference or not — same logic, just-in-time `upsert` if there's something to write. **The hook point exists; it executes only when there's data to persist.** Comment the dead-but-deliberate path so #19 (or a later swatch-from-photo feature) can light it up.
19. `app/lib/test/factories.ts` `makeColorReference` — reuse in tests.
20. `worker/queues/classify.ts` — read enough to confirm what the proposed-* fields look like when the worker lands a PENDING_REVIEW (low-confidence) binding. Sanity-check the chip values your UI renders against.
21. `docs/data-model.md` — search "Binding" and "ColorReference" for the canonical field semantics.
22. `vitest.integration.config.ts` and `docker-compose.test.yml` — integration substrate (real Postgres + real Redis). All three endpoint tests run under `pnpm test:integration`.
23. Project memory you must respect:
    - **i18n via react-i18next** — never hand-rolled.
    - **Diagnose before fixing** — for the optimistic-UI rollback, build a failure path you can trigger (e.g. a magic query param or a per-test 500) and watch the banner appear; don't ship the rollback path untested.
    - **Polaris Web Components only.**

## Band

Issue #18 is labeled `tdd:test-after` (UI) with `tdd:integration-first` underneath for the three API endpoints. Follow both workflows in `AGENTS.md`:

- **`tdd:integration-first` — accept endpoint** (`app/routes/__tests__/api.bindings.accept.test.ts`, write first). Real Postgres + real Redis. Cover: PENDING_REVIEW → ACCEPTED, final_* mirrors proposed_*, bind-shopify enqueued; idempotency (re-call → no-op); auth-gate (no session → 401; wrong shop → 404); the auto-backfill trigger (when a swatch payload exists; for this slice, document that the swatch payload is absent and the backfill no-ops).
- **`tdd:integration-first` — reject endpoint** (`app/routes/__tests__/api.bindings.reject.test.ts`, write first). PENDING_REVIEW → REJECTED, Asset transitions to REJECTED via the state machine, **no** bind-shopify job enqueued, auth-gated.
- **`tdd:integration-first` — correct endpoint** (`app/routes/__tests__/api.bindings.correct.test.ts`, write first). PENDING_REVIEW → CORRECTED, final_* reflects merchant edits (a different `finalProductShopifyId` / `finalVariantShopifyId` / `finalRole` than proposed), bind-shopify enqueued with the corrected values, auto-backfill `upsert` to `ColorReference` when the corrected (productShopifyId, colorLabel) doesn't exist (skipped when no swatch data is available — document).
- **`tdd:test-after` — Review Queue UI.** Build to spec; verify manually. The verification gap is: swatch-decorated dropdown options (`▣ Sage` for colors with reference, `▢ Sage` without), the side-by-side photo + reference swatch layout, the optimistic fade-out animation on Accept/Reject, the rollback banner with retry button after a forced failure, the Finish Drop gating + transition. List these in the PR with screenshots/recording.
- The **PIPELINE_DRAINED guard** (a PENDING_REVIEW binding blocks COMPLETED) is already covered by #9's tests — confirm by reading them, and add a small assertion in the route-level "Finish Drop" test that calling Finish with one PENDING_REVIEW remaining returns 409 (or whatever the convention is).

## Scope of this issue (don't exceed it)

What's in scope:

**Review Queue route** at `app/routes/app.drops.$dropId.review.tsx`:

- **Loader:**
    - `authenticate.admin(request)`; `requireActiveSubscription({ shopDomain, db })`.
    - Load Drop by `params.dropId`; confirm `Drop.shopId === shop.id`; 404 otherwise.
    - **State-routing:** if Drop is `DRAFT/SCOPED/UPLOADING` → redirect to the appropriate wizard step (mirror `processing.tsx`'s pattern). If Drop is already `COMPLETED/ARCHIVED` → redirect to `/app/drops/:dropId/summary` (the summary screen is out of scope for #18; if the route doesn't exist yet, redirect to `/app/drops/:dropId` or `/app/drops` and document). If Drop is `PROCESSING`, render the queue.
    - Load all `Binding` rows for the Drop where `reviewState = PENDING_REVIEW`, ordered by `confidence ASC` (null-safe — bindings with null confidence sort last, OR first; pick a deterministic policy and document — recommended: nulls first, since they're typically failure-driven and need the most attention. Postgres `ORDER BY confidence ASC NULLS FIRST` via Prisma's `orderBy: { confidence: { sort: 'asc', nulls: 'first' } }`).
    - For each binding, include the related Asset (for `r2KeyProcessed` and `r2KeyRaw` fallback) and the `reviewReason` + `failureReason` (if #17 is merged).
    - Sign processed thumbnail URLs (1h TTL).
    - Load `Drop.variantSnapshot` and `Drop.scopedProductIds` to render chip dropdown options.
    - Load all `ColorReference` rows for `shopId = shop.id, productShopifyId IN scopedProductIds` to drive the swatch decoration. Index in JS as `Map<\`${productShopifyId}|${colorLabel}\`, { hex, swatchR2Key }>` (handle the swatch sign URL or hex inline).
    - Return `{ dropId, dropState, bindings: [...], variantSnapshot, colorReferenceIndex, pendingReviewCount }`.

- **Page render** (per `docs/wireframes.md` §5):
    - `<s-page heading={t("drops.review.title", { count })}>`.
    - `<DropWizardHeader currentStep="review" dropId={data.dropId} dropState={data.dropState} />`.
    - `<s-text color="subdued">{t("drops.review.subheading")}</s-text>` ("Sorted by confidence — lowest first.").
    - `<s-stack gap="loose">` of `<ReviewCard>` rows.
    - The "Finish Drop →" button (primary): `disabled={pendingReviewCount > 0}`; on click, POSTs to the Finish action (below); the helper text "Resolve all items first." renders only when disabled.

- **`ReviewCard` component** at `app/components/ReviewCard.tsx`:
    - Photo on the left (`<s-image>` or `<s-thumbnail>` — confirm the WC; the wireframe shows `<s-thumbnail size="large">`). Use the signed processed URL.
    - Right side: confidence as a heading ("Match confidence: {pct}%"), then three labelled `<s-select>` chips:
        - **Product:** options = `Drop.scopedProductIds` mapped to `{label: productTitle, value: productGid}` from `variantSnapshot`.
        - **Color:** options = the colors of the *currently-selected* Product, drawn from `variantSnapshot`. **Each option's label is decorated** — `▣ Sage` if a `ColorReference` exists for `(productGid, colorLabel)`, `▢ Sage` if not. The trigger (chosen value) shows the same decoration. (HTML support for `▣` / `▢` in `<s-select>` option labels is the open question — confirm the WC supports raw Unicode in option text by reading `<s-select>`'s docs OR by spiking it; fallback: prefix the label with a CSS-styled `<span>`.) Beside the Color select, render the `ColorSwatch` (a small filled square showing the referenced hex). When the color has no reference, show the `▢` indicator next to the dropdown too (visual parity).
        - **Role:** options = `{label: "Hero", value: "HERO"}`, `{label: "Gallery", value: "GALLERY"}`.
    - When the merchant edits a chip, the card's local state tracks the edit. The Accept button's payload reflects the latest values.
    - **If `failureReason` is set** (#17), render `<s-text tone="critical">Shopify said: {failureReason}</s-text>` above the chips. (Skip if #17 hasn't merged.)
    - Bottom row: `<s-button variant="tertiary" tone="critical" onClick={onReject}>Reject</s-button>` left, `<s-button variant="primary" onClick={onAccept}>Accept ✓</s-button>` right. Each button has its own pending state (no double-click — per project memory `polaris-layout-rules`).
    - **Optimistic UI:** on click, the card removes itself from the local list with a fade-out (CSS transition, ~200ms). The mutation `fetch`s the endpoint in the background. On 200, done. On non-2xx, the card reappears with a `<s-banner tone="critical">` inline above it: "Couldn't save your decision. {t("retry")}." with a Retry button that re-fires the mutation.

- **`ColorSwatch` custom Web Component** at `app/components/ColorSwatch.tsx`:
    - Tiny: a filled square (16-20px), rounded corners, the hex as a tooltip. Either a real custom element registered via `customElements.define` or a thin React component rendering a `<s-box>` with inline style. Match the codebase precedent (`grep -rn "customElements.define" app/`); if there's no precedent, the thin React wrapper is fine.

**Three API endpoints:**

- `app/routes/app.api.bindings.$bindingId.accept.tsx`:
    - `action` (POST) — body = `{ productShopifyId?, variantShopifyId?, colorLabel?, role? }` (all optional; if absent, mirror proposed_*).
    - Auth: `authenticate.admin`; load Binding; load Drop; confirm `Drop.shopId === session.shop.id`; 404 otherwise.
    - Validate: if Binding.reviewState !== PENDING_REVIEW, return 409 (idempotency / "already resolved").
    - In a transaction:
        - Compute `final_*` (merchant edits OR proposed_*).
        - **If any field changed from proposed_***, set `reviewState = CORRECTED`, else `reviewState = ACCEPTED`. (The wireframe and issue body treat ACCEPTED and CORRECTED as Accept-with-or-without-edit; the API distinguishes by comparing payloads.)
        - Update Binding: `{ finalProductShopifyId, finalVariantShopifyId, finalRole, /* color is on proposedColor → final-mirror or store in altText/separate? */ reviewState, reviewedAt: new Date() }`.
            - **The schema has no `finalColor` field.** `proposedColor` exists; `finalColor` does not. Decision: extend the schema to add `finalColor String?` (additive migration), OR rely on `finalVariantShopifyId` to encode the color (a variant is a (size, color, ...) combination; if the merchant changed the color, they chose a different variant). **Recommended:** rely on the variant — if the merchant changed the color, the UI must update `finalVariantShopifyId` to the variant matching the new color (drive this in the loader's option mapping). This avoids a schema addition. Document the decision and confirm the `variantSnapshot` shape supports it. If it doesn't, add `Binding.finalColor String?` per migration-discipline.
        - **Auto-backfill (ADR 0002):** if a swatch/hex payload is available (it isn't, this slice — document), `upsert` `ColorReference` for `(shopId, finalProductShopifyId, colorLabel)` with `source: AUTO_FROM_CONFIRMED_BINDING`. For this slice, the hook is in place but no data flows through it (no console.log; a structured comment marking the hook).
    - Enqueue `bind-shopify` for the asset: `enqueueBindShopify({ assetId, shopId, dropId, cutoutR2Key }, { jobId: \`${assetId}--bind-shopify\` })`. Idempotent on the job ID.
    - Return 200 `{ binding: {...updated fields} }`.

- `app/routes/app.api.bindings.$bindingId.reject.tsx`:
    - `action` (POST), no body.
    - Auth + ownership as above.
    - If reviewState !== PENDING_REVIEW → 409.
    - In a transaction:
        - Update Binding: `{ reviewState: REJECTED, reviewedAt: now() }`.
        - Transition the Asset: `transitionAsset(asset, { kind: "REJECT_BY_MERCHANT" })` — confirm the event exists in `app/lib/drop-state/types.ts`; if not, add it (in scope, since the Reject path requires an explicit asset-side transition). The new state is `REJECTED`.
    - **No** `bind-shopify` enqueue.
    - Return 200.

- `app/routes/app.api.bindings.$bindingId.correct.tsx` (named for the TDD plan — may be merged into the accept endpoint since "Accept with edits" === Correct):
    - **Recommended:** fold into the accept endpoint. The issue treats Correct as Accept-with-edits and the test plan lists `api.bindings.correct.test.ts` separately, but a single endpoint that distinguishes by payload comparison is cleaner. If you fold, name the test file accordingly and keep the case list (write tests for both "no edits → ACCEPTED" and "edits → CORRECTED" inside `api.bindings.accept.test.ts`). Document the API surface choice in the PR.

**Finish Drop action** at `app/routes/app.api.drops.$dropId.finish.tsx`:

- `action` (POST), no body.
- Auth + ownership.
- Load Drop, its assets, its bindings. Build the `DropTransitionContext`.
- Call `transition(drop, { kind: "PIPELINE_DRAINED" }, ctx)`. If the guard fails (pending reviews remain, or assets still in-flight), return 409 with the guard's `reason`.
- Otherwise, persist `Drop.state = "COMPLETED"`. Redirect to `/app/drops/:dropId/summary` (or `/app/drops/:dropId` if summary doesn't exist).

**Schema (likely no change, but verify):**

- Confirm `Binding.proposedColor String?` and the absence of `finalColor` — if you decide to add `finalColor`, that's the migration.
- Confirm `Asset` enum / state machine has a `REJECT_BY_MERCHANT` (or equivalent) asset event — if not, add it.

**Test files:**

- `app/routes/__tests__/api.bindings.accept.test.ts` — write first.
- `app/routes/__tests__/api.bindings.reject.test.ts` — write first.
- `app/routes/__tests__/api.bindings.correct.test.ts` — write first (or merged into the accept test file; document).
- `app/routes/__tests__/api.drops.finish.test.ts` — covers the PIPELINE_DRAINED guard at the route level.
- `app/routes/__tests__/app.drops.$dropId.review.loader.test.ts` (optional, recommended) — sort order, scope-bound dropdown options, ColorReference indexing.

What's NOT in scope:

- The Summary screen at `/app/drops/:dropId/summary` — a later wizard slice. The Finish-Drop redirect target is a stub for now (link to `/app/drops/:dropId` or `/app/drops`).
- A swatch-from-photo synthesis for auto-backfill — out of scope; the hook is in place, no data flows.
- Merchant uploading a new swatch from inside the Review Queue — that's the Color Reference modal (a different surface; #19).
- A "Bulk Accept" or "Bulk Reject" affordance — single-card resolutions only.
- Editing `altText` from the Review Queue — out of scope.
- A history of decisions / undo — once Accepted or Rejected, the card is gone from the queue; no undo this slice.
- Re-enqueueing `bind-shopify` on Accept of a previously-bound-then-failed asset whose Binding is now PENDING_REVIEW with `failureReason` — see #17 coordination. If the Asset's pipelineStatus is `BINDING_TO_SHOPIFY` (the #17 case), enqueueing bind-shopify is correct; the worker is idempotent. Confirm.

If you find yourself building the Summary screen, the Color Reference modal, or a bulk-resolve affordance, stop. **This issue is "Review Queue route + ReviewCard + three endpoints + Finish action + auto-backfill hook" — nothing else.**

## Test cases — explicit, PRD/issue-derived

### `api.bindings.accept.test.ts` — integration, real Postgres + real Redis, write first

- **PENDING_REVIEW → ACCEPTED (no edits):** payload = `{}`. Binding ends ACCEPTED; final_* mirrors proposed_*; one bind-shopify job enqueued on the BindShopifyQueue (`getQueue('bind-shopify').getJobs(['waiting','delayed','active'])` includes a job for the asset).
- **PENDING_REVIEW → CORRECTED (color change via different variant):** payload = `{ variantShopifyId: "gid://shopify/ProductVariant/V2" }` (different from proposed). Binding ends CORRECTED; finalVariantShopifyId = V2; bind-shopify enqueued with corrected values.
- **PENDING_REVIEW → CORRECTED (role change):** payload = `{ role: "GALLERY" }` when proposedRole was HERO. Binding ends CORRECTED; finalRole = GALLERY.
- **Idempotency:** call the endpoint twice in quick succession with the same payload. Second call returns 409 (already resolved). The bind-shopify queue has exactly one job for the asset (the idempotent `jobId` deduplicates).
- **Auth: no session → 401/redirect.**
- **Auth: wrong shop → 404.** Session for shop B → 404 on shop A's binding.
- **Binding not in PENDING_REVIEW → 409.** e.g. an AUTO_BOUND binding can't be re-accepted.
- **Auto-backfill (when data exists):** add a hypothetical swatch payload field (for now, skip the assertion or arm a test fixture that supplies `swatchHex` and confirm a `ColorReference` row appears with `source: AUTO_FROM_CONFIRMED_BINDING`). If no swatch payload is implemented this slice, document the hook and skip this case with a comment pointing to the future test.

### `api.bindings.reject.test.ts` — integration, write first

- **PENDING_REVIEW → REJECTED:** Binding `reviewState = REJECTED`; the Asset transitions to REJECTED (state machine validated); **no** bind-shopify job is enqueued.
- **Auth no-session / wrong-shop:** rejected.
- **Binding not PENDING_REVIEW:** 409.
- **Idempotency:** re-call → 409.

### `api.bindings.correct.test.ts` — integration, write first (or folded into accept)

- If folded: see CORRECTED cases above. Document the folding in the PR.
- If separate: each `final_*` field can be changed independently; the test asserts the diff drives the `CORRECTED` label.

### `api.drops.finish.test.ts` — integration

- **Happy path:** Drop in PROCESSING; all bindings non-PENDING (ACCEPTED + CORRECTED + REJECTED); all assets terminal (BOUND/REJECTED/FAILED). Action → Drop.state = COMPLETED; redirect to the next step.
- **Pending review remains → 409:** one binding still PENDING_REVIEW. The state-machine guard's reason text is returned in the response body.
- **Asset still in-flight → 409:** one asset at BG_REMOVING. Guard reason returned.
- **Auth no-session / wrong-shop:** rejected.

### Loader sort + scope tests (optional)

- A Drop with three bindings (confidences 0.45, 0.71, null) → loader returns them in the order [null, 0.45, 0.71] (nulls-first policy) or [0.45, 0.71, null] (nulls-last). Pick one and assert.
- Loader returns only `reviewState === "PENDING_REVIEW"` bindings.

### Cross-cutting

- No `console.log` in any added file.
- TypeScript strict: zero `any`, zero `as unknown as X`.
- Polaris Web Components only — `grep -rn "@shopify/polaris" app/` returns nothing.
- All new strings in `app/i18n/locales/en.json`; rendered via `useTranslation()`.
- Migration (if you add `finalColor` or the `REJECT_BY_MERCHANT` event surface area) is additive + reversible.

### Manual verification (per `tdd:test-after`)

- The card renders the photo, the chips, the swatch beside Color, the ▣/▢ indicators in the Color dropdown options.
- Clicking Accept fades the card out (~200ms) and removes it. The bind-shopify job actually fires (check the worker logs).
- Clicking Reject fades the card out and the Asset's pipelineStatus is REJECTED in Postgres.
- Editing a chip and then clicking Accept persists CORRECTED.
- Forcing a 500 (e.g. via a temporary endpoint flag) shows the rollback banner with the Retry button; clicking Retry re-fires and (when the flag is off) succeeds.
- "Finish Drop" is disabled while any PENDING_REVIEW remains; resolving all enables it; clicking it transitions to COMPLETED and navigates.

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout. Strict mode on. No `any`. No `as unknown as X`.
- Polaris Web Components (`<s-*>`) only; Polaris React forbidden (ADR 0005).
- React Router 7 loaders/actions.
- i18n via react-i18next; no hand-rolled `t()`.
- Migrations (if any) follow `docs/migration-discipline.md`.
- `pnpm` is the package manager.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention":

- Branch from `main`: `git checkout main && git pull && git checkout -b issue-18-review-queue-surface-optimistic-accept-reject-swatch-dropdowns`
- Commit only on this branch. Never commit to `main`.
- PR title: `Review Queue surface + optimistic accept/reject + swatch-decorated dropdowns (#18)`. Body: `Closes #18`, verification output, HITL evidence.
- Open the PR via `gh pr create --base main --title "..." --body-file <path>`. Do not merge.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:integration app/routes/__tests__/api.bindings.accept.test.ts` — every case passes.
2. `pnpm test:integration app/routes/__tests__/api.bindings.reject.test.ts` — every case passes.
3. `pnpm test:integration app/routes/__tests__/api.bindings.correct.test.ts` (or the folded accept tests) — every case passes.
4. `pnpm test:integration app/routes/__tests__/api.drops.finish.test.ts` — every case passes.
5. `pnpm test:integration` — full integration suite green.
6. `pnpm test:unit` — full unit suite green.
7. `pnpm typecheck` — clean.
8. `pnpm lint` — passes; no `console.log`.
9. **Migration applies cleanly** (if you added one): `pnpm prisma migrate status` clean.
10. **Review Queue smoke (HITL):**
    - Boot web + worker with `AI_PROVIDER=mock`.
    - Seed or hand-walk a Drop through to PROCESSING with at least two PENDING_REVIEW bindings (e.g. arm the mock classifier to return `confidence: 0.5`).
    - Navigate to `/app/drops/:dropId/review`.
    - Confirm: cards render lowest-confidence-first, photo + chips visible, swatch beside Color, ▣/▢ in the Color dropdown options (or document the WC limitation), confidence percentage shown.
11. **Optimistic UI smoke (HITL):**
    - Accept one card: it fades out smoothly, the bind-shopify job fires (worker logs show it).
    - Reject another: it fades out, the Asset pipelineStatus is REJECTED in Postgres.
    - Edit a chip and Accept: Binding `reviewState = CORRECTED`, `final_*` reflects the edit.
12. **Rollback smoke (HITL):**
    - Toggle a temporary failure mode (e.g. a magic header that 500s the accept endpoint).
    - Click Accept: the card reappears with the rollback banner. Click Retry: succeeds.
13. **Finish Drop smoke (HITL):**
    - With one PENDING_REVIEW remaining: Finish Drop disabled.
    - Resolve the last one: Finish Drop enables.
    - Click: Drop transitions to COMPLETED (verify in Postgres); navigation lands on the summary stub.
14. **Swatch decoration smoke (HITL):**
    - Seed a `ColorReference` for one of the scoped (Product, Color) pairs. Confirm the dropdown shows `▣ {ColorLabel}` for that option and `▢ {OtherColor}` for one without a reference. The chosen-value trigger shows the same decoration.
15. Greps (must all return nothing):
    - `grep -rn "@shopify/polaris" app/`
    - `grep -rn "console.log" app/routes/app.drops.\$dropId.review.tsx app/components/ReviewCard.tsx app/components/ColorSwatch.tsx app/routes/app.api.bindings.*.tsx app/routes/app.api.drops.\$dropId.finish.tsx`
16. **TDD discipline check:** git history shows the three endpoint test files committed *before* their implementations, failing for the right reason first.

Document every check in the PR description with output. Numbers, not adjectives. For UI items, paste screenshots/recording.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:

- Did you open `/app/drops/:dropId/review` on a real Drop with at least two PENDING_REVIEW bindings and **see with your own eyes** the cards sorted lowest-confidence first?
- Did you click Accept on a card without edits, watch it fade out, and confirm the Binding flipped to ACCEPTED + a bind-shopify job fired (worker logs / queue inspection)?
- Did you change the Color chip on a card and click Accept, then confirm in Postgres the Binding is CORRECTED and `final_*` carries the corrected values?
- Did you click Reject on a card and confirm the Asset's pipelineStatus is REJECTED in Postgres + no bind-shopify job fired?
- Did you force a 500 on the accept endpoint and watch the optimistic card snap back with the rollback banner + Retry?
- Did you confirm "Finish Drop" is disabled with any PENDING_REVIEW remaining and enables once all are resolved, and clicking it transitions the Drop to COMPLETED via the State Machine?
- Did you confirm the `▣ Sage` / `▢ OtherColor` decoration appears in the Color dropdown options where a `ColorReference` exists / doesn't?
- Did you confirm the keystone tracer test still passes?
- Would you bet $100 that a merchant on this screen confirms ten low-confidence matches in under a minute and never has to retry a stale-cached or wrong-shop card?

**This issue is where the moat shows up.** If the swatch decoration is invisible, the ADR 0002 moat is silent. If optimistic UI rollback isn't watched, a network glitch loses a decision. If Finish Drop bypasses the State Machine guard, a half-reviewed Drop ships. No "should work" claims — watch it run.

## Deliverables

- A PR titled `Review Queue surface + optimistic accept/reject + swatch-decorated dropdowns (#18)` targeting `main` from the `issue-18-review-queue-surface-optimistic-accept-reject-swatch-dropdowns` branch.
- Files added/changed:
    - `app/routes/app.drops.$dropId.review.tsx` (new) — the route.
    - `app/components/ReviewCard.tsx` (new) — the card.
    - `app/components/ColorSwatch.tsx` (new) — the tiny WC.
    - `app/routes/app.api.bindings.$bindingId.accept.tsx` (new).
    - `app/routes/app.api.bindings.$bindingId.reject.tsx` (new).
    - `app/routes/app.api.bindings.$bindingId.correct.tsx` (new — or folded into accept; document).
    - `app/routes/app.api.drops.$dropId.finish.tsx` (new) — the Finish Drop action.
    - `app/lib/drop-state/types.ts` — `REJECT_BY_MERCHANT` asset event if not present.
    - (optional) `prisma/schema.prisma` + migration — `Binding.finalColor String?` if you decide variant-encoded color isn't enough.
    - `app/routes/__tests__/api.bindings.accept.test.ts`.
    - `app/routes/__tests__/api.bindings.reject.test.ts`.
    - `app/routes/__tests__/api.bindings.correct.test.ts` (or folded).
    - `app/routes/__tests__/api.drops.finish.test.ts`.
    - `app/i18n/locales/en.json` — new strings.
- PR body that includes:
    - Verification command output (items 1–16).
    - Screenshots/recording for HITL items 10–14.
    - The auto-backfill hook explanation (no data this slice, why; the upsert site marked for #19).
    - The variant-encoded-color decision (no `finalColor` field) or the migration (if added).
    - The accept/correct fold decision and rationale.
    - The null-confidence sort policy.
    - The PIPELINE_DRAINED guard interaction (a PENDING_REVIEW binding holds the Drop; resolved via Accept/Reject; Finish then succeeds).
    - The optimistic UI mechanism (200ms CSS fade, background fetch, rollback banner with retry).
    - The `▣ / ▢` decoration approach (raw Unicode in `<s-select>` option labels — confirm support — or CSS-styled span).
    - Coordination with #17 (failureReason rendering, BINDING_TO_SHOPIFY-then-Accept re-enqueue idempotency).
- Issue #18's acceptance criteria checkboxes ticked.

## When you're stuck

- **`<s-select>` option-label Unicode** — spike it: render `▣ Sage` in an option and look. If it works, ship it. If the WC sanitizes the prefix, fall back to a styled span before the label or a swatch render before the `<s-select>` (one extra visual element per option). Document the chosen approach.
- **`finalColor` vs variant-encoded color** — if `variantSnapshot` carries `{variantId, color, size, ...}` per option, the merchant's color edit becomes a variant edit and you don't need a `finalColor` field. Confirm the snapshot shape (read `app/lib/shopify/variantSnapshot.ts` or wherever the snapshot is built — `grep -rn "variantSnapshot" app/lib/shopify/`).
- **`REJECT_BY_MERCHANT` asset event** — search `app/lib/drop-state/types.ts` for an existing reject event. If only `SAFETY_REJECTED` and `PERMANENT_FAILURE` exist, add `REJECT_BY_MERCHANT` to the discriminated union and route it to `REJECTED` in the asset machine. This is a tiny additive change in scope.
- **Auto-backfill swatch source** — ADR 0002 is silent on the swatch synthesis. This slice does NOT implement swatch-from-photo. The `upsert` site is in place but no payload field carries swatch data yet. Comment the dead path. A later issue (#19 or beyond) will light it up — link the issue number in the comment.
- **Finish-Drop guard reason text** — return the State Machine's `reason` string verbatim in the 409 body. Don't translate; the merchant doesn't see it directly (the UI just keeps Finish disabled).
- **Idempotent bind-shopify jobId** — `jobId: \`${assetId}--bind-shopify\`` matches the convention in `bg-removal.ts:371`. BullMQ will dedupe re-enqueues.
- **Optimistic UI** — keep the source of truth in component-local state (the list of bindings minus the resolved one). On error, re-insert the binding at its original index (preserve order). The rollback banner is a separate `<s-banner>` rendered at the top of the queue (not per-card), citing which card failed. OR render per-card — both are acceptable; the wireframe says "inline error banner with a 'retry' button", which reads as per-card.
- **`pendingReviewCount` for the Finish gate** — derive from the live list in component state (the resolved cards have been removed). Don't re-fetch the loader on each Accept; the optimistic removal is the source of truth.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 12–18 bullets:
    - The route's auth + state-routing rules.
    - The loader's queries (binding sort, scope filter, ColorReference index).
    - The ReviewCard layout (photo + chips + swatch + accept/reject).
    - The three endpoint contracts (request/response, state transitions, queue enqueueing).
    - The Finish Drop action + PIPELINE_DRAINED interaction.
    - The auto-backfill ADR-0002 hook (and why no data this slice).
    - The `finalColor` decision (variant-encoded or schema add).
    - The accept/correct fold decision.
    - The null-confidence sort policy.
    - The `▣ / ▢` rendering approach (raw Unicode vs styled span).
    - The optimistic UI mechanism + rollback banner placement.
    - The #17 coordination (failureReason rendering, BINDING_TO_SHOPIFY → re-enqueue).
    - Any PRD/wireframe ambiguity.
3. Wait for confirmation.
4. **Write `api.bindings.accept.test.ts` first.** Run it (failing). Implement the accept endpoint case by case. Confirm idempotency. Commit per case.
5. **Write `api.bindings.reject.test.ts`.** Run it (failing). Implement reject + the `REJECT_BY_MERCHANT` asset event if needed. Commit.
6. **Write `api.bindings.correct.test.ts`** (or fold into accept). Run it. Implement. Commit.
7. **Write `api.drops.finish.test.ts`.** Run it. Implement Finish action. Commit.
8. Build the Review Queue route + `ReviewCard` + `ColorSwatch`. Confirm the cards render with seeded data. Commit.
9. Wire optimistic UI + rollback banner. Force a 500 to verify the rollback. Commit.
10. Live HITL smokes (items 10–14). Capture evidence.
11. Verify (items 1–16), open the PR with the evidence.
