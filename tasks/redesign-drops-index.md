# Redesign — Drops index / home view (`app.drops._index.tsx`)

## Problem

The populated Drops home view reads as a flat, low-signal screen. Four
near-identical tall cards ("Untitled Drop", empty progress bars, "0/0 photos")
fill the viewport while saying almost nothing, and the layout won't scale past a
handful of drops. Specific, separable defects:

1. **Cards say nothing** — the loader collapses rich per-asset pipeline data
   (`groupBy(["dropId", "pipelineStatus"])`) down to `{ total, processed }`, so a
   card can only show a name (usually empty), a state badge, and a photo count.
2. **State reads as broken** — a full black progress bar (4/4 = 100%) sits next to
   a "Processing" badge. The bar tracks *terminal asset count*; the badge tracks
   *drop state*. They disagree, which erodes trust.
3. **Flat hierarchy** — "In progress" and "Recent drops" carry equal visual
   weight; nothing guides the eye to what's actionable.
4. **Wastes space / won't scale** — 2-col tall cards; 10 in-progress drops would
   be unusable.
5. **Latent conversion gap** — the skip-trial banner renders **only** in the empty
   state (inside the `if (data.isEmpty)` branch). A merchant on a skip-trial offer
   who already has ≥1 drop never sees it.

Related: `tasks/drop-name-generation.md` fixes the root "Untitled" cause at
scope-lock. This redesign does **not** depend on it — it demotes the name to
secondary text so untitled drops stop looking broken regardless. The two compose.

## Goal

Make each drop's status instantly legible at a glance, then make that legible
thing attractive — within Polaris Web Components only (ADR 0005). Monitoring is
the visual hero; the rest is one scalable, filterable list.

## Agreed design (from grilling session)

- **Screen job:** hybrid — monitor active drops (hero) + manage all drops (list).
- **Active progress = stage-based.** Derive a merchant-facing stage from the
  dominant `AssetPipelineStatus` across a drop's assets + `needsReview`. The lying
  percentage bar is **removed**; the badge/stage label is the source of truth.
  Stage mapping (new `drops.list.stage.*` keys):
  - `UPLOADING` / `UPLOADED` → "Uploading photos"
  - `BG_REMOVING` / `BG_REMOVED` → "Removing backgrounds"
  - `CLASSIFYING` / `CLASSIFIED` → "Matching to variants"
  - `BINDING_TO_SHOPIFY` → "Publishing to Shopify"
  - `needsReview` → "Ready to review" (emphasis tone)
  - any `FAILED` / `REJECTED` present → "Needs attention" (caution)
