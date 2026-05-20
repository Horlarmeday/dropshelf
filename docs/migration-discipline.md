# Migration discipline

How DropShelf evolves its Postgres schema. Read before opening any PR that
changes `prisma/schema.prisma`.

## Defaults

- **One migration per PR.** Generated via `pnpm prisma migrate dev --name
  <short_kebab>`. Never hand-edit committed migration SQL unless the
  generator can't express what you need; if you do, explain why in the PR.
- **Additive by default.** New tables, new nullable columns, new indexes, new
  enum values appended to the end. These deploy safely without coordinating
  with running app code.
- **No destructive defaults.** A migration that drops a column, renames a
  column, narrows a type, or removes an enum value is a two-phase change —
  see "Expand / contract" below. Do not merge a destructive migration in a
  single PR.
- **Backfills are migrations too.** If a new NOT NULL column needs values for
  existing rows, add the column nullable, backfill via a separate migration
  step, then tighten to NOT NULL in a follow-up. Never block app boot on a
  long-running backfill.
- **Indexes ship with their query path.** Don't add speculative indexes;
  don't ship a new query path without its supporting index.

## Expand / contract for risky changes

For renames, drops, type narrowing, or enum value removals:

1. **Expand.** Add the new shape alongside the old one. Both work. Deploy.
2. **Migrate.** Cut every reader and writer over to the new shape, one PR at
   a time. Deploy each.
3. **Contract.** Once nothing references the old shape, drop it in a final
   migration. Deploy.

This pattern is mandatory for Neon production (rolling deploys mean old and
new code are briefly live at the same time) and for any table touched by the
worker (which deploys independently of web — see ADR 0006).

## Append-only tables

`CreditTransaction`, `AuditLog`, and `EmailLog` are append-only. The schema
expresses this by giving them only `createdAt` (no `updatedAt`). The
invariant is enforced at the application layer:

- The **Credit Ledger** module (issue #8) is the sole writer to
  `CreditTransaction` and rejects any UPDATE/DELETE call via a Prisma client
  extension.
- `AuditLog` and `EmailLog` follow the same pattern (writers only; no
  business code ever updates a row).

DB-level enforcement (`REVOKE UPDATE, DELETE ON CreditTransaction FROM
<app_role>`) is intentionally deferred. Reasons:

- The test substrate runs as the Postgres superuser; role-based REVOKE
  wouldn't apply there, so it would not buy us test-time safety.
- Neon role management is environment-specific and varies between dev
  branches and production. Wiring it into a Prisma migration is fragile.
- The application-level guard is sufficient because all writes go through a
  single module and any bypass would show up in code review.

When DropShelf grows beyond one writer module, revisit this and add the
role-based grant in a dedicated ops migration.

## Verifying a migration locally

```bash
pnpm prisma format
pnpm prisma validate
pnpm prisma migrate dev --name <short_kebab>
pnpm prisma migrate diff \
  --from-schema-datasource prisma/schema.prisma \
  --to-schema-datamodel prisma/schema.prisma
# ^ should print nothing — schema matches the migrations on disk
```

For risky changes, additionally:

```bash
pnpm prisma migrate reset --skip-seed     # drop and reapply from zero
pnpm prisma db seed                       # seed must remain idempotent
pnpm test:integration                     # smoke test must still pass
```
