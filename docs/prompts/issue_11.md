You are implementing GitHub issue #11 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This issue is **the spine of the merchant's first-Drop journey**. Every wizard step that follows — upload (#12), processing (#16), review (#18), summary (#20) — assumes a Drop in `SCOPED` state with a correct, frozen `variantSnapshot`. The snapshot is the **VLM's target set** at classify time: if you snapshot the wrong variants here, every classification downstream binds to the wrong product. This is also the issue that finally exercises the Drop State Machine from #9 in production code. Treat it as load-bearing for the entire pipeline.

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. **Re-read the `tdd:integration-first` workflow section carefully.**
2. The issue: run `gh issue view 11 -R Horlarmeday/dropshelf`. Read the full body — the `## TDD plan` section names the test files and the key cases.
3. `docs/prd-mvp.md` — §"Drop Scope & Color References" (user stories 9–13), §"Modules to build → New-Drop Wizard / Drop Scope Picker surface / Variant Snapshot module", §"State machine summary" (the `DRAFT → SCOPED` edge with "merchant locks scope; variant snapshot captured").
4. `CONTEXT.md` — §"Data Model" (the variant-snapshot rule: "snapshotted into the Drop at scope-lock; outside Drops, live GraphQL lookups only — no local Variant mirror"), §"Plan Changes & Credit Refresh" (irrelevant here, but the same "live GraphQL, no mirror" pattern), §"Onboarding & Trial" (confirms the Drops list is the post-onboarding landing).
5. `docs/data-model.md` — the `Drop` model fields you mutate:
   - `state: DropState` (`DRAFT → SCOPED` via the state machine)
   - `scopedProductIds: String[]` (Shopify Product GIDs as strings)
   - `variantSnapshot: Json?` (array of `{ productId, variantId, productTitle, color, size, position }`)
   - `createdByStaffId: String?`, `lastEditedByStaffId: String?` (from the Shopify session)
   - `name: String?` (optional; leave null at scaffolding — merchant labels later)
6. `docs/data-model.md` — confirm the **Product-lock rule** is enforceable: there's no DB-level unique constraint on `(productId, state ∈ active)`, so this issue enforces it at the application layer. Document this in the PR (and consider a follow-up issue for a partial unique index if drift becomes a problem).
7. `docs/wireframes.md` — §1 (the Drops list with the "New Drop" CTA at `/app/drops/new/scope`). **There is no Scope-page wireframe in the doc** — you design the layout from the PRD's component list + the microcopy guide. Surface this gap in the PR; flag whether the design holds up to a UX pass.
8. `docs/microcopy.md` — voice/style guide. Every user-facing string in this issue (empty-state, lock-conflict error, missing-color-ref badge tooltip, "Confirm scope" CTA copy, save-and-exit copy) comes from this guide or extends it.
9. `app/lib/drop-state/` — the state machine landed in #9. Public surface to consume: `transition`, `canTransition`, `assertScopeMutationAllowed`, plus the `IllegalTransitionError` / `ScopeLockedError` typed errors. **You import; you do not re-implement.**
10. `app/lib/credit-ledger/` — only relevant for surfacing the merchant's credit balance on the scope page (the Drop scope summary panel hints at "estimated cost" once photos are added on the upload step; on scope, just show the current balance for context). Do not debit anything here.
11. `app/lib/shopify-client.ts` — the stub from #14. **This is currently a stub** (`export {};`). The variant-snapshot capture needs a real Shopify Admin GraphQL client; you have two options:
    - **Option A (recommended):** build a minimal `clientForShop(shopId)` directly in this issue — just enough to issue the two queries you need (`products(ids: [...])` with `variants` nested). When #14 lands the full factory, it replaces this minimal client. Flag the temporary scope in the PR with a `// TODO(#14):` comment scoped to a single file.
    - **Option B:** block on #14. Cleaner; slower.
    - Pick A. Document in PR.
12. `app/routes/` — existing route structure from #3 and #10. The `app.drops.*` and `app.drops.new.*` routes are new; co-locate them per the RR7 file-routing conventions the template uses (`app/routes/app.drops.new.scope.tsx`, etc.).
13. Confirm issues #8 (Credit Ledger + Pricing) and #9 (Drop State Machine) are merged. This issue stands on both. #5 (R2) and #10 (Billing + auth guard) should also be in; if #10's `requireActiveSubscription` guard exists, every route here uses it.

