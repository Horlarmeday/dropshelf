You are implementing GitHub issue #20 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This issue closes the wizard loop: **the Post-Drop Summary screen** at `/app/drops/:dropId/summary` (the "wow moment" — one card showing what DropShelf delivered) **and the Drops list home view** at `/app/drops` (and the `/app` index) with an in-progress section, a recent-drops table, an empty state, and **smart routing** that drops the merchant on the right wizard step for each Drop's state. After this slice, a merchant who runs a full pipeline lands on the summary, sees the numbers, and returns to a home view that routes them back into any Drop at exactly the right step.

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. **Re-read the `tdd:test-after` and `tdd:integration-first` workflow sections.** This issue is `tdd:test-after` for the UI (summary card layout, home-view cards/table/empty-state, progress bars, badges) with `tdd:integration-first` *underneath* for the summary aggregation query and the smart-routing loader logic. **Write the loader/aggregation tests first**; the layouts are the visual verification gap.
2. The issue: run `gh issue view 20 -R Horlarmeday/dropshelf`. Read the full body — the `## TDD plan` names the test files (`app/lib/drops/__tests__/summary.test.ts`, `app/routes/__tests__/app._index.test.ts`, both integration, written first), the AC list (summary fields, the Shopify Admin deep link, the home-view three sections, smart routing per state, the auto-redirect when state advances mid-view, the full-pipeline integration test landing on summary), and the key cases (summary numbers match underlying counts; time-saved baseline; credits aggregation; the `PROCESSING → COMPLETED` only-when-computable rule; loader sort order; empty-state flag).
3. The blocker: `gh issue view 18 -R Horlarmeday/dropshelf` and `docs/prompts/issue_18.md`. **#18 must be merged** (it is — it's this branch's history). #18 built the Review Queue and the **Finish Drop** action (`app/routes/app.api.drops.$dropId.finish.tsx`) which fires `PIPELINE_DRAINED` (PROCESSING → COMPLETED) and **already returns `redirectTo: /app/drops/:dropId/summary`** — but #18 explicitly left the summary route as a *stub target* (the merchant currently 404s there). **Your job is to build that destination**, plus the home view that #18's `app.drops._index.tsx` comment says #20 owns.
4. `CONTEXT.md` §"Post-Drop Summary" (line 72): *"At Drop completion, merchant sees a single summary card: photos processed, credits used, estimated time saved (fixed minutes-per-photo multiplier), alt texts generated, Review Queue corrections made. No historical dashboards in MVP."* This is the canonical field list; the issue body adds **variants bound**, **products updated**, and the **"View Products in Shopify Admin" deep link**. Reconcile both — the issue's list is the superset; build all of it.
5. `docs/wireframes.md` §1 "Drops List" (lines 12–117) — **the home-view layout spec.** Read the ASCII drawings (populated + empty state) and the component tree:
    - Title bar with `New Drop` primary CTA top-right (an `<s-button slot="primary-action">` posting to `/app/drops/new`).
    - **"In progress" section** — `<s-grid columns={2}>` of `<s-card>`s for Drops in `SCOPED | UPLOADING | PROCESSING`; each shows a progress bar (`ProgressBar` component, already built), a state badge, a "Needs review" badge when applicable, and an "Open Drop →" button. **Section hidden when empty (no placeholder).**
    - **"Recent drops" section** — `<s-table>` of Drops in `COMPLETED | ARCHIVED`; columns Name, Date, Photos, Status, Time saved; rows link to `/app/drops/:id/summary`.
    - **Empty state** (no Drops ever) — illustration + value statement + "Run your first Drop" CTA + "How DropShelf works →" link.
    - **The wireframe's `href` per in-progress card is a placeholder** (`/app/drops/${drop.id}/processing`); the issue's **smart routing (Q84)** supersedes it — see item 8.
