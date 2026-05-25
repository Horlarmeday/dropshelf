## Problem Statement

Apparel and fashion merchants on Shopify run their business on **Drops** — frequent, high-volume releases of new seasonal lines, capsule collections, and rapid colorway restocks. After each photo shoot, a merchant faces a manual, repetitive workflow to make those photos shoppable:

1. Photographers deliver hundreds of raw flat-lay, ghost mannequin, or on-model shots.
2. Each image must be loaded into a generic editor (Photoroom, CleanPNG) to isolate the garment or standardize the background.
3. Files must be renamed by hand to strict conventions (e.g. `SKU_1002_Red_Front.jpg`) so a downstream bulk importer doesn't break.
4. Inside the Shopify Product admin, the merchant must click into every size and color permutation (Red/S, Red/M, Red/L…) and drag the correct image into the matching block.
5. SEO alt-text — critical for Google Images discovery — is almost universally skipped because writing it for every image is exhausting.

This "operational tax" costs 4–6 hours of high-value founder or ecommerce-manager time per Drop. Existing bulk-upload apps on the Shopify App Store are fragile and non-intelligent: a single misplaced character in a filename breaks the entire automated ingestion chain.

## Solution

**DropShelf AI** is a native embedded Shopify app, built exclusively for apparel and fashion brands, that automates the entire path from a folder of raw photos to a finished, image-bound Shopify catalog.

The merchant flow is:

1. In Shopify Admin, the merchant pre-creates draft **Products** with a defined variant grid (color × size). DropShelf does **not** create products, write descriptions, or set prices.
2. Inside DropShelf, the merchant starts a new **Drop** and selects the **Drop Scope** — the subset of draft Products being worked on right now. A Product may belong to only one active Drop at a time.
3. The merchant drags an unsorted folder of photos into DropShelf. Photos upload directly to Cloudflare R2 via short-lived presigned URLs; DropShelf's web layer never handles the bytes.
4. The pipeline runs in the background through three stages per photo: pre-pipeline **safety classification** → **background removal** (serverless BiRefNet/BRIA via fal.ai or Replicate, with `sharp` composing the matted subject onto a configured Brand Canvas) → **variant classification** (Gemini 2.5 Flash VLM, with optional **Color References** as ground truth and SEO alt-text generated in the same call) → **bind to Shopify** (`stagedUploadsCreate` + `productVariantAppendMedia`). Hero shots become a Variant's featured image; Gallery shots go to the Product's media gallery shared across colors. Live progress streams to the browser via Server-Sent Events.
5. Low-confidence VLM matches land in a per-Drop **Review Queue** for one-click confirmation. High-confidence matches auto-bind. Confirmed corrections backfill missing Color References.
6. The merchant returns to Shopify Admin to publish the now image-rich draft Products themselves.

Billing is Shopify-native via `AppSubscription` with three tiers (Starter / Growth / Scale), a 7-day trial that unlocks 10 welcome credits only (bounding platform AI exposure to ~$0.10/install), an in-app **Skip-trial CTA** that immediately converts the subscription for eager merchants, and per-photo overage above the included monthly **Credit** allotment reported daily as a single Shopify `appUsageRecordCreate` line item.

The MVP targets P95 < 5 minutes end-to-end for a 200-photo Drop. The four Day-90 success metrics are 50 paid subscriptions, 40% activation (install → first completed Drop), 60% Day-30 retention of paid subs, and AI cost / revenue ratio under 35%.

## User Stories

### Onboarding & Plan Selection

1. As a fashion-brand founder, I want to install DropShelf from the Shopify App Store with one click, so that I can evaluate it without account creation friction.
2. As a newly-installed merchant, I want to see a plan picker as my first screen, so that I understand the pricing up front before doing setup work.
3. As a new merchant, I want a 7-day free trial that doesn't charge me, so that I can evaluate DropShelf with real photos before committing financially.
4. As a new merchant, I want 10 welcome credits added to my account as soon as I approve a plan, so that I can run a small real Drop end-to-end during the trial.
5. As a new merchant, I want to cancel my subscription during the trial in Shopify Admin without being charged, so that I retain control over my money.
6. As an eager merchant during the trial, I want a "Activate plan now" button so that I can immediately unlock my full monthly credit allotment without waiting 7 days.
7. As a new merchant, I want the post-install landing screen to make my next action ("Run your first Drop") obvious, so that I know what to do without reading documentation.
8. As a new merchant, I want a welcome email from the founder reaching a real inbox, so that I feel I have a real human to ask if I get stuck.