## Band

Issue #11 is labeled `tdd:integration-first`. Follow the `tdd:integration-first` workflow in `AGENTS.md`:

- Write the integration tests for the create-Drop + lock-scope path **before** wiring routes or the picker UI.
- Real Postgres test DB. Real Drop State Machine (already pure-tested; we exercise it via integration here).
- **Mock the Shopify Admin GraphQL responses** for the variant-snapshot query — fixture-driven fake at the `clientForShop` seam. AI providers aren't involved.
- The App Bridge Resource Picker UI itself is browser-only; surface a verification checklist for the human (per the `tdd:integration-first` band's UI-verification rule). The *action handler* that consumes the picker's output is fully integration-testable; that's where the contract lives.

## Scope of this issue (don't exceed it)

What's in scope:

**Drop service module** at `app/lib/drops/`:

- `app/lib/drops/index.ts` — public re-exports.
- `app/lib/drops/createDraft.ts`:
  - `createDraftDrop({ shopId, staffId, db, now })` — inserts a `Drop` row at `state = DRAFT` with `createdByStaffId = staffId`, `lastEditedByStaffId = staffId`. Returns the new drop. **No State Machine call needed** (DRAFT is the default; the state machine governs *transitions*, not creation).
- `app/lib/drops/lockScope.ts`:
  - `lockScope({ dropId, productGids, staffId, db, shopifyClient, now })` — the headline function:
    1. Loads the drop. If not in `DRAFT`, throws `IllegalTransitionError` (via the state machine's `transition` call below).
    2. Validates that no `productGid` already belongs to another active Drop (any state except `ARCHIVED`) for the same shop. If any do, throws `ProductLockConflictError` with the offending `productGid → conflictingDropId` map.
    3. Calls `shopifyClient.fetchVariantSnapshot(productGids)` → returns the array of `{ productId, variantId, productTitle, color, size, position }`. **Sorts deterministically** by `(productId, position)` so snapshots are reproducible (helps debugging and diffing).
    4. Inside a single Prisma transaction: writes `scopedProductIds`, `variantSnapshot`, `lastEditedByStaffId`, then calls `transition(drop, { kind: 'LOCK_SCOPE' }, ctx)` to compute the new state, then updates `state = SCOPED`. Atomic; either everything commits or nothing does.
  - Returns the updated drop.
- `app/lib/drops/repository.ts`:
  - Minimal Prisma helpers: `findDropById`, `findActiveDropsByProductGids(shopId, gids)`, `updateScopeAndState`. Keep it thin — Prisma is the implementation, this file is the seam tests can replace if they ever need to (most tests just use real Prisma against the test DB).
- `app/lib/drops/errors.ts`:
  - `ProductLockConflictError extends Error` — fields: `conflicts: Array<{ productGid: string; dropId: string; dropName: string | null; dropState: DropState }>`. Used by the action handler to render the lock conflict message.
  - `DropNotFoundError`, `DropNotEditableError` (wraps the state machine's `IllegalTransitionError` for the route's purposes).

**Variant snapshot fetcher** at `app/lib/shopify/variantSnapshot.ts` (temporary; folds into #14 later):

- `fetchVariantSnapshot(productGids: string[]): Promise<VariantSnapshotRow[]>` — issues a single Shopify Admin GraphQL `products(ids: [...])` query with nested `variants(first: 250)` and projects to the snapshot shape:
  - `productId` — the Product GID.
  - `variantId` — the Variant GID.
  - `productTitle` — `product.title`.
  - `color` — pulled from the variant's `selectedOptions` where `name` matches one of `["Color", "Colour", "color", "colour"]` (case-insensitive). Null if the product has no color option.
  - `size` — same pattern with `["Size", "size"]`. Null if absent.
  - `position` — `variant.position`.
- Pagination: 250 variants per product is Shopify's per-page max. If any product exceeds 250 variants, follow the `variants(first: 250, after: cursor)` cursor until done. Test the pagination explicitly.
- The function lives behind the `ShopifyClient` interface so the test fake can swap it. The real implementation uses `clientForShop(shopId)` (build a minimal one here per the option-A note above).
- **Never call this function mid-Drop after scope-lock** — the snapshot is frozen. The `products/update` webhook (handled in #24) sets a flag; this issue does not refresh snapshots.

**Routes** at `app/routes/`:

- `app.drops._index.tsx` — Drops list. Two sections: "In progress" (drops not in `COMPLETED`/`ARCHIVED`) and "Recent drops" (paginated table). "New Drop" primary action posts to a small `app.drops.new.tsx` action that calls `createDraftDrop` and redirects to `/app/drops/new/scope?dropId=<new-id>`. The full Drops list polish (smart routing, completion badges) lives in #20 — this issue ships the minimum to enter the wizard.
- `app.drops.new.scope.tsx` — the scope page. Reads the dropId from query string (or the wizard's session cookie if you've set one up). Loader fetches the draft drop + the current `scopedProductIds` for rendering the in-app list. Action handler accepts `{ productGids: string[] }` from the Resource Picker and calls `lockScope`, then redirects to `/app/drops/new/upload?dropId=<id>`. Renders the `DropWizardHeader` shared component (build it here; see below).
- `app.drops.new.upload.tsx` — **placeholder route** for this issue. Renders the wizard header at "Upload" with an `<s-banner tone="info">Upload step lands in #12.</s-banner>`. Leave a `// Replaced by #12:` comment. The `lockScope` redirect target needs to be a real route, even if its content is a stub.
- The Drop wizard header lives at `app/components/DropWizardHeader.tsx`:
  - Props: `currentStep: 'scope' | 'upload' | 'processing' | 'review' | 'summary'`, `dropId: string`.
  - Renders the 5-segment clickable stepper. Each segment is a link to `/app/drops/new/<step>` or `/app/drops/<dropId>/<step>` depending on the step (scope/upload are pre-id-routes; processing/review/summary are post-id-routes — confirm against #16/#18/#20's expected URLs).
  - Step segments after the current `drop.state` are visually disabled (you can't click "Review" from a `SCOPED` drop). Determine `enabled-up-to` from the drop's current state:
    - `DRAFT` → only Scope is clickable.
    - `SCOPED` → Scope + Upload.
    - `UPLOADING` / `PROCESSING` → Scope (blocked by scope-lock), Upload (clickable if state is `UPLOADING`; else read-only), Processing.
    - etc.
  - Includes the "Save and exit" affordance (a button that posts to a small action that simply navigates back to `/app/drops` — for `DRAFT`/`SCOPED` drops, no confirmation modal; the save-and-exit modal for mid-upload lives in #17).
  - The "← Back" arrow respects the state-machine scope-lock: clicking Back from Upload when the Drop has any `UPLOADED` asset shows an inline message ("Scope is locked once uploads begin") rather than navigating. For this issue, no assets exist yet — but write the guard now so #12 doesn't have to.

**Resource Picker integration:**

- Use App Bridge's `useAppBridge` + the Resource Picker hook (`@shopify/app-bridge-react` or `@shopify/app-bridge/actions` — pick whichever the RR7 template uses; #3's choice is canonical).
- The picker is filtered to Products only, `multiple: true`. Selections are returned as `{ id: string }[]` (Shopify Product GIDs).
- On selection, post the GID array to the action handler. The action runs through the create/conflict-check/snapshot/transition flow described above.
- On lock conflict: render an `<s-banner tone="critical">` naming each conflicting product and the Drop holding it. The conflicting picker rows are disabled visually in the in-app list (the badge shows "Locked by [Drop name]").

**In-app selected-products list:**

- Custom Polaris-WC list (no native Shopify component for this) at `app/components/DropScopeList.tsx`:
  - One row per selected Product.
  - Columns: thumbnail (from the GraphQL `product.images(first: 1)`), Product title, variant count badge (e.g., `<s-badge>12 variants</s-badge>`), missing-color-reference badge (`<s-badge tone="attention">Missing color refs (3)</s-badge>` when any variant has a non-null `color` with no matching `ColorReference` row for that shop+product+colorLabel), remove button.
  - Missing-color-ref logic: load `ColorReference` rows for `(shopId, productId IN scopedProductIds)`. For each variant with `color != null`, if no row exists matching `(productId, colorLabel = variant.color)`, count it as missing. Render the count in the badge tooltip.
  - **JIT color reference *capture modal* is out of scope for this issue** (#19). The badge surfaces the gap; capturing the ref comes later. Tests cover the badge logic; the modal does not exist.

**Test files** (write the integration tests first, all of them, before any implementation):

- `app/lib/drops/__tests__/create.test.ts` — `createDraftDrop` writes a row at `state = DRAFT` with audit fields populated.
- `app/lib/drops/__tests__/lockScope.test.ts` — the headline test file. Covers the happy path, every guard, and the snapshot shape.
- `app/lib/drops/__tests__/productLock.test.ts` — the product-lock conflict logic against various active-state combinations.
- `app/lib/shopify/__tests__/variantSnapshot.test.ts` — the snapshot fetcher, including pagination, color/size option mapping, and the "no color option" null case.
- `app/routes/__tests__/app.drops.new.scope.test.ts` — loader + action against real Postgres + fake Shopify client.
- `app/routes/__tests__/app.drops.new.test.ts` — `New Drop` action creates a draft + redirects.
- `app/components/__tests__/DropScopeList.test.tsx` — missing-color-ref badge logic (component-level test; use Vitest's JSDOM + a thin custom renderer for the Polaris WCs since they're real Web Components, not React components — if the test infra from #3 doesn't support this yet, skip the component test and document the gap).

What's NOT in scope:

- The Color Reference *capture* modal (JIT solicit on scope-lock) — that's #19. This issue surfaces the badge only.
- The upload step itself — that's #12. This issue stops at the redirect.
- The full Drops list polish (smart routing on row click, "needs review" badges, time-saved metric) — that's #20. This issue ships a minimum list.
- The `products/update` webhook that flags affected active Drops — that's #24. This issue captures the snapshot; the webhook later marks staleness.
- Real `clientForShop` factory — that's #14. This issue ships a minimal scoped fetcher behind the same seam.
- The Save-and-exit confirmation modal for in-flight uploads — that's #17. This issue ships a no-confirmation save-and-exit for `DRAFT`/`SCOPED` (nothing to lose yet).
- AuditLog writes for scope changes — non-financial mutable action; covered by #29. If the issue's acceptance criteria implicitly want one ("audit fields are captured from the Shopify session"), the `createdByStaffId`/`lastEditedByStaffId` writes satisfy it; the full `AuditLog` row is #29's surface.

If you find yourself implementing the upload drop-zone, the color-ref modal, the full Drops list, or webhook handlers, stop. **This issue is "create a Drop, lock its scope, freeze the variant snapshot" — and the supporting wizard header — nothing else.**

## Test cases — explicit, PRD/CONTEXT-derived

The TDD plan in the issue lists these. They're reproduced here with concrete assertions. **Every test case below must be a real test in the appropriate file. Do not skip any.**

### `createDraftDrop`

- Inserts one row. `state === 'DRAFT'`. `shopId` matches input. `createdByStaffId` and `lastEditedByStaffId` both equal the input `staffId`. `scopedProductIds === []`. `variantSnapshot === null`.
- Two consecutive calls for the same shop return distinct ids (no deduping at this layer).
- No State Machine call required (verify by not importing `transition` in `createDraft.ts`).

### `lockScope` — happy path

- Drop in `DRAFT`, three valid product GIDs, fake Shopify client returns 12 variants total across the three products → after the call:
  - `Drop.state === 'SCOPED'`.
  - `Drop.scopedProductIds.length === 3`, contents match input (order-insensitive).
  - `Drop.variantSnapshot.length === 12`. Each row has the six required keys (`productId`, `variantId`, `productTitle`, `color`, `size`, `position`).
  - Snapshot is sorted by `(productId, position)`.
  - `lastEditedByStaffId` is updated to the call's `staffId`.

### `lockScope` — atomicity

- Plant a fake Shopify client that throws partway through the second product's variant fetch. Call `lockScope`. Assert:
  - The drop remains in `DRAFT`.
  - `scopedProductIds` is still empty (or whatever it was before).
  - `variantSnapshot` is still null.
  - The error propagates.
- Variant: Shopify client succeeds, but the state-machine `transition` is force-failed (e.g., by passing a drop that's not in `DRAFT`). Same assertion: nothing partial persisted.

### `lockScope` — illegal state transition

- Drop in `SCOPED` already → `lockScope` throws `DropNotEditableError` (wrapping `IllegalTransitionError`). No DB writes.
- Drop in `UPLOADING` → same.
- Drop in `ARCHIVED` → same.

### Product-lock conflict (`productLock.test.ts`)

- Two drops in the same shop. Drop A is in `SCOPED` with product `gid://shopify/Product/1`. Attempt to lock Drop B with the same product → throws `ProductLockConflictError`. The error's `conflicts` field contains one entry: `{ productGid: 'gid://shopify/Product/1', dropId: A.id, dropName: A.name, dropState: 'SCOPED' }`.
- Same product in three active drops → error contains all three (or just one — pick the most-recent and document; recommendation: list all so the merchant sees the full picture).
- Conflict against a drop in `UPLOADING` / `PROCESSING` / `COMPLETED` → still throws (these are all "active").
- Conflict against a drop in `ARCHIVED` → does NOT throw (archived drops free their products).
- Drop A in `DRAFT` with product `P` → Drop B trying to lock with `P` → **also throws** (DRAFT is active for lock purposes — even pre-scope-lock, the picker is reserving). Document this; the PRD says "active Drop" without specifying. Recommendation: treat `DRAFT` as active to prevent merchants from spawning two parallel half-finished drops on the same product.

### Variant snapshot fetcher (`variantSnapshot.test.ts`)

- Fake GraphQL response with 3 products × 4 variants each → 12 rows; every row has `productId`, `variantId`, `productTitle` populated. `color` and `size` are extracted from `selectedOptions` correctly.
- Product with a `Colour` option (UK spelling) → `color` populated. Same with `colour`. Same with `Color`. Case-insensitive match.
- Product with no color option → `color === null` on every variant.
- Product with 300 variants → pagination fires; the fake's second page completes the snapshot. All 300 rows present.
- Empty `productGids` array → returns `[]` without calling the GraphQL client (a small efficiency guard).
- Determinism: two calls with the same input produce the same sorted array (`(productId, position)` ordering).

### Route — `app.drops.new` (action)

- POST with no body → creates a draft drop for the session's shop, redirects to `/app/drops/new/scope?dropId=<id>`.
- The created drop has `createdByStaffId` from the session.

### Route — `app.drops.new.scope` (loader + action)

- Loader with a valid `dropId` for the session's shop → returns `{ drop, scopedProducts: [], colorRefsByProductId: {...} }`.
- Loader with a `dropId` belonging to *another shop* → 403 (or 404 — pick 404 to avoid leaking existence; document).
- Loader with `state !== 'DRAFT'` (e.g., `SCOPED`) → renders read-only mode with a `<s-banner>` saying "Scope is locked." (Confirm copy with `docs/microcopy.md`.)
- Action with valid `productGids` → calls `lockScope`, redirects to `/app/drops/new/upload?dropId=<id>`.
- Action with a lock-conflicting product → renders the scope page with `<s-banner tone="critical">` naming the conflict. Drop stays in `DRAFT`.
- Action with empty `productGids` → renders an error ("Pick at least one product").

### DropScopeList component (if testable in the current setup)

- Renders one row per `scopedProduct`.
- Missing-color-ref badge fires only when a variant has a non-null `color` with no matching `ColorReference` row. Otherwise the badge is absent.
- Variant count badge equals the number of variants for that product in the snapshot.
- "Remove" affordance posts to an action that strips the product GID from `scopedProductIds` (only if `state === 'DRAFT'`; if `SCOPED`, remove is disabled — defensive, since the action would also fail the state-machine check).

### Cross-cutting

- All routes are wrapped by the `requireActiveSubscription` guard from #10. A shop with `subscriptionStatus = NONE` redirects to `/app/onboarding/plan-picker` instead of reaching the wizard. One test for the redirect.
- All routes return 200 / 302 only — never 500 — for the test cases enumerated above. A 500 means an unhandled exception path; add the missing guard.

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout. **Strict mode on.** No `any`. No `as unknown as X` to escape strict checks.
- Polaris Web Components on every route and component (`<s-page>`, `<s-card>`, `<s-banner>`, `<s-button>`, `<s-badge>`, etc.). No Polaris React (ADR 0005).
- The `DropScopeList` is a thin custom component — Web Components or React-rendered Polaris-WC host elements. No reach for Polaris React even for "just a table."
- Functions over classes; dependency-injection pattern from #8/#10 for the drop service module.
- The drop service module imports `@prisma/client` only via the `repository.ts` file. Other files take a `db: PrismaClient` parameter or the repository's narrow interface.
- The variant-snapshot fetcher lives behind a `ShopifyClient` interface; tests pass a fake.
- No `console.log`. No hand-rolled `t()`. Use the project's i18n setup (`react-i18next` per the project preferences) — every user-facing string is a key, not a literal.
- Test framework: Vitest. Integration tests use real Postgres + fake Shopify client.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-11-drop-scaffolding-create-drop-lock-scope-capture-variant-snapshot`
- Commit only on this branch. Never commit to `main`.
- When done, push and open the PR with `gh pr create --base main --title "Drop scaffolding: create Drop + lock scope + capture variant snapshot (#11)" --body-file <path-to-pr-body>`. The PR body must include `Closes #11`.
- Do not merge the PR yourself — the human reviews and merges.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:integration app/lib/drops` — every drop-service test passes.
2. `pnpm test:integration app/lib/shopify/__tests__/variantSnapshot.test.ts` — the snapshot fetcher tests pass.
3. `pnpm test:integration app/routes/__tests__/app.drops.*` — route tests pass.
4. Run the full `pnpm test:unit` and `pnpm test:integration` suites — nothing else broke.
5. Manual smoke (document in PR even though you can't drive a browser as an agent — list the steps a human must run):
   - Start dev server with a Shopify dev store (must have at least 3 draft Products with variants).
   - Visit `/app/drops`. Observe empty state.
   - Click "New Drop". Observe redirect to `/app/drops/new/scope?dropId=<id>` and an empty selected-products list.
   - Click "Add products". Observe App Bridge Resource Picker opens. Pick three products. Confirm.
   - Observe the in-app list populates with thumbnails, variant counts, missing-color-ref badges.
   - Click "Confirm scope". Observe redirect to `/app/drops/new/upload?dropId=<id>` (which shows the #12 placeholder banner).
   - Check Postgres: the Drop row has `state = 'SCOPED'`, `scopedProductIds` populated, `variantSnapshot` populated with the right shape (run `SELECT variantSnapshot FROM "Drop" WHERE id = '<id>'` and eyeball it).
   - Attempt to create a second Drop with the same product. Observe the lock-conflict banner.
6. Open the test files and verify by hand:
   - Every test case enumerated above is present.
   - The atomicity test (partial-failure mid-`lockScope`) is present.
   - The pagination test on `variantSnapshot.test.ts` is present.
   - The "DRAFT is active for lock purposes" test is present with a clear name.
7. TypeScript: `pnpm typecheck` is clean. Strict mode, no `// @ts-ignore`, no `as any`.
8. `grep -r "@prisma/client" app/lib/drops/ | grep -v repository.ts` returns nothing.
9. `grep -rE "shopify.*graphql\|gql\`" app/lib/drops/` returns nothing (the drops module does not call Shopify directly; only the variant-snapshot fetcher does).
10. `grep -rE "console\.log" app/lib/drops/ app/routes/app.drops.*` returns nothing.
11. Lint passes.
12. **TDD discipline check:** the git history on your branch shows integration-test commits *before* implementation commits for at least `lockScope.test.ts`, `productLock.test.ts`, `variantSnapshot.test.ts`.

Document every check in the PR description with output. Numbers, not adjectives.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:

- Did you run every integration test and observe it pass against real Postgres + the fake Shopify client?
- Did you confirm `lockScope` is atomic — a failure partway through leaves the Drop in `DRAFT` with no partial scope/snapshot?
- Did you confirm the snapshot's exact shape (six required keys, deterministic sort) against the data-model spec?
- Did you confirm the product-lock rule treats `DRAFT` as active and `ARCHIVED` as freed?
- Did you confirm the State Machine is *imported and called*, not re-implemented? (`grep -r "case 'DRAFT'" app/lib/drops/` should return nothing; the only place `DRAFT → SCOPED` logic lives is `app/lib/drop-state/`.)
- Did you confirm the action redirects to the right next-step URL (`/app/drops/new/upload?dropId=<id>`)?
- Would you bet $100 that #12 (upload) can read the drop, render the wizard header at "Upload", and call presign without modification to anything in this issue?

**This issue is the gate between "merchant has installed" and "merchant is processing photos."** If `lockScope` is wrong, the merchant cannot start. If the snapshot is wrong, every classification downstream is wrong. No "should work" claims.

## Deliverables

- A PR titled `Drop scaffolding: create Drop + lock scope + capture variant snapshot (#11)` targeting `main` from the `issue-11-drop-scaffolding-create-drop-lock-scope-capture-variant-snapshot` branch.
- Files added/changed:
  - `app/lib/drops/index.ts`, `createDraft.ts`, `lockScope.ts`, `repository.ts`, `errors.ts`.
  - `app/lib/shopify/variantSnapshot.ts` (the minimal fetcher; folds into #14 later — flag with a comment).
  - `app/components/DropWizardHeader.tsx`.
  - `app/components/DropScopeList.tsx`.
  - `app/routes/app.drops._index.tsx`, `app.drops.new.tsx`, `app.drops.new.scope.tsx`, `app.drops.new.upload.tsx` (placeholder).
  - All test files listed above.
- PR body that includes:
  - Verification command output (items 1–12).
  - The "DRAFT counts as active for product-lock" decision with reasoning (preventing parallel half-finished Drops on the same product).
  - The snapshot sort order decision (`(productId, position)`).
  - The Shopify client status: temporary minimal client in `app/lib/shopify/variantSnapshot.ts` to be replaced by #14's `clientForShop`. Cite the exact file and the `// TODO(#14):` comment locations.
  - The 403-vs-404 decision on the loader's cross-shop access.
  - Manual smoke steps (item 5) for the reviewer to run on a dev store before merging.
  - A note on the missing Scope-page wireframe in `docs/wireframes.md` — propose adding it as a follow-up doc task.
- Issue #11's acceptance criteria checkboxes ticked.

## When you're stuck

- The Shopify Admin GraphQL `products(ids: [...])` query shape is uncertain → consult Shopify Dev Docs (the shopify-dev-mcp tools if available, otherwise the public Admin API docs). The query you need is roughly:
  ```graphql
  query DropScopeSnapshot($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Product {
        id
        title
        images(first: 1) { edges { node { url } } }
        variants(first: 250) {
          edges { node { id position selectedOptions { name value } } }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
  }
  ```
  Cite the doc URL in the PR.
- The App Bridge Resource Picker API differs from your expectations → use whatever pattern #3's template ships with. If unclear, check `@shopify/app-bridge-react` types or the template's `app/routes/_index.tsx`. Cite the chosen approach in the PR.
- The wizard header's clickable-stepper accessibility is unclear → make the segments `<a>` tags wrapped in `<s-link>` (or whatever Polaris WC equivalent exists). Each segment that's not navigable gets `aria-disabled="true"`. Cite the choice in the PR.
- The "product is in another active Drop" lookup is slow → it isn't. For MVP, a single `SELECT` with `shopId = ? AND state NOT IN ('ARCHIVED') AND scopedProductIds && ARRAY[...]::text[]` works. Postgres handles `&&` (array overlap) on `text[]` natively. Use it.
- The State Machine's `transition` requires a `DropTransitionContext` with `now: Date`, `assets`, and `bindings` → for the `DRAFT → SCOPED` edge, `assets: []` and `bindings: []` are correct (no assets exist yet). Pass `now: new Date()` explicitly; never read system time inside the state machine.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 10–15 bullets:
   - The function signatures for `createDraftDrop` and `lockScope`.
   - The variant snapshot shape (six fields, sort order).
   - The product-lock conflict rule (active = anything except `ARCHIVED`; `DRAFT` counts as active).
   - The route file list and each route's responsibilities.
   - The wizard header's "enabled-up-to" rule per drop state.
   - The Shopify client decision (minimal in this issue, folded into #14 later).
   - The full test file list with the case count per file.
   - Any PRD/CONTEXT/data-model ambiguity you spotted and how you plan to resolve it.
3. Wait for confirmation.
4. **Write every integration test file first.** Run the suite. Confirm each test fails for the right reason ("not implemented" / "module not found" / "route does not exist"). Commit the tests.
5. Implement until green. Commit per logical unit (one wrapper function per commit; one route per commit). Refactor with tests as safety net.
6. Manually smoke the full flow on a dev store (or document the gap clearly for the reviewer).
7. Verify, open the PR.
