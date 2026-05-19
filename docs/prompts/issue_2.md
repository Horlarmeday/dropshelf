You are implementing GitHub issue #2 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — this is the canonical workflow doc. Read all of it.
2. The issue: run `gh issue view 2 -R Horlarmeday/dropshelf`. Read the full body including the `## TDD plan` section at the bottom.
3. `docs/prd-mvp.md` — at minimum the "Implementation Decisions → Code organization" section and the "Testing Decisions" section.
4. `docs/adr/0006-*.md` (two Fly apps from one Docker image) — confirms the dual-process layout that issue #4 will deploy; #2 just needs to leave room for it.
5. Skim `docs/data-model.md` so you don't accidentally bake in Prisma SQLite assumptions.

## Band

Issue #2 is labeled `tdd:none`. Follow the `tdd:none` workflow in `AGENTS.md`:
- No TDD on the bootstrap itself.
- Verify by running the thing end-to-end.
- BUT: this issue has a critical companion deliverable — the test harness setup that every later issue depends on. Read the issue's TDD plan section carefully.

## Scope of this issue (don't exceed it)

What's in scope:
- Fork the Shopify React Router 7 template (`Shopify/shopify-app-template-react-router`) into this repo.
- You setup this using `shopify app init --template=https://github.com/Shopify/shopify-app-template-react-router`
- Swap the Prisma datasource from SQLite to PostgreSQL.
- Get the local dev loop working (`pnpm dev` or equivalent boots web + worker dev servers).
- Set up the Vitest test harness with two scripts: `test:unit` (pure modules, no DB) and `test:integration` (real Postgres + Redis via docker compose).
- Create `app/lib/test/factories.ts` with empty placeholder factory functions (`makeShop`, `makeDrop`, `makeAsset`, `makeBinding`, `makeColorReference`) — they can throw "not implemented"
  for now; #6 fills them in once the schema lands.
- Add a `docker-compose.test.yml` (or equivalent) that brings up a test Postgres and test Redis on isolated ports.
- Add the lint rule that forbids `console.log` (the PRD calls this out as production-grade non-negotiable).

What's NOT in scope:
- The full Prisma schema — that's issue #6. For #2, just swap the datasource and apply the template's existing default schema (or an empty one) against Postgres.
- BullMQ queue scaffolding — that's #7.
- Dockerfile and Fly deployment — that's #4.
- Polaris WC shell and IA — that's #3.
- Any UI work.

If you find yourself implementing something from another issue's scope, stop and revert.

## Stack constraints (from AGENTS.md and the ADRs)

- TypeScript throughout.
  scaffolding, leave a note in the PR — don't rip them out as part of #2 (that's #3).
- Package manager: use what the template ships with (pnpm by default). Don't switch package managers.
- PostgreSQL via Prisma. The template defaults to SQLite — change the datasource provider, the env var, and any generator config that assumes SQLite.

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm install` completes cleanly.
2. `pnpm dev` (or whatever the template uses) boots without errors against a local Postgres.
3. Prisma client generates: `pnpm prisma generate` succeeds.
4. The default migration (or an empty initial one) applies cleanly: `pnpm prisma migrate dev` succeeds.
5. `pnpm test:unit` runs Vitest and exits 0 (zero tests is fine — the harness is what we're verifying).
6. `pnpm test:integration` runs Vitest against the docker-compose test Postgres + Redis and exits 0.
7. `docker compose -f docker-compose.test.yml up -d postgres redis` brings up the test substrate; `docker compose -f docker-compose.test.yml down` tears it down cleanly.
8. Lint passes; planted `console.log` is caught.

Document every one of these commands in the PR description with the output you observed. If any of them fail, fix the underlying issue — do not claim "should work."

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:
- Did you run every command above?
- Did you see the expected output with your own eyes?
- Did you check for error messages in dev server logs?
- Would you bet $100 that running `git clone` + `pnpm install` + `pnpm dev` on a fresh machine works?

If you cannot run something (e.g., requires a Shopify partner store credential you don't have), surface it explicitly in the PR as a "needs human verification" checkbox — do not claim it
works.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-2-foundation-fork-shopify-rr7-template-postgres-swap-dev-loop`
- Commit only on this branch. Never commit to `main`.
- When done, push and open the PR with `gh pr create --base main --title "Foundation: fork Shopify RR7 template + Postgres swap + dev loop (#2)" --body-file <path-to-pr-body>`. The PR body must include `Closes #2`.
- Do not merge the PR yourself — the human reviews and merges.

## Deliverables

- A PR titled `Foundation: fork Shopify RR7 template + Postgres swap + dev loop (#2)` targeting `main` from the `issue-2-foundation-fork-shopify-rr7-template-postgres-swap-dev-loop` branch.
- PR body that includes:
    - The verification command output (item 1–8 above).
    - Any HITL items (Shopify partner store, env vars to set, etc.).
    - A short "what's deliberately deferred" list pointing to the issues that own each piece (#3, #4, #6, #7).
- Issue #2's acceptance criteria checkboxes ticked.

## When you're stuck

- The template and an ADR disagree → ADR wins; flag the discrepancy in the PR.
- The PRD and the issue body disagree → comment on the issue, do not silently pick one.
- A dependency in the template fights the Postgres swap → fix the underlying issue (don't disable safety checks, don't skip tests, don't use `--no-verify`).

Start by running the required reading in order, then summarize your plan back in 5-8 bullets before writing any code. Wait for confirmation, then proceed.
