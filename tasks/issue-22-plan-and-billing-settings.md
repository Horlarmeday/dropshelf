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
(to be filled at the end)
