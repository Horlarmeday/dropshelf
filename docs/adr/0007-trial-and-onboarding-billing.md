# ADR 0007: Trial and Onboarding Billing Model

**Status:** Accepted
**Date:** 2026-05-17

## Context

DropShelf is a usage-cost-heavy app: each Raw Asset costs ~$0.010 in variable AI cost (ADR 0004). Shopify's standard `AppSubscription` with `trialDays` defers the first charge by N days; if the merchant cancels before day N, **no charge occurs**. During the trial, the merchant has full subscription entitlements.

This creates a direct abuse path: a merchant could install, drain their plan's full credit allotment (500 / 2000 / 5000) over the trial window, then uninstall before day 7 and never be charged. The platform absorbs all AI cost. Multiplied across dev stores, throwaway emails, and intentional abusers, this is materially expensive.

The opposing risk: requiring upfront payment with no trial kills conversion for honest merchants who want to test the product first. And gating *all* credits behind first-charge blocks the eager-paying merchant who wants to do their real 200-photo drop on day 1.

Three forces in tension: abuse resistance, try-before-buy, and frictionless conversion for ready merchants.

## Decision

The onboarding billing flow has three layers:

### 1. Plan selection at install
Install → in-app plan picker → redirect to Shopify subscription approval (`appSubscriptionCreate` with `trialDays: 7`, `cappedAmount` per tier). Merchant approves cap; Shopify redirects back to DropShelf. No empty-state "preview" before plan selection — the plan is the entry ticket.

### 2. Welcome credits unlock immediately; plan allotment unlocks at first successful charge
On subscription approval, DropShelf credits the merchant ledger with **10 welcome credits only**. The plan's monthly allotment (500 / 2000 / 5000) is **not** credited until Shopify confirms a successful charge (via the `app/subscriptions/update` webhook with billing-cycle activation, or `appSubscription.currentPeriodEnd` advancing).

This bounds trial-period AI exposure to ~$0.10/install (10 × $0.010).

### 3. Skip-trial CTA for eager conversion
While the trial is active, the DropShelf UI surfaces a persistent "Activate [Plan] now — you'll be charged $X today" CTA, prominently when welcome credits are exhausted or running low. Click triggers a billing flow that immediately converts the subscription (either via `appSubscriptionCancel` + new `appSubscriptionCreate` without `trialDays`, or via subscription update with `replacementBehavior: STANDARD`). On successful charge, plan allotment unlocks instantly.

### Reconciled onboarding sequence
1. Install
2. Plan picker (in-app) → Shopify subscription approval redirect
3. Return to app → 10 welcome credits added to ledger
4. Empty-state CTA: "Run your first drop"
5. First-Drop wizard (Drop Scope → upload → review → summary), debiting welcome credits
6. If welcome credits run out during trial: Skip-trial CTA visible; merchant either waits for natural conversion at day 7 or clicks to activate immediately
7. Day 7: Shopify auto-charges per the subscription; plan allotment added to ledger
8. Brand canvas defaults to white throughout; configured later in Settings if desired

## Consequences

**Positive**
- Trial abuse capped at ~$0.10/install in AI exposure (vs $5+ under a naive trial).
- Honest merchants get a real wow moment (process 10 photos end-to-end, photos go live in their store) without spending money.
- Eager merchants are never blocked — Skip-trial CTA gives them an instant on-ramp.
- All flows use standard Shopify billing APIs; no homegrown trial ledger.
- Credits are always plan-bound; no separate "free credit pool" to reconcile in accounting.

**Negative**
- Slightly complex ledger logic: a credit transaction must know whether it's debiting welcome credits, trial-period allotment (none, by design), or post-charge allotment.
- "Welcome credits unlock now, plan credits unlock at charge" requires a clear UI explanation or it confuses merchants ("I subscribed to 500 credits, why do I only have 10?"). Mitigation: surface this clearly on the post-approval landing screen.
- Skip-trial flow has two API paths to support (cancel-and-recreate vs. update-replacementBehavior); test both.

## Alternatives considered

- **Standalone trial-credit pool with no required plan**: cleaner UX initially but full exposure to abuse and a parallel ledger.
- **No trial at all, charge at end of first billing cycle**: same abuse exposure (Shopify still allows cancel-before-charge); strictly worse than the bounded-trial model.
- **Time-prorated trial entitlements (7/30 of plan allotment)**: still ~$1.20 exposure per Starter install; confusing math for merchant.
- **Pre-purchase one-time credit packs during trial**: added complexity for marginal benefit; Skip-trial CTA covers the same need.
