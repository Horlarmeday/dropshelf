# Fix: silent app_subscriptions/update webhook + add structured logging

## Problem

After a merchant approves a subscription, Shopify's dashboard shows the
`app_subscriptions/update` webhook delivered with a 200 response — but the DB
shows **no shop update, no credit transaction, no audit log**. The webhook
silently does nothing, and with no application logging we can't see why.

## Root cause

The real Shopify `app_subscriptions/update` payload **does not contain a
`current_period_end` field**. Confirmed against two Shopify doc sources; the
payload carries only:

```json
{
  "app_subscription": {
    "admin_graphql_api_id": "gid://shopify/AppSubscription/123",
    "name": "...", "status": "ACTIVE",
    "admin_graphql_api_shop_id": "gid://shopify/Shop/456",
    "created_at": "...", "updated_at": "...",
    "currency": "USD", "capped_amount": "20.0", "price": "10.00",
    "interval": "every_30_days", "plan_handle": "..."
  }
}
```

`parsePayload` (`app/routes/webhooks.app.subscriptions.update.tsx:53`) does:

```ts
if (!id || status === null || !periodEnd) return null;
```

`periodEnd` (from `current_period_end`) is **always undefined**, so
`parsePayload` returns `null` for every real delivery → the route returns 200
and does nothing. The existing integration test passes only because it
hand-feeds a `current_period_end` Shopify never actually sends (false
confidence).

`currentPeriodEnd` is genuinely needed downstream by `monthlyReset` for renewal
detection, so we can't just drop it — we must source it elsewhere.

## Secondary problem

The app has **zero application logging** (only `entry.server.tsx`). Every exit
point in this path (parse-null, shop-not-found, planTier-null) returns 200
silently, so the failure was invisible.

## Design decisions

- **Source `currentPeriodEnd` from the Admin GraphQL API.** Add a
  `getSubscription` method to `ShopifyBillingClient` that queries
  `AppSubscription.currentPeriodEnd`. The webhook handler fetches it when the
  payload status is `ACTIVE` (the only branch that needs it for grant/renewal).
  Non-ACTIVE branches (CANCELLED/PAST_DUE) don't need a period end.
- **Logger: pino.** Fast, structured JSON in prod, pretty in dev. Singleton in
  `app/lib/logger.ts`.
- **Webhook handler returns 200 even on internal error**, but logs the error
  loudly — a thrown 500 makes Shopify retry a poison payload forever. We log +
  ack so retries are reserved for genuinely transient failures (which we also
  log).

## Tasks

- [x] 1. Add `pino` + `pino-pretty` deps; create `app/lib/logger.ts` singleton. (low)
- [x] 2. Add `getSubscription(shopDomain, subscriptionId) -> { currentPeriodEnd }`
      to `ShopifyBillingClient` interface + `ShopifyBillingClientImpl` (GraphQL
      query) + the test fake. (med)
- [x] 3. Rework `parsePayload` to require only `admin_graphql_api_id` + mappable
      `status` (drop `current_period_end`). (low)
- [x] 4. Webhook route: on ACTIVE, fetch `currentPeriodEnd` via billing client;
      pass into `handleSubscriptionWebhook`. Wrap handler in try/catch that logs
      and returns 200. Add structured logs at every exit point. (med)
- [x] 5. Add logs to `handleSubscriptionWebhook` (shop-not-found, planTier-null,
      each grant/audit branch). (low)
- [x] 6. Update tests:
      - webhooks.subscriptions.update.integration: dropped `current_period_end`
        from payloads; injected fake billing client `getSubscription`; added
        unknown-subscription-id and malformed-payload cases.
      - billingClient.contract: added getSubscription shape + seeded-state tests.
      - handleSubscriptionWebhook.integration: unchanged (still takes a Date),
        confirmed green.
- [x] 7. Ran billing + full integration suite; verified green (except
      pre-existing pipeline-tracer worker timeouts). (med)