6. `app/routes/app.drops._index.tsx` — **the current home view.** Read the whole file + its header comment, which explicitly hands you the work: *"Replaced by #20: the full Drops list UI (paginated rows, smart routing on click, time-saved badge) replaces this view; the skip-trial banner moves into the empty-state composition there"* and the `TODO(#20)` to *"render `<s-button slot="primary-action">` conditionally on dropCount > 0"*. Today this route's `loader` returns `null` and the component renders only the empty state. **You replace the loader (return the in-progress + recent split + an `isEmpty` flag) and the component (three sections + empty state).** Preserve the skip-trial banner behavior (it reads `parent?.skipTrialBanner` from the `routes/app` parent loader) — fold it into the new composition.
7. `app/routes/app._index.tsx` — re-exports `default` + `loader` from `app.drops._index`. **Read its comment** — a server-side `redirect("/app/drops")` would drop the embedded session-token query params and bounce through the SDK login path, so `/app` renders the same loader/component as `/app/drops` instead. **Keep this pattern** — your new loader must work for both `/app` and `/app/drops`. The `app._index.test.ts` named in the TDD plan tests this loader.
8. **Smart routing (Q84)** — the issue body's exact mapping for "Open Drop":
    - `SCOPED` → `/app/drops/new/upload?dropId=<id>` (the upload step for an existing Drop — confirm the exact query-param form against `app.drops.new.upload.tsx`'s loader).
    - `UPLOADING` → `/app/drops/:dropId/upload` (again, the wizard upload route — reconcile: the codebase uses `/app/drops/new/upload?dropId=<id>` for an existing Drop, NOT `/app/drops/:dropId/upload`; the issue's path is illustrative. **Use the route that actually exists** — `app.drops.new.upload.tsx` keyed by `?dropId=`. Document the reconciliation.)
    - `PROCESSING` with any `PENDING_REVIEW` binding → `/app/drops/:dropId/review`.
    - `PROCESSING` otherwise → `/app/drops/:dropId/processing`.
    - `COMPLETED` → `/app/drops/:dropId/summary`.
    - Extract this into a pure, unit-testable helper `routeForDrop(drop): string` in `app/lib/drops/` so the loader and the card render share one source of truth and the mapping is tested in isolation. **Mirror the precedent** already in `app.drops.$dropId.processing.tsx:86–94` and `app.drops.$dropId.review.tsx:68–76`, which do per-state redirects — your helper should agree with those existing route guards so a click never lands somewhere that immediately re-redirects.
9. `app/routes/app.drops.$dropId.processing.tsx` — **the auto-redirect precedent.** Lines 240–245 already `navigate(...)` to `/review` when the SSE `dropState` flips to `COMPLETED`. The issue AC wants the same "auto-redirect when state advances mid-view" behavior generalized: on the processing screen, when state → COMPLETED, route to summary (today it goes to /review; reconcile — with #18 merged, the path is PROCESSING → (review if pending) → COMPLETED → summary; the processing screen's COMPLETED redirect should now target `/summary`, OR keep `/review` which itself forwards COMPLETED → /summary. **Pick one, document it, and make it consistent with `routeForDrop`.**). Read `app/hooks/useEventSource.ts` for the SSE `dropState` signal. **Note project memory:** SSE/EventSource auth uses a channel token, not `authenticate.admin` — but you're consuming the existing hook, not building a new SSE endpoint, so this is background context.
10. `prisma/schema.prisma` lines 134–270 — the models the summary aggregates:
    - `Drop` — `name`, `state`, `completedAt`, `createdAt`, `scopedProductIds`.
    - `Asset` — `pipelineStatus` (count `BOUND` + `REJECTED` for "photos processed"), `costCents` (per-asset accrued cost — one option for "credits used").
    - `Binding` — `reviewState` (count `CORRECTED` for "Review Queue corrections"), `finalRole` (count distinct `finalVariantShopifyId` across `HERO` bindings for "variants bound"), `finalProductShopifyId` (count distinct across all non-rejected bindings for "products updated"), `altText` (count non-null for "alt texts generated").
    - `CreditTransaction` — `delta`, `reason: BG_REMOVAL_DEBIT`, `dropId` — the **Credit Ledger** debits for this Drop. CONTEXT.md says "credits used (Drop's debits from the Credit Ledger)" — **prefer summing the ledger debits for `dropId` over summing `Asset.costCents`** (the ledger is the source of truth for credits; `costCents` is the dollar cost-tracker, a different thing). Confirm: `BG_REMOVAL_DEBIT` is the credit-consuming reason (read `app/lib/credit-ledger/`). Document which source you use and why. **The issue's TDD plan says "Credits used aggregates `Asset.costCents`" — but CONTEXT.md says "from the Credit Ledger". These conflict.** Per AGENTS.md "When stuck: PRD/ADR wins; flag the discrepancy" — the ledger is the credit source of truth; use it, and note the TDD-plan wording discrepancy in the PR.
11. **Time saved** — "fixed minutes-per-photo multiplier × total photos processed." The multiplier is **derivable from the wireframe**: line 33 shows 187 photos → "~3.9 hrs"; line 34 shows 62 → "~1.3 hrs"; line 35 shows 234 → "~4.8 hrs". Check: 187 × 1.25 min / 60 = 3.9; 62 × 1.25 / 60 = 1.29 ≈ 1.3; 234 × 1.25 / 60 = 4.875 ≈ 4.8. **So the multiplier is 1.25 minutes per photo.** Define it as a single named constant (e.g. `MINUTES_SAVED_PER_PHOTO = 1.25`) in the summary module — data-driven, no magic number scattered. The home-view "Time saved" column and the summary card's "Estimated time saved" both consume it. Format hours to one decimal ("~3.9 hrs") per the wireframe and `docs/microcopy.md` §"Date/time formatting".
12. **"View Products in Shopify Admin" deep link** — opens the Shopify Admin product list (or a filtered view) for the products this Drop updated. The Admin URL form is `https://<shop>.myshopify.com/admin/products` or per-product `.../admin/products/<numericId>`. For an embedded app the link must open the *Shopify Admin*, not the app iframe — use App Bridge's redirect to `Redirect.Action.ADMIN_PATH` or a plain absolute admin URL that opens in the top frame (`target="_top"` / App Bridge). Read how other surfaces build admin links (`grep -rn "admin/products\|ADMIN_PATH\|myshopify.com/admin" app/`); if there's no precedent, build a small `buildAdminProductsUrl(shopDomain, productGids?)` helper and document the chosen form. Products are stored as GIDs (`gid://shopify/Product/123`) — extract the numeric id for per-product links.
13. `app/components/ProgressBar.tsx` and `app/components/DropWizardHeader.tsx` — reuse. The summary screen renders the wizard header with `currentStep="summary"` (the header already supports it — `DropWizardHeader.tsx` lists `"summary"` in `WizardStep` and `STEP_ORDER`, and `highestEnabledIndex` enables Summary at `COMPLETED`/`ARCHIVED`). The in-progress cards reuse `ProgressBar`. For the progress fraction on a card, derive `processed/total` from the Drop's assets (mirror `processing.tsx`'s `deriveCounts` "done" logic: terminal assets / total).
14. `app/lib/drops/` — the home for new pure logic: `summary.ts` (`computeDropSummary` — takes the Drop + its assets + bindings + ledger debits, returns the summary DTO), `routeForDrop.ts` (smart routing), the `MINUTES_SAVED_PER_PHOTO` constant. Follow the module's repository-seam convention (read `app/lib/drops/repository.ts` — only that file imports `@prisma/client`; pure files take a `db` param or plain row shapes). The summary aggregation can be a single Prisma query in the loader feeding a pure `computeDropSummary`, or pushed into the repository — pick the testable split and keep the math pure.
15. `app/lib/test/factories.ts` — `makeShop`, `makeDrop`, `makeAsset`, `makeBinding`, `makeCreditTransaction`. **Reuse in tests.** The summary test seeds a Drop with a known mix of BOUND/REJECTED assets, HERO/GALLERY/CORRECTED bindings, alt-texts, and `BG_REMOVAL_DEBIT` ledger rows, then asserts every summary number.
16. `app/lib/i18n/locales/en.json` — new strings under `drops.summary.*` and extend `drops.header.*` / a new `drops.list.*` namespace for the home view (existing keys: `drops.header`, `drops.empty`, `drops.wizard`, `drops.scope`, `drops.upload`, `drops.processing`, `drops.review`). Render via `useTranslation()` (project memory: **react-i18next, never hand-rolled `t()`**). Pull CTA strings from `docs/microcopy.md` §"CTAs by surface" (`New Drop`, `Run your first Drop`) and respect §"Forbidden phrases".
17. `docs/data-model.md` and `docs/prd-mvp.md` lines 83–88 — the summary + recent-drops user stories (37, 39, 40). Story 39 ("Drop Completed email with the summary numbers") is a **separate emails slice — out of scope here**; build the numbers, not the email.
18. Project memory you must respect:
    - **i18n via react-i18next** — never hand-rolled.
    - **Polaris Web Components only (ADR 0005)** — `<s-page>`, `<s-section>`, `<s-card>`, `<s-grid>`, `<s-table>` + `<s-table-header-row>` / `<s-table-row>` / `<s-table-cell>`, `<s-badge>`, `<s-button>`. No Polaris React.
    - **Polaris layout rules** — action slots take bare `<s-button slot="primary-action">` (not a `<Form>` wrapping it); per-fetcher loading state to block double-clicks. Read the `project_polaris_layout_rules` memory.
    - **Diagnose before fixing** — for the auto-redirect, watch the state flip drive the navigation in a real run; don't ship it on logic alone.

## Band

Issue #20 is labeled `tdd:test-after` (UI) with `tdd:integration-first` underneath. Follow both workflows in `AGENTS.md`:

- **`tdd:integration-first` — summary aggregation** (`app/lib/drops/__tests__/summary.test.ts`, write first). Real Postgres. Seed a Drop with a deterministic mix and assert every field: photos processed (BOUND + REJECTED count), variants bound (distinct `finalVariantShopifyId` across HERO bindings), products updated (distinct `finalProductShopifyId` across non-rejected bindings), credits used (sum of `BG_REMOVAL_DEBIT` ledger deltas for the Drop), estimated time saved (photos × 1.25 min, formatted), alt texts generated (non-null `altText` count), Review Queue corrections (CORRECTED count). Cover the empty Drop (all zeros) and the all-rejected Drop.
- **`tdd:integration-first` — home loader + smart routing** (`app/routes/__tests__/app._index.test.ts`, write first). Loader returns: in-progress drops (SCOPED/UPLOADING/PROCESSING) sorted most-recent-first; recent drops (COMPLETED/ARCHIVED) separately; an `isEmpty` flag (true ⇔ zero drops ever); per in-progress drop a `needsReview` flag (any PENDING_REVIEW binding) and a progress fraction. Plus a pure `routeForDrop.test.ts` (unit) asserting every state → path, including `PROCESSING`-with-pending → `/review` vs `PROCESSING`-clean → `/processing`. Auth-gate the loader (no session → redirect/401; the parent `app.tsx` is the auth boundary — confirm whether the child loader re-auths or relies on the parent, per `app.drops._index.tsx`'s comment).
- **`tdd:test-after` — summary card + home-view layout.** Build to spec; verify manually. The verification gap is: the summary card's eight numbers + the admin deep link; the in-progress cards (progress bar, state badge, needs-review badge, Open Drop button); the recent-drops table; the empty-state illustration + CTA; the auto-redirect on state advance. List these in the PR with screenshots/recording.

## Scope of this issue (don't exceed it)

What's in scope:

**Summary route** at `app/routes/app.drops.$dropId.summary.tsx` (new):

- **Loader:** `authenticate.admin`; `requireActiveSubscription`; load Drop by `params.dropId`; confirm shop ownership (404 otherwise). **State-routing** (mirror `processing.tsx` / `review.tsx`): if the Drop isn't `COMPLETED`/`ARCHIVED`, redirect to the right wizard step via `routeForDrop` (a merchant hitting /summary on a still-processing Drop bounces back to where they belong). Aggregate the summary (assets + bindings + ledger debits) → `computeDropSummary`. Build the admin deep link. Return the summary DTO + the link + the drop name/state.
- **Page render** (per CONTEXT.md + the issue): `<s-page heading={dropName}>`, `<DropWizardHeader currentStep="summary" ... />`, one `<s-card>` (or `<s-box>`) with the eight summary fields laid out clearly, and a "View Products in Shopify Admin" button/link. Plus a primary CTA to return home / start a new Drop (the wizard is done).

**Home view** — rewrite `app/routes/app.drops._index.tsx` (which `app._index.tsx` re-exports):

- **Loader:** load all of the shop's Drops (or a sensible recent window — MVP has no pagination per CONTEXT.md "no historical dashboards", but cap the recent list to a reasonable N and document). Split into in-progress (SCOPED/UPLOADING/PROCESSING, sorted `updatedAt`/`createdAt` desc) and recent (COMPLETED/ARCHIVED, sorted `completedAt` desc). For each in-progress drop: `needsReview` (any PENDING_REVIEW binding — a single grouped `binding.groupBy` or count query, not N+1), progress fraction (terminal assets / total), and `routeForDrop(...)`. For each recent drop: photo count, `completedAt`, time-saved, status. Compute `isEmpty`. Preserve the skip-trial banner (parent loader). Return everything the component needs — **no per-row loader round-trips**.
- **Component:** title bar with `New Drop` primary-action button (gated on `!isEmpty`, per the existing TODO); the in-progress `<s-grid>` section (hidden when empty); the recent-drops `<s-table>` section; the empty state (illustration + value statement + "Run your first Drop" + "How DropShelf works →") when `isEmpty`. Reuse `ProgressBar`. Smart-route each "Open Drop" via the loader-supplied `routeForDrop` path.

**Smart-routing helper** `app/lib/drops/routeForDrop.ts` — pure, unit-tested; the single source of truth consumed by the home loader, the summary loader's state-routing, and (optionally) reconciled against the existing per-route redirects.

**Summary aggregation module** `app/lib/drops/summary.ts` — `computeDropSummary` + `MINUTES_SAVED_PER_PHOTO` + the hours formatter. Pure math; integration-tested via the loader/factories.

**Auto-redirect on state advance** — on the processing (and review) screen, when the SSE `dropState` flips to `COMPLETED`, route to `/summary` (reconciled with the existing `/review` redirect — document the final chain). This is a small change to the existing `navigate` effect, not a new mechanism.

What's NOT in scope:

- **The "Drop Completed" transactional email** (PRD story 39) — a separate emails slice. Build the numbers, not the send.
- **Pagination / infinite scroll** on the recent-drops table — MVP has no historical dashboards; cap + document.
- **Archiving a Drop from the home view** — the ARCHIVE transition is owned elsewhere; the home view only *displays* ARCHIVED drops in the recent table.
- **Editing the Drop name** from the summary — out of scope.
- **Re-running or duplicating a Drop** from the summary — out of scope.
- **A real ETA computation** for in-progress cards beyond what `processing.tsx` already does — the home card shows a state badge + progress bar; the wireframe's "ETA 2 min" is nice-to-have, reuse the processing screen's linear estimate only if cheap, else show the state label.

If you find yourself building the Drop Completed email, pagination, archive controls, or a Drop-duplication feature, stop. **This issue is "summary route + home view + smart-routing helper + summary aggregation + auto-redirect" — nothing else.**

## Test cases — explicit, PRD/issue/wireframe-derived

### `app/lib/drops/__tests__/summary.test.ts` — integration, real Postgres, write first

- **Full mix:** Drop with 10 assets (8 BOUND, 1 REJECTED, 1 FAILED), 8 bindings (5 HERO across 4 distinct variants, 3 GALLERY; 2 CORRECTED, 1 REJECTED; 7 with altText), `BG_REMOVAL_DEBIT` ledger rows totaling −9 for the Drop. Assert: photosProcessed = 9 (BOUND + REJECTED; FAILED excluded — confirm the AC's "BOUND + REJECTED" wording and document whether FAILED counts), variantsBound = 4 (distinct HERO variants), productsUpdated = distinct non-rejected `finalProductShopifyId`, creditsUsed = 9, timeSavedMinutes = photosProcessed × 1.25, altTextsGenerated = 7, corrections = 2.
- **Empty Drop:** zero assets/bindings → every number 0; time saved "0.0 hrs" (or the documented zero format).
- **All rejected:** assert variantsBound = 0, productsUpdated = 0, corrections counted correctly.
- **Credits source:** assert credits come from the ledger debits, not `Asset.costCents` (seed a divergent `costCents` to prove the loader reads the ledger).
- **Time-saved math:** photosProcessed × 1.25 / 60, formatted to one decimal — assert "~3.9 hrs" for 187.

### `app/lib/drops/__tests__/routeForDrop.test.ts` — unit, write first

- `DRAFT` → scope; `SCOPED` → upload; `UPLOADING` → upload; `PROCESSING` (no pending) → processing; `PROCESSING` (any pending) → review; `COMPLETED` → summary; `ARCHIVED` → summary. Every branch asserted. (The helper takes the drop state + a `hasPendingReview` boolean.)

### `app/routes/__tests__/app._index.test.ts` — integration, write first

- **Empty:** zero drops → `isEmpty: true`, both lists empty.
- **In-progress split + sort:** three drops (SCOPED, UPLOADING, PROCESSING) → all in `inProgress`, sorted most-recent-first; none in `recent`.
- **Recent split:** COMPLETED + ARCHIVED → in `recent`, sorted `completedAt` desc.
- **needsReview flag:** a PROCESSING drop with one PENDING_REVIEW binding → its card has `needsReview: true` and `routeForDrop` → `/review`; a PROCESSING drop with all bindings resolved → `needsReview: false`, route → `/processing`.
- **Auth-gate:** no session → redirect/401 (per the parent-boundary convention).
- **Wrong shop isolation:** shop B's drops never appear for shop A.

### Summary loader test (recommended)

- A COMPLETED drop renders the summary DTO; a still-PROCESSING drop hitting /summary redirects via `routeForDrop`; a foreign-shop dropId → 404.

### Full-pipeline integration (per AC)

- Run the keystone tracer (mocked AI) end-to-end: scope → upload → process → (resolve any reviews) → finish → assert the finish action's `redirectTo` is `/summary` and the summary loader returns correct counts. (Extend or reference the existing pipeline tracer test; don't duplicate the whole thing — assert the landing.)

### Cross-cutting

- No `console.log` in any added file.
- TypeScript strict: zero `any`, zero `as unknown as X`.
- Polaris Web Components only — `grep -rn "@shopify/polaris" app/` returns nothing.
- All new strings in `app/lib/i18n/locales/en.json`; rendered via `useTranslation()`.
- No N+1 in the home loader (the needsReview + progress data come from grouped/batched queries).

### Manual verification (per `tdd:test-after`)

- Complete a Drop (resolve all reviews, click Finish) → land on `/summary`; every number matches Postgres.
- Click "View Products in Shopify Admin" → it opens the Shopify Admin product list (top frame, not the app iframe), filtered/scoped sensibly.
- Home view with a mix of drops: in-progress cards show progress + state badge + needs-review badge (where applicable) + Open Drop; recent table lists completed drops with date/photos/status/time-saved.
- "Open Drop" on each in-progress state lands on the right wizard step (SCOPED→upload, UPLOADING→upload, PROCESSING-clean→processing, PROCESSING-pending→review, COMPLETED→summary).
- Empty account (no drops) → empty state with illustration + "Run your first Drop".
- On the processing screen, when the Drop completes mid-view, the client auto-routes forward (to summary, per the documented chain).

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout. Strict mode on. No `any`. No `as unknown as X`.
- Polaris Web Components (`<s-*>`) only; Polaris React forbidden (ADR 0005).
- React Router 7 loaders/actions.
- i18n via react-i18next; no hand-rolled `t()`.
- The admin deep link opens the top frame (App Bridge or `target="_top"`), never the app iframe.
- `pnpm` is the package manager.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention":

- Branch from `main`: `git checkout main && git pull && git checkout -b issue-20-drop-completion-summary-screen-drops-list-home-view-smart-routing`
- Commit only on this branch. Never commit to `main`.
- PR title: `Drop completion + summary screen + Drops list home view with smart routing (#20)`. Body: `Closes #20`, verification output, HITL evidence.
- Open the PR via `gh pr create --base main --title "..." --body-file <path>`. Do not merge.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:integration app/lib/drops/__tests__/summary.test.ts` — every case passes.
2. `pnpm test:unit app/lib/drops/__tests__/routeForDrop.test.ts` — every case passes.
3. `pnpm test:integration app/routes/__tests__/app._index.test.ts` — every case passes.
4. `pnpm test:integration` — full integration suite green (`AI_PROVIDER=mock`, `AI_PROVIDER_SHOPIFY_BIND=mock`).
5. `pnpm test:unit` — full unit suite green.
6. `pnpm typecheck` — clean.
7. `pnpm lint` — passes; no `console.log`.
8. **Summary smoke (HITL):** boot web + worker with `AI_PROVIDER=mock`; run a Drop to COMPLETED; land on `/summary`; cross-check every number against Postgres queries.
9. **Admin deep link smoke (HITL):** click "View Products in Shopify Admin"; confirm it opens the Admin product list in the top frame.
10. **Home view smoke (HITL):** with a mix of drops, confirm the three sections render per the wireframe; the in-progress section is hidden when no in-progress drops exist; the empty state shows when zero drops exist.
11. **Smart routing smoke (HITL):** click "Open Drop" for a drop in each state; confirm the landing route per Q84 and that it doesn't immediately re-redirect.
12. **Auto-redirect smoke (HITL):** sit on the processing screen as the last asset completes; confirm the client routes forward.
13. Greps (must all return nothing):
    - `grep -rn "@shopify/polaris" app/`
    - `grep -rn "console.log" app/routes/app.drops.\$dropId.summary.tsx app/routes/app.drops._index.tsx app/lib/drops/summary.ts app/lib/drops/routeForDrop.ts`
14. **TDD discipline check:** git history shows `summary.test.ts`, `routeForDrop.test.ts`, and `app._index.test.ts` committed *before* their implementations, failing for the right reason first.

Document every check in the PR description with output. Numbers, not adjectives. For UI items, paste screenshots/recording.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:

- Did you run a Drop all the way to COMPLETED and **see with your own eyes** the summary card with every number populated correctly (cross-checked against Postgres)?
- Did you click "View Products in Shopify Admin" and watch it open the real Shopify Admin (top frame), not a broken iframe link?
- Did you confirm the home view's in-progress section hides when empty (no placeholder card) and the recent-drops table lists completed drops with the right time-saved values?
- Did you click "Open Drop" on a PROCESSING-with-pending drop and land on `/review`, and on a clean PROCESSING drop and land on `/processing`?
- Did you confirm the empty state renders for a brand-new account and the `New Drop` header button is suppressed there (single CTA)?
- Did you confirm the credits-used number comes from the Credit Ledger debits, not `Asset.costCents` (and flagged the TDD-plan wording discrepancy)?
- Did you confirm the time-saved multiplier (1.25 min/photo) reproduces the wireframe's "~3.9 hrs" for 187 photos?
- Did you confirm the full-pipeline tracer lands the merchant on `/summary` and the keystone tracer test still passes?
- Would you bet $100 that a merchant finishing their first Drop sees a correct, motivating summary and can navigate back into any in-progress Drop at exactly the right step?

**This issue closes the wizard loop and delivers the "wow moment."** If the summary numbers are wrong, the value claim is hollow. If smart routing lands a merchant on a step that re-redirects, the home view feels broken. No "should work" claims — watch it run.

## Deliverables

- A PR titled `Drop completion + summary screen + Drops list home view with smart routing (#20)` targeting `main` from the `issue-20-...` branch.
- Files added/changed:
    - `app/routes/app.drops.$dropId.summary.tsx` (new) — the summary route.
    - `app/routes/app.drops._index.tsx` (rewritten) — the home view (loader + component); `app._index.tsx` keeps re-exporting it.
    - `app/lib/drops/summary.ts` (new) — `computeDropSummary` + `MINUTES_SAVED_PER_PHOTO` + hours formatter.
    - `app/lib/drops/routeForDrop.ts` (new) — smart-routing helper.
    - `app/lib/drops/index.ts` — export the new surface.
    - `app/routes/app.drops.$dropId.processing.tsx` (and review.tsx) — auto-redirect target reconciled to `/summary`.
    - An admin-URL helper (e.g. `app/lib/shopify/adminUrl.ts`) if no precedent exists.
    - `app/lib/drops/__tests__/summary.test.ts`, `app/lib/drops/__tests__/routeForDrop.test.ts`, `app/routes/__tests__/app._index.test.ts`.
    - `app/lib/i18n/locales/en.json` — new `drops.summary.*` + `drops.list.*` strings.
- PR body that includes:
    - Verification command output (items 1–14).
    - Screenshots/recording for HITL items 8–12.
    - The credits-source decision (ledger debits) + the TDD-plan wording discrepancy flag.
    - The time-saved multiplier derivation (1.25 min/photo from the wireframe) and the hours format.
    - The smart-routing table + how `routeForDrop` reconciles with the existing per-route redirects (no double-redirect).
    - The auto-redirect chain (PROCESSING → review/processing → COMPLETED → summary) and where the SSE flip routes.
    - The admin deep-link form (top-frame open) + GID→numeric-id extraction.
    - The recent-list cap decision (no pagination at MVP).
    - The photosProcessed definition (BOUND + REJECTED; whether FAILED counts) — confirmed against the AC.
- Issue #20's acceptance criteria checkboxes ticked.

## When you're stuck

- **Credits source conflict** — CONTEXT.md says ledger, the TDD plan says `Asset.costCents`. The ledger is the credit source of truth (ADR 0001 — credits as the sole usage cap); use `sum(CreditTransaction.delta where reason=BG_REMOVAL_DEBIT and dropId=...)`. Flag the discrepancy per AGENTS.md "When stuck."
- **Smart-routing path for existing-Drop upload** — the issue writes `/app/drops/:dropId/upload`, but the codebase routes an existing Drop's upload via `/app/drops/new/upload?dropId=<id>` (`app.drops.new.upload.tsx`). Use the route that exists; document the reconciliation.
- **Auto-redirect double-hop** — today processing → COMPLETED navigates to `/review`, and `/review`'s loader forwards COMPLETED → `/summary`. That's a double hop. Cleanest: when state is COMPLETED, navigate straight to `/summary`. Make `routeForDrop(COMPLETED) === /summary` and have both the processing-screen effect and the review loader agree.
- **Admin deep link in an embedded app** — a plain `<a href>` to `myshopify.com/admin/...` inside the iframe will try to load Admin in the iframe (blocked). Use App Bridge `Redirect`/`open` to the admin path, or render `<s-button href=... target="_top">` — confirm which Polaris WC affordance opens the top frame and document it.
- **`<s-table>` row click → summary** — the wireframe shows `<s-table-row href=...>`. Confirm the WC supports a row `href`; if not, render a link in the Name cell. Document the chosen affordance.
- **needsReview without N+1** — one `binding.groupBy({ by: ['dropId'], where: { reviewState: 'PENDING_REVIEW', dropId: { in: inProgressIds } }, _count: true })` gives the flag for all in-progress drops in one query.
- **Progress fraction on a card** — reuse `processing.tsx`'s terminal-asset counting; one `asset.groupBy({ by: ['dropId','pipelineStatus'] })` (or a count of terminal vs total per drop) avoids N+1.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 12–18 bullets:
    - The summary route's auth + state-routing rules.
    - The eight summary fields and exactly which model/column each aggregates from.
    - The credits-source decision (ledger) + the flagged TDD-plan discrepancy.
    - The time-saved multiplier (1.25) + derivation + format.
    - The admin deep-link form (top-frame).
    - The home loader's in-progress/recent split + sort + isEmpty + needsReview + progress.
    - The `routeForDrop` table and its reconciliation with existing redirects.
    - The auto-redirect chain.
    - The no-N+1 query plan for the home loader.
    - The empty-state composition + the suppressed `New Drop` header button.
    - Any PRD/wireframe/CONTEXT discrepancy.
3. Wait for confirmation.
4. **Write `routeForDrop.test.ts` + `summary.test.ts` + `app._index.test.ts` first.** Run them (failing). Implement the pure helpers + aggregation. Commit per case.
5. Build the summary route (loader + card + admin link). Confirm with seeded data. Commit.
6. Rewrite the home view (loader + three sections + empty state). Confirm the splits + smart-route paths. Commit.
7. Reconcile the auto-redirect to `/summary` on the processing/review screens. Watch a live state flip route forward. Commit.
8. Live HITL smokes (items 8–12). Capture evidence.
9. Verify (items 1–14), open the PR with the evidence.