### Drop Scope & Color References

9. As a merchant, I want to pick the Products I'm working on for this Drop via Shopify's native Resource Picker, so that I'm using the same picker I already know from Shopify Admin.
10. As a merchant, I want to see my selected Products with badges showing variant count, missing-color-reference indicator, and lock status, so that I can spot setup gaps before uploading.
11. As a merchant, I want to be blocked from adding a Product that's already in another active Drop, with a clear message naming the other Drop, so that I don't accidentally duplicate work.
12. As a merchant, after selecting my Drop Scope, I want a just-in-time prompt to add Color References (hex code or eyedropper from a past photo) for colors that don't have them, so that the AI matches my brand's specific shade of Sage correctly.
13. As a merchant, I want to skip the Color Reference prompt with one click, so that I'm never blocked from proceeding by an optional step.
14. As a merchant, I want confirmed Review Queue corrections to silently become Color References, so that the system gets smarter without me having to manage anything.

### Photo Upload

15. As a merchant on a desktop browser, I want to drag a folder of hundreds of photos onto a single drop-zone, so that I don't have to organize files or click-select them.
16. As a merchant, I want photos to upload directly to cloud storage in 6 parallel streams, so that a 200-photo upload finishes in minutes rather than waiting on a single upload pipe.
17. As a merchant, I want each uploading photo to show a thumbnail and per-photo progress, so that I can see exactly what's happening.
18. As a merchant, I want to see "Estimated cost: 154 credits (you have 510)" while uploading, so that I'm never surprised by what a Drop will consume.
19. As a merchant, I want to drag additional photos onto an already-populated upload screen, so that I can add to a Drop without restarting.
20. As a merchant, I want an explicit "Process N photos" button after uploads complete, so that I have one final chance to back out before spending credits.
21. As a merchant, I want a Save-and-exit option mid-upload that confirms what happens to in-flight and pending uploads, so that I can step away without accidentally losing work or wasting bandwidth.
22. As a merchant on a phone or tablet, I want a clear message that bulk upload requires a desktop browser, so that I don't fight a flow that wasn't built for touch input.

### Pipeline Processing

23. As a merchant, I want to watch the processing screen show overall progress, per-stage breakdown, and a virtualized thumbnail grid that updates as each photo finishes a stage, so that I feel something is actually happening during the 3–5 minutes.
24. As a merchant, I want each photo's thumbnail to switch from the raw upload to the background-removed version the moment matting completes, so that I get visual confirmation of the AI's work.
25. As a merchant, I want an "Email me when done" link on the processing screen, so that I don't have to babysit the browser.
26. As a merchant, I want a banner telling me how many photos will need review when processing finishes, so that I can mentally prepare.
27. As a merchant, I want a subtle "Reconnecting…" indicator if the live progress connection drops, so that I know the system is recovering, not broken.
28. As a merchant, I want to leave the processing screen and come back later (or from my phone) and see the same up-to-date state, so that the pipeline isn't tied to my browser staying open.

### Review Queue

29. As a merchant, I want low-confidence matches presented as one card per row sorted lowest-confidence-first, so that the riskiest decisions get my freshest attention.
30. As a merchant, I want each review card to show the photo next to the proposed color's reference swatch, so that I can compare them visually rather than guessing.
31. As a merchant, I want a one-click "Accept" button for matches I agree with, so that I can fly through the easy cases.
32. As a merchant, I want to change just the Color chip (or Product, or Role) without re-entering everything else, so that minor corrections are 2 clicks total.
33. As a merchant, I want the color dropdown to show a swatch next to every color option, so that I can scan and pick the right one without reading labels carefully.
34. As a merchant, I want a "Reject" option for photos that shouldn't be in this Drop at all, so that misidentified content doesn't pollute my catalog.
35. As a merchant, I want accept/reject decisions to feel instant via optimistic UI, so that the queue clears quickly even on slow networks.
36. As a merchant, I want to be blocked from finishing the Drop until all review items are resolved, so that I never accidentally ship a half-finished catalog.

### Drop Completion & Summary

37. As a merchant, after the Drop completes, I want a single summary card showing photos processed, variants bound, credits used, time saved, and review-queue corrections, so that I can see the value DropShelf delivered.
38. As a merchant, I want my Products to remain as Shopify drafts after DropShelf finishes, so that I retain final control over when they go live.
39. As a merchant, I want a "Drop Completed" email with the summary numbers, so that I get the wow moment even when I'm away from the laptop.
40. As a merchant, I want completed Drops to appear in a "Recent drops" table on the home view with date, photo count, and time saved, so that I have a personal history.

