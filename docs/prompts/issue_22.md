You are implementing GitHub issue #22 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This issue ships **the Plan & Billing section of Settings** — the merchant-facing surface that shows the current plan, credit balance, live overage accumulation, subscription status, and the plan-change actions (Activate-now / Upgrade / Downgrade). It is the **commercial control panel** every paying merchant returns to. It is also where the two halves of the billing system that #10 and #50 left dangling finally get **call sites**: the upgrade-return handler and the downgrade queue. **#50 shipped `recordPlanChange` as a pure contract with NO callers — this issue is its first caller. Do NOT hand-roll the `subscription.plan_changed` audit write; import `recordPlanChange` from the billing barrel and call it.** This is the exact drift #50 exists to prevent.

This is a **large, multi-seam slice**. It spans a Prisma migration, the Credit Ledger (`upgradeGrant`, already built), the Shopify Billing wrapper (`createSubscription`, `skipTrial`, `cancelSubscription`, `recordPlanChange` — all built), a new billing-client capability (`replacementBehavior: STANDARD` for upgrades), new routes (the Plan & Billing settings section + an upgrade action + a downgrade action + a cancel-scheduled-downgrade action + the upgrade-return handler), and a Polaris-Web-Components UI. Read everything below before you write a line.

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. **Re-read "The four TDD bands" (line 9) and the `tdd:integration-first` (line 38) + `tdd:test-after` (line 56) workflow sections.** This issue is labeled **`tdd:integration-first`** for the billing *logic* and **`tdd:test-after`** for the settings *UI* — the issue body's "Band" line says so explicitly. The billing flows (upgrade grant, downgrade queue, overage projection) are integration-tested against real Postgres + a fake billing client, written first. The settings card layout / modals / confirmation dialogs are `tdd:test-after` with a visual-review verification gap. Re-read "Branching & PR convention" (line 106).
2. The issue: run `gh issue view 22 -R Horlarmeday/dropshelf`. Read the **full** body — the displayed-information list, the "Plan change behavior" section (upgrade = immediate `replacementBehavior: STANDARD` + `upgradeGrant` difference; downgrade = queued for next cycle, cancellable, no clawback), the cap-raising note, the AC checkboxes, and the TDD plan (it names the four test files + the key cases).
3. **`docs/prompts/issue_50.md` and `docs/prompts/issue_10.md`** — the two prompts this issue stands on. #50's prompt defines the `recordPlanChange` contract you must call; #10's prompt defines the wrapper + routes you extend. Read both so you do not re-derive or re-implement what already landed. **Confirm #50 and #10 are merged** (`git log --oneline | grep -E "#50|#10"`); this issue is meaningless without them.
4. **`tasks/subscription-plan-change-history.md`** — the #50 design doc. Read the **"Orchestrator contract (for #22 to call)"** section (line 100) — it is a step-by-step recipe for *this issue's* upgrade-return handler: (1) read `Shop.planTier` → `fromTier` BEFORE the overwrite, (2) call `upgradeGrant(fromTier, toTier)`, (3) update `Shop.planTier` → `toTier`, (4) call `recordPlanChange({ ..., trigger: "upgrade" })`. The downgrade-effecting job calls it with `trigger: "downgrade_effected"` — **but see the scope note below: the effecting job is a later slice, #22 only persists/cancels the schedule.** Read Decision 7 (line 46): `scheduledPlanTier` is explicitly *this issue's* work.
5. `docs/adr/0007-trial-and-onboarding-billing.md` — the billing constitution. Re-read the trial / skip-trial / first-charge semantics; the "Activate plan now" CTA is the skip-trial path, already built at `app/lib/shopify-billing/skipTrial.ts` and wired at `app/routes/app.subscription.skip-trial.tsx`. You are *surfacing* it in Settings, not rebuilding it.
6. `docs/adr/0001-credits-as-sole-usage-cap.md` — credits are the only cap. The overage panel visualizes credits-beyond-allotment; it does not introduce a second cap concept.
7. `CONTEXT.md` — §"Plan Changes & Credit Refresh" (line 226) and §"Overage Handling" (line 231). These are the canonical wording: **Upgrade** immediate, prorated via `replacementBehavior: STANDARD`, grants the *difference* (preserves balance). **Downgrade** at next billing cycle, no mid-cycle clawback. Overage: per-photo debit at credit N+1, each overage photo is a `CreditTransaction`, daily `ops` cron aggregates via `appUsageRecordCreate` (#27), "In-app Plan & Billing surface shows live overage accumulation" — **that surface is what you're building.**
8. `app/routes/app.settings._index.tsx` — **the file you extend.** Read all of it. The Plan & Billing section is currently a placeholder (`<s-section heading={t("settings.planBilling.heading")}><s-paragraph>{t("settings.planBilling.placeholder")}</s-paragraph></s-section>` at line 247). You replace that placeholder with the real section. Study the established patterns in this file: the loader re-calls `authenticate.admin` to resolve the shop (line 78); the per-fetcher loading + double-submit guard (line 359); the Polaris-WC event-reader helpers (`readStringProp` etc., line 218); the App Bridge `SaveBar` usage. Mirror them.
9. `app/routes/app.onboarding.plan-picker.tsx` — **the closest precedent for a plan-change action.** Read all of it. The action calls `createSubscription`, builds a `returnUrl` via `buildBillingReturnUrl`, returns `{ confirmationUrl }`, and the component fires `useBillingRedirect(data?.confirmationUrl)` to break out of the iframe to the Shopify approval page. Your **upgrade** action follows this exact shape (escape-to-Shopify-approval), and your **downgrade** + **cancel-scheduled-downgrade** actions are in-app DB writes with no Shopify redirect. The per-card fetcher pattern (`PlanCard`, line ~110) is the model for per-action loading.
10. `app/routes/app.subscription.skip-trial.tsx` — the "Activate plan now" endpoint, already built. The CTA you render in Settings (visible while `subscriptionStatus = TRIAL`) POSTs here (or you re-use the same `skipTrial` call from a Settings-local action — **prefer re-using the existing route to avoid two skip-trial code paths; flag your choice in the PR**). Read `app/hooks/useBillingRedirect.ts` and `app/lib/auth/buildBillingReturnUrl.ts` — the iframe-escape + admin-return-URL machinery (project memory: `billing_return_embedded_context`, `sse_channel_token_auth`); reuse, do not reinvent.
11. **`app/lib/shopify-billing/index.ts`** — the public billing surface. Routes consume billing **exclusively** through this barrel (its header says so). It already exports `createSubscription`, `skipTrial`, `cancelSubscription`, **`recordPlanChange`** + `RecordPlanChangeInput`, `handleSubscriptionWebhook`, `getBillingClientForShop`, and the errors. Your upgrade-return handler imports `recordPlanChange` from here. If you add an upgrade function (see scope), export it here too.
12. **`app/lib/shopify-billing/recordPlanChange.ts`** (#50's funnel) — read it. Signature: `recordPlanChange({ db, shopId, fromTier, toTier, fromSubscriptionId, toSubscriptionId, trigger })` where `trigger: "upgrade" | "downgrade_effected" | "trial_activated"`. It writes exactly one `subscription.plan_changed` `AuditLog` row and returns `void`. It does **NOT** touch `Shop`, the ledger, or Shopify — **the orchestrator (your upgrade-return handler) owns reading `fromTier`, calling `upgradeGrant`, and overwriting `planTier`.** You call `recordPlanChange` *after* those steps.
13. **`app/lib/credit-ledger/upgradeGrant.ts`** — read it. `upgradeGrant(repo, shopId, fromTier, toTier)` grants the **difference** (`to.monthlyCreditAllotment − from.monthlyCreditAllotment`), writes a `PLAN_GRANT` row with `metadata: { upgradeFrom, upgradeTo }`, returns `null` on a no-op (same tier), and **throws `IllegalDowngradeError` on a negative delta** — so it is upgrade-only by construction. Starter (500) → Growth (2000) = **+1500**, exactly the AC's headline test. Downgrades never call this.
14. **`app/lib/shopify-billing/createSubscription.ts`, `skipTrial.ts`, `cancelSubscription.ts`, `handleSubscriptionWebhook.ts`, `billingClient.ts`** — read all five. You'll extend `billingClient.ts` for the upgrade path (`replacementBehavior: STANDARD` — see "When you're stuck"). Note `createSubscription` does NOT support `replacementBehavior` today (it always creates fresh); `skipTrial` is Path A (cancel-and-recreate). `handleSubscriptionWebhook` is the lifecycle authority — it mirrors status and grants `PLAN_GRANT` on first ACTIVE; **the upgrade grant is NOT issued by the webhook** (the webhook can't recover `fromTier`), it's issued by your return handler. Do not move grant logic into the webhook.
15. **`prisma/schema.prisma`** — read `model Shop` (line 58), `model CreditTransaction` (line 105), `model AuditLog` (line 336), and the enums (`SubscriptionStatus` line 87, `PlanTier` line 95, `CreditReason` line 121). **Two findings that drive scope:** (a) there is **NO `scheduledPlanTier` column** on `Shop` — you must add it (+ likely an effective-at timestamp, though it may equal `currentPeriodEnd`; decide and document). (b) there is **NO `overage` boolean** on `CreditTransaction` — see the "Overage panel: decide the source first" section below; this is a genuine ambiguity you resolve before coding.
16. **`app/lib/credit-ledger/previewOverage.ts`, `computeBalance.ts`, `monthlyReset.ts`, `repository.ts`** — read them. `previewOverage(repo, shopId, photosToProcess, tier)` is a **pure read-only projection** (balance vs. allotment → overage photos + cost cents). The live overage panel is the same *idea* applied to the current period's already-debited photos. `computeBalance` sums the ledger. The repository (`PrismaCreditTransactionRepository`) is how routes get a ledger handle (`new PrismaCreditTransactionRepository(db)` — see the skip-trial route).
17. `worker/queues/bg-removal.ts` (lines ~207–267) — where `BG_REMOVAL_DEBIT` rows are written. Read it **only** to understand that overage is **not flagged at debit time today** (the worker writes a plain `BG_REMOVAL_DEBIT`; there is no `overage: true`). This is the crux of the overage-source decision. **Do NOT modify the worker unless the overage decision requires it — and if it does, that's a scope expansion you must surface, not silently take.**
18. `app/lib/i18n/locales/en.json` — §`settings.planBilling` currently has only `heading` + `placeholder`. You add the real keys here (plan name, credit balance, period end, overage labels, status badges, action buttons, confirmation copy, scheduled-downgrade banner). **react-i18next, NOT hand-rolled `t()`** (project memory: `feedback_i18n`). Mirror the `settings.brandCanvas` key density.
19. `app/lib/auth/requireActiveSubscription.ts` — the guard wrapping `/app/*`. Settings is behind it; a `CANCELLED`/`PAST_DUE` shop is bounced to `/app/onboarding/reactivate` before Settings renders. So the Plan & Billing section only ever renders for `TRIAL`/`ACTIVE` shops — your status badge handles `TRIAL` / `ACTIVE` / `PAST_DUE` (PAST_DUE can be reached if status flips while the page is open). Confirm this; it bounds the states the UI must render.
20. Project memory you must respect:
    - **`subscription_history`** — tier-change = `AuditLog` event via `recordPlanChange`, not a `Subscription` table. Your upgrade/downgrade call sites use the #50 funnel.
    - **`billing_return_embedded_context`** + **`buildBillingReturnUrl`** — the upgrade approval `returnUrl` MUST point at `admin.shopify.com/.../apps/<handle>/...`, not the app origin, or the merchant gets stuck on the App Bridge bounce page. Reuse `buildBillingReturnUrl`.
    - **`webhook_no_current_period_end`** — the `app_subscriptions/update` payload omits `current_period_end`; it's fetched via `getSubscription`. The period-end date you display comes from `Shop.currentPeriodEnd` (already populated by the webhook). The scheduled-downgrade effective date = `Shop.currentPeriodEnd`.
    - **`polaris_layout_rules`** — action slots take bare `s-button` (not `<Form>`); `s-button-group` only works in slots (use `s-stack` in the body); every action button gets per-fetcher loading to block double-clicks.
    - **`wizard_parent_loader_bounce`** — fs-routes nesting trap; if you add child routes, watch the trailing-`_` convention.
    - **`feedback_diagnose_before_fixing`** — for the overage-source decision, name the root cause and pick deliberately; don't paper over the missing flag.
    - **`env_bind_live_breaks_integration_tests`** + **`integration_queue_test_flakes`** — run integration tests with `AI_PROVIDER=mock AI_PROVIDER_SHOPIFY_BIND=mock`; BullMQ/R2 queue flakes are pre-existing, verify against `main` before blaming this PR.

## Band

Issue #22 is **`tdd:integration-first` for the billing logic + `tdd:test-after` for the settings UI** (per the issue body's "Band" line). Concretely:

- **Integration-first (write the test first, real Postgres + fake billing client):**
  - `app/lib/billing/__tests__/upgrade.test.ts` — upgrade Starter→Growth grants exactly **+1500** (the difference, ADR-anchored), uses `replacementBehavior: STANDARD`, preserves balance, calls `recordPlanChange(trigger: "upgrade")`.
  - `app/lib/billing/__tests__/downgrade.test.ts` — downgrade Growth→Starter persists `scheduledPlanTier = STARTER` with effective date = `currentPeriodEnd`, **does NOT** call `upgradeGrant`, **does NOT** clawback mid-cycle, and the schedule is cancellable.
  - `app/lib/billing/__tests__/overagePanel.test.ts` — the live overage projection returns today's overage credit count + running period cost in $ + the per-photo rate for the tier, matching what the next daily aggregation would report. (Shape depends on the overage-source decision below.)
  - `app/lib/billing/__tests__/skipTrial.test.ts` — already exists from #10 (`app/lib/shopify-billing/__tests__/skipTrial.integration.test.ts`); **extend it only if the Settings CTA path needs new coverage. Do not duplicate.** (Note: the issue's TDD plan lists `app/lib/billing/__tests__/...` paths; the **actual** module is `app/lib/shopify-billing/`. Put the new billing-logic tests next to the code they test — `app/lib/shopify-billing/__tests__/` — and note the path reconciliation in the PR. Don't create an empty `app/lib/billing/` just to match the issue's shorthand.)
- **Test-after (build first, lock with route/render tests after the shape stabilizes, verification gap = visual review):**
  - The Settings Plan & Billing section render, the plan-comparison modal, the confirmation dialogs, the scheduled-downgrade banner.
  - Route-level tests for the upgrade / downgrade / cancel-downgrade / return actions (loader returns the right data; action calls the right billing function; upgrade action returns a `confirmationUrl`; downgrade action persists `scheduledPlanTier`; cancel action clears it).

Mocking discipline: do NOT mock Prisma in the integration tests — assert real rows in real Postgres. Mock **only** the Shopify Billing client (the fixture-driven fake from `app/lib/shopify-billing/testFakes.ts`). Real Credit Ledger against the test DB.

## Overage panel: decide the source FIRST (a real ambiguity — resolve before coding)

The AC says the live overage panel "reads from CreditTransaction rows flagged `overage: true`." **That flag does not exist.** Today overage is only *previewed* (`previewOverage`, a pure projection); the worker writes plain `BG_REMOVAL_DEBIT` rows with no overage flag, and #27 owns the daily `appUsageRecordCreate` aggregation. So "rows flagged `overage: true`" describes a thing that isn't built. You must pick one path, **state it in your start-summary, and get confirmation before coding:**

- **Option A — derive live, NO schema change (recommended default; smallest slice).** The panel computes the current period's running overage as a **read-only projection** over existing data: count `BG_REMOVAL_DEBIT` rows in the current period that fell *beyond* the allotment (i.e. balance went negative / past the plan allotment since the last `PLAN_GRANT`/period start), × the tier's `overageRateCents`. This mirrors `previewOverage`'s math but over *already-debited* photos. Treats the AC's "flagged `overage: true`" as **descriptive, not literal**. No migration on `CreditTransaction`, no worker change. The number matches what #27's daily aggregation will report (same arithmetic). **This keeps #22 inside Plan & Billing and doesn't touch the hot debit path.**
- **Option B — add the flag, record it at debit time (literal AC; larger blast radius).** Add `overage Boolean @default(false)` to `CreditTransaction`, change the worker's debit (`worker/queues/bg-removal.ts`) to set `overage: true` when the debit crosses the allotment, and the panel reads flagged rows literally. This is a **migration + a change to the worker's hot path + new coverage on the debit logic** — beyond pure Plan & Billing, and it overlaps #27's territory. Only take this if the team wants the flag materialized now.

**Recommendation: Option A.** It satisfies every AC bullet (today's overage count, running period cost, per-photo rate) without a migration or a worker change, and the derivation is the same arithmetic #27 uses — so they can't drift. **Surface the decision in your start-summary; do not silently expand scope into the worker.**

## Scope of this issue (don't exceed it)

What's in scope:

**Prisma migration (Shop only):**
- Add `scheduledPlanTier PlanTier?` to `model Shop` (null = no pending downgrade). The effective date is `Shop.currentPeriodEnd` (no separate column needed — the downgrade takes effect at period end by definition; document this choice). If you decide a separate `scheduledPlanTierEffectiveAt DateTime?` reads cleaner, justify it — but default to deriving from `currentPeriodEnd` to avoid a second source of truth.
- (Only if you chose Overage Option B: `overage Boolean @default(false)` on `CreditTransaction` — but default is Option A, **no** `CreditTransaction` migration.)
- One migration, additive, nullable columns, no backfill needed. Run `pnpm prisma migrate dev` and commit the generated migration.

**Billing logic (`app/lib/shopify-billing/`, `tdd:integration-first`):**
- **Upgrade orchestrator** — a function (e.g. `app/lib/shopify-billing/upgradeSubscription.ts`) that: kicks off the Shopify side via the billing client with `replacementBehavior: STANDARD` (immediate prorated charge, **preserves the subscription ID**), returns a `confirmationUrl`. The **credit grant + tier overwrite + `recordPlanChange`** happen in the **return handler** (after Shopify approval), per the #50 orchestrator contract — NOT at initiation (Decision 5: log on confirmed transition, not intent). Decide and document the split: which writes happen at initiation (none that grant) vs. on return (`upgradeGrant`, `planTier` overwrite, `recordPlanChange`). Export from the barrel.
- **`replacementBehavior: STANDARD` support in `billingClient.ts`** — extend `SubscriptionCreateInput` (or add a dedicated `subscriptionUpdate`/upgrade mutation) so the upgrade path sends `replacementBehavior: STANDARD`. The fake (`testFakes.ts`) must accept it and the contract test must cover it. Read Shopify's `appSubscriptionCreate` docs (or the Shopify Dev MCP) for the exact field; cite the doc.
- **Downgrade orchestrator** — a function (e.g. `app/lib/shopify-billing/scheduleDowngrade.ts`) that persists `Shop.scheduledPlanTier = <lower tier>` (effective `currentPeriodEnd`), writes an `AuditLog` row recording the *scheduling* (NOT a `plan_changed` — the change hasn't happened; use a distinct action like `subscription.downgrade_scheduled`, or document re-using an existing one), and does **NO** ledger write and **NO** mid-cycle clawback. Idempotent: scheduling the same downgrade twice is a no-op.
- **Cancel-scheduled-downgrade** — a function that clears `Shop.scheduledPlanTier = null` (and audits `subscription.downgrade_cancelled`) only while still before `currentPeriodEnd`.
- **Live overage projection** — a read-only function (Option A) returning `{ overagePhotos, overageCostCents, overageRateCents }` for the current period. Mirror `previewOverage`'s purity. No writes.

**Upgrade-return handler (route, the #50 call site):**
- A return route/handler invoked after Shopify approves the upgrade (Shopify top-level-redirects to the `returnUrl` you set, appending `charge_id`). It: looks up the shop, reads `fromTier = Shop.planTier`, validates the approved charge (via `getBillingClient...getSubscription` — confirm ACTIVE), calls `upgradeGrant(ledger, shopId, fromTier, toTier)` (issues +difference), overwrites `Shop.planTier = toTier`, then calls `recordPlanChange({ db, shopId, fromTier, toTier, fromSubscriptionId, toSubscriptionId, trigger: "upgrade" })`. **Idempotent** — Shopify can hit the return twice; the second hit writes no new grant and no new audit row (guard on an existing `PLAN_GRANT` for this transition, mirroring `upgradeGrant`'s no-op / the webhook's idempotency pattern). Redirect back to `/app/settings`.
  - **Note:** there is no upgrade-return route today (only skip-trial returns a `confirmationUrl` and the webhook finalizes). Decide whether the upgrade is finalized by (a) a dedicated return route you build, or (b) the existing `app_subscriptions/update` webhook — **but the webhook can't recover `fromTier` (it's overwritten by then), so the return route is the correct home for `upgradeGrant` + `recordPlanChange`.** Build the return route. Document the boundary with the webhook clearly (webhook = lifecycle status mirror; return route = the tier-transition grant + audit).

**Settings Plan & Billing section (route + UI, `tdd:test-after`):**
- Replace the placeholder in `app/routes/app.settings._index.tsx` (line 247) with the real section. The **loader** resolves: current plan name + price (`getPlan`), credit balance + allotment (for the progress bar — `Shop.creditBalanceCache` + `getPlan(tier).monthlyCreditAllotment`), period end (`Shop.currentPeriodEnd`), live overage panel data (the projection function), subscription status (`Shop.subscriptionStatus`), and `Shop.scheduledPlanTier` (for the pending-downgrade banner). The **component** renders all displayed fields, the "Activate plan now" CTA while `TRIAL`, the Upgrade/Downgrade actions, and the scheduled-downgrade banner with a "Cancel downgrade" action.
- Money/credit numbers come **only** from `app/lib/pricing/plans.ts` (`getPlan`) — no hard-coded `4900`, `500`, `1500`, etc. in the route or component (grep to confirm).
- Polaris Web Components only (ADR 0005): `s-section`, `s-card`/`s-box`, `s-progress-bar` (or a custom progress element if none exists — check what `app.drops.$dropId.processing.tsx` uses), `s-badge` for status, `s-button` in action slots, `s-modal`/dialog for plan-comparison + confirmation. Per `polaris_layout_rules`: action buttons get per-fetcher loading; `s-button-group` only in slots.
- All copy via react-i18next keys under `settings.planBilling.*` in `en.json`.

**Cap-raising (App Bridge redirect):**
- If a plan-change action returns a Shopify cap-exceeded user error (the merchant's approved capped amount blocks the charge), surface it as an **App Bridge redirect to the Shopify cap-raise approval flow** (the same iframe-escape `useBillingRedirect` mechanism — Shopify returns a confirmation/approval URL for the cap raise). Detect the cap-exceeded error shape from the billing client's `userErrors` and route it to the redirect rather than showing a dead error toast. Document the exact `userErrors` shape you key off.

What's NOT in scope:

- **The downgrade-EFFECTING ops job** — the job that, on `currentPeriodEnd` advance, applies a scheduled downgrade (overwrites `planTier`, calls `recordPlanChange(trigger: "downgrade_effected")`) is a **later ops slice** (the issue body: "handled by an ops job in a later slice"). #22 persists `scheduledPlanTier`, shows it, and lets the merchant cancel it. It does **NOT** build the period-end effecting. **If you find yourself writing a cron/ops job that calls `recordPlanChange(trigger: "downgrade_effected")`, stop — that's the later slice.** (Leave a `// Effected by a later ops slice (#NN):` marker near the `scheduledPlanTier` write so the contract is discoverable.)
- **The daily overage `appUsageRecordCreate` aggregation** — #27. The panel *displays* live overage; it does not bill it.
- **A `Subscription` table** — rejected by #50's design (Decision 2). Tier history is the `AuditLog` `plan_changed` event via `recordPlanChange`.
- **Changing the worker's debit path** — unless you (with confirmation) chose Overage Option B. Default Option A touches no worker code.
- **Rebuilding skip-trial / createSubscription / the webhook** — they're built. You surface skip-trial in Settings and add the upgrade/downgrade orchestration around the existing pieces.
- **The Reactivate surface** (`CANCELLED`/`PAST_DUE` full UI) — placeholder route exists from #10; not this issue.
- **Email notifications** on plan change — #26.

If you find yourself adding a `Subscription` table, building the downgrade-effecting ops job, wiring `appUsageRecordCreate`, hand-rolling the `subscription.plan_changed` audit write (instead of calling `recordPlanChange`), or modifying the worker without having chosen Option B, **stop.** This issue is "the Plan & Billing settings section + the upgrade-return call site + the downgrade queue + the live overage panel" — nothing else.

## Test cases — explicit, issue/ADR/CONTEXT-derived

**Every case below must be a real test. Do not skip any.**

### `upgrade.test.ts` — integration, real Postgres + fake billing client, write first
- **Starter→Growth grants exactly +1500:** seed a shop on `STARTER`, `subscriptionStatus = ACTIVE`, with a known balance. Run the upgrade-return path. Assert one `PLAN_GRANT` row with `delta === 1500` (the difference, `getPlan("GROWTH").monthlyCreditAllotment − getPlan("STARTER").monthlyCreditAllotment`), `metadata.upgradeFrom === "STARTER"`, `metadata.upgradeTo === "GROWTH"`. **Assert it is NOT 2000** (not the full allotment).
- **Balance preserved:** post-upgrade balance === pre-upgrade balance + 1500.
- **`replacementBehavior: STANDARD` is sent:** the fake billing client receives `replacementBehavior: "STANDARD"` on the upgrade mutation. Assert exactly.
- **`recordPlanChange(trigger: "upgrade")` fires:** exactly one `subscription.plan_changed` `AuditLog` row, `metadata.fromTier === "STARTER"`, `metadata.toTier === "GROWTH"`, `metadata.trigger === "upgrade"`, `targetId === <new/preserved subscriptionId>`. **Assert the row matches what `recordPlanChange` writes — i.e. the handler called the funnel, did not hand-roll the write** (grep the handler source in a separate check; the row shape is the funnel's).
- **`Shop.planTier` overwritten to `GROWTH`** after the return; `subscriptionStatus` stays/returns `ACTIVE`.
- **Idempotent return:** call the return handler twice with the same `charge_id`. Assert exactly one `PLAN_GRANT`, exactly one `plan_changed` row (no double grant, no double audit).
- **Same-tier no-op:** "upgrading" to the current tier writes no `PLAN_GRANT` (mirrors `upgradeGrant` returning `null`) — and ideally no `plan_changed` row.

### `downgrade.test.ts` — integration, write first
- **Growth→Starter queues, no grant:** seed a shop on `GROWTH`, `ACTIVE`, with `currentPeriodEnd` set. Run downgrade. Assert `Shop.scheduledPlanTier === "STARTER"`. Assert **NO** new `CreditTransaction` row (no grant, no clawback). Assert `Shop.planTier` is still `GROWTH` (unchanged until period end). Assert the effective date the UI will show === `Shop.currentPeriodEnd`.
- **No mid-cycle clawback:** balance is byte-for-byte unchanged after scheduling.
- **Audit written:** one `subscription.downgrade_scheduled` (or your chosen action) `AuditLog` row recording the scheduling — **NOT** a `plan_changed` row (the change hasn't happened).
- **Cancel before period end:** call cancel-scheduled-downgrade. Assert `Shop.scheduledPlanTier === null`, balance unchanged, one `subscription.downgrade_cancelled` audit row.
- **Idempotent scheduling:** scheduling the same downgrade twice does not write two audit rows / does not corrupt state.
- **Illegal "downgrade" to a higher tier is rejected** (that's an upgrade — route it to the upgrade path or reject; document).

### `overagePanel.test.ts` — integration, write first (Option A shape)
- **Within allotment → zero overage:** shop with positive balance, recent debits all within allotment → `{ overagePhotos: 0, overageCostCents: 0, overageRateCents: getPlan(tier).overageRateCents }`.
- **Beyond allotment → counted + priced:** seed `BG_REMOVAL_DEBIT` rows in the current period that push usage past the allotment → `overagePhotos === <count beyond allotment>`, `overageCostCents === overagePhotos × getPlan(tier).overageRateCents`. **The number matches `previewOverage`'s arithmetic** for the same overage count (assert the two agree).
- **Per-tier rate correct:** Starter 15¢, Growth 9¢, Scale 7¢ — pulled from `getPlan`, not hard-coded.
- **Period boundary:** debits from a *prior* period (before the latest `PLAN_GRANT`/period start) are NOT counted in the current period's overage. Document the period-window definition you use.

### Route-level (`tdd:test-after`, lock after UI stabilizes)
- **Settings loader returns the Plan & Billing block:** plan name + price from `getPlan`, balance + allotment, period end, overage projection, status, `scheduledPlanTier`. Values match the pricing module exactly (no copied numbers).
- **Upgrade action returns `{ confirmationUrl }`** and calls the billing client with `replacementBehavior: STANDARD`; does NOT grant credits at initiation (grant is on return).
- **Downgrade action** persists `scheduledPlanTier` and returns success (no `confirmationUrl` — it's an in-app write).
- **Cancel-downgrade action** clears `scheduledPlanTier`.
- **"Activate plan now" CTA** is present in the loader/render data **only** while `subscriptionStatus === "TRIAL"`; clicking it routes to the existing skip-trial path.
- **Cap-exceeded → redirect:** an action that gets a cap-exceeded `userErrors` from the fake returns the cap-raise approval URL for `useBillingRedirect` (assert the redirect URL is surfaced, not swallowed into a plain error).

### Cross-cutting
- No `console.log` anywhere added.
- TypeScript strict: zero `any`, zero `as unknown as X`. `trigger` is the exact #50 union; `PlanTier` imported from `@prisma/client` or `app/lib/pricing/types`.
- Money/credits only from `getPlan` — grep the route + component + orchestrators for literal `4900|12900|24900|500|2000|5000|1500|15|9|7` → only `plans.ts` matches.
- The `plan_changed` write is `recordPlanChange` from the barrel — grep the upgrade handler: it imports `recordPlanChange` and does NOT call `db.auditLog.create({ ... action: "subscription.plan_changed" ... })` itself.
- `AuditLog` is append-only — `create` only; never `update`/`delete` an audit row.

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout. **Strict mode on.** No `any`. No `as unknown as X`. Money in integer cents — defer to `app/lib/pricing/plans.ts`.
- Functions over classes for the billing orchestrators; dependency-injection style (`db`, `billingClient`, `ledger`, `now`) matching `createSubscription`/`skipTrial`.
- The billing wrapper never imports `@shopify/shopify-api` directly — only `billingClient.ts` does. Routes consume billing through `app/lib/shopify-billing/index.ts`.
- Polaris Web Components only (ADR 0005). No `@shopify/polaris` React. react-i18next for copy (project memory `feedback_i18n`).
- `pnpm` is the package manager. Vitest is the test framework.
- Integration tests: real Postgres (`TEST_DATABASE_URL`, default `…:5433/dropshelf_test`) + fake billing client (`testFakes.ts`) + real Credit Ledger. Run with `AI_PROVIDER=mock AI_PROVIDER_SHOPIFY_BIND=mock`.
- Use the structured logger (`app/lib/logger.ts`, pino) if you log — no `console.log`.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-22-plan-and-billing-settings`
- Commit only on this branch. Never commit to `main`.
- PR title: `Plan & Billing settings section — overage panel + upgrade/downgrade + skip-trial CTA (#22)`. Body must include `Closes #22`, verification output, the overage-source decision (A vs B) with rationale, the schema-migration diff, the upgrade-return-vs-webhook boundary, and the explicit statement that the downgrade-effecting ops job is deferred to a later slice.
- Open the PR via `gh pr create --base main --title "..." --body-file <path>`. Do not merge.

## Verification — required before claiming done

Run each and observe success with your own output:

1. `pnpm test:integration app/lib/shopify-billing/__tests__/upgrade...` — Starter→Growth = +1500 (not 2000), `replacementBehavior: STANDARD`, balance preserved, `recordPlanChange(trigger: "upgrade")` fired once, idempotent on replay.
2. `pnpm test:integration app/lib/shopify-billing/__tests__/downgrade...` — `scheduledPlanTier` persisted, no grant, no clawback, cancellable, idempotent.
3. `pnpm test:integration app/lib/shopify-billing/__tests__/overagePanel...` — projection matches `previewOverage` arithmetic; per-tier rates from `getPlan`; period boundary respected.
4. `pnpm test:integration` — full integration suite green (`AI_PROVIDER=mock AI_PROVIDER_SHOPIFY_BIND=mock`; queue flakes pre-existing — verify against `main`).
5. `pnpm test:unit` — full unit suite green.
6. `pnpm typecheck` — clean (no `any`, no `as unknown as`).
7. `pnpm lint` — passes; no `console.log`.
8. **Migration check:** `git status prisma/migrations/` shows exactly one new migration; it adds `scheduledPlanTier` (nullable) to `Shop` (+ `overage` only if Option B). `pnpm prisma migrate status` clean.
9. **No-hand-rolled-audit check:** `grep -n "plan_changed" app/routes/ app/lib/shopify-billing/upgrade*` → the only `"subscription.plan_changed"` literal lives in `recordPlanChange.ts`; the handler calls the funnel.
10. **Money-literal check:** `grep -rE "4900|12900|24900|500|2000|5000|1500" app/routes/app.settings* app/lib/shopify-billing/upgrade* app/lib/shopify-billing/scheduleDowngrade* | grep -v test` → nothing (numbers live in `plans.ts`).
11. **No-effecting-job check:** `grep -rn "downgrade_effected" app/ worker/` → only the type union in `recordPlanChange.ts` (no call site — that's the later slice).
12. **Manual smoke (document for the reviewer — you can't drive a Shopify dev store as an agent):** install on a dev store, open Settings → Plan & Billing, confirm the plan/balance/period/overage/status render; while in TRIAL confirm "Activate plan now"; upgrade Starter→Growth, approve in Shopify, confirm +1500 credits + balance preserved + `plan_changed` audit row in Postgres; schedule a downgrade, confirm the banner + the `scheduledPlanTier` row + cancellability; force a cap-exceeded and confirm the App Bridge redirect to the cap-raise flow.
13. **Visual review (the `tdd:test-after` gap):** screenshots of the section, the plan-comparison modal, the confirmation dialogs, the scheduled-downgrade banner — state plainly in the PR that the card layout / modals are visually reviewed, not asserted pixel-by-pixel.

Document every check in the PR with output. Numbers, not adjectives.

## Always Works™ check (from CLAUDE.md)

Before marking done, answer YES to all:

- Did you run the upgrade integration test and see with your own eyes that Starter→Growth grants **+1500** (the difference) and the balance is preserved — and that it is NOT +2000?
- Did you confirm `replacementBehavior: STANDARD` reaches the (fake) billing client on the upgrade?
- Did you confirm the upgrade handler **calls `recordPlanChange`** (imported from the barrel) and does **not** hand-roll the `subscription.plan_changed` write — and that a replayed return writes no second grant and no second audit row?
- Did you confirm the downgrade **only** persists `scheduledPlanTier` (effective `currentPeriodEnd`), writes **no** ledger row, does **no** mid-cycle clawback, and is cancellable before the date?
- Did you confirm the live overage panel's number matches `previewOverage`'s arithmetic for the same overage count (so it can't drift from #27's daily aggregation)?
- Did you confirm the "Activate plan now" CTA appears **only** while `TRIAL` and routes through the existing skip-trial path (no second skip-trial implementation)?
- Did you confirm a cap-exceeded error becomes an App Bridge redirect to the Shopify cap-raise flow, not a dead toast?
- Did you confirm you added **exactly one** migration (nullable `scheduledPlanTier`, no backfill), **no** `Subscription` table, and **no** downgrade-effecting ops job?
- Would you bet $100 that a merchant can upgrade and see the right credits, downgrade and see the right pending-change banner, cancel that downgrade, and never lose credits mid-cycle?

**This is the commercial control panel and the first caller of the #50 contract.** If the upgrade grants the full allotment instead of the difference, the platform over-credits on every upgrade. If the downgrade claws back mid-cycle, merchants lose paid-for credits. If the handler hand-rolls the audit write, #50's drift-prevention is wasted. No "should work" claims — query the rows.

## Deliverables

- A PR titled `Plan & Billing settings section — overage panel + upgrade/downgrade + skip-trial CTA (#22)` targeting `main` from `issue-22-plan-and-billing-settings`.
- Files added/changed (representative — adjust names as you settle them, but keep the seams):
  - `prisma/schema.prisma` + one new migration — `scheduledPlanTier PlanTier?` on `Shop` (+ `overage` only if Option B).
  - `app/lib/shopify-billing/upgradeSubscription.ts` (upgrade orchestrator) + barrel export.
  - `app/lib/shopify-billing/scheduleDowngrade.ts` + cancel function + barrel export.
  - `app/lib/shopify-billing/overagePanel.ts` (live projection) + barrel export.
  - `app/lib/shopify-billing/billingClient.ts` — `replacementBehavior: STANDARD` support + `testFakes.ts` update + contract-test coverage.
  - The upgrade-return route handler (+ its `returnUrl` wired through `buildBillingReturnUrl`).
  - `app/routes/app.settings._index.tsx` — the real Plan & Billing section (loader + actions + component) replacing the placeholder.
  - `app/lib/i18n/locales/en.json` — `settings.planBilling.*` keys.
  - Tests: `upgrade`, `downgrade`, `overagePanel` integration tests (write first) + route/render tests (test-after).
- PR body that includes:
  - Verification output (items 1–13).
  - **The overage-source decision (A vs B)** with rationale and confirmation it doesn't drift from #27.
  - The schema migration diff + why `scheduledPlanTier` derives its effective date from `currentPeriodEnd` (or why a separate column).
  - The **upgrade-return-vs-webhook boundary** (return route owns grant + `recordPlanChange`; webhook owns lifecycle status) restated.
  - The explicit statement that the **downgrade-effecting ops job is deferred** to a later slice, with the marker comment pointing at it.
  - The `replacementBehavior` field + the Shopify doc URL.
  - The cap-exceeded `userErrors` shape you key off for the cap-raise redirect.
  - Manual-smoke + visual-review notes for the reviewer.
- Issue #22's acceptance-criteria checkboxes ticked.

## When you're stuck

- **Where does the upgrade grant fire?** In the **return handler**, after Shopify approval — never at initiation (Decision 5) and never in the webhook (it can't recover `fromTier`). Sequence: read `fromTier` → `upgradeGrant` → overwrite `planTier` → `recordPlanChange`.
- **Do NOT hand-roll the audit write.** `import { recordPlanChange } from "../shopify-billing"` and call it with `trigger: "upgrade"`. The `"subscription.plan_changed"` literal lives only in `recordPlanChange.ts`.
- **`replacementBehavior: STANDARD`** — Shopify's `appSubscriptionCreate` takes `replacementBehavior: AppSubscriptionReplacementBehavior` (`STANDARD` cancels the old subscription and prorates). Check the Shopify Dev MCP / docs for the exact enum + whether to use `appSubscriptionCreate` with the flag vs. a different mutation; cite the doc. Extend `SubscriptionCreateInput` + the fake + the contract test.
- **Effective date of a scheduled downgrade** — it's `Shop.currentPeriodEnd`. No separate column unless you justify it. Display "Your plan will change to Starter on {currentPeriodEnd}."
- **Overage period window** — "current period" = since the latest `PLAN_GRANT` (or `Shop.currentPeriodEnd − 30d`, or the last period boundary). Pick the definition that matches `monthlyReset`'s period semantics and document it; the test asserts prior-period debits are excluded.
- **Cap-exceeded shape** — Shopify returns a `userErrors` entry when the capped amount blocks the charge; surface it as the cap-raise approval URL for `useBillingRedirect`. If the fake doesn't model it, add a fixture for it.
- **Status the UI must render** — only `TRIAL` / `ACTIVE` (the guard bounces `CANCELLED`/`PAST_DUE` to reactivate before Settings renders); render `PAST_DUE` defensively if it flips while open.
- **Polaris progress bar / modal** — check what `app.drops.$dropId.processing.tsx` and the wizard use; reuse the established component, don't invent one (`polaris_layout_rules`).
- **Test path mismatch** — the issue says `app/lib/billing/__tests__/...`; the real module is `app/lib/shopify-billing/`. Put tests next to the code (`app/lib/shopify-billing/__tests__/`) and note the reconciliation in the PR.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 12–16 bullets:
   - That this is the **first caller of #50's `recordPlanChange`** and must NOT hand-roll the audit write.
   - The upgrade sequence (read `fromTier` → `upgradeGrant` (+difference, not full) → overwrite `planTier` → `recordPlanChange(trigger: "upgrade")`) and that it lives in the **return handler**, not initiation, not the webhook.
   - **The overage-source decision (Option A vs B)** — your recommendation (A) and why; flag that you need confirmation before coding the panel.
   - The downgrade scope: persist `scheduledPlanTier` + cancel + UI **only**; the period-end effecting job is a **later slice**.
   - The one migration (nullable `scheduledPlanTier` on `Shop`; effective date = `currentPeriodEnd`).
   - The `replacementBehavior: STANDARD` billing-client extension + fake + contract test.
   - The cap-raise App Bridge redirect on cap-exceeded `userErrors`.
   - The displayed fields + that all numbers come from `getPlan`.
   - The skip-trial CTA reuse (no second skip-trial path).
   - The test plan: `upgrade` / `downgrade` / `overagePanel` integration (write first) + route/render tests (test-after) + the visual-review gap.
   - The barrel exports + the no-`Subscription`-table / no-effecting-job / append-only invariants.
   - Any issue/AC ambiguity you spotted (the missing `overage` flag; the `app/lib/billing` vs `app/lib/shopify-billing` path; the upgrade-return route not existing yet).
3. **Wait for confirmation — especially on the overage-source decision (A vs B).**
4. Write the migration; run `pnpm prisma migrate dev`; commit.
5. **Write `upgrade.test.ts`, `downgrade.test.ts`, `overagePanel.test.ts` FIRST.** Run them; confirm each fails for the right reason (function/route missing). Commit the failing tests.
6. Implement the orchestrators + the `replacementBehavior` billing-client support + the upgrade-return handler until the integration suite is green. Commit per logical unit.
7. Build the Settings Plan & Billing section (loader + actions + component + i18n keys). Lock with route/render tests (`tdd:test-after`).
8. Run the full integration + unit suites, typecheck, lint. Run the migration / no-hand-rolled-audit / money-literal / no-effecting-job greps.
9. Open the PR with the evidence (queried rows pasted, the overage decision, the migration diff, the upgrade/webhook boundary, manual-smoke + visual-review notes).
