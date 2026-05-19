You are implementing GitHub issue #6 for the DropShelf AI project.

Repository: Horlarmeday/dropshelf
Working directory: /Users/mahmudaj/Desktop/Projects/Personal/ShopifyApps/dropshelf

## Required reading before you start (in this order)

1. `AGENTS.md` at the repo root — canonical workflow doc. Read all of it.
2. The issue: run `gh issue view 6 -R Horlarmeday/dropshelf`. Read the full body including the `## TDD plan` section at the bottom.
3. `docs/data-model.md` — **this is the spec for this issue**. Read every entity, every column, every enum, every index, every constraint. Your Prisma schema must match this document.
4. `docs/prd-mvp.md` — at minimum the "Schema (Prisma) — high level" section and the "Modules to build" section (for context on what each table is used for).
5. `docs/adr/0001-*.md` (credits are the sole usage cap) — anchors the `CreditTransaction` design.
6. `docs/adr/0007-*.md` (trial unlocks welcome credits only) — anchors how grants/expirations are modeled.
7. Confirm issue #2 is merged. This issue depends on the Prisma datasource already pointing to Postgres and the test harness existing.

## Band

Issue #6 is labeled `tdd:none`. Follow the `tdd:none` workflow in `AGENTS.md`:
- No unit tests on Prisma itself.
- Schema correctness is verified by migrations applying cleanly and by every later integration test that uses the schema.
- Verify by running migrations and the seed script.

Read the issue's `## TDD plan` section carefully — it lists the exact verification steps.

## Scope of this issue (don't exceed it)