### Drops List Home View

41. As a returning merchant, I want my home view to be a list of Drops with in-progress drops as visually prominent cards on top, so that I immediately see what needs my attention.
42. As a merchant, I want a "New Drop" primary CTA visible at the top-right of the home view, so that starting work is always one click away.
43. As a merchant, I want each in-progress drop card to show a progress bar, current state, and a "Needs review" badge when applicable, so that I can triage at a glance.
44. As a merchant, I want clicking "Open Drop" on an in-progress card to take me to the right step for the Drop's current state (upload/processing/review), so that I'm never lost.
45. As a brand-new merchant with no Drops yet, I want an empty state with a focused illustration, a value statement, and the primary CTA, so that the first impression is welcoming rather than blank.

### Settings, Brand Canvas, Plan & Billing

46. As a merchant, I want a Settings page with three clear sections — Brand Canvas, Plan & Billing, Color Library — so that everything I might tweak is in one predictable place.
47. As a merchant, I want to set my Brand Canvas as a hex color or upload a texture image, so that all my processed photos share a consistent background.
48. As a merchant, I want to see my current plan, credit balance with a progress bar, period end date, and live overage accumulation in Plan & Billing, so that there are no billing surprises.
49. As a merchant, I want to upgrade my plan and have my credit balance immediately increase by the *difference* between old and new allotments (not reset), so that I never lose credits I've already paid for.
50. As a merchant, I want plan downgrades to apply at the next billing cycle (not immediately), so that I keep using what I already paid for this month.
51. As a merchant, I want a Color Library section listing all my Color References with edit-in-place rows, so that I can manage references outside the JIT capture flow if I want.
52. As a merchant nearing my credit cap, I want a "Credit Usage at 80%" email explaining what overage will cost and when credits refresh, so that I can plan ahead.
53. As a merchant, I want overage to be billed daily as a single line item on my Shopify subscription bill, so that my bill is clean instead of having one line per photo.
54. As a merchant, I want to do everything in Settings (including plan changes and Brand Canvas upload) from my phone, so that I'm not blocked when I'm not at my laptop.

### Data Export & Audit

55. As a merchant, I want a self-service "Export my data" button in Settings that emails me a ZIP of my Drops, Bindings, Color References, and Credit Transactions, so that I have my history without needing to file a support request.
56. As a merchant, I want an Activity Log view showing non-financial mutable actions (canvas changes, archives, reference edits), so that I can answer "why did this change?" questions about my own account.

### Webhooks, Uninstall, GDPR

57. As a merchant who uninstalls DropShelf, I want all my data — Drops, Assets, Bindings, Color References, Credit Transactions, R2 objects — to be deleted within Shopify's 48-hour `shop/redact` window, so that my data doesn't linger.
58. As a merchant who deletes a Product in Shopify Admin while it's in an active Drop, I want the Drop to flag the change clearly rather than silently failing, so that I know to take action.

### Help & Support

59. As a merchant, I want a "Need help?" form inside the app that auto-attaches my shop context and current Drop state, so that I don't have to manually explain everything when contacting support.
60. As a merchant, I want a public help center at `dropshelf.app/docs` covering install, first Drop, color references, plan changes, and troubleshooting, so that I can answer my own questions.
61. As a merchant, I want the in-app "Need help?" link to deep-link to the help-center article most relevant to my current screen, so that the right answer is one click away.

### Operations (internal-facing user stories)

62. As the DropShelf platform, I want every external AI provider call to use a deterministic idempotency key derived from `{assetId}:{stage}`, so that BullMQ retries never produce duplicate charges or duplicate Shopify media attachments.
63. As the DropShelf platform, I want Shopify GraphQL responses inspected for cost-throttle headroom, so that I self-throttle before hitting 429s rather than reacting to them.
64. As the DropShelf platform, I want a daily reconciliation alert when total AI cost / credit revenue exceeds 40% across the platform OR any single shop exceeds $50/day, so that pricing drift and runaway-shop bugs surface within 24 hours.
65. As the DropShelf platform, I want a weekly logical `pg_dump` written to a separate R2 bucket with 12-week retention, so that I have an off-platform escape hatch if Neon itself loses data.
66. As the DropShelf platform, I want a database-backed feature flag table supporting per-shop allowlist and percentage rollout, so that I can ship new VLM model versions or confidence thresholds to a slice of traffic.
67. As the DropShelf platform, I want every photo to flow through a pre-pipeline safety classifier that rejects obvious non-apparel content, so that I don't accrue BG-removal cost on uploads that violate the Acceptable Use Policy.

