You are implementing GitHub issue #9 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

This is the **second `tdd:strict` exercise** in the project — after #8 (Credit Ledger). The Drop State Machine is the spine the entire pipeline rotates around: every wizard step (#11, #12, #13, #16, #17, #18, #20), every webhook that can mutate Drop scope (#24), the SSE channel (#16), and the ops queue's archival job (#27) all read the rules this module defines. Bugs here surface as "the wizard skipped a step" or "scope changed mid-upload" in production. Do not cut corners.

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it. **Re-read the `tdd:strict` workflow section carefully.**
2. The issue: run `gh issue view 9 -R Horlarmeday/dropshelf`. Read the full body — the `## TDD plan` section enumerates the test file layout and the key cases.
3. `CONTEXT.md` — **the entire "Data Model" section**, specifically the 6-state `Drop` machine summary and the "Review Needed is derived from Binding states, not a DB state" rule.
4. `docs/prd-mvp.md` — §"State machine summary" (the two ASCII diagrams: Drop transitions AND Asset pipeline transitions). The Asset pipeline machine is the second deliverable in this issue, alongside the Drop machine.
5. `docs/prd-mvp.md` — §"Modules to build → Pure domain logic → Drop State Machine" for the public interface (`canTransition`, `transition`, `derivedNeedsReview`, `IllegalTransitionError`).
6. `docs/prd-mvp.md` — §"Modules covered by tests → Drop State Machine" — the test obligations.
7. `docs/data-model.md` — the `Drop`, `Asset`, and `Binding` models. Confirm:
   - The `DropState` enum has exactly six values: `DRAFT`, `SCOPED`, `UPLOADING`, `PROCESSING`, `COMPLETED`, `ARCHIVED`. No `REVIEW` value.
   - The `AssetPipelineStatus` enum: `PENDING_UPLOAD`, `UPLOADED`, `BG_REMOVING`, `BG_REMOVED`, `CLASSIFYING`, `CLASSIFIED`, `BINDING_TO_SHOPIFY`, `BOUND`, `REJECTED`, `FAILED`.
   - The `BindingReviewState` enum: `AUTO_BOUND`, `PENDING_REVIEW`, `ACCEPTED`, `CORRECTED`, `REJECTED`.
   - The derivation comment on `Drop`: `needsReview = Drop.state == PROCESSING AND exists Binding(dropId, reviewState=PENDING_REVIEW)`.
8. `docs/adr/0001-credits-as-sole-usage-cap.md` — credits are the only usage cap. The Drop machine has no "out of credits" branch; that's enforced at the pipeline-worker layer, not here.
9. `app/lib/drop-state.ts` — the stub file. The implementation replaces it; the path on disk should expand into the `app/lib/drop-state/` directory layout described below.
10. `app/lib/credit-ledger/` — the shape of the sibling pure module. Mirror its repository/test-double pattern *only where applicable*; the Drop machine has **no I/O at all**, not even via a repository, so the parallel is structural (functions over classes, errors as typed classes), not literal.
11. Confirm issue #6 (Prisma schema + migration) is merged. The Prisma-generated enums (`DropState`, `AssetPipelineStatus`, `BindingReviewState`) are the types this module operates on — do not redeclare them.

## Band

Issue #9 is labeled `tdd:strict`. Follow the `tdd:strict` workflow in `AGENTS.md` **exactly**:

1. Read the TDD plan + the PRD/CONTEXT state machine sections.
2. **Write every test file first.** Cover every case the TDD plan lists. Add the edge cases the PRD/CONTEXT implies (every illegal transition pair, both boundary conditions of the scope-lock guard, the derived-vs-DB rule for "Review Needed").
3. **Run the tests.** Confirm they all fail with the same reason: "the function doesn't exist yet" or "module not found." If any test passes before implementation, the test is wrong — fix the test.
4. Implement the simplest code that turns the tests green. Pure functions, no I/O, no classes for the state itself.
5. Refactor with tests as a safety net. Extract a transition table only when duplication a test enforces makes it natural.
6. **Do not add features the tests don't require.** No "ARCHIVED → DRAFT to restore" convenience. No "RESET" event. No persistence helpers. The pure module ends at the state edge.