- **Card identity = time + stage led.** Headline is relative time ("Started 4 min
  ago"); name shows as subtle secondary text only when set. No more name-as-noise.
- **Active layout = single-column list rows.** `thumbnail | stage + count | time |
  Open →`. "Ready to review" rows sort to the top with caution emphasis. Calm,
  dense, scales vertically without hiding anything off-screen.
- **Thumbnails = active rows only.** ~4 `signGet` calls/load (bounded). Fall back
  to `r2KeyRaw` when `r2KeyProcessed` is null (mirrors review screen pattern).
  Recent list stays text-only (avoids ~50 sign calls/load).
- **Live = poll-revalidate.** `useRevalidator` on a ~12s interval, gated to "active
  drops exist", paused when the tab is hidden (`visibilitychange`). No per-drop SSE
  fan-out on the home page.
- **Recent → "All drops" list = client-side filter + sort.** Status filter chips +
  newest-first date sort over the ≤50 rows already loaded. No loader/query change.
- **Time saved** stays in the table but `formatHoursSaved` gains a sub-hour branch
  ("~5 min" instead of "~0.1 hrs"). Shared with the summary screen — verify no
  caller assumes hours-only before changing.
- **Skip-trial banner** hoisted above both empty/populated branches.
- **Empty state untouched** (it already works) — only keep spacing tokens
  consistent with the new populated view.

## Loader changes (`app.drops._index.tsx` loader + `repository.ts`)

- Expose **dominant pipeline stage** per active drop (stop flattening to
  terminal-vs-not). The grouped query already fetches every stage count.
- Add `createdAt` (ISO) to active-drop rows for the "Started N ago" label.
- Fetch one representative asset (`r2KeyProcessed ?? r2KeyRaw`) per **active** drop
  and `signGet` it → `thumbnailUrl`. Bounded by active-drop count.

## Tasks

- [x] **T1** — Loader: stage + createdAt + thumbnail for active drops
  - New repo helper (or extend `findDropAssetCounts`) returning per-drop
    `{ total, dominantStatus, hasFailure }`; keep batched / no-N+1.
  - Add `createdAt` to the active-drop selection in `findHomeDrops`.
  - Per active drop: pick one representative asset key, `signGet` it (raw
    fallback). Acceptance: ≤ (active count) sign calls; recent list unchanged.
  - **Done:** `findDropStageInfo` (dominant status w/ count→earliest-stage
    tiebreak + `hasFailure`) and `findDropThumbnailKeys` (processed-first, raw
    fallback, 2 bounded queries) added to `repository.ts` + barrel. `createdAt`
    was already selected by `findHomeDrops` — just threaded through.
    `InProgressCard` gains `createdAtIso`, `dominantStatus`, `hasFailure`,
    `thumbnailUrl`; loader signs thumbs only for active drops (10-min TTL).
    `findDropAssetCounts`/`processed`/`total` kept until T5 removes the bar.
    Loader test mocks `signGet`; +3 tests (stage tiebreak, count-majority,
    thumbnail processed/raw/null). 451 unit + 11 integration green, tsc + lint
    clean.
- [x] **T2** — Stage derivation helper + i18n
  - Pure `app/lib/drops/deriveStage.ts` `(dominantStatus, hasFailure, needsReview)
    => StageKey`. Unit-tested for every status + failure + review precedence.
  - New `drops.list.stage.*` keys in `app/lib/i18n/locales/en.json`.
  - New `drops.list.startedAgo` relative-time copy ("Started {{rel}}").
  - **Done:** `deriveStage` returns one of 6 StageKeys; precedence is
    needsReview > hasFailure > dominantStatus map (review wins because
    failures surface AS review items per #17, and the label must match
    routeForDrop → /review). `null` dominant (no assets yet) → "uploading".
    BOUND → "publishing" (bound but not COMPLETED). Also exports
    `isAttentionStage` (readyToReview/needsAttention) for T4's tone + top-sort.
    Barrel re-exports added. i18n: `stage.*` (6) + `startedAgo`. 5 unit tests
    (every status, both precedence branches, isAttentionStage). 456 unit green,
    tsc + lint clean, en.json valid.
- [x] **T3** — `formatHoursSaved` sub-hour branch ("~5 min")
  - Verify summary screen + any other callers tolerate the new format first.
  - Unit tests: 0, <1hr, ≥1hr boundaries.
  - **Done:** verified both callers first — summary screen renders it as a
    flexible MetricTile value (no fixed-width/parse assumption), home list is
    plain text. New branches: 0 → "0.0 hrs" (unchanged), 0<m → rounded "~N min"
    floored at 1, ≥60 → "~X.X hrs" (unchanged). Boundary decided on the ROUNDED
    minute count so 59.7 → "~1.0 hrs", never "~60 min". New unit test
    (`formatHoursSaved.test.ts`, 5 cases) caught a real off-by-rounding bug in
    the first cut. Existing integration assertions ("~3.9 hrs", "0.0 hrs") still
    pass untouched. 461 unit + 16 integration green, tsc + lint clean.
- [x] **T4** — `ActiveDropRow` component (single-column list row)
  - thumbnail (raw-fallback) | stage label + count | "Started N ago" | Open →.
  - Caution emphasis + top-sort for "Ready to review" / "Needs attention".
  - Per-row Open uses loader-supplied `route` (unchanged routeForDrop contract).
  - **Done:** `app/components/ActiveDropRow.tsx` — `s-box` + `s-grid` (auto/1fr/
    auto) row: `s-thumbnail` (null src → placeholder), stage `s-badge` (tone:
    caution=review, critical=failure, neutral=in-flight) + "N of M" (omitted when
    total 0), "Started …", quiet name caption only when named. Derives stage in
    the component (loader stays raw facts). Attention rows get `background=
    "subdued"`. Exports `sortActiveDrops` (attention-first → newest). New pure
    helper `formatRelativeTime.ts` (Intl.RelativeTimeFormat; "just now" sub-min;
    clamps future). Props validated against in-codebase usage + tsc (s-box
    background ∈ subdued/base/strong per DropWizardHeader note; s-thumbnail
    size=base). Tests: formatRelativeTime (5) + sortActiveDrops (3, incl.
    non-mutation). 469 unit green, tsc + lint clean. NOT yet rendered — wired in
    T5, pixels confirmed at T9.
- [x] **T5** — Populated view recomposition
  - "Active ({{count}})" heading + list of `ActiveDropRow`.
  - Poll-revalidate hook: `useRevalidator` interval, gated + tab-hidden pause.
  - Keep single top-right `primary-action` "New Drop" (no competing CTA).
  - **Done:** in-progress 2-col grid replaced with a single-column
    `s-stack` of `sortActiveDrops(...).map(ActiveDropRow)`. New
    `app/hooks/useActivePoll.ts` (useRevalidator on 12s interval, gated to
    active drops, pauses on hidden tab, revalidates-on-reshow, in-flight guard,
    no timer reset on state flips). `POLL_INTERVAL_MS = 12s` (inside thumb TTL).
    Deleted dead `InProgressDropCard` + its `ProgressBar` import (ProgressBar
    still used by processing/StageRow — not orphaned). Single top-right New Drop
    kept. tsc + lint clean, 11 integration + 469 unit green.
  - **Verification boundary (read T9):** mechanically verified (types, lint,
    loader contract, sort logic). PIXELS NOT YET SEEN — `shopify app dev` needs
    interactive Partner auth + a tunneled dev store with seeded drops, not
    runnable headlessly here, and the repo has no DOM render harness by
    convention (app-shell test: "layout/copy verification is the human
    click-through gap"). i18n key resolution at runtime also unconfirmed
    (HMR-stale-bundle quirk). All of this is the T9 human pass.
- [ ] **T6** — "All drops" table: client-side filter + sort
  - Status filter chips (All / Completed / Archived / …) + newest-first sort.
  - Keep s-table; Name link → `/summary` unchanged; Time saved uses new format.
- [x] **T7** — Hoist skip-trial banner above both branches
  - Single render path; shows in empty AND populated when `banner !== null`.
  - Confirm `useBillingRedirect` wiring still fires from the hoisted form.
  - **Done:** banner extracted to a single `skipTrialBanner` const (computed
    after hooks), rendered in BOTH the empty-state return and the populated
    return (top of body, under the primary-action). Verified reachable: the
    subscription guard passes TRIAL through, so a TRIAL shop with drops lands on
    the populated branch — the exact gap this fixes. tsc + lint clean, 474 unit
    + 11 integration green. **In-app verified** (qa-toggle-trial.ts → TRIAL):
    banner renders on the populated view with correct STARTER/$49 interpolation;
    clicking "Activate plan now" navigates away toward billing → confirms the
    hoisted form + useBillingRedirect fire. Revert: `qa-toggle-trial.ts --revert`.
  - **Also (unplanned, from review):** split the single home `s-section` into
    two — "In progress" and "Recent drops" now render as separate Admin
    surfaces (idiomatic `s-section heading=…`), giving the two zones a real
    visual boundary. Verified rendering cleanly in the same pass.
- [x] **T8** — Tests
  - Loader contract test updated for new active-drop fields (stage, createdAt,
    thumbnailUrl). Component/render assertions for stage labels + banner-in-both.
  - `deriveStage` + `formatHoursSaved` unit tests (T2/T3).
  - **Done — reconciled against repo convention:**
    - Loader contract (T1): dominantStatus (tie-break + count-majority),
      hasFailure (both), thumbnailUrl (processed/raw/null) all asserted. Added
      the one missing field: `createdAtIso` now asserted to be a round-trippable
      ISO string (it drives formatRelativeTime).
    - Pure helpers all unit-tested: deriveStage (T2), formatHoursSaved (T3),
      formatRelativeTime + sortActiveDrops (T4), recentFilterSort (T6).
    - **Component/render assertions: intentionally NOT automated.** The repo has
      no DOM render harness — no @testing-library/react, no jsdom, and only
      @shopify/polaris-types (types, not the WC runtime), so s-* elements can't
      mount in tests. The app-shell test documents this as "the human
      click-through gap." Decision (user-confirmed): the render layer (stage
      labels, banner-in-both, attention treatment, filter/sort UI) is verified
      by the in-app visual passes across T5–T7 + the T9 pass, which is stronger
      evidence than a test that can't mount the custom elements.
    - Gate: 474 unit (42 files), home + summary integration green, tsc + lint
      clean across every file the redesign touched.
- [x] **T9** — Verify in the running app (Always Works™)
  - Real drops in multiple stages: stage labels correct, no bar/badge
    contradiction, thumbnails render (raw fallback early), poll refresh advances
    a stage, filter/sort works, banner shows with existing drops, empty state
    unchanged. Typecheck + lint + test suite green.
  - **Automated gate (done):**
    - 474/474 unit pass. tsc clean.
    - Redesign's own integration tests 20/20 (home loader, summary loader,
      summary aggregate).
    - Lint: all redesign production code clean. The 3 QA scripts initially
      tripped no-console (console.log); fixed to console.warn → clean.
    - ⚠️ 8 integration failures in queues / api.uploads.complete / reject-gate
      are PRE-EXISTING: `git diff main...HEAD` shows those test files + their SUT
      are byte-identical to main, and they fail in isolation too (Redis/BullMQ
      job-count state-bleed, cf. project_integration_queue_test_flakes). Not
      caused by or fixable within this redesign. NOT a release blocker for #20.
  - **In-app visual passes (done across T5–T7, with screenshots):** stage labels
    correct ("Ready to review"/"Processing"/"Uploading photos"/"Finishing up");
    no bar/badge contradiction (bar removed); thumbnails render incl. raw
    fallback + null placeholder; blue review badge + subdued bg + sort-to-top;
    two separated s-sections; filter chips + right-aligned sort dropdown;
    "~5 min" range; banner on populated view with working CTA (navigates to
    billing). Poll-refresh-advances-a-stage: NOT yet observed live (fixtures are
    frozen — no real pipeline running to watch a stage tick).
  - **Cleanup done:** all 3 QA fixtures reverted + DB-verified back to baseline
    (shop ACTIVE, 0 [QA-SEED] drops, dress binding → AUTO_BOUND, real state 4
    active / 1 recent). Empty state re-screenshotted after the banner-hoist
    refactor — hero + value props + single CTA render correctly, no regression.
    Stale top-of-file doc comment rewritten to match the redesigned layout.
  - **One behaviour unverified by design:** poll-refresh advancing a stage live
    — the fixtures are frozen, so no real pipeline was running to watch a card
    tick. The poll mechanism is unit-tested; the visual tick would need a real
    drop processing through the worker.