## Implementation Decisions

### Code organization

- **Single Node project**, no workspaces, built on `Shopify/shopify-app-template-react-router`. Sibling `worker/` directory next to the template's `app/`. Shared domain logic in `app/lib/`.
- **One Docker image, two Fly.io apps**: `dropshelf-web` and `dropshelf-worker`, scaled independently. See ADR 0006.
- Prisma datasource changed from the template's SQLite default to **PostgreSQL** (Neon Pro tier with 7-day PITR).
- TypeScript throughout. Polaris Web Components (`<s-*>`) is the **only** UI library; Polaris React is forbidden (ADR 0005). React renders host elements but does not own the design system.

### Modules to build

**Pure domain logic** (deep modules; no I/O):

- **Credit Ledger** — append-only `CreditTransaction` writes with cached `Shop.creditBalanceCache`. Public interface: `applyTransaction`, `computeBalance`, `previewOverage`, `monthlyReset`, `upgradeGrant`, `welcomeGrant`. Single source of truth for billing math (ADR 0001, ADR 0007).
- **Drop State Machine** — 6-state model `DRAFT → SCOPED → UPLOADING → PROCESSING → COMPLETED → ARCHIVED` with `PROCESSING → UPLOADING` backward edge for add-more-photos. Pure `canTransition(from, to, ctx)` and `transition(drop, event)`. Guards include scope-lock once uploads begin. "Review Needed" is a derived UI state, not a DB state.
- **Pricing & Plans config** — centralized plan definitions (Starter / Growth / Scale) with credit allotments, overage rates, trial duration, welcome credit count. Single TS module consumed by Credit Ledger and Shopify Billing wrapper.
- **Alt-text Template** — composes `[Color] [Product title] — [Role]` followed by a VLM-produced visual-attribute phrase. Pure string composition.

**Pipeline & AI**:

- **AI Provider Adapters** — three sibling interfaces with `live` and `mock` implementations swapped via `AI_PROVIDER` env:
  - **BG-removal adapter** — fal.ai / Replicate primary (BiRefNet or BRIA RMBG-2.0), Photoroom fallback. `sharp` handles resize, format normalize, canvas compositing in the same module. ADR 0004.
  - **VLM adapter** — Gemini 2.5 Flash primary (`responseSchema` for structured output), OpenAI fallback for outages only. ADR 0003.
  - **Safety classifier adapter** — pre-pipeline content moderation; rejects obvious non-apparel before BG cost accrues. Uses `gemini-2.5-flash-lite` (cheapest 2.5-family model — a two-boolean apparel/safe gate needs no more) combined with Gemini's built-in safety filter (`blockReason`); no separate moderation SKU.
- **Pipeline Workers** — three BullMQ stage consumers (`bg-removal`, `classify`, `bind-shopify`) plus an `ops` worker for non-pipeline jobs. Thin glue: pull job, call adapter, persist `Asset.pipelineStatus` and `Asset.costCents`, enqueue next stage. ADR 0008.
- **Idempotency module** — generates deterministic `{assetId}:{stage}` keys for providers that support them (Replicate, fal.ai). For Shopify mutations, performs `Binding.shopifyMediaId` pre-write dedup check.
- **Rate Limiting** — per-provider `bottleneck` wrappers + Shopify cost-aware self-throttle reading `extensions.cost.throttleStatus`. Per-queue BullMQ concurrency caps tuned to provider limits.

**Storage & external integrations**:

- **R2 Storage module** — mints presigned PUT URLs (5-min TTL, scoped per object, content-type and size limits enforced server-side), signs GET URLs for AI providers and Shopify, runs retention purge jobs. R2 versioning enabled on the assets bucket. All R2 specifics behind `mintUploadUrl`, `signGet`, `purgePrefix`.
- **Shopify Client Factory** — `clientForShop(shopId)` reads the offline access token from `Session`, configures a GraphQL client with retry middleware and cost throttling, returns it. Workers never read `Session` directly. Missing/expired token → typed error → worker marks Drop as `needs_reauth`. Tokens never appear in job payloads or logs.
- **Variant Snapshot module** — captures variant data (id, product id, product title, color, size, position) at Drop Scope lock; persisted as JSON on the `Drop`. Used as VLM target set; never refreshed mid-Drop. `products/update` webhook flags affected active Drops rather than auto-syncing.
- **Shopify Billing wrapper** — wraps `appSubscriptionCreate`/`Cancel`/`Update` and `appUsageRecordCreate`. Handles Skip-trial conversion, upgrade with `replacementBehavior: STANDARD`, downgrade queued for next cycle, daily batched overage reporting.

