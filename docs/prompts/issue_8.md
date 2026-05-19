You are implementing GitHub issue #8 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This is **the first strict-TDD exercise in the project**. Treat the discipline as load-bearing — every later billing-sensitive issue (#10, #22, #27) reads from this module and trusts its math. Do not cut corners.

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. **Re-read the `tdd:strict` workflow section carefully.**
2. The issue: run `gh issue view 8 -R Horlarmeday/dropshelf`. Read the full body — the `## TDD plan` section enumerates the test file layout and the key cases.
3. `docs/prd-mvp.md` — **the entire "Testing Decisions" section**, then specifically §"Modules covered by tests → Credit Ledger" and §"Modules covered by tests → Pricing & Plans config".
4. `docs/prd-mvp.md` — §"Modules to build → Pure domain logic → Credit Ledger" for the public interface (`applyTransaction`, `computeBalance`, `previewOverage`, `monthlyReset`, `upgradeGrant`, `welcomeGrant`).
5. `docs/prd-mvp.md` — §"Trial / billing flow" to understand the flow that calls `welcomeGrant` and the difference between trial-start and first-charge.
6. `docs/prd-mvp.md` — §"Sustainable Unit Economics" in the executive summary (cross-referenced) and the plan tier specifics: Starter ($49 / 500 credits / $0.15 overage), Growth ($129 / 2000 credits / $0.09 overage), Scale ($249 / 5000 credits / $0.07 overage).
7. `docs/adr/0001-*.md` — credits are the sole usage cap. No variant cap, no per-shop cap beyond credits.
8. `docs/adr/0007-*.md` — trial unlocks welcome credits only; plan allotment unlocks on first successful charge. This decision shapes `welcomeGrant` vs `PLAN_GRANT` timing.
9. `docs/data-model.md` — the `CreditTransaction` and `Shop` (specifically `creditBalanceCache`) entities. Confirm column names, enum values, and the append-only constraint.
10. Confirm issues #2 and #6 are merged. This issue depends on the test harness (#2), the Prisma schema (#6), and the factory functions (#6's `app/lib/test/factories.ts`).

## Band

Issue #8 is labeled `tdd:strict`. Follow the `tdd:strict` workflow in `AGENTS.md` **exactly**:

1. Read the TDD plan + PRD sections.
2. **Write every test file first.** Cover every case the TDD plan lists. Add the edge cases the PRD implies (boundary conditions, illegal inputs, idempotency on retry).
3. **Run the tests.** Confirm they all fail with the same reason: "the module doesn't exist yet" or "the function doesn't exist yet." If any test passes before implementation, the test is wrong — fix the test.
4. Implement the simplest code that turns the tests green. No premature abstraction. No code beyond what tests require.
5. Refactor with tests as a safety net. Rename for clarity, extract helpers only when there's duplication a test enforces.
6. **Do not add features the tests don't require.** If you think something is needed but no test covers it, add the test first.

**Pure module rule:** Credit Ledger has **no I/O of its own**. All Prisma access goes through a thin repository interface (e.g., `CreditTransactionRepository`) that's easily faked in tests or backed by Prisma in production. The pure math lives in the ledger module; the repository is the only seam where DB reality enters.