**Pure module rule:** the Drop State Machine has **no I/O whatsoever**. No Prisma imports. No date helpers that read `Date.now()` outside of pure functions taking `now` as a parameter. No logger. No event bus. The module is `(state, event, ctx) → newState | throw`. If you need wall-clock time (e.g., for the 30-day inactivity rule that gates `COMPLETED → ARCHIVED`), pass `now: Date` in as a parameter — never read the system clock inside the module. Callers thread `new Date()` in from the route/worker.

## Scope of this issue (don't exceed it)

What's in scope:

**Drop State Machine** at `app/lib/drop-state/` (replace the existing `app/lib/drop-state.ts` stub; expand into a directory):

- Public interface (functions, not a class — keep it functional):
  - `canTransition(from: DropState, to: DropState, ctx: DropTransitionContext): boolean` — pure predicate. Returns `true` iff (1) the edge is in the legal-transition table AND (2) every guard for that edge passes given `ctx`.
  - `transition(drop: DropLike, event: DropEvent, ctx: DropTransitionContext): DropState` — returns the new state. Throws `IllegalTransitionError` if the edge is illegal or a guard fails. Does NOT mutate the input.
  - `derivedNeedsReview(drop: DropLike, bindings: BindingLike[]): boolean` — pure derivation. Returns `true` iff `drop.state === PROCESSING` AND at least one binding has `reviewState === PENDING_REVIEW`. No other state can be "needs review."
  - `assertScopeMutationAllowed(drop: DropLike, assets: AssetLike[]): void` — throws `ScopeLockedError` if any asset in the list is at or past `UPLOADED`. Used by the wizard's scope-editing routes; pure, no I/O.
  - Asset pipeline machine equivalents: `canTransitionAsset(from, to, ctx)`, `transitionAsset(asset, event, ctx)`. Same `IllegalTransitionError` shape (different module-level table).

- Typed errors at `app/lib/drop-state/errors.ts`:
  - `IllegalTransitionError extends Error` — fields: `from`, `to`, `reason: string` (the explanation). `name === 'IllegalTransitionError'` so callers can `instanceof`-check.
  - `ScopeLockedError extends Error` — fields: `dropId`, `lockedByAssetIds: string[]`. Thrown by `assertScopeMutationAllowed` and by the `SCOPED → DRAFT`-style attempt (illegal anyway, but the scope-lock guard fires first to give a better error).

- Types and event vocabulary at `app/lib/drop-state/types.ts`:
  - `DropEvent` — discriminated union: `{ kind: 'LOCK_SCOPE' } | { kind: 'MINT_FIRST_PRESIGN' } | { kind: 'PROCESS_REQUESTED' } | { kind: 'ALL_UPLOADS_DONE' } | { kind: 'ADD_MORE_PHOTOS' } | { kind: 'PIPELINE_DRAINED' } | { kind: 'ARCHIVE' }`. The event is the *what happened*; the resulting state is computed from `(currentState, event, ctx)`.
  - `AssetPipelineEvent` — discriminated union for the asset machine: `{ kind: 'UPLOAD_COMPLETE' } | { kind: 'BG_REMOVAL_STARTED' } | { kind: 'BG_REMOVAL_DONE' } | { kind: 'CLASSIFY_STARTED' } | { kind: 'CLASSIFY_DONE' } | { kind: 'BIND_STARTED' } | { kind: 'BIND_DONE' } | { kind: 'MERCHANT_REJECTED' } | { kind: 'PERMANENT_FAILURE' }`.
  - `DropTransitionContext` — `{ now: Date; assets: AssetLike[]; bindings: BindingLike[] }`. Threaded by callers; the module never constructs one itself.
  - `DropLike`, `AssetLike`, `BindingLike` — minimal structural types over the Prisma rows, importing only the enum types from `@prisma/client` (the enums are types, not runtime values — verify with `import type` syntax that no JS is emitted into this module).