## Review

Done — T1–T9 complete. The Drops home view went from a flat, low-signal screen
to a hybrid monitor+manage layout. Key outcomes vs. the original 4 complaints:
1. "Cards say nothing" → ActiveDropRow leads with a derived stage label +
   thumbnail + relative time; loader exposes the pipeline data it used to throw
   away (findDropStageInfo).
2. "Flat hierarchy" → status is the anchor (spinner + bold stage, or coloured
   attention badge), action demoted to tertiary; two zones split into separate
   s-sections.
3. "State reads as broken" → the contradictory full-bar removed; deriveStage
   gives honest, state-aware labels (BOUND→"Finishing up", not "Publishing";
   zero-asset PROCESSING→"Processing", not "Uploading").
4. "Wastes space / won't scale" → single-column dense rows; recent list gains
   client-side filter + sort.
Bonus fixes surfaced along the way: skip-trial banner conversion gap (now in
both branches), "~0.1 hrs" → "~5 min" time-saved, and the two-section split.

New files: deriveStage, formatRelativeTime, recentFilterSort,
ActiveDropRow (+sortActiveDrops), RecentDropsTable, useActivePoll. New tests:
deriveStage, formatHoursSaved, formatRelativeTime, recentFilterSort,
sortActiveDrops + extended loader contract. 3 reversible QA scripts kept under
scripts/qa-*. 474 unit + redesign integration green; 8 pre-existing queue/upload
integration flakes confirmed identical to main (out of scope).

Limitations / follow-ups:
- Render-layer behaviour is human-verified (no DOM harness in repo by
  convention); live poll-advance unobserved (needs a real pipeline run).
- BOUND-dominant PROCESSING drops are stale fixtures in prod they'd be COMPLETED;
  worth a separate look at why maybeCompleteDrop didn't fire on those, but out
  of scope here.

## Open risks / watch-items

- **Poll cost:** 12s revalidation re-runs the full loader (incl. active
  thumbnail signing). Acceptable at MVP scale; revisit if active-drop counts grow.
- **`formatHoursSaved` is shared** (summary screen) — T3 must not regress that.
- **Filter/sort is net-new scope** vs. the original "visual" ask — client-side
  keeps it contained (no loader contract change).
- **Stale `signGet` TTL** is 10 min; poll re-signs on each loader run, so a
  thumbnail URL never outlives a refresh cycle.

## Review

(to be filled in after implementation)