**Onboarding**:

- **Onboarding & Plan Picker flow** — post-install in-app plan picker → Shopify subscription approval redirect → return-to-app handler that issues the 10 welcome credits via Credit Ledger and creates the AuditLog entry. Distinct from session auth (handled by the template).

**Web app surfaces** (RR7 routes, Polaris WC):

- **Drops List Route** (`/app/drops`, also `/app` index) — loader fetches in-progress and recent drops; smart routing on row click sends merchant to the right wizard step.
- **New-Drop Wizard** — five sub-routes (`/scope`, `/upload`, `/:dropId/processing`, `/:dropId/review`, `/:dropId/summary`) sharing a `DropWizardHeader` with clickable stepper, visible Back button, Save-and-exit affordance, and destructive-back-navigation guards.
- **Drop Scope Picker surface** — App Bridge Resource Picker for adding + custom in-app list with lock/missing-reference badges + JIT Color Reference modal.
- **Color Reference Manager** — storage layer, JIT solicitation UI at scope-lock, eyedropper-from-past-photo capability, auto-backfill from confirmed Review Queue items. Surfaced both at Drop Scope and in Settings → Color Library. ADR 0002.
- **Upload Surface** — drop-zone (`<s-file-picker>`), thumbnail grid with per-photo upload state using local `URL.createObjectURL` blobs, direct-to-R2 6-way concurrent uploads, "Process N photos" CTA with live credit estimate, save-and-exit confirm modal handling in-flight vs pending photos.
- **Processing View** — overall + per-stage progress, virtualized thumbnail grid (only visible cells in DOM, batched SSE updates every 250ms), reconnect indicator, "email me when done" affordance. Thumbnail source switches from raw R2 to processed R2 per-photo as `bg_removed` events arrive.
- **Review Queue surface** — one large card per row, sorted lowest-confidence-first, swatch-decorated color dropdown options, optimistic accept/reject with rollback banner on failure.
- **Settings surface** — three `<s-card>` sections: Brand Canvas, Plan & Billing (incl. live overage panel + Skip-trial CTA when in trial), Color Library. Plus "Export my data" and "Activity log" affordances in the page header.
- **Pipeline Progress Event Bus** — internal pub/sub between worker job completion and the SSE endpoint. Worker publishes per-asset state-change events keyed by `dropId`; web subscribes per Drop via the SSE channel.
- **SSE Progress Channel** — `/app/api/drops/:dropId/events` server endpoint streaming the event bus to the browser. Native `EventSource` on the client.

**Cross-cutting**:

- **Email Sender** — `sendEmail(template, vars, shopId)` helper through Resend. Five templates as `@react-email/components` TSX files. Retries via `ops` queue. Per-send `EmailLog` row for diagnostic. Sender identity `Mahmuda from DropShelf <hi@dropshelf.app>` (founder reads replies until volume warrants noreply switch).
- **Webhook Handlers** — minimal set: `app/uninstalled`, `shop/redact` (transactional delete of all Shop-scoped rows + R2 prefix purge + scrub from Axiom/Sentry), `customers/redact`, `customers/data_request` (both reply "no customer PII held"), `products/delete`, `products/update`. All verified via HMAC.
- **Feature Flags** — `FeatureFlag` table with `key`, `default_enabled`, `enabled_for_shops` allowlist, `enabled_percentage`. Helper `isEnabled(flag, shopId)`.
- **Audit Log** — append-only `AuditLog` writer for non-financial mutable actions (Brand Canvas edits, exports, archives, Color Reference edits). Pruned on `shop/redact` and by `ops` job at >1 year age.
- **Cost Tracker** — populates `Asset.costCents` from BG-removal billing info, VLM token-derived cost, and Photoroom fallback when invoked. Daily reconciliation alert at the platform and per-shop thresholds defined in Cost Monitoring.
- **i18n Scaffold** — all UI strings keyed via `i18next` (or RR7 native). English-only bundle at launch. Shopify Admin locale read from the session token and stashed for future use.
- **Observability** — Sentry init for both web and worker, Axiom structured JSON logs, Postgres-backed pipeline metrics for cost/duration/error counts, UptimeRobot ping on healthcheck endpoint.