**Legal transitions — Drop machine** (every other pair is illegal):

```
DRAFT      → SCOPED       on LOCK_SCOPE          (no guards; scope persistence is the caller's job)
SCOPED     → UPLOADING    on MINT_FIRST_PRESIGN  (no guards)
UPLOADING  → PROCESSING   on PROCESS_REQUESTED OR ALL_UPLOADS_DONE   (no guards beyond at least one asset existing — verify in ctx.assets.length > 0)
PROCESSING → UPLOADING    on ADD_MORE_PHOTOS     (backward edge; allowed regardless of how many uploads completed; never allowed once Drop has reached COMPLETED)
PROCESSING → COMPLETED    on PIPELINE_DRAINED    (guards: every asset is in BOUND, REJECTED, or FAILED; AND no binding has reviewState === PENDING_REVIEW)
COMPLETED  → ARCHIVED     on ARCHIVE             (guard: ctx.now - drop.updatedAt >= 30 days, OR the event carries an explicit `merchantInitiated: true` flag — extend DropEvent to support this)
```

Notes:
- `DRAFT → UPLOADING` directly is **illegal** even though the wizard might appear linear; scope must lock first.
- `COMPLETED → UPLOADING` is illegal — once a Drop is COMPLETED, adding more photos requires a new Drop. The PRD says "PROCESSING → UPLOADING ... allowed until COMPLETED"; tests must enforce that "until" is exclusive.
- `ARCHIVED → *` is illegal — archived Drops are terminal at MVP.
- The full illegal-transition matrix is 6 × 6 = 36 pairs; legal edges are 6; so 30 illegal pairs (including self-loops `DRAFT → DRAFT`, which are illegal — no event in this vocabulary makes them legal). Test every one of the 30, either explicitly or via a generated matrix using `it.each`.

**Legal transitions — Asset pipeline machine** (every other pair is illegal):

```
PENDING_UPLOAD     → UPLOADED            on UPLOAD_COMPLETE
UPLOADED           → BG_REMOVING         on BG_REMOVAL_STARTED
BG_REMOVING        → BG_REMOVED          on BG_REMOVAL_DONE
BG_REMOVING        → FAILED              on PERMANENT_FAILURE
BG_REMOVED         → CLASSIFYING         on CLASSIFY_STARTED
CLASSIFYING        → CLASSIFIED          on CLASSIFY_DONE
CLASSIFYING        → FAILED              on PERMANENT_FAILURE
CLASSIFIED         → BINDING_TO_SHOPIFY  on BIND_STARTED
CLASSIFIED         → REJECTED            on MERCHANT_REJECTED
BINDING_TO_SHOPIFY → BOUND               on BIND_DONE
BINDING_TO_SHOPIFY → FAILED              on PERMANENT_FAILURE
*                  → FAILED              on PERMANENT_FAILURE   (any non-terminal state can fail; BOUND/REJECTED/FAILED are terminal)
```

Notes:
- `BOUND`, `REJECTED`, `FAILED` are terminal. Tests must confirm no event resurrects a terminal asset.
- `PERMANENT_FAILURE` is the only "from-anywhere" event; tests must confirm `BOUND → FAILED` is still illegal (terminal beats from-anywhere).
- `MERCHANT_REJECTED` only applies post-classification (from `CLASSIFIED`); tests must confirm rejecting mid-classify or mid-binding is illegal (the Review Queue surfaces rejections at the classify-confidence step).

**Test files** (write these first, all of them, before any implementation):

