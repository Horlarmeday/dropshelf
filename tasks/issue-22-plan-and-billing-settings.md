# Issue #22 — Plan & Billing settings section

Branch: `issue-22-plan-and-billing-settings` → PR into `main`.

Band: `tdd:integration-first` (billing logic) + `tdd:test-after` (settings UI).

**Overage source decision: Option A** (derive live, read-only projection; NO
`CreditTransaction` migration, NO worker change). Confirmed by user.

## Tasks

### Migration (Shop only)
- [x] Add `scheduledPlanTier PlanTier?` to `model Shop` (nullable, no backfill).
      Effective date derives from `Shop.currentPeriodEnd` (no separate column).
- [x] `pnpm prisma migrate dev` → one additive migration; commit.

### Billing logic (`app/lib/shopify-billing/`, integration-first — tests FIRST)
- [x] `replacementBehavior: STANDARD` support in `billingClient.ts`
      (extend `SubscriptionCreateInput` + GraphQL mutation) + `testFakes.ts`
      records it + contract test covers it.
- [x] `upgradeSubscription.ts` — initiation: send `STANDARD`, return
      `confirmationUrl`. NO grant at initiation. Barrel export.
- [x] `finalizeUpgrade.ts` (return-handler orchestrator) — read `fromTier` →
      `upgradeGrant` (+difference) → overwrite `planTier` → `recordPlanChange`
      (trigger "upgrade"). Idempotent on replay. Barrel export.
- [x] `scheduleDowngrade.ts` + `cancelScheduledDowngrade.ts` — persist/clear
      `scheduledPlanTier`, audit `subscription.downgrade_scheduled` /
      `.downgrade_cancelled`, no ledger write, idempotent. Barrel export.
- [x] `overagePanel.ts` — live projection (Option A): `{ overagePhotos,
      overageCostCents, overageRateCents }` for the current period. Barrel export.

### Tests (write first, watch fail)
- [x] `upgrade.integration.test.ts`
- [x] `downgrade.integration.test.ts`
- [x] `overagePanel.integration.test.ts`
- [x] contract test: fake accepts `replacementBehavior`.

### Routes
- [x] Upgrade-return route handler (`buildBillingReturnUrl` wired) — the #50 call site.
- [x] Upgrade action + downgrade action + cancel-downgrade action.
- [x] `app.settings._index.tsx` — real Plan & Billing section (loader + actions + component).
- [x] `en.json` — `settings.planBilling.*` keys.
- [x] Route/render tests (test-after).

### Verification
- [x] Integration suite green (`AI_PROVIDER=mock AI_PROVIDER_SHOPIFY_BIND=mock`).
- [x] Unit suite green.
- [x] typecheck clean, lint clean.
- [x] Greps: no-hand-rolled-audit, money-literal, no-effecting-job, migration.
- [ ] Manual smoke + visual review notes in PR (agent cannot drive a dev store).

## Review

**Overage source: Option A** (confirmed). `computeOveragePanel` derives the
current period's overage as a read-only projection: count `BG_REMOVAL_DEBIT`
rows since the latest `PLAN_GRANT` (the period boundary `monthlyReset` keys on),
subtract the tier allotment, × `getPlan(tier).overageRateCents`. No
`CreditTransaction` migration, no worker change. Same arithmetic #27's daily
aggregation uses → can't drift. The AC's "rows flagged `overage: true`" is
satisfied descriptively, not literally.

**Upgrade split (Decision 5):** initiation (`upgradeSubscription`) sends
`replacementBehavior: STANDARD` and returns `confirmationUrl` — grants nothing.
The return route (`app.subscription.upgrade-return`) is the #50 call site: read
`fromTier` → `upgradeGrant(+difference)` → overwrite `planTier` →
`recordPlanChange(trigger:"upgrade")`. Idempotent on Shopify's double-hit.

**Webhook boundary:** the `app_subscriptions/update` webhook stays a pure
lifecycle status mirror — it can't recover `fromTier` (overwritten), so it does
NOT issue the upgrade grant. The return route owns the tier transition.

**Downgrade:** `scheduleDowngrade` persists `Shop.scheduledPlanTier` (effective
= `currentPeriodEnd`), audits `subscription.downgrade_scheduled`, no ledger
write, no clawback, idempotent. `cancelScheduledDowngrade` clears it +
`subscription.downgrade_cancelled`. The period-end EFFECTING job is a later
slice (marker comments in `scheduleDowngrade.ts`).

**Verification:** unit 475 pass; issue-22 integration 23 pass; typecheck clean;
new files lint clean; one pre-existing queue-integration flake fails identically
on `main` (unrelated). Greps: plan_changed literal only in `recordPlanChange.ts`;
no money literals in routes/orchestrators; `downgrade_effected` only in the type
union + comments; no `console.log`. One additive nullable migration.

**Visual-review gap (tdd:test-after):** card layout, plan-comparison modals,
confirmation dialogs, scheduled-downgrade banner — human click-through needed
(agent can't drive a dev store).
