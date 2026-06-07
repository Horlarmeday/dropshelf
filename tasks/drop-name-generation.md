# Drop Name Generation (auto-name at scope-lock)

## Problem

`Drop.name` is `String?` but is **always null at creation** (`createDraft.ts` never sets
it). The list/summary UI papers over this with a `t("drops.list.untitled")` →
"Untitled Drop" fallback. Merchants get no descriptive label for their drops.

## Goal

Generate a sensible **default** name when a drop's scope is locked
(`lockScope`, DRAFT → SCOPED) — the moment product titles become available via
the variant snapshot. The name is a starting value the merchant may rename later
(rename UI is out of scope here); we must never clobber a merchant-set name.

## Agreed design (from grilling session)

- **Trigger:** once, at scope-lock. Scope is one-way/immutable, so inputs can't drift.
- **Editability:** default seed, editable later. Write `name` only when the row's
  current `name` is null (`fresh.name ?? derivedName`).
- **Format (distinct `productId`, snapshot order = productId order):**
  - 1 product  → `"Hat"`
  - 2 products → `"Hat + Mug"`
  - 3+         → `"Hat + 2 more"`  (N = distinct product count − 1)
  - each single title capped at **60 chars + "…"**.
  - empty/malformed snapshot → `""` (UI falls back to "Untitled Drop"); never throws.
- **Structure:** pure helper `app/lib/drops/deriveName.ts` `(rows, connectors) => string`;
  `lockScope` computes from the snapshot it already fetched and passes the result
  into `updateScopeAndState` (new `name` param), all inside the existing tx.
- **i18n:** connector strings resolved at generation time from the i18n singleton
  (`drops.name.*` keys, en-only today) in the **scope action**, passed into the
  pure helper. Stored result is a point-in-time label (consistent with the frozen
  snapshot); won't re-translate on language switch.
- **Backfill:** standalone idempotent script `scripts/backfill-drop-names.ts`.
  Touches rows where `name IS NULL AND variantSnapshot IS NOT NULL`. Reuses
  `deriveName`. No Shopify calls (reads persisted snapshot). Safe to re-run.

## Tasks

- [x] **T1** — Pure helper `app/lib/drops/deriveName.ts`
  - `DeriveNameConnectors` interface `{ join: string; andMore: (n) => string }`
  - dedupe rows to distinct productId, preserve first-seen order
  - cap each title at 60 + "…"; 1/2/3+ formatting; empty → ""
  - Acceptance: pure, no imports from prisma/i18n/shopify-client.
- [x] **T2** — Unit tests `app/lib/drops/__tests__/deriveName.test.ts`
  - cases: 1, 2, 3+, dedupe variants→one product, long-title truncation,
    empty array, malformed rows. (12 tests, all pass.)
- [x] **T3** — i18n keys in `app/lib/i18n/locales/en.json` under `drops.name`
  - `"join": " + "`, `"andMore": "{{first}} + {{count}} more"`
  - (decide interpolation shape so helper stays pure — see Notes)
- [x] **T4** — `updateScopeAndState` gains optional `name` param (repository.ts)
  - write `name` in the `data` only when provided; caller passes
    `fresh.name ?? derivedName`. Empty string treated as "no write".
- [x] **T5** — Wire `lockScope` to compute name from snapshot + accept connectors
  - added `nameConnectors` to `LockScopeInput`; computes `deriveName(snapshot, ...)`;
    passes `fresh.name ?? derived` to `updateScopeAndState`.
- [x] **T6** — Resolve connectors in the scope action (`app.drops.new.scope.tsx`)
  - via `makeNameConnectors()` (`app/lib/drops/nameConnectors.ts`), the single
    place the i18n singleton is bridged to the pure helper.
- [x] **T7** — Extend `lockScope.integration.test.ts`
  - happy path asserts `name === "Hat + 2 more"`.
  - new case: pre-existing name preserved; + "no connectors → name null".
- [x] **T8** — Backfill script `scripts/backfill-drop-names.ts`
- [x] **T9** — Run unit + integration tests + typecheck/lint. (All green.)

## Notes / decisions during impl

- Helper takes already-resolved connector strings so it stays pure & locale-agnostic.
  To keep the `andMore` count interpolation pure, the connectors expose a
  `andMore(first, count) => string` callback that the action builds from i18n
  `t(...)`. The helper itself does zero string-templating beyond join/cap.

## Review

### Summary of implemented changes

T1–T7 + T9 shipped in commit `eb6d313` (feat(drops): auto-derive Drop name at
scope-lock). This session added the remaining piece, **T8 — the backfill script**:

- `scripts/backfill-drop-names.ts` — standalone, idempotent. Reads persisted
  `variantSnapshot` (no Shopify calls), reuses the live `deriveName` helper and
  `makeNameConnectors()` so backfilled names are byte-identical to what the scope
  action would have produced. Touches only `name IS NULL` rows. Supports
  `--dry-run`.

### Technical decisions

- **`name IS NULL` filter enforces never-clobber structurally** — rather than
  reading then conditionally writing, the query itself excludes any row that
  already has a name. This is also what makes the script idempotent: a re-run
  finds nothing to do.
- **Empty derivation left null, not written** — a degenerate/empty snapshot
  derives `""`; the script skips it so the UI's "Untitled Drop" fallback still
  applies (consistent with the runtime path, where `fresh.name ?? ""` leaves the
  column untouched via the `input.name ? …` guard in `updateScopeAndState`).
- **`variantSnapshot: { not: Prisma.AnyNull }`** is the Prisma idiom for "JSON
  column IS NOT NULL"; `deriveName` already tolerates malformed rows so the
  `toRows` narrowing stays a thin `Array.isArray` check.

### Testing evidence

- `typecheck` — clean.
- `eslint scripts/backfill-drop-names.ts` — clean (exit 0).
- `deriveName.test.ts` — 12/12 pass.
- `lockScope.integration.test.ts` — 10/10 pass (incl. "Hat + 2 more", name
  preserved, no-connectors→null).
- **Backfill exercised against the real dev DB**: `--dry-run` reported 5
  candidates across all format branches (`"Gift Card + 2 more"`,
  `"The Inventory Not Tracked Snowboard"`,
  `"The Archived Snowboard + The Draft Snowboard"`, `"Abaya"`, `"Keffiyeh"`).
  Applied → updated 5. Re-run dry-run → 0 candidates scanned (idempotency
  confirmed).

### Limitations / future considerations

- Connector strings are en-only today; backfilled names are point-in-time labels
  and won't re-translate on language switch (same as the runtime contract).
- No `--shop` scoping: the script runs shop-wide. Fine for a one-off migration;
  add a domain filter if it ever needs to be partial.