- `app/lib/drop-state/__tests__/canTransition.test.ts` — every legal Drop edge accepted; every illegal pair rejected (use `it.each` over the 30 illegal pairs).
- `app/lib/drop-state/__tests__/transition.test.ts` — `transition` returns the new state for legal edges; throws `IllegalTransitionError` for illegal edges. Error fields populated correctly. Input `Drop` is not mutated.
- `app/lib/drop-state/__tests__/guards.test.ts` — scope-lock guard, "no PENDING_REVIEW bindings on PROCESSING → COMPLETED" guard, 30-day-inactivity guard for ARCHIVE, "at least one asset" guard for UPLOADING → PROCESSING.
- `app/lib/drop-state/__tests__/reviewNeeded.test.ts` — derivation truthtable: `(dropState, hasPendingReview) → expected`. Eight rows (6 states × hasPending T/F, minus the impossible "no Drop" state).
- `app/lib/drop-state/__tests__/scopeLock.test.ts` — `assertScopeMutationAllowed` accepts an empty assets list; accepts a list with only `PENDING_UPLOAD` assets; throws when any asset is at or past `UPLOADED`; the error's `lockedByAssetIds` lists every blocking asset, not just the first.
- `app/lib/drop-state/__tests__/assetPipeline.canTransition.test.ts` — every legal asset edge; every illegal pair (generated matrix is fine).
- `app/lib/drop-state/__tests__/assetPipeline.transition.test.ts` — `transitionAsset` round-trip on the happy path: `PENDING_UPLOAD → UPLOADED → BG_REMOVING → BG_REMOVED → CLASSIFYING → CLASSIFIED → BINDING_TO_SHOPIFY → BOUND`. Plus the failure branches (`MERCHANT_REJECTED`, `PERMANENT_FAILURE` from each non-terminal state).
- `app/lib/drop-state/__tests__/noEnumDrift.test.ts` — a guard test that imports the Prisma-generated `DropState`, `AssetPipelineStatus`, and `BindingReviewState` enums and asserts the transition tables in this module reference *exactly* those values. If someone adds a 7th `DropState` value (e.g., the forbidden `REVIEW`) without updating the table, this test fails.

What's NOT in scope:

- Persisting state changes — that's the caller's job. The Drop machine returns the new state; the route/worker calls `prisma.drop.update`.
- Side effects on transition — no AuditLog write, no SSE emit, no email. The caller orchestrates these. `transition` is pure.
- The wizard's UI logic — that's #11, #12, #16, #20.
- Computing whether a Drop *should* transition (e.g., polling for `ALL_UPLOADS_DONE`) — the caller observes the world and constructs the right event. The machine only validates and applies.
- The pipeline worker's actual pipeline progression — that's #13, #15. The asset machine here is the rule set; the worker is the executor.
- Adding the `merchantInitiated` flag to a real `ARCHIVE` button in the UI — that's #20 (Drop list home view) and later the ops job (#27). This issue defines the rule; consumers wire the UI.

If you find yourself reaching for Prisma, the logger, fetch, fs, or `Date.now()` inside the module, stop. **This module is pure functions and typed errors; nothing else.**

## Test cases — explicit, PRD-derived

The TDD plan in the issue lists these. They're reproduced here with concrete assertions. **Every test case below must be a real test in the appropriate file. Do not skip any.**

### `canTransition` — Drop machine

- All six legal edges return `true` with a valid `ctx`. Enumerate explicitly:
  - `canTransition('DRAFT', 'SCOPED', validCtx) === true`
  - `canTransition('SCOPED', 'UPLOADING', validCtx) === true`
  - `canTransition('UPLOADING', 'PROCESSING', { ...validCtx, assets: [oneAsset] }) === true`
  - `canTransition('PROCESSING', 'UPLOADING', validCtx) === true`
  - `canTransition('PROCESSING', 'COMPLETED', { ...validCtx, assets: allTerminal, bindings: noneArePending }) === true`
  - `canTransition('COMPLETED', 'ARCHIVED', { ...validCtx, now: thirtyOneDaysAfterUpdatedAt }) === true`
- All 30 illegal pairs return `false`. Use `it.each` over the cartesian product minus the legal six.
- Self-loops (`DRAFT → DRAFT`, etc.) all return `false`.

### `transition` — Drop machine

- For each legal edge: calling `transition(drop, event, ctx)` returns the expected new state and does NOT mutate the input `drop` object (`Object.freeze(drop)` in the test before calling, or deep-clone and compare).
- For each illegal edge: throws `IllegalTransitionError` with `from`, `to`, and a non-empty `reason` string. The `reason` must name *why* (e.g., "no legal transition", "scope is locked", "pending reviews remain", "drop is not old enough to archive").
- The error is `instanceof IllegalTransitionError` AND `instanceof Error`.