### Schema (Prisma) — high level

The complete schema lives in `docs/data-model.md`. Load-bearing decisions:

- **`Shop`** — Shopify domain, cached credit balance, brand canvas (hex or R2 key), subscription state mirror (`SubscriptionStatus`, `PlanTier`, `trialEndsAt`, `cappedAmountCents`).
- **`CreditTransaction`** — append-only ledger. Reasons: `WELCOME_GRANT`, `PLAN_GRANT`, `OVERAGE_GRANT`, `BG_REMOVAL_DEBIT`, `REFUND`, `EXPIRATION`. Balance computed as `SUM(delta)`, cached on `Shop`.
- **`Drop`** — Shop-scoped, 6-state machine, `scopedProductIds` list, `variantSnapshot` JSON captured at scope-lock, audit fields (`createdByStaffId`, `lastEditedByStaffId`).
- **`Asset`** — belongs to exactly one Drop (no cross-Drop reuse at MVP). R2 keys for raw and processed. `pipelineStatus` enum tracks pipeline progress; `costCents` accrued through pipeline.
- **`Binding`** — 1:1 with Asset post-classification. Carries `proposed_*` and `final_*` Product/Variant/Role/color/confidence. `reviewState` enum: `AUTO_BOUND | PENDING_REVIEW | ACCEPTED | CORRECTED | REJECTED`. Holds `shopifyMediaId` for idempotency.
- **`ColorReference`** — per-shop, per-product, per-color hex or swatch. Source provenance enum (merchant hex, swatch upload, eyedropper, auto-from-confirmed-binding).
- **`FeatureFlag`**, **`AuditLog`**, **`EmailLog`** — supporting tables.

### State machine summary

Drop transitions:

```
DRAFT      → SCOPED       (merchant locks scope; variant snapshot captured)
SCOPED     → UPLOADING    (first presigned URL minted)
UPLOADING  → PROCESSING   (all uploads received OR merchant clicks "Process N photos")
PROCESSING → UPLOADING    (merchant adds more photos; allowed until COMPLETED)
PROCESSING → COMPLETED    (all assets at BOUND/REJECTED/FAILED; no PENDING_REVIEW bindings)
COMPLETED  → ARCHIVED     (30-day inactivity OR merchant action)
```

Asset pipeline transitions:

```
PENDING_UPLOAD → UPLOADED → BG_REMOVING → BG_REMOVED → CLASSIFYING → CLASSIFIED
                                                                       ↓
                              BOUND ← BINDING_TO_SHOPIFY ← (no review or review accepted)
                                ↑
                              REJECTED (merchant rejected) or FAILED (unrecoverable)
```

### Trial / billing flow

```
Install
  → in-app plan picker
  → Shopify appSubscriptionCreate (trialDays: 7, cappedAmount per tier)
  → return to app
  → Credit Ledger: WELCOME_GRANT +10 only (plan allotment NOT credited yet)
  → empty-state CTA: "Run your first Drop"
  → first-Drop wizard usable; debits against 10 welcome credits
  → while in trial: Skip-trial CTA visible; merchant either waits or activates immediately
  → day 7 (or Skip-trial click): Shopify charges; PLAN_GRANT +allotment
  → uninstall/cancel before charge: no Shopify charge; max platform AI exposure ~$0.10
```

### Pipeline byte handoff

- Browser uploads photos directly to R2 via short-lived presigned PUT URLs. Fly never sees the upload bytes.
- Worker passes a signed R2 GET URL to providers that fetch URLs server-side (fal.ai/Replicate, Photoroom, OpenAI, Shopify); those fetch from R2 directly.
- **Gemini exception:** the Gemini Developer API can't fetch remote URLs (`fileData.fileUri` is Files API / GCS only), so for the safety + VLM-primary stages the worker fetches the bytes, downscales them (≤1568px, `VLM_MAX_IMAGE_EDGE`), and sends them inline as base64. Those bytes traverse the worker, bounded by the downscale.
- Worker pushes to Shopify CDN via `stagedUploadsCreate` with a signed R2 URL; Shopify pulls from R2.

### API contracts (internal)

- `/app/api/drops/:dropId/events` — `text/event-stream` SSE channel. Each event: `{type: 'asset_update', assetId, pipelineStatus, processedUrl?}` or `{type: 'drop_state', state}`.
- `/app/api/uploads/presign` — POST `{dropId, files: [{name, size, mime}]}` returns `[{assetId, presignedPutUrl, r2Key}]`.
- `/app/api/uploads/:assetId/complete` — POST signaling browser-side upload finished; enqueues the BG-removal job.
- `/app/api/asset/:id/thumb-url` — short-lived signed GET URL refresh for processed thumbnails when SSE-provided URL has expired.

