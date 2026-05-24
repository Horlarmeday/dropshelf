# Subscription plan-change history

## Problem

When a merchant changes plans, today's code overwrites `Shop.planTier` (and
`Shop.shopifySubscriptionId`) in place. The previous tier and the prior Shopify
subscription ID are lost. There is no event recording *that* a tier change
happened, *when*, or *why*. The original question — "don't we need to save
subscriptions for history?" — resolves specifically to **tier-change history**,
not full subscription records.

### Why NOT a `Subscription` table

Considered and rejected. Shopify Billing is the source of truth for subscription
state (per `docs/data-model.md`: "Subscription state mirror; source of truth is
Shopify Billing API"). A dedicated `Subscription` table would mean owning a
second copy of Shopify's data, kept in sync via webhooks — more sync surface,
more drift risk, more reconciliation code — to answer a question ("what changed
when") that is inherently *event*-shaped, not *entity*-shaped. We already have
an append-only, indexed event log (`AuditLog`) and the established
`subscription.*` action namespace. Path of least surprise wins.

## What "history" already exists today

Partial history is already captured across two append-only tables:

- **`AuditLog`** — `subscription.activated`, `.approved`, `.renewed`,
  `.cancelled`, `.past_due`, `.skipped_trial`, all timestamped, indexed on
  `(shopId, action, createdAt)`.
- **`CreditTransaction`** — `PLAN_GRANT` per period with `metadata.tier`;
  upgrades write `metadata: { upgradeFrom, upgradeTo }` via `upgradeGrant`.

The one event with **no representation anywhere**: a plan *tier transition* as a
first-class, queryable lifecycle event. This design adds exactly that.

## Decisions (resolved via grilling)

| # | Decision | Rationale |
|---|----------|-----------|
| 1 | Driver is **operational change-tracking**, not analytics/MRR/compliance. | User confirmed: "changes in subscription." |
| 2 | Record **tier progression**, not each Shopify subscription as an entity. | Shopify is source of truth; change is event-shaped. → `AuditLog`, not a table. |
| 3 | The audit write **funnels through one helper in the billing module** (`shopify-billing/`), not the Credit Ledger and not ad-hoc per call site. | Every `subscription.*` audit action already originates in `shopify-billing/`. Keeps provenance in one module; avoids drift. Protects the ledger's append-only invariant from an unrelated write. |
| 4 | **Initial subscription creation is NOT a `plan_changed` event.** It is captured by the existing `subscription.activated`, enriched with `metadata: { tier }`. `plan_changed` fires only on real transitions where `fromTier` is non-null. | Semantic honesty (a start is not a change); avoids two rows for "first subscribed"; keeps "how many merchants changed plans" filterable without `fromTier IS NULL` noise. |
| 5 | Log **on confirmed transition**, not on intent. | Shopify plan changes require merchant approval on a redirect; logging at initiation would record changes that never completed. Audit trail must reflect reality. |
| 6 | The **orchestrator** (billing-module upgrade return handler / downgrade-effecting job) owns the `recordPlanChange` call — NOT `upgradeGrant`, NOT the webhook. | The place that *knows* `fromTier` (ledger) must not *write* the audit row (Q3). The orchestrator reads `fromTier` before the overwrite, calls `upgradeGrant` (ledger stays pure credit math), updates `planTier`, then calls `recordPlanChange`. The webhook can't recover `fromTier` (already overwritten) and stays responsible only for lifecycle states. |
| 7 | **`scheduledPlanTier` (downgrade queue) is OUT of scope here** — stays in #22. | This design is the backward-looking history piece only. Forward-looking pending state is #22's concern. |

## Design

### New audit action: `subscription.plan_changed`

Written to `AuditLog` (no schema migration — `AuditLog.action` is a free-form
`String`, `metadata` is `Json?`).

```
action:     "subscription.plan_changed"
targetType: "AppSubscription"
targetId:   <new shopifySubscriptionId>   // the subscription after the change
metadata: {
  fromTier:           PlanTier            // always non-null (Decision 4)
  toTier:             PlanTier
  fromSubscriptionId: string | null       // prior Shopify subscription ID
  toSubscriptionId:   string
  trigger:            "upgrade" | "downgrade_effected" | "trial_activated"
}
```

`trigger` is load-bearing: without it, an upgrade and a downgrade-taking-effect
are indistinguishable in the log. (`"trial_activated"` is the trial→paid
transition via `skipTrial` if that path also moves tier; include only if it
does.)

### New funnel function: `recordPlanChange`

```ts
// app/lib/shopify-billing/recordPlanChange.ts
export interface RecordPlanChangeInput {
  readonly db: PrismaClient;
  readonly shopId: string;
  readonly fromTier: PlanTier;            // non-null by contract
  readonly toTier: PlanTier;
  readonly fromSubscriptionId: string | null;
  readonly toSubscriptionId: string;
  readonly trigger: "upgrade" | "downgrade_effected" | "trial_activated";
}

export async function recordPlanChange(input: RecordPlanChangeInput): Promise<void>;
```

Single source for the `subscription.plan_changed` row. Every plan-change
orchestrator calls it. Completeness is guaranteed by **tests asserting each
orchestrator writes the row**, not by co-location with the ledger.

### Enrich existing `subscription.activated`

`handleSubscriptionWebhook` → `handleActivation`: add `metadata: { tier: shop.planTier }`
to the `subscription.activated` audit row so first-subscription tier is queryable
without inventing a synthetic change event.

### Orchestrator contract (for #22 to call)

The upgrade return handler (built in #22) must:
1. read `Shop.planTier` → `fromTier` (before overwrite)
2. call `upgradeGrant(fromTier, toTier)` — ledger does credit math, stays pure
3. update `Shop.planTier` → `toTier`
4. call `recordPlanChange({ ..., trigger: "upgrade" })`

The downgrade-effecting ops job (built in #22) calls `recordPlanChange` with
`trigger: "downgrade_effected"` when a scheduled downgrade takes effect at
`currentPeriodEnd`.

## Scope of THIS change

- [ ] `app/lib/shopify-billing/recordPlanChange.ts` — funnel function + types.
- [ ] Export from `app/lib/shopify-billing/index.ts`.
- [ ] Enrich `subscription.activated` audit row with `metadata: { tier }` in
      `handleSubscriptionWebhook.ts`.
- [ ] Integration test: `recordPlanChange` writes a correctly-shaped
      `subscription.plan_changed` row for each `trigger`.
- [ ] Integration test: `subscription.activated` carries `metadata.tier`.

## Explicitly OUT of scope (belongs to #22)

- `scheduledPlanTier` column, cancel-scheduled-downgrade mechanism.
- The upgrade return handler and downgrade-effecting ops job (the *call sites*).
- Plan & Billing settings UI.

## Dependency note

This defines `recordPlanChange` and its contract; #22 owns the call sites.
**#22 must reference this contract.** The downgrade hole (a queued downgrade
currently persisted nowhere) is real but is #22's `scheduledPlanTier` work, not
this slice.

## No schema migration required

`AuditLog.action: String` and `AuditLog.metadata: Json?` already accommodate the
new action and payload. No Prisma migration in this slice.
```
