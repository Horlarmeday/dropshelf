You are implementing GitHub issue #50 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This issue ships **the single writer of subscription tier-change history** — the `recordPlanChange` funnel function and the `subscription.plan_changed` audit action. Today `Shop.planTier` is overwritten in place on a plan change: the prior tier and prior Shopify subscription ID are lost, and **no event records *that* a change happened, *when*, or *why*.** This slice adds exactly one first-class, queryable lifecycle event for tier transitions — written to the existing append-only `AuditLog`, **not** a new `Subscription` table. It is a **pure data-layer slice**: the contract (`recordPlanChange` + its `RecordPlanChangeInput` type) is **load-bearing for #22**, whose upgrade-return handler and downgrade-effecting ops job *call* `recordPlanChange`. **#22 is blocked by this issue: land this contract first so #22 does not hand-roll the audit write — drift this slice exists to prevent.** Your job is the funnel function + the `subscription.activated` enrichment + the integration tests. Nothing calls `recordPlanChange` yet (the call sites are #22); completeness is proven by tests, not by wiring.

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. **Re-read the `tdd:integration-first` workflow section (line 38).** This issue is labeled `tdd:integration-first`: the audit-write logic is glue with well-specified behavior, tested against **real Postgres** (mock only AI providers + Shopify — neither is touched here). The test gates the PR; write it first. Also re-read "Branching & PR convention" (line 106).
2. The issue: run `gh issue view 50 -R Horlarmeday/dropshelf`. Read the full body — the exact `metadata` shape, the `RecordPlanChangeInput` interface, the "Key decisions (resolved via grilling)" list, the AC checkboxes, the "Out of scope (belongs to #22)" list, and the TDD plan (names the two test files + the key cases).
3. **`tasks/subscription-plan-change-history.md` — the full design doc.** Read all of it. The **decision table** (Decisions 1–7) is canonical and resolves every "why this and not that": why `AuditLog` not a `Subscription` table (Decision 2); why the funnel lives in `shopify-billing/` not the Credit Ledger (Decision 3 — protects the ledger's append-only invariant); why initial creation is **not** a `plan_changed` event but an enriched `subscription.activated` (Decision 4); why we log on **confirmed transition** not intent (Decision 5); why the **orchestrator** owns the call, not `upgradeGrant`, not the webhook (Decision 6); why `scheduledPlanTier` is **out of scope** here and stays in #22 (Decision 7). The "Orchestrator contract (for #22 to call)" section is the contract you must make true.
4. **`app/lib/shopify-billing/skipTrial.ts` — the audit-write precedent.** Read lines 121–130: the direct `input.db.auditLog.create({ data: { shopId, action: "subscription.skipped_trial", targetType: "AppSubscription", targetId, metadata, createdAt } })`. **There is no `recordAuditLog` helper** — a direct `create` is the established pattern; mirror its shape exactly (action string, `targetType: "AppSubscription"`, `targetId`, `metadata`, `createdAt`). Note it takes `db: PrismaClient` and an explicit `now: Date` via its input object — follow that injection style. (Your `recordPlanChange` does NOT need `now`; `AuditLog.createdAt` defaults to `now()` in the schema — see item 7. Decide and document whether you inject `now` for test determinism like `skipTrial` does, or rely on the DB default. Recommendation: **omit `now`** — the issue's `RecordPlanChangeInput` does not list it, and the funnel has no other reason to know the clock.)
5. **`app/lib/shopify-billing/handleSubscriptionWebhook.ts` — the enrichment target.** Read all of it. `handleActivation` (line 108) writes the `subscription.activated` audit row in **two** places: the trial-approval branch (lines 135–143) and the first-paid-activation branch (lines 175–183). **Both currently write `metadata = { source: "app/app_subscriptions/update" }`** (the shared `const metadata` at line 119). You must add `tier: shop.planTier` to **both** `subscription.activated` rows so first-subscription tier is queryable. Do **not** touch the `cancelled` / `past_due` / `renewed` rows. Note that by the time `handleActivation` runs, `shop.planTier` is already guaranteed non-null (the guard at line 120 returns early if null) — so `metadata.tier` is always a real `PlanTier`.
6. **`app/lib/shopify-billing/index.ts` — the public surface.** Read it. Routes/workers consume billing **exclusively** through this barrel (the header comment says so). You must export `recordPlanChange` and its `RecordPlanChangeInput` type here (an AC). Mirror the existing `export { … } from "./skipTrial"` + `export type { … }` pattern.
7. **`prisma/schema.prisma`** — read `enum PlanTier { STARTER GROWTH SCALE }` (line 95) and `model AuditLog` (line 336): fields `id, shopId, staffId?, action (String), targetType?, targetId?, metadata (Json?), createdAt (DateTime @default(now()))`, indexed on `(shopId, createdAt)` and `(shopId, action, createdAt)`. **`action` is a free-form `String` and `metadata` is `Json?` — the new action + payload fit with NO migration** (an AC: "No Prisma migration introduced"). Import `PlanTier` as a type from `@prisma/client` for the `fromTier`/`toTier` fields.
8. **`app/lib/shopify-billing/__tests__/handleSubscriptionWebhook.integration.test.ts` — the test you EXTEND.** Read the setup (real `PrismaClient` against `TEST_DATABASE_URL` defaulting to `postgresql://…:5433/dropshelf_test`, the `TRUNCATE … RESTART IDENTITY CASCADE` in `beforeEach`, the `makeShop` factory, the `payload()` helper). The existing tests already query `prisma.auditLog.findMany` for the `subscription.activated` row — **find those assertions and extend them to assert `metadata.tier`** matches the activated plan (both the trial-approval and the first-paid-activation cases). Do not duplicate the whole file; add/extend the relevant `it` blocks.
9. **`app/lib/shopify-billing/__tests__/skipTrial.integration.test.ts`** (and `cancelSubscription.integration.test.ts`) — the **shape** your new `recordPlanChange.integration.test.ts` follows: same `TEST_DATABASE_URL` default, same `beforeAll`/`afterAll` connect/disconnect, same `beforeEach` TRUNCATE, `makeShop` from `../../test/factories` for seeding. Match this file structure exactly so the new test slots into `pnpm test:integration` with no config changes.
10. **`app/lib/test/factories.ts` — `makeShop`.** Read its signature + the fields it accepts (`planTier`, `shopifySubscriptionId`, `subscriptionStatus`, etc.). Your `recordPlanChange` test seeds a `Shop` (so the `shopId` FK is real) and then asserts the row `recordPlanChange` writes. `recordPlanChange` itself does **not** read or mutate `Shop` — it only writes the `AuditLog` row from its inputs — but the test needs a real `shopId` to satisfy referential expectations and to mirror reality.
11. Project memory you must respect:
    - **The funnel writes ONLY the `AuditLog` row** — no `Shop.planTier` mutation, no ledger write, no Shopify call. The orchestrator (#22) reads `fromTier`, calls `upgradeGrant` (ledger), updates `planTier`, *then* calls `recordPlanChange`. Keeping these separate is Decision 3/6 — do not fold any of them into the funnel.
    - **Subscription history = AuditLog event, not a Subscription table** (memory: `subscription_history`). This issue is the concrete realization of that decision.
    - **`AuditLog` is append-only** — `create` only; never update/delete an audit row.

## Band

Issue #50 is labeled `tdd:integration-first`. Follow the `tdd:integration-first` workflow in `AGENTS.md` (line 38):

- **Write `app/lib/shopify-billing/__tests__/recordPlanChange.integration.test.ts` FIRST**, against real Postgres. Run it; confirm it fails because `recordPlanChange` does not exist yet (the import errors / function is undefined) — the *right* reason. Commit the failing test.
- Then implement `app/lib/shopify-billing/recordPlanChange.ts` until the suite is green. Commit.
- **Extend `handleSubscriptionWebhook.integration.test.ts`** to assert `metadata.tier` on the `subscription.activated` rows (both activation branches). Run it; confirm the new assertions fail (the enrichment isn't there yet). Commit the failing assertions, then add `tier: shop.planTier` to both rows in `handleSubscriptionWebhook.ts` and make them green. Commit.
- **Verification gap: none.** The issue says so explicitly — this is a pure data-layer slice, fully covered by integration tests. No HITL/manual UI smoke. Your evidence is the passing integration suite + the queried rows.

Mocking discipline: do NOT mock Prisma. The whole point of `tdd:integration-first` here is asserting the real row lands in real Postgres with the real JSON shape. Use the test database, not a stub.

## Scope of this issue (don't exceed it)

What's in scope:

**`recordPlanChange` funnel** at `app/lib/shopify-billing/recordPlanChange.ts`:

```ts
import type { PlanTier, PrismaClient } from "@prisma/client";

export interface RecordPlanChangeInput {
  readonly db: PrismaClient;
  readonly shopId: string;
  readonly fromTier: PlanTier;            // non-null by contract
  readonly toTier: PlanTier;
  readonly fromSubscriptionId: string | null;
  readonly toSubscriptionId: string;
  readonly trigger: "upgrade" | "downgrade_effected" | "trial_activated";
}

export async function recordPlanChange(
  input: RecordPlanChangeInput,
): Promise<void>;
```

It writes exactly one `AuditLog` row:

```
action:     "subscription.plan_changed"
targetType: "AppSubscription"
targetId:   input.toSubscriptionId        // the subscription AFTER the change
metadata: {
  fromTier:           input.fromTier
  toTier:             input.toTier
  fromSubscriptionId: input.fromSubscriptionId   // null is valid + persisted as null
  toSubscriptionId:   input.toSubscriptionId
  trigger:            input.trigger
}
```

…and returns `void`. No reads, no other writes. Mirror `skipTrial.ts`'s `auditLog.create` shape.

**`trigger` is load-bearing** — it's the only thing that distinguishes an upgrade from a downgrade-taking-effect in the log. Type it as the exact string-literal union above; do not widen to `string`. (`"trial_activated"` is included per the design doc's note about the trial→paid path moving tier; ship all three literals — the union is the contract #22 codes against.)

**`subscription.activated` enrichment** in `handleSubscriptionWebhook.ts`:

- Add `tier: shop.planTier` to the `metadata` of **both** `subscription.activated` `auditLog.create` calls (trial-approval branch + first-paid-activation branch). Keep the existing `source` field; the metadata becomes `{ source: "app/app_subscriptions/update", tier: shop.planTier }`. Do not change any other audit row.

**Public export** in `app/lib/shopify-billing/index.ts`:

- `export { recordPlanChange } from "./recordPlanChange";`
- `export type { RecordPlanChangeInput } from "./recordPlanChange";`

**Tests:**

- `app/lib/shopify-billing/__tests__/recordPlanChange.integration.test.ts` (new — write first).
- Extend `app/lib/shopify-billing/__tests__/handleSubscriptionWebhook.integration.test.ts` for the `metadata.tier` enrichment.

What's NOT in scope:

- **A `Subscription` table** — explicitly rejected (Decision 2 / design doc). Do not add a model, do not add a migration.
- **`scheduledPlanTier` column + cancel-scheduled-downgrade mechanism** — the downgrade-queue hole. Real, but **#22's work** (Decision 7 / issue "Out of scope").
- **The upgrade-return handler and the downgrade-effecting ops job** — the **call sites** of `recordPlanChange`. **#22.** This issue ships the contract they call; it does **not** call `recordPlanChange` from anywhere yet. (If you find yourself wiring `recordPlanChange` into a route or worker, stop — that's #22.)
- **Plan & Billing settings UI** — #22.
- **Any change to `upgradeGrant` / the Credit Ledger** — the ledger stays pure credit math (Decision 3). The funnel does not touch it.
- **Any `Shop.planTier` mutation inside the funnel** — the orchestrator owns the overwrite (Decision 6).
- **A migration of any kind** — `action: String` + `metadata: Json?` already fit (AC: "No Prisma migration introduced").
- **An AuditLog viewer / query API** — this issue *writes* rows; reading them is elsewhere.

If you find yourself adding a Prisma model/migration, wiring a call site, touching the ledger, mutating `Shop`, or building `scheduledPlanTier`, **stop.** This issue is "the `recordPlanChange` funnel + the `subscription.activated` tier enrichment + their integration tests" — nothing else.

## Test cases — explicit, issue/design-doc-derived

### `recordPlanChange.integration.test.ts` — integration, real Postgres, write first

Setup: connect a `PrismaClient` to `TEST_DATABASE_URL`; `TRUNCATE … RESTART IDENTITY CASCADE` in `beforeEach`; seed a `Shop` via `makeShop` for a real `shopId`.

- **`trigger: "upgrade"`:** call `recordPlanChange({ db, shopId, fromTier: "STARTER", toTier: "GROWTH", fromSubscriptionId: "gid://…/old", toSubscriptionId: "gid://…/new", trigger: "upgrade" })`. Assert **exactly one** `AuditLog` row with `action === "subscription.plan_changed"`, `targetType === "AppSubscription"`, `targetId === "gid://…/new"` (the *new* subscription id), and `metadata` deep-equal to `{ fromTier: "STARTER", toTier: "GROWTH", fromSubscriptionId: "gid://…/old", toSubscriptionId: "gid://…/new", trigger: "upgrade" }`.
- **`trigger: "downgrade_effected"`:** same assertions with `fromTier: "GROWTH"`, `toTier: "STARTER"`, `trigger: "downgrade_effected"`. Confirm `trigger` round-trips so the row is distinguishable from an upgrade.
- **`trigger: "trial_activated"`:** same shape; assert the literal persists.
- **`fromSubscriptionId: null` is accepted and persisted as null:** call with `fromSubscriptionId: null`. Assert the JSON `metadata.fromSubscriptionId` is literally `null` (not absent, not the string `"null"`). This is the "first real subscription id was null on the prior record" path.
- **Writes exactly one row:** assert `count === 1` after a single call (no accidental double-write).
- **(Optional, recommended) Reads/mutates nothing on `Shop`:** assert the seeded `Shop` row is byte-for-byte unchanged after the call (the funnel must not touch `planTier` or `shopifySubscriptionId`).

### `handleSubscriptionWebhook.integration.test.ts` — extend existing

- **First paid activation carries `metadata.tier`:** in the existing first-paid-activation test (the one asserting the `subscription.activated` row), extend the audit assertion: the row's `metadata.tier` equals the shop's activated `planTier` (e.g. `"STARTER"`), and `metadata.source` is still `"app/app_subscriptions/update"`.
- **Trial-approval activation carries `metadata.tier`:** in the trial-approval test, the `subscription.activated` row's `metadata.tier` equals the activated `planTier`.
- **Do not regress** the existing PLAN_GRANT-fires-once / status-mirror / cancelled / past_due / renewed assertions — they must stay green.

### Cross-cutting

- No `console.log` in `recordPlanChange.ts` or the test files.
- TypeScript strict: zero `any`, zero `as unknown as X`. `trigger` is the exact 3-literal union, `fromTier`/`toTier` are `PlanTier` (imported from `@prisma/client`), not `string`.
- `recordPlanChange` is exported from `app/lib/shopify-billing/index.ts` (the barrel), and consumers would import it from there — not from the sibling file. Grep: `grep -rn "from \"./recordPlanChange\"\|from \"../recordPlanChange\"" app/ | grep -v "__tests__" | grep -v "shopify-billing/index.ts"` returns nothing (only the barrel and tests import the sibling directly).
- No new Prisma migration: `git status prisma/migrations/` shows nothing added; `prisma/schema.prisma` is unchanged.
- The funnel writes via `db.auditLog.create` only — never `update`/`delete` (append-only invariant). Grep `recordPlanChange.ts` for `.update(`/`.delete(` → nothing.

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout. **Strict mode on.** No `any`. No `as unknown as X`.
- `pnpm` is the package manager.
- All `subscription.*` audit actions originate in `app/lib/shopify-billing/` — the funnel lives here, not the ledger, not a route (Decision 3).
- Consumers import billing through `app/lib/shopify-billing/index.ts` exclusively (the barrel's header rule).
- `AuditLog` is append-only — `create` only.
- Integration tests run against the test Postgres (`TEST_DATABASE_URL`, default `…:5433/dropshelf_test`). Mock only AI/Shopify (neither is touched here).

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-50-record-plan-change-audit`
- Commit only on this branch. Never commit to `main`.
- PR title: `recordPlanChange + subscription.plan_changed audit event (#50)`. Body must include `Closes #50`, verification output, and the explicit statement that **no call site was wired** (the call sites are #22) and the contract is ready for #22 to consume.
- Open the PR via `gh pr create --base main --title "recordPlanChange + subscription.plan_changed audit event (#50)" --body-file <path>`. Do not merge.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:integration app/lib/shopify-billing/__tests__/recordPlanChange.integration.test.ts` — every case passes (all three triggers, the `fromSubscriptionId: null` case, the exactly-one-row case).
2. `pnpm test:integration app/lib/shopify-billing/__tests__/handleSubscriptionWebhook.integration.test.ts` — the extended `metadata.tier` assertions pass; nothing regressed.
3. `pnpm test:integration` — full integration suite green. (Per project memory, run with `AI_PROVIDER=mock` and `AI_PROVIDER_SHOPIFY_BIND=mock` — `bind=live` breaks integration tests. Note: BullMQ/R2 queue-test flakes are pre-existing — if you see them, verify against `main` before blaming this PR.)
4. `pnpm test:unit` — full unit suite green.
5. `pnpm typecheck` — clean (the `trigger` union + `PlanTier` typing compile; no `any`).
6. `pnpm lint` — passes; no `console.log`.
7. **TDD discipline check:** git history shows `recordPlanChange.integration.test.ts` committed **before** `recordPlanChange.ts`, and the first test commit fails for the right reason (function not implemented). Same for the webhook enrichment assertions (committed failing, then made green).
8. **No-migration check:** `git status` shows no file under `prisma/migrations/` and `prisma/schema.prisma` is unchanged.
9. **No-call-site check:** `grep -rn "recordPlanChange" app/routes/ worker/` returns nothing (the call sites are #22; this issue ships only the funnel + barrel export + tests).
10. Greps (must all return nothing):
    - `grep -rn "console.log" app/lib/shopify-billing/recordPlanChange.ts`
    - `grep -rn "\.update(\|\.delete(" app/lib/shopify-billing/recordPlanChange.ts` (append-only)
    - `grep -rn "model Subscription" prisma/schema.prisma` (no table was added)

Document every check in the PR description with output. Numbers, not adjectives.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:

- Did you run the `recordPlanChange` integration suite against real Postgres and **see with your own eyes** a `subscription.plan_changed` row land with the exact `metadata` shape — for each of the three `trigger` values?
- Did you query the row for the `fromSubscriptionId: null` case and confirm the JSON value is literally `null`, not the string `"null"` and not absent?
- Did you confirm the funnel writes **exactly one** `AuditLog` row and **does not** touch `Shop` (planTier/shopifySubscriptionId unchanged)?
- Did you extend the webhook test and watch the `subscription.activated` row carry `metadata.tier` matching the activated plan — in **both** activation branches (trial-approval AND first-paid)?
- Did you confirm you added **no Prisma migration** and **no `Subscription` table** (the design doc explicitly rejects it)?
- Did you confirm **no call site** was wired — `recordPlanChange` is exported from the barrel and tested, but not yet called from any route/worker (those are #22)?
- Would you bet $100 that #22 can `import { recordPlanChange } from "../shopify-billing"` and write a correct `subscription.plan_changed` row on a confirmed upgrade/downgrade without hand-rolling the audit write?

**This issue is the contract that prevents #22 from drifting.** If the `metadata` shape or the `trigger` union is wrong, #22 either can't distinguish an upgrade from a downgrade in the log, or it re-invents the audit write and the provenance fragments. No "should work" claims — query the rows.

## Deliverables

- A PR titled `recordPlanChange + subscription.plan_changed audit event (#50)` targeting `main` from the `issue-50-record-plan-change-audit` branch.
- Files added/changed:
    - `app/lib/shopify-billing/recordPlanChange.ts` — the funnel function + `RecordPlanChangeInput` type.
    - `app/lib/shopify-billing/index.ts` — export `recordPlanChange` + `RecordPlanChangeInput`.
    - `app/lib/shopify-billing/handleSubscriptionWebhook.ts` — `metadata: { …, tier: shop.planTier }` on both `subscription.activated` rows.
    - `app/lib/shopify-billing/__tests__/recordPlanChange.integration.test.ts` — new, every case.
    - `app/lib/shopify-billing/__tests__/handleSubscriptionWebhook.integration.test.ts` — extended `metadata.tier` assertions.
- PR body that includes:
    - Verification command output (items 1–10).
    - The final `subscription.plan_changed` `metadata` shape + the `trigger` union, with the queried row pasted as proof.
    - The decision to **omit `now`** from `RecordPlanChangeInput` (rely on `AuditLog.createdAt @default(now())`) — or, if you injected it, why.
    - The explicit statement that **no call site was wired** and the contract is ready for #22, plus the "Orchestrator contract" from the design doc restated so #22's author sees exactly what to call.
    - Confirmation: no migration, no `Subscription` table, ledger untouched, `Shop` not mutated by the funnel.
- Issue #50's acceptance criteria checkboxes ticked.

## When you're stuck

- **Where does the funnel live?** `app/lib/shopify-billing/recordPlanChange.ts` (Decision 3 — every `subscription.*` action originates in `shopify-billing/`). NOT the ledger, NOT a route.
- **Do I inject `now`?** The issue's `RecordPlanChangeInput` does not list it and `AuditLog.createdAt` defaults to `now()`. Recommend omitting it. If a test needs determinism on `createdAt`, assert presence/recency rather than an exact instant, or document the injection.
- **`metadata` typing** — Prisma's `Json?` accepts a plain object literal; build it as a typed const before the `create` so TypeScript checks the shape, then pass it. `fromSubscriptionId: null` is a valid JSON value — don't coerce it to a string or drop it.
- **Two `subscription.activated` write sites** — `handleActivation` writes the row in BOTH the trial-approval branch (≈line 138) and the first-paid branch (≈line 178). Enrich **both**. `shop.planTier` is non-null there (the early-return guard at ≈line 120).
- **Test DB not seeded / FK error** — seed a `Shop` with `makeShop(prisma, { … })` first so `shopId` is real; the truncate + RESTART IDENTITY in `beforeEach` mirrors the sibling tests.
- **`trigger` literal won't narrow** — declare it as `"upgrade" | "downgrade_effected" | "trial_activated"` on the interface field, not `string`. The union *is* the contract #22 codes against.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 8–12 bullets:
    - That this is a pure data-layer slice and **no call site is wired** here (#22 owns the call sites); the contract is the deliverable.
    - The `recordPlanChange` signature + the exact `AuditLog` row it writes (`action`/`targetType`/`targetId`/`metadata`), mirroring `skipTrial.ts`.
    - The `trigger` union and why it's load-bearing.
    - The two `subscription.activated` enrichment sites + that `shop.planTier` is non-null there.
    - The `now`-injection decision (recommend omit).
    - Why `AuditLog` not a `Subscription` table; why the funnel not the ledger (cite Decisions 2/3).
    - The barrel export.
    - The test plan: the new file's cases (3 triggers + null + one-row + Shop-untouched) and the webhook extension (tier on both branches).
    - The no-migration / no-Subscription-table / Shop-untouched invariants.
    - Any issue/design-doc ambiguity you spotted (e.g. whether `trial_activated` is reachable today — ship the literal regardless, it's the contract).
3. Wait for confirmation.
4. **Write `recordPlanChange.integration.test.ts` first.** Run it; confirm it fails for the right reason (function missing). Commit the failing test.
5. Implement `recordPlanChange.ts`; export from the barrel. Run the suite to green. Commit per logical chunk.
6. **Extend the webhook test** with the `metadata.tier` assertions; confirm they fail. Commit failing, then add `tier: shop.planTier` to both `subscription.activated` rows and make them green. Commit.
7. Run the full integration + unit suites, typecheck, lint. Run the no-migration / no-call-site / append-only greps.
8. Open the PR with the evidence (queried rows pasted, the contract restated for #22).