## Review

### Summary of changes

- **`app/lib/logger.ts` (new)** — pino singleton. JSON in prod, `pino-pretty` in
  dev, `silent` in tests / when `LOG_LEVEL=silent`. Level via `LOG_LEVEL`.
- **`app/routes/webhooks.app.subscriptions.update.tsx`** — the core fix.
  `parsePayload` no longer requires `current_period_end` (Shopify never sends
  it); it now parses only `admin_graphql_api_id` + `status`. On an ACTIVE
  payload the route fetches `currentPeriodEnd` from the Admin API via
  `billingClient.getSubscription`. The whole handler is wrapped in try/catch
  that logs the error and acks **200** (a thrown 500 would make Shopify retry a
  poison payload forever). Structured logs at every exit point.
- **`app/lib/shopify-billing/billingClient.ts`** — added `getSubscription` to
  the `ShopifyBillingClient` interface and `ShopifyBillingClientImpl` (queries
  `node(id) { ... on AppSubscription { status currentPeriodEnd } }`), plus
  `GetSubscriptionInput`/`GetSubscriptionResult` types.
- **`app/lib/shopify-billing/handleSubscriptionWebhook.ts`** — accepts an
  optional context `log`; logs shop-not-found, planTier-null, status mirror, and
  every grant/audit branch.
- **`app/lib/shopify-billing/testFakes.ts`** — fake `getSubscription` with
  seedable per-subscription state + `defaultCurrentPeriodEnd` option.
- **`app/lib/test/load-env.ts`** — defaults `LOG_LEVEL=silent` in tests.
- Tests updated: webhook integration (real payload shape + new edge cases),
  billing contract (getSubscription).

### Root cause (confirmed)

Shopify's `app_subscriptions/update` webhook payload does **not** contain
`current_period_end`. The old `parsePayload` required it, so it returned `null`
for every real delivery and the route 200'd without doing anything — no shop
update, no credit transaction, no audit log. The old integration test passed
only because it hand-fed a `current_period_end` Shopify never sends. Verified
against two Shopify doc sources.

### Technical decisions

- **Fetch currentPeriodEnd from the Admin API** rather than deriving it locally
  (`now + 30d` drifts from Shopify's real cycle and would misfire renewal
  detection). One extra GraphQL call per ACTIVE webhook; skipped entirely for
  CANCELLED/PAST_DUE (those branches never read it).
- **Ack 200 on handler failure, log loudly.** Reserves Shopify's retry for
  transport-level failures; prevents infinite retry of a malformed/poison body.
- **pino over winston** — fastest, structured JSON, de-facto standard.

### Testing evidence

- Webhook + billing integration: 29 pass (incl. new real-payload-no-period-end,
  unknown-subscription-id, malformed-payload cases).
- Billing contract: 7 pass (incl. getSubscription shape + seeded state).
- Unit suite: 360 pass. `tsc --noEmit` clean. eslint clean on touched files.
- Full integration: 169/174 pass. The 5 failures are all in
  `worker/__tests__/pipeline-tracer.integration.test.ts` — pre-existing
  Redis/BullMQ worker timeouts (documented in
  `fix-premature-subscription-access.md` review; no worker files touched here).

### Limitations / follow-ups

- Not yet driven through a live embedded Shopify admin + real approval (requires
  an OAuth'd dev store behind the tunnel). The fix is verified at the
  integration level against real Postgres with the real payload shape; the live
  smoke is the remaining manual confirmation.
- `getSubscription` GraphQL field selection (`AppSubscription.currentPeriodEnd`)
  is correct for API 2026-01 per the GraphQL object docs but unverified against
  a live response shape — covered by the manual smoke above.
- Logging is now in the subscription webhook path only. Other routes/workers
  still lack structured logs; rolling `logger` out more broadly is a natural
  follow-up but out of scope for this fix.