### Observability & Cost

- **Sentry** on web and worker.
- **Axiom** for structured logs from both processes.
- **Pipeline metrics** in Postgres tables already needed for billing (no Prometheus/Grafana at MVP).
- **Daily reconciliation alert** fires when platform `SUM(asset.costCents) / SUM(credit revenue cents)` exceeds 40%, OR any shop's daily `costCents` exceeds $50.

### Backup & DR

- Neon PITR (Pro tier, 7-day window).
- R2 versioning on the assets bucket.
- Weekly `pg_dump` to a separate R2 bucket from the `ops` queue with 12-week lifecycle retention.

## Testing Decisions

### What makes a good DropShelf test

- **Tests external behavior, not implementation details.** A Credit Ledger test asserts "after applying X transactions, balance equals Y," not "the second SQL statement was an UPDATE."
- **Pure modules tested as pure functions.** Credit Ledger, Drop State Machine, Pricing & Plans, Alt-text Template, Idempotency keying are all pure; tests run in milliseconds without Postgres or Redis.
- **Integration tests use real Postgres (test DB) + real BullMQ (Redis) + mocked AI providers.** AI is non-deterministic and expensive; everything else is real. The `AI_PROVIDER=mock` env flag swaps real adapters for deterministic fixtures.
- **A separate weekly scheduled GitHub Actions workflow runs the live golden-set evaluation** against curated test cases to catch model drift. This is NOT a PR gate.
- **No browser e2e at MVP.** Shopify embedded apps are notoriously flaky to drive through Playwright due to iframe/session-token complexity. Revisit only after manual testing proves insufficient.

### Modules covered by tests (PR-gating)

**Pure domain (unit tests)**:

- **Credit Ledger** — append-only writes, balance computation (delta sum vs cached value reconciliation), `previewOverage` math, `monthlyReset` produces the correct EXPIRATION + PLAN_GRANT pair, `upgradeGrant` grants the *difference* between old and new allotments (not the full new allotment), `welcomeGrant` issues exactly 10 credits exactly once per subscription approval, the goodwill cap of 25 credits per shop per quarter is enforced.
- **Drop State Machine** — legal transitions accepted (including the `PROCESSING → UPLOADING` backward edge), illegal transitions throw typed errors, scope-lock guard prevents Scope mutation once any Asset has been uploaded, `PROCESSING → COMPLETED` blocked when any `PENDING_REVIEW` binding remains, the derived "Review Needed" computation matches binding aggregate state.
- **Pricing & Plans config** — plan lookup by tier, allotment values match the documented prices, overage rates match the documented per-photo amounts per tier, trial duration constant, welcome credit count constant.

**Integration tests**:

- **Idempotency** — duplicate provider calls with the same `{assetId}:{stage}` key produce one charge (driven by adapter mock behavior); Shopify mutations skip when `Binding.shopifyMediaId` is already set and the media exists on the Shopify side.
- **Webhook Handlers** — `shop/redact` deletes all Shop-scoped rows transactionally (verified by querying for residual rows after); R2 prefix purge job is enqueued; `customers/redact` and `customers/data_request` reply with a "no PII held" payload; HMAC verification rejects unsigned/forged requests; `products/delete` flags affected active Drops; `products/update` updates the relevant Drop's variant snapshot state correctly.
- **Shopify Billing wrapper** — Skip-trial CTA cancels the trialing subscription and creates a new one without `trialDays` (or uses `replacementBehavior: STANDARD`), with the credit ledger correctly transitioning from welcome-only to full plan allotment on charge confirmation; upgrade grants the *difference*; downgrade queued without mid-cycle clawback; daily overage aggregation produces exactly one `appUsageRecordCreate` per shop-per-day even when there are dozens of overage debits.
- **Full pipeline integration with mocked AI** — happy path: presign upload → simulate browser upload → BG-removal job → classify job (mock returns high-confidence response) → bind-shopify job → final state `BOUND`. Error paths: low-confidence VLM response → binding lands in `PENDING_REVIEW`; transient 5xx from BG-removal → retry succeeds; persistent 4xx → asset surfaces in Review Queue as failure; safety classifier rejects non-apparel → asset rejected before BG cost accrues; cap-exceeded mid-Drop → pipeline pauses and Drop is flagged.

