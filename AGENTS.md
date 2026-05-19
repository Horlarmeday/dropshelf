# AGENTS.md — How to implement a DropShelf issue

This document is the canonical workflow for any AI agent implementing a GitHub issue in this repository. Read it before starting work on any issue.

It works alongside the PRD (`docs/prd-mvp.md`), the ADRs (`docs/adr/*.md`), and the per-issue `## TDD plan` section. The PRD is the *what*. The issue is the *what for this slice*. This file is the *how*.

---

## The four TDD bands

Every implementation issue is labeled with one of four bands. The label dictates the workflow. **Find the label on the issue first; it tells you which workflow below to follow.**

| Label | Workflow |
|---|---|
| `tdd:strict` | Write tests first. Watch them fail. Implement until green. Refactor. |
| `tdd:integration-first` | Write the integration test before any wiring. Use real Postgres + Redis. Mock only AI providers and Shopify. |
| `tdd:test-after` | Build the implementation first. Verify manually (or surface a verification request). Lock behavior with tests after the shape stabilizes. |
| `tdd:none` | Bootstrap/infra. No TDD. Verify by running the thing end-to-end. |

---

## Workflow per band

### `tdd:strict` — Pure domain modules

Used for: Credit Ledger (#8), Drop State Machine (#9), Feature Flags (#30), and any other pure module added later.

1. **Read** the issue's `## TDD plan` section. It names the test file path and the key cases.
2. **Read** the PRD section it references (usually `docs/prd-mvp.md` §"Modules covered by tests").
3. **Write the test file first.** Cover every case the TDD plan lists. Add edge cases the PRD implies (boundary conditions, illegal inputs, idempotency).
4. **Run the tests.** Confirm they all fail. If any pass before implementation exists, the test is wrong — fix it.
5. **Implement the simplest code that turns the tests green.** No premature abstraction. No code beyond what the tests require.
6. **Refactor** with the tests as a safety net. Extract helpers, rename for clarity.
7. **Do not add features the tests don't require.** If you think something is needed but no test covers it, add the test first.

Pure modules have **no I/O**. No Prisma calls, no HTTP, no filesystem. If the issue's module needs I/O, you've misread the band — re-check the label.

### `tdd:integration-first` — Glue with well-specified behavior

Used for: webhook handlers, billing wrapper, pipeline workers, R2 module, BullMQ scaffolding, ops jobs, anything where the contract is firm but real I/O is involved.

1. **Read** the issue's `## TDD plan` and the PRD section it references.
2. **Confirm test infrastructure is ready.** Real Postgres test DB, real Redis, `AI_PROVIDER=mock`. If missing, build it as part of this issue.
3. **Write the integration test first.** Use real Postgres + real BullMQ; mock only:
   - AI providers (BG removal, VLM, safety classifier) via `AI_PROVIDER=mock`
   - Shopify GraphQL (use a mock client that returns fixture responses)
   - External email (Resend) — mock the SDK call
   - Sentry/Axiom — no-op in tests
4. **Run the test.** Confirm it fails for the right reason (missing implementation, not a setup bug).
5. **Implement.** Stop when the test goes green.
6. **Add edge case tests** the TDD plan lists (retries, idempotency, error paths).
7. **Manual smoke** if the issue touches a real external service (e.g., R2). Document the smoke step in the PR.

**Never mock Prisma.** Mocked DB tests pass while real migrations break — exactly the failure mode tests should prevent.

### `tdd:test-after` — UI / routes / surfaces

Used for: Drops list, wizard steps, Review Queue UI, Settings sections, Color Reference modal, transactional email templates, mobile polish.

1. **Read** the issue's acceptance criteria and the relevant wireframe in `docs/wireframes.md`.
2. **Build the implementation.** Iterate on layout, copy, and interaction until it matches the wireframe and the microcopy guide (`docs/microcopy.md`).
3. **Manually verify** by running the dev server and exercising the feature. If you cannot run/click the UI as an agent (you can't observe a browser), **explicitly report the verification gap** in the PR description with a checklist of what a human must click. Do not claim "done" without verification — see Always Works™ below.
4. **Lock behavior with tests once the shape is stable.** Cover:
   - Any underlying API/loader/action (these are testable as Band B even when the UI is Band C).
   - Critical conditional rendering (e.g., "Needs review" badge appears when binding aggregate has any `PENDING_REVIEW`).
   - Error states and empty states.
5. **Do not write tests for layout details** (button placement, spacing). They will churn with every design tweak.

Polaris Web Components rule (ADR 0005): use `<s-*>` only. Polaris React is forbidden. If you need a component that doesn't exist in Polaris WC, build a custom Web Component — do not reach for React-Polaris.

### `tdd:none` — Bootstrap / infrastructure

Used for: repo skeleton (#2), Dockerfile + Fly (#4), Prisma migration (#6), observability (#32), security hardening (#33), axe-core CI (#35).

1. **Read** the issue's acceptance criteria.
2. **Implement** the bootstrap.
3. **Verify the thing actually runs.** `pnpm dev` boots, healthcheck returns 200, migration applies cleanly, CI workflow fires on a planted secret, etc.
4. **No unit tests** unless the issue's `## TDD plan` calls them out (some `tdd:none` issues still benefit from a small smoke test).
5. **Document the verification step** in the PR.

---

## Cross-cutting rules (apply to every band)

### Always Works™

Per `CLAUDE.md`, "should work" ≠ "does work." Before claiming done:

- Did you run the tests? (Band A/B)
- Did you exercise the feature end-to-end? (Band B/C/D)
- Did you observe the expected behavior with your own output?
- Did you check the logs/console for errors?

**If you cannot verify (e.g., UI work without a browser), say so explicitly.** Do not write "this should work" or "I've fixed the issue." Write "I implemented X; a human needs to click Y to confirm Z."

### Tests are specifications

A failing test is the only unambiguous task brief. When the PRD says "upgrade grants the *difference*," write `expect(balance).toBe(1500)` after upgrading Starter (500) → Growth (2000). The number, not the prose, is the spec.

### One issue = one branch = one PR = one logical change

- Do not bundle unrelated changes ("while I was in there, I also fixed…"). File a follow-up issue instead.
- Do not refactor outside the scope of the issue. The PRD calls this out: production-grade software, no shortcuts, but also no premature abstraction.
- Update the issue's checklist as you go. Mark `[x]` when each acceptance criterion is met.

### Branching & PR convention (mandatory for every issue)

Every issue gets its own branch, branched from `main`, with a PR targeted at `main`.

**Branch name format:** `issue-<n>-<kebab-slug-of-title>`

- `<n>` is the GitHub issue number.
- `<kebab-slug-of-title>` is the issue title lowercased, non-alphanumerics replaced with `-`, runs of `-` collapsed, leading/trailing `-` trimmed.
- Examples:
  - Issue #6 "Foundation: Prisma core schema + first migration + seed script" → `issue-6-foundation-prisma-core-schema-first-migration-seed-script`
  - Issue #7 "Foundation: BullMQ + Redis + per-stage queue scaffolding" → `issue-7-foundation-bullmq-redis-per-stage-queue-scaffolding`
  - Issue #8 "Credit Ledger module (pure, fully unit-tested) + Pricing & Plans config" → `issue-8-credit-ledger-module-pure-fully-unit-tested-pricing-plans-config`

**Workflow:**

1. Before starting work: `git checkout main && git pull && git checkout -b issue-<n>-<slug>`.
2. Commit on the issue branch only. Never commit directly to `main`.
3. PR title: same as the issue title, with `(#<n>)` appended. E.g., `Foundation: Prisma core schema + first migration + seed script (#6)`.
4. PR body: link the issue with `Closes #<n>`, include the verification command output, list any HITL items.
5. Open the PR via `gh pr create` targeting `main`. Do not merge — the human reviews and merges.
6. If the branch already exists from a previous attempt, ask before reusing or recreating it. Never force-push to a shared branch.

**Deriving the slug programmatically:**

```bash
title=$(gh issue view <n> -R Horlarmeday/dropshelf --json title --jq .title)
slug=$(echo "$title" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-+|-+$//g')
branch="issue-<n>-$slug"
git checkout -b "$branch"
```

### Stack & conventions

- **Language:** TypeScript throughout.
- **Framework:** Shopify React Router 7 template (`Shopify/shopify-app-template-react-router`).
- **Database:** PostgreSQL via Prisma. Datasource changed from the template's SQLite default.
- **Queue:** BullMQ on Redis. Per-stage queues per ADR 0008.
- **UI:** Polaris Web Components only (ADR 0005).
- **AI seam:** `AI_PROVIDER=mock` env flag swaps real adapters for deterministic fixtures.
- **Test runner:** Vitest (assumed; first agent to set it up locks the choice in #2's harness PR).
- **No console.log, no TODO, no hardcoded values, no "coming soon."** Production-grade only.

### When stuck

- The issue's acceptance criteria are wrong or incomplete → comment on the issue, do not silently invent requirements.
- The PRD and an ADR disagree → ADR wins; flag the PRD discrepancy.
- A test you wrote per the TDD plan can't be made to pass without violating an ADR → stop, comment on the issue, ask for direction.
- A `tdd:test-after` issue needs UI verification you can't do → state it plainly in the PR.

---

## Recommended implementation order

Follow this order unless the user says otherwise. Earlier issues unlock test infrastructure for later ones.

1. **#2, #6** — repo skeleton + Prisma schema.
2. **#7** — BullMQ + Redis. Integration test substrate now exists.
3. **Test harness setup** (companion to #6/#7) — Vitest config, `test:unit` and `test:integration` scripts, factory functions (`makeShop`, `makeDrop`), mock AI adapters.
4. **#8** — Credit Ledger (first `tdd:strict` exercise).
5. **#9** — Drop State Machine.
6. **#30** — Feature flags.
7. **#5** — R2 module (`tdd:integration-first` against a test bucket).
8. **#10** — Onboarding + Billing wrapper.
9. **#11** — Create Drop + scope lock.
10. **#13** — Single-photo pipeline tracer with mocked AI. **Keystone integration test.**
11. **#24, #25** — Webhooks + GDPR.
12. **#27** — Ops cron jobs.
13. UI surfaces: **#3, #12, #16, #18, #19, #20**.
14. **#14, #15** — swap mocks for real providers.
15. Polish: **#21, #22, #23, #26, #28, #29, #31, #34**.
16. Pre-launch: **#32, #33, #35**.

---

## Reference

- `docs/prd-mvp.md` — product requirements, including the testing decisions section.
- `docs/data-model.md` — full Prisma schema.
- `docs/wireframes.md` — ASCII layouts for the four key screens.
- `docs/microcopy.md` — voice/style guide for user-facing strings.
- `docs/emails.md` — five transactional email drafts.
- `docs/adr/*.md` — architectural decisions. Especially ADR 0001 (credits-only cap), 0005 (Polaris WC), 0007 (trial unlocks welcome credits only), 0008 (per-stage BullMQ queues).

<!-- code-review-graph MCP tools -->
## MCP Tools: code-review-graph

**IMPORTANT: This project has a knowledge graph. ALWAYS use the
code-review-graph MCP tools BEFORE using Grep/Glob/Read to explore
the codebase.** The graph is faster, cheaper (fewer tokens), and gives
you structural context (callers, dependents, test coverage) that file
scanning cannot.

### When to use graph tools FIRST

- **Exploring code**: `semantic_search_nodes` or `query_graph` instead of Grep
- **Understanding impact**: `get_impact_radius` instead of manually tracing imports
- **Code review**: `detect_changes` + `get_review_context` instead of reading entire files
- **Finding relationships**: `query_graph` with callers_of/callees_of/imports_of/tests_for
- **Architecture questions**: `get_architecture_overview` + `list_communities`

Fall back to Grep/Glob/Read **only** when the graph doesn't cover what you need.

### Key Tools

| Tool | Use when |
|------|----------|
| `detect_changes` | Reviewing code changes — gives risk-scored analysis |
| `get_review_context` | Need source snippets for review — token-efficient |
| `get_impact_radius` | Understanding blast radius of a change |
| `get_affected_flows` | Finding which execution paths are impacted |
| `query_graph` | Tracing callers, callees, imports, tests, dependencies |
| `semantic_search_nodes` | Finding functions/classes by name or keyword |
| `get_architecture_overview` | Understanding high-level codebase structure |
| `refactor_tool` | Planning renames, finding dead code |

### Workflow

1. The graph auto-updates on file changes (via hooks).
2. Use `detect_changes` for code review.
3. Use `get_affected_flows` to understand impact.
4. Use `query_graph` pattern="tests_for" to check coverage.