### Guards

- **Scope-lock guard on `DRAFT → SCOPED`:** legal regardless of assets, because no assets exist yet.
- **Scope mutation post-upload:** `assertScopeMutationAllowed` throws `ScopeLockedError` when any asset is at `UPLOADED`, `BG_REMOVING`, `BG_REMOVED`, `CLASSIFYING`, `CLASSIFIED`, `BINDING_TO_SHOPIFY`, or `BOUND`. Pre-upload (`PENDING_UPLOAD`) is the only state that does NOT lock scope.
- **`UPLOADING → PROCESSING` requires at least one asset:** ctx with `assets: []` causes the transition to be rejected (no point in processing zero photos).
- **`PROCESSING → COMPLETED` requires zero `PENDING_REVIEW` bindings:** ctx with one `PENDING_REVIEW` binding rejects; ctx with all `ACCEPTED`/`CORRECTED`/`REJECTED`/`AUTO_BOUND` bindings accepts. Test each case.
- **`PROCESSING → COMPLETED` also requires every asset terminal:** ctx with one asset still at `CLASSIFYING` rejects, even if all current bindings are non-pending.
- **`COMPLETED → ARCHIVED` time guard:** `ctx.now - drop.updatedAt < 30 days` rejects unless `event.merchantInitiated === true`. At exactly 30 days, accepts. At 29 days 23 hours 59 minutes, rejects. Document the boundary explicitly in the test name.

### `derivedNeedsReview`