### Prior art

- No existing tests yet (greenfield). The Shopify React Router 7 template ships with no test suite beyond typecheck/lint.
- BullMQ + Prisma + mocked-external-providers test patterns are well-established in the Node ecosystem; tests should follow these conventions without overcomplication.

## Out of Scope

### Out of scope for MVP

- **Product creation, copywriting, pricing, or inventory.** DropShelf operates on pre-existing draft Products only.
- **Cross-Drop Asset reuse.** Each Asset belongs to exactly one Drop. A "photo library" feature is deferred to a later phase.
- **Auto-publish of Products.** Photos are bound to drafts; the merchant publishes in Shopify Admin themselves. An optional "Publish from DropShelf" button may come later.
- **Multi-locale UI.** English only at launch. The i18n scaffold exists so adding locales later is translation work, not refactoring. Alt-text generation is also English-only.
- **Mobile bulk upload.** Bulk-upload step is desktop-only; everything else in the app works at 375px.
- **Per-Product or per-Drop Brand Canvas overrides.** Single shop-wide canvas only.
- **AI-generated scenes** (synthetic shadows, lifestyle backgrounds, contextual environments). Brand Canvas is a flat hex color or single uploaded texture.
- **Bulk actions in Review Queue.** No multi-select accept-all / reject-all; risk of bulk-mistakes outweighs convenience at MVP.
- **Keyboard shortcuts** in Review Queue. Deferred until usage data shows demand.
- **Browser e2e tests.** Shopify embedded apps are notoriously flaky in Playwright; deferred until manual testing proves insufficient.
- **External pentest.** Deferred until $5k MRR.
- **GrowthBook or other managed feature-flagging.** Use the in-app `FeatureFlag` table.
- **Real-time monthly summary or inactivity nudge emails.** Five transactional emails only at MVP (Welcome, Drop Completed, Drop Needs Attention, Trial Ending in 2 Days, Credit Usage at 80%).
- **Public Discord or community forum.** Defer until a real community volume exists.
- **In-app chat support (Intercom/Crisp).** Use the in-app "Need help?" form + email.
- **Tiered retention for processed R2 assets.** Single 30-day retention across all plans.
- **A merchant-configurable confidence threshold.** Platform-tuned only at MVP.
- **VLM provider routing by image complexity.** Single primary (Gemini 2.5 Flash) with OpenAI as outage fallback only.
- **Self-hosted GPU pipeline for BG-removal.** Managed serverless (fal.ai/Replicate) only.
- **Variant cap on plans.** Credits are the sole usage cap (ADR 0001).
- **DPA (Data Processing Agreement) generation for EU merchants.** Add once an EU merchant explicitly requests it.

## Further Notes

### Critical ADRs

The implementation must respect these architecture decisions:

- ADR 0001 — Credits are the sole usage cap.
- ADR 0002 — Color grounding via optional Color Reference.
- ADR 0003 — Gemini 2.5 Flash as primary VLM, OpenAI as outage fallback only.
- ADR 0004 — Serverless BiRefNet/BRIA + sharp for background removal.
- ADR 0005 — Polaris Web Components only; Polaris React forbidden.
- ADR 0006 — Two Fly.io apps from a single Docker image.
- ADR 0007 — Trial unlocks welcome credits only; plan allotment unlocks on first successful charge.
- ADR 0008 — Per-stage BullMQ queues.

### Unit economics anchor

The variable cost per photo is ~$0.010 (BG removal $0.005 + VLM $0.002 + ephemeral storage / overhead $0.003). Plan margins assume this number. The Cost Tracker exists to verify it in production, with a daily reconciliation alert if the cost / revenue ratio exceeds 40%. Any AI provider change must hold the unit cost or improve it.

### Performance SLO

P95 < 5 minutes end-to-end for a 200-photo Drop, excluding upload, at concurrency 10 / 5 / 2 across BG-removal / classify / bind-shopify queues. Worse than budget triggers a Sentry alert. This is both the marketing claim and the tuning anchor.

### Reference documents

- `CONTEXT.md` — full domain context, glossary, scope boundaries, operational decisions.
- `docs/data-model.md` — complete Prisma schema.
- `docs/wireframes.md` — ASCII layouts + Polaris WC component trees for the four key screens.
- `docs/microcopy.md` — voice and style guide for all user-facing strings.
- `docs/emails.md` — drafts of all five transactional emails.
- `docs/adr/*.md` — architectural decision records.
