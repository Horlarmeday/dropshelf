# Fix: premature subscription access + ADR-0007 trial grant timing

## Problem

A merchant on the plan-picker clicks **Subscribe** → is redirected to Shopify's
approval screen → **without approving**, navigates back into the app → still has
full access to drops and other `/app/*` pages.

### Root cause (access bug)

`createSubscription` (`app/lib/shopify-billing/createSubscription.ts:97`) writes
`subscriptionStatus: "TRIAL"` immediately after calling Shopify's
`appSubscriptionCreate`, **before** the merchant approves the charge. The
plan-picker calls it with `withTrial: true`, so a brand-new shop's status flips
`NONE → TRIAL` the instant Subscribe is clicked. The `requireActiveSubscription`
guard treats `TRIAL` as a pass, so the merchant gets in without approving.

This contradicts the documented contract ("Activation … driven by the webhook,
not here").

### Second defect (ADR-0007 grant timing)

`handleSubscriptionWebhook.handleActivation` issues the **full plan allotment**
(`PLAN_GRANT`, 500/2000/5000 credits) on the first `ACTIVE` webhook. Shopify
sends `ACTIVE` the moment a trial is approved, so a trial user receives the full
allotment up front. ADR 0007 §2 requires: trial approval grants **WELCOME
credits only** (10); the plan allotment unlocks at the **first real charge**.
The current code defeats the trial abuse cap (~$0.10/install → $5+/install).

## Design decision

No new enum state, no migration. The webhook becomes the single authoritative
place that decides trial-vs-active, derived from `trialEndsAt`:

- `createSubscription`: persists the pending subscription
  (`shopifySubscriptionId`, `planTier`, `cappedAmountCents`, `trialEndsAt`) but
  **does not** write `subscriptionStatus` — the shop keeps its prior status
  (`NONE` for a new subscriber → still blocked until approval).
- `handleSubscriptionWebhook` on Shopify `ACTIVE`:
  - `trialEndsAt > now` → status `TRIAL`, grant **WELCOME only**, no PLAN_GRANT.
  - `trialEndsAt` null/past → status `ACTIVE`, grant PLAN_GRANT (+ WELCOME for
    the eager skip-trial-immediate path) on first activation; monthlyReset on
    renewal.

`skipTrial` already re-asserts `TRIAL` itself for the existing-trial-subscriber
conversion path; that path keeps its legitimate entitlement and is unaffected by
`createSubscription` no longer writing status.

## Tasks

- [x] 1. `createSubscription`: stop writing `subscriptionStatus`; keep persisting
      id/tier/cap/trialEndsAt. (low)
- [x] 2. `handleSubscriptionWebhook`: derive TRIAL vs ACTIVE from `trialEndsAt`
      vs `now`; gate PLAN_GRANT on real-charge (non-trial) activation; WELCOME
      grant on first approval regardless. (med)
- [x] 3. `skipTrial`: comment updated; behavior unchanged (still re-asserts TRIAL
      for the existing-trial conversion path). (low)
- [x] 4. Update tests:
      - createSubscription.integration: TRIAL expectation → NONE.
      - plan-picker.integration: action leaves status NONE (was TRIAL).
      - handleSubscriptionWebhook.integration: renamed "first ACTIVE" → "first
        paid activation (trial elapsed)"; added "trial approval = WELCOME only,
        no PLAN_GRANT, status TRIAL" and full "trial → replay → conversion"
        lifecycle test.
- [x] 5. Ran billing suite (30 tests) + full integration suite. (med)

## Review

### Summary of changes

- **`app/lib/shopify-billing/createSubscription.ts`** — removed the
  `subscriptionStatus: input.withTrial ? "TRIAL" : "NONE"` write. The function
  now persists only the pending subscription's `shopifySubscriptionId`,
  `planTier`, `cappedAmountCents`, `trialEndsAt`, leaving `subscriptionStatus`
  at its prior value. **This is the access-bug fix.**
- **`app/lib/shopify-billing/handleSubscriptionWebhook.ts`** — derives internal
  `TRIAL` vs `ACTIVE` from `trialEndsAt` vs `now` (Shopify reports both as
  `ACTIVE`). Trial approval now grants WELCOME credits only and sets status
  TRIAL; the plan allotment (`PLAN_GRANT`) unlocks only on a real charge
  (`trialEndsAt` null/past). **This is the ADR-0007 §2 fix.**
- **`app/lib/shopify-billing/skipTrial.ts`** — comments updated to match the new
  `createSubscription` contract; behavior unchanged.
- Tests updated/added across createSubscription, handleSubscriptionWebhook, and
  plan-picker integration suites.

### Technical decisions

- **No new `PENDING` enum / no migration.** The bug is fixed by *not granting*
  rather than introducing a new state. Smallest change that closes the hole;
  the guard (`requireActiveSubscription`) is untouched and `NONE` already blocks.
- **`trialEndsAt` as the trial-vs-paid discriminator.** Shopify's
  `AppSubscription.status` is `ACTIVE` during a trial, so it can't distinguish
  trial from paid. `trialEndsAt` is the app's own already-persisted signal.
- **WELCOME audit idempotency.** During the trial window Shopify re-delivers
  `ACTIVE`; the `subscription.activated` audit for the trial branch is written
  only when no prior `WELCOME_GRANT` exists, so replays don't duplicate it.

### Impact assessment

- Closed path: new subscriber clicks Subscribe → stays `NONE` → guard keeps them
  on plan-picker until the approval webhook arrives.
- Trial abuse exposure reduced from full allotment to 10 welcome credits per
  install, per ADR 0007.
- Skip-trial (existing trial → paid) path unaffected.

### Testing evidence

- 30 billing-related integration tests pass (createSubscription,
  handleSubscriptionWebhook, skipTrial, plan-picker, subscription.skip-trial,
  webhooks.subscriptions.update).
- `requireActiveSubscription` guard tests confirm `NONE` → 302 plan-picker.
- `tsc --noEmit` clean; eslint clean on touched files.
- Full integration suite: 167 pass; the only 5 failures are in
  `worker/__tests__/pipeline-tracer.integration.test.ts` and are **pre-existing
  Redis/worker timeouts** (verified failing identically with my changes stashed).

### Limitations / follow-ups

- Not driven through the live embedded Shopify admin UI (requires an OAuth'd dev
  store behind the tunnel); verified at the integration level against real
  Postgres instead.
- A trial-approved-then-charged lifecycle writes two `subscription.activated`
  audit rows (one per authoritative event). Nothing consumes this audit beyond
  tests; left as-is to avoid inventing an unused audit action.
