You are implementing GitHub issue #10 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This issue is the **first revenue-touching slice** in the project. Every install lands here. If welcome credits aren't granted, the first-Drop wizard breaks for every new merchant. If plan allotment fires before a real charge, the platform absorbs $5+ of AI cost per install — exactly the abuse path ADR 0007 was written to close. The Shopify Billing API has retry surfaces (post-approval callback, subscription update webhooks, charge confirmation) that all demand idempotency. Treat this issue as load-bearing for the entire commercial story.

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. **Re-read the `tdd:integration-first` workflow section carefully.**
2. The issue: run `gh issue view 10 -R Horlarmeday/dropshelf`. Read the full body — the `## TDD plan` section names the test files and the key cases.
3. `docs/adr/0007-trial-and-onboarding-billing.md` — **read it twice.** This is the constitution for this issue. Welcome credits unlock on subscription approval; plan allotment unlocks on first successful charge. The Skip-trial CTA has two implementation paths (cancel-and-recreate vs `replacementBehavior: STANDARD`); you pick one and document.
4. `docs/adr/0001-credits-as-sole-usage-cap.md` — credits are the only cap; no variant cap interactions to worry about in the billing wrapper.
5. `docs/prd-mvp.md` — §"Trial / billing flow" (the ASCII flow), §"Modules to build → Shopify Billing wrapper", §"Modules to build → Onboarding & Plan Picker flow", §"Modules covered by tests → Shopify Billing wrapper".
6. `CONTEXT.md` — §"Onboarding & Trial" and §"Plan Changes & Credit Refresh" — these reconcile the wording across PRD and ADR.
7. `docs/data-model.md` — confirm the exact fields on `Shop` that this issue mutates:
   - `subscriptionStatus: SubscriptionStatus` (`NONE | TRIAL | ACTIVE | PAST_DUE | CANCELLED`)
   - `shopifySubscriptionId: String?`
   - `planTier: PlanTier?` (`STARTER | GROWTH | SCALE`)
   - `trialEndsAt: DateTime?`
   - `currentPeriodEnd: DateTime?`
   - `cappedAmountCents: Int?`
