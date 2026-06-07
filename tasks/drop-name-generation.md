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

- [ ] **T1** — Pure helper `app/lib/drops/deriveName.ts`
  - `DeriveNameConnectors` interface `{ join: string; andMore: (n) => string }`
  - dedupe rows to distinct productId, preserve first-seen order
  - cap each title at 60 + "…"; 1/2/3+ formatting; empty → ""
  - Acceptance: pure, no imports from prisma/i18n/shopify-client.
- [ ] **T2** — Unit tests `app/lib/drops/__tests__/deriveName.test.ts`
  - cases: 1, 2, 3+, dedupe variants→one product, long-title truncation,
    empty array, malformed rows.
- [ ] **T3** — i18n keys in `app/lib/i18n/locales/en.json` under `drops.name`
  - `"join": " + "`, `"andMore": "{{first}} + {{count}} more"`
  - (decide interpolation shape so helper stays pure — see Notes)
- [ ] **T4** — `updateScopeAndState` gains optional `name` param (repository.ts)
  - write `name` in the `data` only when provided; caller passes
    `fresh.name ?? derivedName`.
- [ ] **T5** — Wire `lockScope` to compute name from snapshot + accept connectors
  - add `connectors` to `LockScopeInput`; compute `deriveName(snapshot, connectors)`;
    pass `fresh.name ?? derived` to `updateScopeAndState`.
- [ ] **T6** — Resolve connectors in the scope action (`app.drops.new.scope.tsx`)
  - import i18n singleton, build `connectors`, pass into `lockScope`.
- [ ] **T7** — Extend `lockScope.integration.test.ts`
  - happy path asserts `name === "Hat + 2 more"`.
  - new case: pre-existing name is preserved (not overwritten).
- [ ] **T8** — Backfill script `scripts/backfill-drop-names.ts`
- [ ] **T9** — Run unit + integration tests + typecheck/lint.

## Notes / decisions during impl

- Helper takes already-resolved connector strings so it stays pure & locale-agnostic.
  To keep the `andMore` count interpolation pure, the connectors expose a
  `andMore(first, count) => string` callback that the action builds from i18n
  `t(...)`. The helper itself does zero string-templating beyond join/cap.

## Review

(to be filled in after implementation)