- Drop in `PROCESSING` + at least one `PENDING_REVIEW` binding → `true`.
- Drop in `PROCESSING` + zero `PENDING_REVIEW` bindings → `false`.
- Drop in `PROCESSING` + bindings that include `PENDING_REVIEW` mixed with `ACCEPTED` → `true` (any-of).
- Drop in any non-`PROCESSING` state (e.g., `COMPLETED`) + a `PENDING_REVIEW` binding (shouldn't exist in practice, but defensively) → `false`. The function is gated on `drop.state === PROCESSING`.
- Drop in `DRAFT`, `SCOPED`, `UPLOADING`, `COMPLETED`, `ARCHIVED` with empty bindings → `false`.
- **DB-state-drift guard:** there is no test that requires the implementation to add a 7th `DropState` value. If a future commit adds `REVIEW` to the enum, `noEnumDrift.test.ts` fails. This is the "PRD says derived, not persisted" rule enforced as a test.

### `assertScopeMutationAllowed`

- Empty assets list → does not throw.
- All assets at `PENDING_UPLOAD` → does not throw.
- One asset at `UPLOADED`, rest at `PENDING_UPLOAD` → throws `ScopeLockedError`; `lockedByAssetIds` contains that one asset's id.
- Multiple assets at various post-upload states → `lockedByAssetIds` contains all of them, not just the first.
- The error's `dropId` is populated from the input drop.

### Asset pipeline — `canTransitionAsset` and `transitionAsset`

- All eleven legal edges accepted (see table above).
- The from-anywhere `PERMANENT_FAILURE` event: from each of `UPLOADED`, `BG_REMOVING`, `BG_REMOVED`, `CLASSIFYING`, `CLASSIFIED`, `BINDING_TO_SHOPIFY` → `FAILED` is legal; from `PENDING_UPLOAD` → `FAILED` is **illegal** (a photo that never uploaded isn't a pipeline failure; it's an upload abandonment, handled elsewhere).
- Terminal states (`BOUND`, `REJECTED`, `FAILED`) accept no events — every event from a terminal state is illegal, including `PERMANENT_FAILURE` (you can't fail something that's already terminal).
- `MERCHANT_REJECTED` is only legal from `CLASSIFIED` (post-classification, pre-binding); illegal from every other state.
- Happy path: chain `transitionAsset` through `PENDING_UPLOAD → UPLOADED → BG_REMOVING → BG_REMOVED → CLASSIFYING → CLASSIFIED → BINDING_TO_SHOPIFY → BOUND` and confirm each step.

### Cross-cutting / generative

- **Illegal-pair matrix (Drop):** for every `(from, to)` pair not in the six legal edges, `canTransition(from, to, validCtx) === false`. Use `it.each` so the test output names the offending pair.
- **Illegal-pair matrix (Asset):** same construction for the asset machine.
- **No mutation:** call `Object.freeze(drop)` before `transition`; if the function mutates, the test will throw.
- **No I/O sanity check:** `grep -r "@prisma/client" app/lib/drop-state/*.ts | grep -v "import type"` returns nothing. The module imports enum *types* only, never the runtime client.

## Stack constraints (from AGENTS.md and ADRs)

- TypeScript throughout. **Strict mode on.** No `any`. No `as unknown as X` to escape strict checks.
- Functions over classes. The state machine is functions plus a transition table (a plain object literal is fine; do not introduce an XState dependency — overkill for six states).
- The module imports `@prisma/client` enum types via `import type` only. No runtime Prisma import.
- No `Date.now()` inside the module. Time is a parameter.
- No `console.log`. No logger import either — the module is pure.
- Test framework: Vitest (locked by #2's harness).
- The directory replaces the existing `app/lib/drop-state.ts` stub. Delete the stub file; add `app/lib/drop-state/index.ts` that re-exports the public surface.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-9-drop-state-machine-module-pure-fully-unit-tested`
- Commit only on this branch. Never commit to `main`.
- When done, push and open the PR with `gh pr create --base main --title "Drop State Machine module (pure, fully unit-tested) (#9)" --body-file <path-to-pr-body>`. The PR body must include `Closes #9`.
- Do not merge the PR yourself — the human reviews and merges.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm test:unit app/lib/drop-state` — every test passes. Note the count; the file list above implies ~80+ test cases once `it.each` is expanded.
2. Run the full `pnpm test:unit` suite — nothing else broke.
3. Open the test files and verify by hand:
   - Every test case enumerated above is present.
   - The 30-illegal-pair matrix for Drop and the full illegal matrix for Asset are both present (not just a "representative sample").
   - The `Object.freeze` no-mutation guard is in `transition.test.ts`.
4. Code coverage of `app/lib/drop-state/`: ≥ 98% line coverage and 100% branch coverage. A pure module with this surface should hit 100% on both — if you can't, you're missing a test for a defensive branch (delete the branch or add the test).
5. TypeScript: `pnpm typecheck` is clean. Strict mode, no `// @ts-ignore`, no `as any`, no `as unknown`.
6. `grep -r "from '@prisma/client'" app/lib/drop-state/` returns only `import type` lines. No runtime Prisma usage.
7. `grep -rE "Date\.now\(\)|new Date\(\)" app/lib/drop-state/*.ts` (excluding test files) returns nothing.
8. Lint passes; planted `console.log` is caught.
9. **TDD discipline check:** the git history on your branch shows test commits *before* implementation commits. If you wrote tests + implementation in one commit, that's a sign you skipped the red phase. Reset and re-do if so.
10. **No-stub check:** `app/lib/drop-state.ts` (the file) no longer exists; replaced by `app/lib/drop-state/` (the directory) with `index.ts` re-exports.
11. **Type-only Prisma import check:** in `tsc`'s `--listEmittedFiles` output, no JS is emitted that references `@prisma/client` from inside `app/lib/drop-state/`.

Document every check in the PR description with output. Numbers, not adjectives.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:

- Did every legal Drop transition (six) and every legal Asset transition (eleven plus the from-anywhere `PERMANENT_FAILURE`) pass on the first run after implementation, or did you re-fix bugs the tests caught?
- Did you confirm `transition` does not mutate its input by freezing the drop before the call?
- Did you confirm the `PROCESSING → COMPLETED` guard rejects when even one binding is `PENDING_REVIEW`?
- Did you confirm `derivedNeedsReview` is *false* for any state other than `PROCESSING`, even when bindings are pending?
- Did you confirm the module has zero runtime `@prisma/client` imports?
- Would you bet $100 that #11 (Drop scaffolding), #16 (SSE + processing screen), #17 (multi-photo concurrency), #18 (Review Queue), and #20 (Drop list + summary) can call `transition`, `canTransition`, `assertScopeMutationAllowed`, and `derivedNeedsReview` without modification?

**This module is the single source of truth for Drop lifecycle rules.** If it's wrong, every later issue that uses it is wrong. No "should work" claims.

## Deliverables

- A PR titled `Drop State Machine module (pure, fully unit-tested) (#9)` targeting `main` from the `issue-9-drop-state-machine-module-pure-fully-unit-tested` branch.
- Files added/changed:
  - `app/lib/drop-state/index.ts` — public re-exports.
  - `app/lib/drop-state/dropMachine.ts` — Drop transition table + `canTransition` + `transition`.
  - `app/lib/drop-state/assetMachine.ts` — Asset pipeline transition table + `canTransitionAsset` + `transitionAsset`.
  - `app/lib/drop-state/guards.ts` — `assertScopeMutationAllowed`, the PENDING_REVIEW-aggregate check, the 30-day-inactivity check.
  - `app/lib/drop-state/derived.ts` — `derivedNeedsReview`.
  - `app/lib/drop-state/types.ts` — `DropEvent`, `AssetPipelineEvent`, `DropTransitionContext`, `DropLike`, `AssetLike`, `BindingLike`.
  - `app/lib/drop-state/errors.ts` — `IllegalTransitionError`, `ScopeLockedError`.
  - All test files listed above.
  - The old `app/lib/drop-state.ts` stub deleted.
- PR body that includes:
  - Verification command output (items 1–11).
  - The full transition-table dumps for Drop and Asset (paste the literal `Record<...>` from the source — reviewer cross-checks against the PRD diagram).
  - The 30-day inactivity boundary decision (inclusive at exactly 30 days, per the test).
  - Code coverage report excerpt.
  - One-paragraph summary of any PRD/CONTEXT ambiguity you resolved and how.
- Issue #9's acceptance criteria checkboxes ticked.

## When you're stuck

- The PRD diagram and `CONTEXT.md` disagree on a state name → CONTEXT.md is canonical for the *domain*; data-model.md is canonical for the *enum spelling*. Flag any drift in the PR.
- A guard's exact wording is ambiguous (e.g., "all assets terminal" — does `REJECTED` count?) → it does. Terminal means `BOUND | REJECTED | FAILED` per the data-model. Document.
- The 30-day inactivity rule — relative to which timestamp? → `drop.updatedAt`. The ops cron job (#27) is the caller that supplies `now`; this module just enforces the math.
- You're tempted to add a "force transition" escape hatch for ops → don't. If a real operational need arises, surface it as a separate issue with its own audit trail. The state machine is not where ops backdoors live.
- A test feels redundant (e.g., self-loops, every illegal pair when "the table covers it") → keep it. A typo in the transition table is exactly the kind of bug a generated matrix catches.

## Start instructions

1. Do the required reading in order.
2. Summarize back in 10–15 bullets:
   - The full Drop legal-transition table (6 edges) — confirm against the PRD diagram.
   - The full Asset legal-transition table (11 edges + the from-anywhere rule for `PERMANENT_FAILURE`).
   - The event vocabulary for each machine — confirm each event maps to exactly one outgoing edge from each state where it's legal.
   - The guard list per edge, in plain English.
   - The test file list with the case count per file (`it.each` matrices count their generated cases).
   - The decision on the 30-day boundary (inclusive vs exclusive — recommended: inclusive at exactly 30 days).
   - Any PRD/CONTEXT/data-model ambiguity you spotted and how you plan to resolve it.
3. Wait for confirmation.
4. **Write every test file first.** Run the suite. Confirm every test fails for the right reason ("module/function not found" or "not implemented"). Commit the tests.
5. Implement until green. Commit per logical unit (one file per commit is fine here; the module splits cleanly). Refactor with tests as safety net.
6. Verify, open the PR.