8. `docs/data-model.md` — the `AuditLog` model. Action strings live in this issue (e.g., `subscription.approved`, `subscription.skipped_trial`, `subscription.cancelled`).
9. `app/lib/credit-ledger/` — the API surface you'll consume. Specifically: `welcomeGrant(repo, shopId)`, `monthlyReset(repo, shopId, tier)` (or its equivalent — confirm the function names that landed in #8's PR), and the `PlanTier` import path from `app/lib/pricing/plans.ts`.
10. `app/lib/pricing/plans.ts` — the plan registry. `cappedAmountCents` in the Shopify subscription should equal `monthlyPriceCents` plus a sane overage headroom (the PRD doesn't pin this — pick a multiplier, document; the convention used elsewhere is `monthlyPriceCents + 5000 * overageRateCents` so the merchant's cap doesn't block a 5000-photo overage month; cite this in the PR).
11. Shopify GraphQL docs — `appSubscriptionCreate`, `appSubscriptionCancel`, the `app/subscriptions/update` webhook payload, `appUsageRecordCreate`. You'll mock these with a fixture-driven fake; the fake's shape must match the real GraphQL response shape so the swap to real later (#22, #27) is trivial.
12. Confirm issues #3 (Shopify React Router 7 template + session setup), #6 (Prisma schema), #7 (BullMQ + Redis), and #8 (Credit Ledger + Pricing) are merged. This issue stands on all four.

## Band

Issue #10 is labeled `tdd:integration-first`. Follow the `tdd:integration-first` workflow in `AGENTS.md`:

- Write integration tests for each acceptance criterion **before** wiring the routes and webhooks.
- Real Postgres (test DB from #2's harness). Real Credit Ledger (the in-memory or Prisma repo from #8 — pick the Prisma path for end-to-end realism here; the ledger's own tests cover the math).
- Mock the Shopify Billing GraphQL client with a fixture-driven fake. Real Shopify is not in the loop.
- Mock the React Router 7 session/loader plumbing only where the test would otherwise need a browser; the route handlers themselves are tested directly by calling their loader/action exports with a constructed `Request` and asserting on the response.

The PRD calls out two failure modes you must cover beyond happy path:
- Shopify retries the post-approval callback (idempotency).
- The subscription-update webhook fires repeatedly; only the first transition to `ACTIVE` per billing period grants `PLAN_GRANT` (also idempotent).

## Scope of this issue (don't exceed it)

What's in scope:

**Shopify Billing wrapper** at `app/lib/shopify-billing/`:

- `app/lib/shopify-billing/index.ts` — public re-exports.
- `app/lib/shopify-billing/createSubscription.ts`:
  - `createSubscription({ shopId, planTier, withTrial, billingClient, db, now })` — calls `appSubscriptionCreate` via the injected `billingClient` with the tier's `cappedAmountCents` and `trialDays: 7` when `withTrial === true`. Persists `Shop.shopifySubscriptionId`, `Shop.planTier`, `Shop.subscriptionStatus = TRIAL` (or `ACTIVE` if `withTrial === false`), `Shop.cappedAmountCents`, `Shop.trialEndsAt` (when trial). Returns `{ confirmationUrl }` — the URL the merchant is redirected to for Shopify-side approval.
- `app/lib/shopify-billing/skipTrial.ts`:
  - `skipTrial({ shopId, billingClient, db, ledger, now })` — converts the trialing subscription into a charged one immediately. **Pick one of the two ADR-blessed paths and document the choice in the PR**:
    - Path A: cancel the trialing subscription via `appSubscriptionCancel`, then create a new one without `trialDays`. Two Shopify mutations; cleaner mental model; one extra `shopifySubscriptionId` rotation to persist.
    - Path B: update the existing subscription with `replacementBehavior: STANDARD` and no trial. One mutation; preserves the subscription ID.
  - **Recommendation: Path A** — it's the simpler reasoning model (cancel + recreate). Document the trade-off in the PR.
  - On success, returns a Shopify confirmation URL so the merchant can approve the new charge. The Skip-trial completion (and `PLAN_GRANT`) is finalized by the `app/subscriptions/update` webhook when Shopify confirms the charge — never by the `skipTrial` function directly. **The function name implies "kick off the conversion," not "issue the grant."**
- `app/lib/shopify-billing/cancelSubscription.ts`:
  - `cancelSubscription({ shopId, billingClient, db })` — calls `appSubscriptionCancel`, sets `Shop.subscriptionStatus = CANCELLED`. Writes an `AuditLog` row with `action = 'subscription.cancelled'`. Does not touch the ledger — credits remain visible historically; the merchant just can't run new Drops.
- `app/lib/shopify-billing/handleSubscriptionWebhook.ts`:
  - `handleSubscriptionWebhook({ payload, db, ledger, now })` — the entry point invoked by the `app/subscriptions/update` webhook route. Idempotently:
    - Updates `Shop.subscriptionStatus` from the payload's status.
    - Updates `Shop.currentPeriodEnd` from the payload.
    - On the *first* transition into `ACTIVE` per billing period (detect via `Shop.currentPeriodEnd` changing AND status being `ACTIVE`), calls the Credit Ledger to issue `PLAN_GRANT` for the tier's full allotment. Subsequent replays of the same payload (same `currentPeriodEnd`) write nothing new. Use the Credit Ledger's idempotency-key parameter if it exposes one; otherwise check for an existing `PLAN_GRANT` row dated within the current period and skip if found.
    - Writes one `AuditLog` row per state change (not per webhook delivery).
- `app/lib/shopify-billing/types.ts` — typed shapes for the Shopify GraphQL responses you care about. Do NOT pull in the full Shopify GraphQL types — minimal local types that the fake and the real client both satisfy.
- `app/lib/shopify-billing/billingClient.ts` — interface `ShopifyBillingClient` exposing only the four mutations the wrapper needs (`subscriptionCreate`, `subscriptionCancel`, `usageRecordCreate` — the last one is stubbed/no-op here; #27 wires it up). Plus a `ShopifyBillingClientImpl` that calls real Shopify (uses `clientForShop` from #14, or a placeholder until #14 lands — flag in PR if you stub `clientForShop`).
- `app/lib/shopify-billing/errors.ts` — typed errors: `SubscriptionAlreadyActiveError`, `NoActiveSubscriptionError`, `BillingClientError` (wrapping Shopify GraphQL user errors).

**Onboarding plan-picker route** at `app/routes/`:

- `app/routes/app.onboarding.plan-picker.tsx` (or whatever the RR7-template route naming is; check #3's setup) — renders the three plan tiers with credit allotment, overage rate, and trial duration pulled from `app/lib/pricing/plans.ts`. Polaris Web Components only (ADR 0005). Each "Choose plan" button posts to an action that calls `createSubscription({ withTrial: true })` and redirects the merchant to the Shopify `confirmationUrl`.
- `app/routes/app.onboarding.return.tsx` — the post-Shopify-approval return handler. Validates the redirect (Shopify includes a `charge_id` or equivalent in the URL — confirm shape from Shopify docs), looks up the shop's subscription, calls `welcomeGrant(repo, shopId)` from the Credit Ledger, writes an `AuditLog` row with `action = 'subscription.approved'`, redirects to `/app/drops` (the empty Drops list). Idempotent: Shopify sometimes hits this callback twice; the second hit returns the same response and writes no new ledger row (the ledger's own idempotency handles this).
- A redirect guard: every `app/*` route loader checks `Shop.subscriptionStatus`. If `NONE`, redirect to `/app/onboarding/plan-picker`. If `TRIAL` or `ACTIVE`, allow through. If `CANCELLED` or `PAST_DUE`, redirect to a "Reactivate" surface — for this issue, a placeholder route `/app/onboarding/reactivate` is fine (full surface lives in #22). Encapsulate this guard in `app/lib/auth/requireActiveSubscription.ts` so it's a one-line import per loader.

**Webhook routes** at `app/routes/webhooks.*`:

- `app/routes/webhooks.app.subscriptions.update.tsx` — verifies HMAC (from #3 or #24 — if #24 hasn't landed, inline the HMAC verification; flag in PR), parses the payload, calls `handleSubscriptionWebhook`. Returns 200 on success, 401 on bad HMAC, 500 on internal error.
- `app/routes/webhooks.app.uninstalled.tsx` — for *this* issue's scope, sets `Shop.subscriptionStatus = CANCELLED`. Full GDPR deletion of shop data is #25 — do not implement it here. Flag with a `// TODO(#25):` only if absolutely required to make tests pass; otherwise leave it alone for #25 to extend.

**Skip-trial CTA wiring:**

- The CTA itself (the visible button) lives on the Drops list empty state, which is being built in #20. **Do not build the Drops list in this issue.** Instead:
  - Build the action endpoint at `app/routes/app.subscription.skip-trial.tsx` — a POST-only action that calls `skipTrial()` and returns the confirmation URL.
  - Build a minimal placeholder banner on `/app/drops` (an `<s-banner>` with the copy from `docs/microcopy.md` if it has Skip-trial copy; otherwise "Activate [Plan] now — $X today" with X from `getPlan(tier).monthlyPriceCents`).
  - The real Drops list UI replaces the banner in #20 — leave a `// Replaced by #20:` comment near the banner only.

**Test files** (write these first, all of them, before any implementation):

- `app/lib/shopify-billing/__tests__/createSubscription.test.ts` — integration tests against real Postgres + fake billing client.
- `app/lib/shopify-billing/__tests__/skipTrial.test.ts` — the chosen path (A or B), both happy path and the "no active subscription" error.
- `app/lib/shopify-billing/__tests__/handleSubscriptionWebhook.test.ts` — the idempotency tests (first activation grants, replay doesn't).
- `app/lib/shopify-billing/__tests__/cancelSubscription.test.ts` — cancel happy path, no double-cancel.
- `app/lib/shopify-billing/__tests__/billingClient.contract.test.ts` — both the fake and the real `ShopifyBillingClientImpl` satisfy the `ShopifyBillingClient` interface (compile-time check + a contract test for the fake's response shape).
- `app/routes/__tests__/onboarding.plan-picker.test.ts` — loader returns plan tiers; action calls `createSubscription` with the tier from the form submission; action redirects to the confirmation URL.
- `app/routes/__tests__/onboarding.return.test.ts` — return handler issues `WELCOME_GRANT +10` exactly once via the ledger; `Shop.subscriptionStatus = TRIAL` post-approval; second call (Shopify retry) writes no new ledger row; `AuditLog` has one `subscription.approved` row.
- `app/routes/__tests__/webhooks.subscriptions.update.test.ts` — HMAC failure returns 401; HMAC success calls `handleSubscriptionWebhook`; activation grants `PLAN_GRANT` once; replay writes nothing new.
- `app/routes/__tests__/webhooks.uninstalled.test.ts` — sets `subscriptionStatus = CANCELLED`.
- `app/lib/auth/__tests__/requireActiveSubscription.test.ts` — redirect logic for each `SubscriptionStatus` value.

What's NOT in scope:

- The full Drops list UI — that's #20.
- The full Plan & Billing settings page (overage panel, upgrade/downgrade UI) — that's #22.
- Daily overage aggregation (`appUsageRecordCreate`) — that's #27. Leave the wrapper method stubbed.
- GDPR full deletion on uninstall — that's #25. This issue only flips `subscriptionStatus` on uninstall.
- Transactional emails (Trial Ending in 2 days, Welcome, etc.) — that's #26.
- Audit Log full activity-log view — that's #29. This issue writes audit rows; the view that displays them is later.
- The Reactivate UI for `CANCELLED`/`PAST_DUE` — placeholder route only.
- Real Shopify credentials in CI — the fake billing client is the test seam; real Shopify is only used in manual smoke testing on a dev store.

If you find yourself implementing the full plan-and-billing settings UI, daily overage cron, or full GDPR deletion, stop. **This issue is the install-to-first-charge path and nothing else.**

## Test cases — explicit, ADR/PRD-derived

The TDD plan in the issue lists these. They're reproduced here with concrete assertions. **Every test case below must be a real test in the appropriate file. Do not skip any.**

### `createSubscription` (integration tests)

- Called with `planTier: 'STARTER', withTrial: true`: the fake `billingClient.subscriptionCreate` is called with arguments matching `{ name: 'DropShelf Starter', trialDays: 7, returnUrl: <set>, lineItems: [{ plan: { appRecurringPricingDetails: { price: { amount: 49.00, currencyCode: 'USD' }, interval: 'EVERY_30_DAYS' } } }] }`. The `cappedAmount` matches your documented multiplier × overage rate (Path: derive from the pricing module and assert exact cents).
- Returns `{ confirmationUrl }` from the fake.
- Persists to `Shop`: `shopifySubscriptionId` from the fake response, `planTier = 'STARTER'`, `subscriptionStatus = 'TRIAL'`, `trialEndsAt = now + 7 days`, `cappedAmountCents = <documented>`.
- Same test for `GROWTH` and `SCALE`.
- Called with `withTrial: false`: no `trialDays` argument; `subscriptionStatus` stays `NONE` until the webhook flips it to `ACTIVE`.
- Called when the shop already has an active subscription: throws `SubscriptionAlreadyActiveError`.

### Onboarding return handler (`/app/onboarding/return`)

- First call after Shopify approval: `welcomeGrant` is invoked; ledger has exactly one `WELCOME_GRANT +10` row; `Shop.subscriptionStatus = 'TRIAL'`; `AuditLog` has one row with `action = 'subscription.approved'`; redirects to `/app/drops`.
- Second call with the same charge id (Shopify retry): no new ledger row; no new `AuditLog` row; still redirects to `/app/drops`.
- Call with an invalid/forged charge id: returns 400 with no DB writes.
- Call when `Shop.subscriptionStatus` is already `ACTIVE` (shouldn't happen in practice but defensively): no new welcome grant; redirects to `/app/drops`.

### `skipTrial` (chose Path A: cancel-and-recreate, document the choice)

- Called for a shop currently in `TRIAL`: the fake billing client receives `subscriptionCancel(oldSubscriptionId)` then `subscriptionCreate(...)` without `trialDays`. Returns the new `confirmationUrl`.
- `Shop.shopifySubscriptionId` is updated to the new one. `subscriptionStatus` remains `TRIAL` until the webhook confirms `ACTIVE` (the function does NOT prematurely flip status — only the webhook does).
- `AuditLog` row written with `action = 'subscription.skipped_trial'`.
- Called for a shop in `NONE`/`CANCELLED`/`PAST_DUE`: throws `NoActiveSubscriptionError`.
- Called twice in quick succession (double-click defense): second call detects an in-flight skip and either no-ops or throws — pick one and document. Recommendation: throw `SubscriptionAlreadyActiveError` if the new subscription has already been created within the last 60 seconds and is awaiting approval.

### `handleSubscriptionWebhook` (idempotency)

- First webhook delivery for a billing period with status `ACTIVE` and a `currentPeriodEnd` advancing past the previous value: ledger has one `PLAN_GRANT` row with `delta = tier.monthlyCreditAllotment` (500 / 2000 / 5000 per tier); `Shop.subscriptionStatus = 'ACTIVE'`; `Shop.currentPeriodEnd` set.
- Replay of the same payload: no new ledger row; no new `AuditLog` row.
- Webhook with status `PAST_DUE`: `subscriptionStatus` updated, no `PLAN_GRANT`.
- Webhook with status `CANCELLED`: `subscriptionStatus = CANCELLED`, no `PLAN_GRANT`.
- Webhook with a new `currentPeriodEnd` (next billing period): `PLAN_GRANT` for the new period AND an `EXPIRATION` for the prior period's leftover credits (delegate to `monthlyReset` from #8's Credit Ledger).
- HMAC verification failure: handler is not called; route returns 401.

### Trial-cancellation-before-charge (the headline ADR 0007 test)

- Shop completes onboarding → `WELCOME_GRANT +10` in ledger, `subscriptionStatus = TRIAL`.
- Merchant uninstalls before day 7 → `webhooks/app/uninstalled` fires → `subscriptionStatus = CANCELLED`.
- Assertion: no `PLAN_GRANT` row ever existed for this shop. Total credits granted = 10. Max platform AI exposure = ~$0.10 (the 10 welcome credits worth, per ADR 0007).
- Bonus assertion: an explicit `expect(ledger.rows.filter(r => r.reason === 'PLAN_GRANT')).toHaveLength(0)` — this is the test that proves abuse exposure is bounded.

### Redirect guard (`requireActiveSubscription`)

- Shop with `subscriptionStatus = NONE`: redirect to `/app/onboarding/plan-picker`.
- Shop with `TRIAL`: pass through.
- Shop with `ACTIVE`: pass through.
- Shop with `CANCELLED` or `PAST_DUE`: redirect to `/app/onboarding/reactivate`.

### Plan picker route

- Loader returns the three plan tiers from `getPlan(...)` — values match the pricing module exactly (no copy-pasted numbers).
- Action with `formData: { tier: 'STARTER' }` calls `createSubscription({ planTier: 'STARTER', withTrial: true })` and returns a 302 to the confirmation URL.
- Action with an invalid tier returns 400.

### Audit log writes

- `subscription.approved` on welcome grant.
- `subscription.skipped_trial` on skip-trial kickoff (not on charge confirmation — that's a separate `subscription.activated` row written by the webhook handler on first `ACTIVE`).
- `subscription.activated` on first webhook-confirmed `ACTIVE`.
- `subscription.cancelled` on `cancelSubscription` call OR on the `app/uninstalled` webhook (one or the other path; both write the same row).

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout. **Strict mode on.** No `any`. Money in integer cents — defer to `app/lib/pricing/plans.ts` for every number.
- Functions over classes. The billing wrapper is a collection of pure-ish functions (they take a `billingClient`, a `db`, and a `ledger` — same dependency-injection pattern as Credit Ledger).
- The wrapper never imports `@shopify/shopify-api` directly. Only the `ShopifyBillingClientImpl` does. This is the seam.
- Polaris Web Components on the plan picker route (`<s-card>`, `<s-button>`, `<s-text>`). No Polaris React (ADR 0005). If you need a layout primitive that doesn't exist, write a custom Web Component — do not reach for `@shopify/polaris`.
- No `console.log`. Use the structured logger if one exists from #7's worker logger; otherwise leave logging to follow-up issues — do not invent a logger here.
- Test framework: Vitest (locked by #2's harness).
- Real Postgres test DB. Mock Shopify GraphQL. Real Credit Ledger (against test Postgres).

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-10-onboarding-plan-picker-shopify-billing-wrapper-welcome-credits-flow`
- Commit only on this branch. Never commit to `main`.
- When done, push and open the PR with `gh pr create --base main --title "Onboarding + plan picker + Shopify Billing wrapper (welcome credits flow) (#10)" --body-file <path-to-pr-body>`. The PR body must include `Closes #10`.
- Do not merge the PR yourself — the human reviews and merges.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:integration app/lib/shopify-billing` — every wrapper test passes against real Postgres + fake billing client.
2. `pnpm test:integration app/routes` — every route test passes.
3. `pnpm test:integration app/lib/auth` — the redirect guard tests pass.
4. Run the full `pnpm test:unit` and `pnpm test:integration` suites — nothing else broke.
5. Manual smoke (document in PR even though you can't drive a browser as an agent — list the steps a human must run):
   - Start dev server with a Shopify dev store.
   - Install the app fresh on a dev store.
   - Observe redirect to `/app/onboarding/plan-picker`.
   - Pick Starter, approve in Shopify, observe redirect back to `/app/drops`.
   - Check Postgres: `Shop.subscriptionStatus = 'TRIAL'`, one `CreditTransaction` row with `reason = 'WELCOME_GRANT', delta = 10`, one `AuditLog` with `action = 'subscription.approved'`.
   - Click the Skip-trial banner. Approve the new (no-trial) subscription in Shopify. Observe `subscriptionStatus = 'ACTIVE'` after Shopify hits the webhook, plus a `PLAN_GRANT +500` ledger row.
6. Open the test files and verify by hand:
   - Every test case enumerated above is present.
   - The "uninstall-before-charge → no PLAN_GRANT" assertion is present and named clearly.
   - Money math uses `getPlan(...)` everywhere — no hard-coded `4900`, `500`, etc. in the wrapper or routes (grep to confirm).
7. TypeScript: `pnpm typecheck` is clean. Strict mode, no `// @ts-ignore`, no `as any`.
8. `grep -r "@shopify/shopify-api" app/lib/shopify-billing/ | grep -v billingClient.ts` returns nothing.
9. `grep -rE "4900|12900|24900|500|2000|5000" app/lib/shopify-billing/ app/routes/app.onboarding* | grep -v test` returns nothing (numbers live only in `app/lib/pricing/plans.ts`).
10. Lint passes; planted `console.log` is caught.
11. **TDD discipline check:** the git history on your branch shows integration-test commits *before* implementation commits for at least the four core test files (`createSubscription`, `skipTrial`, `handleSubscriptionWebhook`, `onboarding.return`).

Document every check in the PR description with output. Numbers, not adjectives.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:

- Did you run every integration test and observe it pass against real Postgres + the fake billing client?
- Did you confirm `welcomeGrant` writes exactly one ledger row on the first onboarding return, and writes nothing on a Shopify retry of the same callback?
- Did you confirm `PLAN_GRANT` is NOT written until the webhook delivers `ACTIVE` with an advancing `currentPeriodEnd`?
- Did you confirm the trial-cancel-before-charge case ends with `expect(planGrantRows).toHaveLength(0)` — the ADR 0007 abuse cap, as a test?
- Did you confirm the redirect guard sends `NONE`-status shops to the plan picker and lets `TRIAL`/`ACTIVE` through?
- Did you confirm the wrapper does NOT touch `@shopify/shopify-api` outside `billingClient.ts`?
- Would you bet $100 that #22 (Plan & Billing settings) and #27 (daily overage `appUsageRecordCreate`) can extend this wrapper without rewriting it?

**This module is the install-to-revenue path.** If it grants plan credits too early, the platform loses money on every install. If it grants welcome credits twice, the abuse cap doubles. If it fails to grant welcome credits, the first-Drop wizard breaks for every new merchant. No "should work" claims.

## Deliverables

- A PR titled `Onboarding + plan picker + Shopify Billing wrapper (welcome credits flow) (#10)` targeting `main` from the `issue-10-onboarding-plan-picker-shopify-billing-wrapper-welcome-credits-flow` branch.
- Files added/changed:
  - `app/lib/shopify-billing/index.ts`, `createSubscription.ts`, `skipTrial.ts`, `cancelSubscription.ts`, `handleSubscriptionWebhook.ts`, `billingClient.ts`, `types.ts`, `errors.ts`.
  - `app/lib/auth/requireActiveSubscription.ts`.
  - `app/routes/app.onboarding.plan-picker.tsx`, `app.onboarding.return.tsx`, `app.onboarding.reactivate.tsx` (placeholder), `app.subscription.skip-trial.tsx`.
  - `app/routes/webhooks.app.subscriptions.update.tsx`, `webhooks.app.uninstalled.tsx`.
  - All test files listed above.
  - `app/routes/app.drops/` placeholder route with the Skip-trial banner (if it doesn't already exist from #3) — minimal, marked with `// Replaced by #20:`.
- PR body that includes:
  - Verification command output (items 1–11).
  - The Skip-trial path chosen (A: cancel-and-recreate, OR B: replacementBehavior) with reasoning.
  - The `cappedAmount` multiplier choice with the math (e.g., `$49 + 5000 × $0.15 = $799`).
  - The audit log action vocabulary used (the four action strings).
  - The HMAC verification source (from #3, or inlined; flag if inlined).
  - The status of the `clientForShop` dependency from #14 — stubbed or wired through? (If #14 hasn't merged, stub it and document.)
  - Manual smoke steps (from item 5) for the reviewer to run on a dev store before merging.
- Issue #10's acceptance criteria checkboxes ticked.

## When you're stuck

- The Shopify GraphQL response shape for `appSubscriptionCreate` is ambiguous → check the Shopify Dev Docs MCP if available; otherwise pick the documented shape from Shopify's public docs and use it in the fake. Cite the doc URL in the PR.
- The `app/subscriptions/update` webhook payload doesn't include enough info to distinguish "first activation" from "renewal" → use `Shop.currentPeriodEnd` change as the trigger. Document the heuristic.
- The Credit Ledger's `welcomeGrant` doesn't take an idempotency key → wrap your call in a "select-then-insert" guarded by a unique constraint on `(shopId, reason)` for `WELCOME_GRANT` rows. Flag in PR if you needed a schema migration to enforce this — but verify first; #6/#8 may already cover it.
- The redirect guard breaks the existing `/app` route from #3 → coordinate with #3's structure; the guard wraps the existing `app/*` parent loader. Do not duplicate auth — extend.
- Manual smoke is impossible without a Shopify dev store → say so in the PR. The integration tests cover everything except the real Shopify side; reviewer or a CI smoke must close the loop before merge.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 10–15 bullets:
   - The Skip-trial path chosen (A vs B) and why.
   - The `cappedAmount` multiplier with the explicit math per tier.
   - The four audit log action strings.
   - The four key idempotency points (welcome grant on retry, plan grant on webhook replay, skip-trial double-click, uninstall double-fire).
   - The full test file list with the case count per file.
   - The redirect-guard branch table (status → behavior).
   - Any ADR/PRD ambiguity you spotted and how you plan to resolve it.
   - The status of `clientForShop` (#14) — wired or stubbed.
3. Wait for confirmation.
4. **Write every integration test file first.** Run the suite. Confirm each test fails for the right reason ("not implemented" / "module not found" / "route does not exist"). Commit the tests.
5. Implement until green. Commit per logical unit (one wrapper function per commit; one route per commit). Refactor with tests as safety net.
6. Manually smoke the install → plan-picker → return → skip-trial flow on a dev store (or document the gap clearly for the reviewer).
7. Verify, open the PR.