Two acceptable test strategies — pick one and document the choice:
- **Strategy A (recommended):** the ledger module accepts a repository interface as a constructor parameter / function argument. Tests inject an in-memory fake repository. The module is 100% pure given a fake.
- **Strategy B:** the ledger module's tests use the real Prisma client against the test Postgres from #2's harness. Slower but exercises real SQL constraints (append-only enforcement at the DB layer if you went that route in #6).

Strategy A is what `tdd:strict` calls for. Strategy B is acceptable for a subset of tests that specifically verify DB-level invariants (append-only constraint, transactional balance updates). **Use A for the bulk; use B only where DB semantics are the thing under test.**

## Scope of this issue (don't exceed it)

What's in scope:

**Pricing & Plans config module** at `app/lib/pricing/plans.ts`:
- A single, statically-typed plan registry with three tiers: `STARTER`, `GROWTH`, `SCALE`.
- Per tier: `monthlyPriceCents`, `monthlyCreditAllotment`, `overageRateCents`, `trialDays`, `welcomeCreditCount`.
- Numbers from the PRD (cents are integers — no floats anywhere):
  - Starter: `monthlyPriceCents: 4900`, `monthlyCreditAllotment: 500`, `overageRateCents: 15` (per photo, in cents).
  - Growth: `monthlyPriceCents: 12900`, `monthlyCreditAllotment: 2000`, `overageRateCents: 9`.
  - Scale: `monthlyPriceCents: 24900`, `monthlyCreditAllotment: 5000`, `overageRateCents: 7`.
  - Trial constants: `trialDays: 7`, `welcomeCreditCount: 10` — these are platform-wide, not per-tier.
- A `getPlan(tier: PlanTier): PlanConfig` lookup function with exhaustiveness over the enum.
- Tests at `app/lib/pricing/__tests__/plans.test.ts` that lock every constant — a typo in any number must fail a test.

**Credit Ledger module** at `app/lib/credit-ledger/index.ts` (split into files as the test layout below implies):
- Public interface (functions, not a class — keep it functional):
  - `applyTransaction(repo, input) → Promise<CreditTransaction>` — append-only write of one row; updates `Shop.creditBalanceCache` in the same transaction.
  - `computeBalance(repo, shopId) → Promise<number>` — `SUM(delta)` over all `CreditTransaction` rows for the shop.
  - `previewOverage(repo, shopId, photosToProcess) → Promise<{ withinAllotment: number, overagePhotos: number, overageCostCents: number }>` — projects a pending pipeline's cost against the current balance.
  - `welcomeGrant(repo, shopId) → Promise<CreditTransaction | null>` — issues `+10` once per subscription approval; idempotent on retry; returns `null` if already granted.
  - `upgradeGrant(repo, shopId, fromTier, toTier) → Promise<CreditTransaction>` — grants the *difference* (`toTier.monthlyCreditAllotment - fromTier.monthlyCreditAllotment`), never the full new allotment.
  - `monthlyReset(repo, shopId, tier) → Promise<{ expiration: CreditTransaction, planGrant: CreditTransaction }>` — produces an `EXPIRATION` row (negative delta zeroing out leftover) plus a `PLAN_GRANT` row (positive delta for new period). Idempotent within the same period.
  - `applyGoodwillGrant(repo, shopId, deltaCredits, reason) → Promise<CreditTransaction>` — enforces the 25-credit-per-quarter goodwill cap; rejects with a typed error past the cap.

- `CreditTransaction.reason` enum — all six values exercised: `WELCOME_GRANT`, `PLAN_GRANT`, `OVERAGE_GRANT`, `BG_REMOVAL_DEBIT`, `REFUND`, `EXPIRATION`. Confirm the names match `docs/data-model.md`.

- `CreditBalanceCache` reconciliation: `Shop.creditBalanceCache` always equals `computeBalance(shopId)` after any `applyTransaction` call. Tests must assert this invariant — a cache drift is a bug.

- Append-only: any code path that UPDATEs an existing `CreditTransaction` is a bug. Tests must catch this. If #6 enforced append-only at the DB level (revoked UPDATE), one test exercises the constraint by attempting an UPDATE and asserting it throws. If #6 enforced application-level, one test asserts the module has no UPDATE code path.

**Repository interface** at `app/lib/credit-ledger/repository.ts`:
- `CreditTransactionRepository` interface with the minimal surface the ledger needs: `insertTransaction`, `listForShop`, `readBalanceCache`, `writeBalanceCache`, `lockShopForUpdate`.
- A `PrismaCreditTransactionRepository` implementation backed by the real Prisma client.
- An `InMemoryCreditTransactionRepository` test double used by the pure ledger tests.

**Test files** (write these first, all of them, before any implementation):
- `app/lib/pricing/__tests__/plans.test.ts`
- `app/lib/credit-ledger/__tests__/applyTransaction.test.ts`
- `app/lib/credit-ledger/__tests__/computeBalance.test.ts`
- `app/lib/credit-ledger/__tests__/welcomeGrant.test.ts`
- `app/lib/credit-ledger/__tests__/upgradeGrant.test.ts`
- `app/lib/credit-ledger/__tests__/monthlyReset.test.ts`
- `app/lib/credit-ledger/__tests__/previewOverage.test.ts`
- `app/lib/credit-ledger/__tests__/goodwillCap.test.ts`
- `app/lib/credit-ledger/__tests__/balanceCacheInvariant.test.ts` — dedicated tests asserting the cache always matches the live aggregate
- `app/lib/credit-ledger/__tests__/appendOnly.test.ts` — dedicated tests asserting no UPDATE path exists
- `app/lib/credit-ledger/__tests__/repository.integration.test.ts` — Strategy B tests against real Prisma + test Postgres, covering: append-only DB constraint (if applicable), transactional balance update (no torn state on concurrent writes), enum value persistence

What's NOT in scope:
- Shopify Billing API integration — that's #10 and #22. The ledger doesn't call Shopify; it just records what happened.
- Daily overage aggregation into `appUsageRecordCreate` — that's #27. The ledger records overage debits; the ops job rolls them up daily.
- The actual debiting of `BG_REMOVAL_DEBIT` from pipeline workers — that's #13/#15. The ledger exposes the function; the worker calls it.
- UI surfaces (Plan & Billing settings, balance progress bar) — that's #22.
- Audit log writes — that's #29. The ledger writes only `CreditTransaction` rows; non-financial mutable actions go elsewhere.

If you find yourself integrating with Shopify or writing pipeline code, stop. **This module is single-source-of-truth billing math, nothing else.**

## Test cases — explicit, PRD-derived

The TDD plan in the issue lists these. They're reproduced here with concrete numbers so you can write them as assertions. **Every test case below must be a real test in the appropriate file. Do not skip any.**

### `welcomeGrant`
- Calling `welcomeGrant(shopId)` writes exactly one `CreditTransaction` with `delta: +10`, `reason: WELCOME_GRANT`. Balance after = 10.
- Calling `welcomeGrant(shopId)` a second time for the same shop returns `null`, writes no new row, and balance stays at 10. (Shopify retries the post-approval callback; idempotency is mandatory.)
- Two different shops each get their own `WELCOME_GRANT` row independently.
- The transaction's `createdAt` is set; no `updatedAt` exists (append-only).

### `upgradeGrant`
- Starter (500) → Growth (2000): writes one `CreditTransaction` with `delta: +1500`, `reason: PLAN_GRANT`. **Not +2000.** This is the headline test of this module.
- Growth (2000) → Scale (5000): writes `delta: +3000`.
- Starter (500) → Scale (5000): writes `delta: +4500`.
- A downgrade attempt via `upgradeGrant` (e.g., Growth → Starter) throws a typed error — downgrades are queued for next cycle and don't go through this function.
- An upgrade to the same tier throws or is a no-op (pick one; the PRD doesn't specify — pick no-op and document).

### `monthlyReset`
- Shop on Starter with 250 leftover credits at period end: produces an `EXPIRATION` row with `delta: -250` and a `PLAN_GRANT` row with `delta: +500`. Final balance = 500.
- Shop with 0 leftover credits: `EXPIRATION` is `delta: 0` (still recorded for auditability) **or** is skipped entirely. Pick one — recording with `delta: 0` is more auditable; document the choice.
- Shop with overage debits (negative balance not possible because billing prevents it, but) with leftover 800 on Starter: `EXPIRATION` zeroes the leftover; `PLAN_GRANT` adds the new 500.
- Idempotency: calling `monthlyReset` twice for the same shop in the same billing period produces no new rows on the second call.
- The pair of writes is transactional — if either fails, neither persists. Test this with the integration repository.

### `computeBalance`
- After `welcomeGrant + 10` then debit `-3` then debit `-2`: balance = 5.
- After `monthlyReset` (Starter, 250 leftover): balance = 500.
- After `upgradeGrant Starter → Growth` (starting from 500): balance = 2000.
- For a shop with no transactions: balance = 0.
- Cache invariant: after every `applyTransaction`, `Shop.creditBalanceCache` matches the recomputed sum exactly. Plant a desync by writing a fake cache value, run `applyTransaction`, confirm the cache is correctly overwritten (not blindly trusted).

### `previewOverage`
- Shop with 100 credits remaining, asked to preview 50 photos on Starter: `withinAllotment: 50, overagePhotos: 0, overageCostCents: 0`.
- Shop with 100 credits remaining, asked to preview 150 photos on Starter: `withinAllotment: 100, overagePhotos: 50, overageCostCents: 750` (50 × 15¢).
- Shop with 0 credits remaining on Growth: 200-photo preview → `overageCostCents: 1800` (200 × 9¢).
- Shop with 0 credits remaining on Scale: 500-photo preview → `overageCostCents: 3500` (500 × 7¢).
- Edge case: photos = 0 → all zeros.
- Edge case: negative photo count → throws a typed error.

### Goodwill cap (`applyGoodwillGrant`)
- First call in a quarter: `+10` credits allowed; row written with `reason: OVERAGE_GRANT` (or a dedicated goodwill reason if `docs/data-model.md` documents one — check; if not, use `OVERAGE_GRANT` and document).
- Cumulative within quarter: `+10`, `+10`, `+5` (total 25) all allowed.
- Cumulative `+10, +10, +6` (total 26) → the 26th credit attempt rejects with a typed error naming "goodwill cap of 25/quarter exceeded".
- New quarter (e.g., write a transaction with `createdAt` in the previous quarter): cap resets; another 25 allowed.
- Quarter boundary edge case: a transaction at exactly the quarter boundary (e.g., Apr 1 00:00:00) — define which quarter it belongs to and test it.

### Append-only & cache reconciliation (cross-cutting)
- Attempting to update an existing `CreditTransaction` via the repository throws (DB constraint if applicable, application guard otherwise).
- After 10 random `applyTransaction` calls on a fake repo, `computeBalance(shopId)` equals `SUM(delta)` for that shop.
- Concurrent `applyTransaction` calls don't tear the balance — covered by the integration test using `lockShopForUpdate` (or `SELECT ... FOR UPDATE`).

### Pricing & Plans
- `getPlan('STARTER').monthlyPriceCents === 4900`.
- `getPlan('STARTER').monthlyCreditAllotment === 500`.
- `getPlan('STARTER').overageRateCents === 15`.
- Same shape of test for Growth and Scale.
- `getPlan('STARTER').trialDays === 7` and `welcomeCreditCount === 10`.
- `getPlan` is exhaustive over the `PlanTier` enum — adding a new tier without updating the registry must fail TypeScript compilation, not a runtime test.

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout. **Strict mode on.** No `any`. Money is `number` in integer cents — no `Decimal`, no floats.
- Functions over classes. The ledger is a collection of pure functions taking a repository. No singletons.
- The ledger module never imports `@prisma/client` directly. Only the `PrismaCreditTransactionRepository` does.
- No `console.log`. Use the structured logger from #7 if you need to log; tests assert on logger calls if logging is part of behavior.
- Test framework: Vitest from #2.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-8-credit-ledger-module-pure-fully-unit-tested-pricing-plans-config`
- Commit only on this branch. Never commit to `main`.
- When done, push and open the PR with `gh pr create --base main --title "Credit Ledger module (pure, fully unit-tested) + Pricing & Plans config (#8)" --body-file <path-to-pr-body>`. The PR body must include `Closes #8`.
- Do not merge the PR yourself — the human reviews and merges.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:unit app/lib/pricing` — every plan-config test passes.
2. `pnpm test:unit app/lib/credit-ledger` — every ledger test passes against the in-memory repository.
3. `pnpm test:integration app/lib/credit-ledger/__tests__/repository.integration.test.ts` — the integration tests pass against real Postgres from #2's harness.
4. Run the full `pnpm test:unit` and `pnpm test:integration` suites — nothing else broke.
5. Open the test files and verify by hand:
   - Every test case enumerated above is present.
   - Money math is in integer cents everywhere (grep for `\.\d` to spot accidental decimals).
   - No `any` in the module or test code.
6. Code coverage of the ledger module ≥ 95% (line coverage). If a branch is uncovered, write the test. The pure module's coverage should approach 100%.
7. TypeScript: `pnpm typecheck` is clean. Strict mode, no `// @ts-ignore`, no `as any`.
8. `grep -r "@prisma/client" app/lib/credit-ledger/index.ts app/lib/credit-ledger/*.ts | grep -v repository` — returns nothing. The ledger itself does not import Prisma.
9. Lint passes; planted `console.log` is caught.
10. **TDD discipline check:** the git history on your branch shows test commits *before* implementation commits. If you wrote tests + implementation in one commit, that's a sign you skipped the red phase. Reset and re-do if so. The branch's commit log is part of the deliverable.

Document every check in the PR description with output. Numbers, not adjectives.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:
- Did every test pass on the first run after implementation, or did you re-fix bugs the tests caught? (Bugs caught are good — that's the point.)
- Did you confirm `Shop.creditBalanceCache` matches `SUM(delta)` after every code path?
- Did you confirm the append-only invariant by attempting an UPDATE and observing rejection?
- Did you confirm `upgradeGrant` writes the *difference*, not the new allotment, with `expect(balance).toBe(2000)` after Starter (500) → Growth?
- Would you bet $100 that #10 (Onboarding + Billing wrapper) can call `welcomeGrant`, `upgradeGrant`, and `monthlyReset` without modification?

**This module is the single source of truth for billing math.** If it's wrong, every later issue that uses it is wrong. No "should work" claims.

## Deliverables

- A PR titled `Credit Ledger module (pure, fully unit-tested) + Pricing & Plans config (#8)` targeting `main` from the `issue-8-credit-ledger-module-pure-fully-unit-tested-pricing-plans-config` branch.
- Files added/changed:
  - `app/lib/pricing/plans.ts` — plan registry + `getPlan`.
  - `app/lib/pricing/types.ts` — `PlanTier`, `PlanConfig` types.
  - `app/lib/pricing/__tests__/plans.test.ts`.
  - `app/lib/credit-ledger/index.ts` — public re-exports.
  - `app/lib/credit-ledger/applyTransaction.ts`, `computeBalance.ts`, `welcomeGrant.ts`, `upgradeGrant.ts`, `monthlyReset.ts`, `previewOverage.ts`, `goodwillCap.ts`.
  - `app/lib/credit-ledger/repository.ts` — interface + Prisma impl + in-memory test double.
  - `app/lib/credit-ledger/errors.ts` — typed errors (e.g., `GoodwillCapExceededError`, `IllegalDowngradeError`).
  - All test files listed above.
- PR body that includes:
  - Verification command output (items 1–10 — especially #10, the commit-log discipline check).
  - The strategy chosen (A vs B mix) with reasoning.
  - The append-only enforcement choice (DB vs application) — should already match #6's choice; flag if they diverge.
  - Code coverage report excerpt.
  - One-paragraph summary of any PRD ambiguity you resolved and how.
- Issue #8's acceptance criteria checkboxes ticked.

## When you're stuck

- `docs/data-model.md` and the PRD disagree on a field name → ADR wins; `docs/data-model.md` second; PRD third. Flag the discrepancy in the PR.
- A PRD test case is ambiguous on the expected number → calculate from PRD constants and document. Do not guess.
- A test case feels redundant → keep it. Redundant tests catch bugs you didn't expect. Brittle tests fail on unrelated changes; redundant ones don't.
- You're tempted to skip writing a test for "obvious" code (e.g., `getPlan('STARTER').monthlyPriceCents === 4900`) → don't. A typo in a plan price is a money bug; the test is the only thing standing between you and that typo.
- A test you wrote per the TDD plan can't be made to pass without violating an ADR → stop, comment on issue #8, ask for direction.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 10–15 bullets:
   - The full test file list with the case count per file.
   - The repository interface signatures.
   - The public ledger function signatures.
   - The Strategy A vs B split (which tests use the in-memory repo, which use the real Prisma repo).
   - Any PRD ambiguity you spotted and how you plan to resolve it.
   - The append-only enforcement choice (cross-checked with #6).
   - The `monthlyReset` zero-leftover decision (skip the EXPIRATION row vs record `delta: 0`).
3. Wait for confirmation.
4. **Write every test file first.** Run the suite. Confirm every test fails for the right reason ("module/function not found"). Commit the tests.
5. Implement until green. Commit per logical unit (e.g., one function per commit). Refactor with tests as safety net.
6. Verify, open the PR.