What's in scope:
- Author the full `prisma/schema.prisma` matching `docs/data-model.md` exactly. Every entity, column, enum, index, constraint, default, and relation.
- Generate the **single initial migration** via `pnpm prisma migrate dev --name init`.
- Write a **seed script** at `prisma/seed.ts` (or the path Prisma expects from your config) that:
  - Is idempotent — running it twice produces the same DB state.
  - Creates the minimum data needed for local dev: one test `Shop` with a known shop domain, a few sample `Product` references (the IDs only — DropShelf doesn't create Shopify products), one `FeatureFlag` row demonstrating the schema works.
  - Does NOT seed `CreditTransaction` rows or any data later issues will produce.
- Fill in the factory functions placeholder file from #2 at `app/lib/test/factories.ts`:
  - `makeShop(overrides?)` — returns a valid `Shop` row, inserts via Prisma, sane defaults.
  - `makeDrop(shopId, overrides?)` — valid `Drop`, defaults to state `DRAFT`.
  - `makeAsset(dropId, overrides?)` — valid `Asset`, defaults to `pipelineStatus: PENDING_UPLOAD`.
  - `makeBinding(assetId, overrides?)` — valid `Binding`, defaults to `reviewState: AUTO_BOUND`.
  - `makeColorReference(shopId, productId, color, overrides?)` — valid `ColorReference`.
  - Plus any other factory the data-model implies (Session, AuditLog, EmailLog, FeatureFlag, CreditTransaction).
- Each factory accepts a `Partial<Model>` override so tests can pin specific fields.
- Add a `test:integration` smoke test that creates one of each entity via the factories and reads it back. This proves the schema is wired up.
- Document the schema's append-only invariant for `CreditTransaction` either at the DB level (revoke UPDATE/DELETE permissions on the table for the app role) or as a comment in the schema with an application-level guard. Document the choice in the PR.

What's NOT in scope:
- BullMQ queue tables — that's #7 (if it needs persistence at all; BullMQ uses Redis primarily).
- Credit Ledger logic — that's #8.
- Drop State Machine — that's #9.
- Any business logic that uses these tables.
- Webhook handlers — that's #24.
- The `Session` table contents/auth flow — the Shopify template owns this; just make sure your schema matches whatever the template needs and the data-model documents.

If you find yourself writing logic instead of schema + factories, stop. Logic belongs in the issues that own each module.

## Stack constraints (from AGENTS.md and ADRs)

- PostgreSQL only. No SQLite anywhere.
- All money values stored as integer cents. No floats, no `Decimal` where cents will do.
- Enums in Prisma must match `docs/data-model.md` exactly — including ordering if the spec implies it.
- Indexes on every foreign key plus any documented query path (e.g., `Drop` by `shopId + state`, `CreditTransaction` by `shopId + createdAt`).
- `createdAt` and `updatedAt` on every mutable table; `CreditTransaction` and `AuditLog` get `createdAt` only (append-only).

## Verification — required before claiming done

Run each of these and observe success with your own output:

1. `pnpm prisma format` — schema formats cleanly with no diff after.
2. `pnpm prisma validate` — schema is internally consistent.
3. `pnpm prisma migrate dev --name init` — the initial migration applies to an empty DB without errors.
4. `pnpm prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma` — produces no diff (schema matches what's deployed).
5. Drop the test DB, re-run the migration from scratch, run the seed: clean apply, clean seed.
6. Run the seed script twice in a row: second run produces the same DB state, no errors, no duplicate rows.
7. `pnpm test:integration` — the factory smoke test passes.
8. Open a DB client and verify: every table from `docs/data-model.md` exists, every column matches name + type, every enum has the documented values, every index from the spec is present.
9. Cross-check: for every entity in `docs/data-model.md`, your schema has a corresponding `model` block. Walk the doc top to bottom and tick each one off in the PR.

Document every one of these checks in the PR description with the output. If the data-model document is ambiguous on any field, comment on issue #6 with the specific question — do not silently make a choice.

## Always Works™ check (from CLAUDE.md)

Before marking the issue done, answer YES to all:
- Did you run every command above?
- Did you observe the migration apply on a fresh DB?
- Did you eyeball the actual table structure in the DB client?
- Did you compare every entity in `docs/data-model.md` against your `schema.prisma`?
- Would you bet $100 that #8 (Credit Ledger) can be implemented against this schema without changes?

No "should work" claims. If you cannot verify something (e.g., the data-model doc is ambiguous about a column type), say so explicitly.

## Branching & PR

Per `AGENTS.md` → "Branching & PR convention", every issue gets its own branch from `main` and a PR back into `main`.

**For this issue:**
- Branch from `main`: `git checkout main && git pull && git checkout -b issue-6-foundation-prisma-core-schema-first-migration-seed-script`
- Commit only on this branch. Never commit to `main`.
- When done, push and open the PR with `gh pr create --base main --title "Foundation: Prisma core schema + first migration + seed script (#6)" --body-file <path-to-pr-body>`. The PR body must include `Closes #6`.
- Do not merge the PR yourself — the human reviews and merges.

## Deliverables

- A PR titled `Foundation: Prisma core schema + first migration + seed script (#6)` targeting `main` from the `issue-6-foundation-prisma-core-schema-first-migration-seed-script` branch.
- Files added/changed:
  - `prisma/schema.prisma` — full schema.
  - `prisma/migrations/<timestamp>_init/migration.sql` — the generated initial migration.
  - `prisma/seed.ts` — idempotent seed.
  - `app/lib/test/factories.ts` — filled-in factories.
  - One smoke test exercising the factories.
  - Any config changes needed to make `prisma db seed` work via `package.json`.
- PR body that includes:
  - The verification command output (items 1–9).
  - A walk-through ticking off every entity from `docs/data-model.md`.
  - The choice you made for `CreditTransaction` append-only enforcement (DB-level vs application-level) with reasoning.
  - Any ambiguities in `docs/data-model.md` you had to interpret, with the interpretation you chose.
- Issue #6's acceptance criteria checkboxes ticked.

## When you're stuck

- `docs/data-model.md` is silent on a field default → comment on the issue. Do not guess defaults for billing-relevant columns.
- An index choice is debatable → pick the one the most-frequent documented query path implies. Document the reasoning.
- The seed script can't be made idempotent for a Shopify-template-owned table (e.g., `Session`) → leave that table out of the seed and document why.
- A migration step won't apply cleanly → fix the schema, not the migration. Do not hand-edit generated migration SQL unless absolutely necessary (and if you do, document why in the PR).

## Start instructions

1. Do the required reading in order.
2. Summarize back in 8–12 bullets:
   - The full list of entities you'll create (cross-referenced to `docs/data-model.md`).
   - Any ambiguities you've already spotted and how you plan to resolve them.
   - Your factory function plan.
   - Your seed strategy.
3. Wait for confirmation.
4. Implement, verify, open the PR.
