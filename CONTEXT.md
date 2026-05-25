# DropShelf AI — Domain Context

## Glossary

### Drop
A merchant-initiated batch of new apparel arrivals processed in a single DropShelf session. A Drop consists of N Products. The Drop itself is a workflow/session concept, not necessarily a persisted Shopify resource.

### Drop Scope
The subset of draft Products the merchant has nominated as in-scope for the current Drop. The VLM matches uploaded photos only against variants belonging to Products in the Drop Scope. Merchant defines this before uploading photos (multi-select picker, or by selecting a Shopify Collection).

A given Product can only belong to **one active Drop at a time**. Adding a Product to a new Drop while it is in another active Drop is rejected with a clear message indicating which Drop currently holds it.

### Ownership scope
Credits and Drops are **Shop-scoped**, not User-scoped. Any staff with DropShelf access can see and resume any in-progress Drop in the shop. Each Drop records `created_by` and `last_edited_by` (staff IDs) for audit. Concurrent Drops in the same shop are allowed, subject to the Product-lock rule above.

### Product
The canonical **unit of work**. One Product = one Shopify [Product](https://shopify.dev/docs/api/admin-graphql/latest/objects/Product) (e.g., "Heavyweight Crewneck"). Each Product owns Variants representing the color × size permutations.

### Variant
A Shopify [ProductVariant](https://shopify.dev/docs/api/admin-graphql/latest/objects/ProductVariant) — a specific color/size combination of a Product (e.g., "Heavyweight Crewneck / Sage / M"). Images are bound to Variants via the variant-image relationship in Shopify's GraphQL API.

### Raw Asset
An unprocessed image file uploaded by the merchant. Has no inherent association to a Product or Variant until the AI pipeline assigns one.

### Processed Asset
A Raw Asset after background stripping. Still unassociated until variant matching completes.

### Bound Asset
A Processed Asset that has been matched to a specific Variant and pushed to Shopify's CDN.

### Hero Shot
The single best front/hero photo for a given Color of a Product. Bound as the **featured image** of every Variant sharing that Color (Color/S, Color/M, Color/L all share the same featured image since size doesn't change appearance). One Hero per Color per Product.

### Gallery Shot
A non-hero angle (back, side, detail, on-model). Bound to the **Product's** media gallery, shared across all Variants.

### Credit
The merchant's unit of billable consumption. **One Credit is debited per Raw Asset upon successful completion of background removal.** Pre-BG-removal failures (corrupt files, format rejection) are free. Downstream failures (VLM low confidence, bind error) are not refunded — the costly external API call has already been spent.

### Confidence Threshold
The minimum VLM confidence score for a Bound Asset to auto-bind. Below threshold = queued in a per-Drop **Review Queue** for one-click merchant confirmation. Threshold is platform-tuned, not merchant-configurable (at least initially).

### Color Reference
Optional ground-truth signal attached to a Color option of a Product: either a **hex code** or an **eyedroppered pixel** from a previously bound photo. Used by the VLM during color matching (see ADR 0002). Solicited **just-in-time** at Drop Scope selection (inline panel listing colors-in-scope lacking references; one-click skip). Auto-backfilled from confirmed Review Queue items.

## Scope Boundaries

### What DropShelf does
- Background removal / standardization on Raw Assets
- Image → Variant matching against an existing draft catalog
- SEO alt-text generation
- Bulk upload to Shopify CDN and variant-image binding

### What DropShelf does NOT do
- Product creation (titles, descriptions, pricing, inventory)
- Variant grid definition (option names, option values)
- Copywriting beyond alt-text

The merchant pre-creates draft Products with a defined variant grid (manually or via Shopify CSV) **before** invoking DropShelf. DropShelf's input set is the photos; its target set is the existing draft variants.

## Operational Surfaces

### Review Queue
Per-Drop queue of low-confidence VLM matches and persistent processing failures. Each item is a card: photo + editable chips (Product, Color, Role) + Accept/Reject. Chip dropdowns are scoped to the current Drop Scope. Most corrections = 2 clicks. Confirmed corrections auto-backfill missing Color References.

### Alt Text
Per-image, generated in the same VLM call as classification (no separate cost). Template: `[Color] [Product title] — [Role]` followed by a short VLM-produced visual-attribute phrase (e.g., "ribbed crewneck, dropped shoulder, oversized fit"). English-only at MVP; market locales deferred.

### Brand Canvas
Shop-wide background canvas configured in Settings. Either a hex color (default `#FFFFFF`) or an uploaded texture image. `sharp` composites the matted subject onto this canvas during pipeline finalization. Per-Product or per-Drop overrides are deferred.

### Post-Drop Summary
At Drop completion, merchant sees a single summary card: photos processed, credits used, estimated time saved (fixed minutes-per-photo multiplier), alt texts generated, Review Queue corrections made. No historical dashboards in MVP.

## Repository Layout

DropShelf builds on the official [Shopify React Router 7 app template](https://github.com/Shopify/shopify-app-template-react-router), preserving its structure:

```
/
├── app/                          # Shopify template root (web)
│   ├── routes/                   # RR7 flat routes (auth, app shell, webhooks)
│   ├── shopify.server.ts         # @shopify/shopify-app-react-router config
│   ├── db.server.ts              # Prisma client
│   └── lib/                      # NEW — shared domain logic
│       ├── credit-ledger.ts
│       ├── drop-state.ts
│       ├── shopify-client.ts     # clientForShop(shopId) factory
│       └── queues.ts             # BullMQ queue + job type defs
├── worker/                       # NEW — BullMQ consumers
│   ├── index.ts                  # worker entry point
│   ├── bg-removal.ts
│   ├── classify.ts
│   ├── bind-shopify.ts
│   └── ops.ts                    # R2 purge, daily overage report, monthly reset
├── prisma/
│   └── schema.prisma             # Postgres (changed from template's SQLite default)
├── extensions/                   # Shopify app extensions (if added later)
├── package.json                  # single package; scripts: start, worker:start
├── Dockerfile                    # one image; CMD chosen by Fly app
└── shopify.app.toml
```

Single `package.json`, single `tsconfig.json`. No workspaces. Two Fly apps deploy the same Docker image with different start commands.

## Runtime Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│  Merchant browser (Shopify Admin iframe)                           │
│  ├─ React Router 7 + Polaris Web Components                        │
│  ├─ App Bridge (session token, Resource Picker, Save Bar, Toast)   │
│  ├─ Direct PUT to R2 via presigned URLs (upload path)              │
│  └─ SSE stream from worker for pipeline progress                   │
└──────────────┬─────────────────────────────────────────────────────┘
               │  HTTPS (session-token JWT)
               ▼
┌────────────────────────────────┐    ┌──────────────────────────────┐
│  Fly app: web (RR7)            │    │  Fly app: worker (BullMQ)    │
│  - Auth, loaders/actions       │    │  - Pipeline jobs             │
│  - Mint presigned R2 URLs      │    │  - Calls BG-removal, VLM     │
│  - Enqueue jobs                │    │  - Writes processed → R2     │
│  - SSE progress endpoint       │    │  - Pushes to Shopify CDN     │
└──────────────┬─────────────────┘    └────────┬─────────────────────┘
               │                               │
               ▼                               ▼
        ┌──────────────┐               ┌──────────────────┐
        │ Neon Postgres│◄──────────────│ Redis (Fly)      │
        │ (state, ledger)              │ (BullMQ queue)   │
        └──────────────┘               └──────────────────┘

         Cloudflare R2 ─── Signed URLs ──► fal.ai / Replicate / Gemini
         (raw + processed)                  (fetch bytes directly)
                  │
                  └── Signed URLs ──► Shopify stagedUploadsCreate → CDN
```

### Hosting
- **Web** and **worker** are two Fly.io apps built from a single Docker image, scaled independently. Web scales on HTTP load; worker scales on BullMQ queue depth.
- **Database**: Neon Postgres (separate from compute, scale-to-zero).
- **Queue**: BullMQ on Redis (Fly).
- **Object storage**: Cloudflare R2 for raw + processed assets (30-day retention).
- **Progress channel**: Server-Sent Events from worker → web → browser.

### Upload & byte handoff
- Browser uploads photos **directly to R2** via short-lived presigned PUT URLs. Fly never sees the upload bytes.
- Worker passes a **signed R2 GET URL** to providers that fetch URLs server-side — fal.ai/Replicate (matting), Photoroom v2 edit (BG-removal fallback), OpenAI (VLM fallback), and Shopify. Those bytes never traverse Fly.
- **Exception — Gemini (safety + VLM primary):** the Gemini Developer API does NOT fetch remote URLs (`fileData.fileUri` accepts only Files API / GCS URIs — a signed R2 URL returns 400). So the worker fetches the bytes, **downscales** them (≤1568px, `VLM_MAX_IMAGE_EDGE`), and sends them **inline as base64**. For the two Gemini stages, image bytes DO traverse the worker — bounded by the downscale. `sharp` compositing in BG-removal is likewise a local-bytes step.
- Worker pushes to Shopify CDN via `stagedUploadsCreate` with a signed R2 URL; Shopify pulls from R2.

### Data flow pattern
- **Default**: React Router 7 `loader`/`action` for reads/writes. No client-side data lib.
- **Exception**: the live Drop pipeline view uses a small client component subscribed to an SSE stream that patches loader-provided initial state.

## UI Stack

The embedded app UI is built **exclusively with Polaris Web Components** (the `<s-*>` custom elements). Polaris React is deprecated and is **not** used. All app surfaces — Drop Scope picker, upload zone, Review Queue, settings, post-Drop summary — render via Polaris Web Components inside React Router 7 route components.

This implies:
- React renders host elements but does not own the design system.
- Forms use Polaris Web Component form elements; do not import `@shopify/polaris`.
- Any component DropShelf has historically reached for in Polaris React (DataTable, IndexTable, ResourcePicker) must be implemented using the Web Component equivalents or composed from Web Component primitives.

### Gap-fill policy
When a needed UI pattern is not covered by Polaris Web Components:
1. **First**: compose it from existing `<s-*>` primitives.
2. **Only if genuinely impossible**: author a custom Web Component styled with Polaris design tokens.
3. **Never**: import non-Shopify UI libraries (Material UI, Radix, Headless UI, shadcn) — they break visual coherence inside Shopify Admin.
4. **Never**: reach for Polaris React as an escape hatch — it is deprecated and unsupported.

### App Bridge integration
DropShelf uses the following App Bridge surfaces:
- **Session token (JWT)** for authenticating backend API calls — required, non-negotiable.
- **Resource Picker** for Drop Scope selection (let merchants pick draft Products using Shopify's native picker).
- **Save Bar** for unsaved-changes UX in Settings.
- **Toast** for success/error notifications.

All other App Bridge features (Modal, Loading, Print, Scanner) are not used until a concrete need arises.

### Onboarding & Trial
Install → in-app plan picker → Shopify subscription approval (`appSubscriptionCreate` with `trialDays: 7`, plan-tier `cappedAmount`) → return to app.

- **On subscription approval**: ledger credited with **10 welcome credits only**. The plan's monthly allotment is not yet credited.
- **During trial (7 days)**: merchant may run the first-Drop wizard, debiting welcome credits. A persistent "Activate [Plan] now" CTA is visible and prominently surfaced when welcome credits are low.
- **On first successful Shopify charge** (trial end or Skip-trial activation): plan's full monthly allotment (500 / 2000 / 5000) added to the ledger.
- **Trial cancellation/uninstall before charge**: ledger reset; no Shopify charge. Maximum platform AI exposure per install: ~$0.10.

See ADR 0007 for the rationale and reconciled flow.

### Data Model
See [docs/data-model.md](./docs/data-model.md) for the Prisma schema sketch. Key decisions:
- Credits as **append-only ledger** with cached `Shop.creditBalanceCache`.
- Asset belongs to **exactly one Drop** (no cross-Drop reuse at MVP).
- Variant data **snapshotted into the Drop** at scope-lock; outside Drops, live GraphQL lookups only (no local Variant mirror).
- `Asset.pipelineStatus` tracks where a photo is in processing; a separate `Binding` row carries proposed/final variant decisions and review state.
- 6-state `Drop` machine: `DRAFT → SCOPED → UPLOADING → PROCESSING → COMPLETED → ARCHIVED`. "Review Needed" is derived from Binding states, not a DB state. `PROCESSING → UPLOADING` is allowed for add-more-photos.

### Internationalization
UI is English-only at MVP but architected for i18n: all strings live in translation files (`i18next` or RR7 native). Shopify Admin locale is read from the session token and stashed for future locale rendering. Adding locales later is translation work, not refactoring.

### Customer Support
In-app "Need help?" form (Polaris-styled) auto-captures shop context (`shopifyDomain`, `currentDropId`, `pipelineStatus`, recent errors) and submits to support email/HelpScout. No chat widget or public community at MVP.

### GDPR / Privacy
- `shop/redact` → transactionally delete all rows for the Shop + purge R2 prefix (`shops/{shopId}/*`) + scrub shop tag from Axiom and Sentry.
- `customers/redact` and `customers/data_request` → reply "no customer PII held" (DropShelf processes product photos, not customer data).
- Privacy policy explicitly limits data scope to: shop domain, staff IDs, billing metadata, product photos. No customer-facing data.

### Rate Limits
Each external provider wrapped in a `bottleneck`-style rate-limiter middleware. BullMQ worker concurrency capped to match worst-case provider limits. Shopify GraphQL responses inspected for `extensions.cost.throttleStatus`; self-throttle before hitting 429. BullMQ retry policy handles 429s with exponential backoff. No distributed Redis token bucket at MVP.

### Job Queue Topology
Four BullMQ queues (ADR 0008):
- `bg-removal` — high concurrency, idempotency-keyed, retry x3
- `classify` — medium concurrency, retry x3, alt-text generated in same call
- `bind-shopify` — low concurrency, dedup-check before write, retry x1
- `ops` — R2 purge (daily), dead-letter triage, daily overage `appUsageRecordCreate`, monthly credit reset

### Idempotency
- AI providers receive deterministic `idempotency-key` headers derived from `{assetId}:{stage}` where supported (Replicate, fal.ai). Gemini has no native key; retries on Gemini are accepted as small over-spend risk.
- Shopify mutations check `Binding.shopifyMediaId` before writing; if set, query Shopify for the media and reconcile.

### Worker → Shopify Authentication
Worker never reads `Session` table directly. A `clientForShop(shopId)` factory fetches the offline access token, configures a Shopify GraphQL client with retry + cost-aware throttling, and returns it. Missing/expired token → typed error → worker marks Drop as `needs_reauth`. Tokens never appear in job payloads or logs.

### Plan Changes & Credit Refresh
- **Upgrade**: immediate; Shopify prorated charge via `replacementBehavior: STANDARD`; `CreditTransaction` grants the *difference* between new and old plan allotments (preserves existing balance).
- **Downgrade**: applies at next billing cycle; merchant keeps current allotment until then. No mid-cycle clawback.
- **Monthly refresh**: at each billing cycle start, two `CreditTransaction` rows — `EXPIRATION` debit of old balance + `PLAN_GRANT` credit of new allotment. Balance resets cleanly. Standard SaaS reset semantics aligned with the exec summary's margin model.

### Overage Handling
- Per-photo overage debits start immediately at credit N+1 (no grace).
- Each overage photo creates a `CreditTransaction` flagged `overage: true`.
- Daily `ops` cron aggregates the previous day's overages per shop and calls Shopify `appUsageRecordCreate` once with a summary description (e.g., "DropShelf overages: 47 photos × $0.09 = $4.23"). One clean line on merchant's Shopify bill per day.
- In-app Plan & Billing surface shows live overage accumulation.

### Performance SLO
**P95 < 5 minutes** end-to-end for a 200-photo Drop (excluding upload), achievable at concurrency 10/5/2 across BG-removal / classify / bind-shopify queues. Set as marketing claim, alert threshold, and tuning anchor. P95 > 5min triggers a Sentry alert.

### Beta Program
- **Cohort**: 10 hand-picked founders sourced via direct DM (Instagram / LinkedIn / Reddit), not a public application form.
- **Term**: 4 weeks, free.
- **Exchange**: one 30-min feedback call + permission to quote anonymously.
- **Post-beta retention hook**: 50% off for 6 months (founder pricing), auto-applied on conversion.

### Day-90 Launch Success Bar
Four explicit targets; missing any one triggers a specific investigation:
1. **50 paid subscriptions** — commercial milestone
2. **40% activation** (installs → first completed Drop) — proves wow moment
3. **60% Day-30 retention of paid subs** — proves stickiness
4. **<35% AI cost / revenue ratio** — proves unit economics

Everything else (MRR, NPS, overage rate, etc.) is instrumented but not a success gate.

### Transactional Emails
Five emails at MVP via Resend, all routed through `app/lib/email/` templates:
1. Welcome (on install)
2. Drop Completed
3. Drop Needs Attention (failed jobs / review queue items unaddressed)
4. Trial Ending in 2 days
5. Credit Usage at 80%

Deferred (post-launch): monthly summary, inactivity nudge, runaway-cost warnings beyond 80%, Shopify-redundant subscription confirmations.

### Refund Policy
- **No refunds** for "AI disagreement" — Review Queue is the merchant's correction window; auto-bound photos were high-confidence and accepted by inaction.
- **Automatic re-grant** for system errors (provider 5xx, DropShelf bugs) — already implicit in retry logic.
- **Goodwill cap**: up to 25 credits per shop per quarter at support discretion.
- Published in FAQ and Settings → Plan & Billing.

### Pre-Launch Security
- GitHub Dependabot (npm) + GitHub secret scanning
- Trivy in CI for Docker image vulnerabilities
- gitleaks pre-commit hook for accidental key commits
- Shopify webhook HMAC verification via template middleware
- R2 presigned URL hardening: 5-min TTL, scoped per object, server-enforced content-type and size limits
- External pentest **deferred** until $5k MRR

### App UI/UX Design

#### Information Architecture
- Top-level nav (`<s-app-nav>`): **Drops** + **Settings** + `?` Help icon (top-right).
- No separate Color Library route — lives inside Settings as one of three sections (Brand Canvas, Plan & Billing, Color Library).

#### Drops List (the home view)
Two-section layout: in-progress drops as cards on top (progress, status badge, needs-review indicator), recent completed drops as a dense `<s-table>` below. Primary "New Drop" CTA top-right. First-install empty state pairs an illustration, value statement, and the primary CTA.

#### New-Drop Wizard
Multi-step with separate routes + a persistent stepper at the top:
1. `/app/drops/new/scope` — Resource Picker modal + JIT color reference modal
2. `/app/drops/new/upload` — drop-zone → thumbnail grid + per-photo upload progress → explicit "Process N photos" CTA, with live credit estimate; 6 concurrent direct-to-R2 uploads; no hard cap
3. `/app/drops/:dropId/processing` — overall progress + per-stage breakdown + virtualized thumbnail grid + "email me when done" link; SSE-driven
4. `/app/drops/:dropId/review` — Review Queue (when needed)
5. `/app/drops/:dropId/summary` — completed Drop summary card

Navigation: visible Back button in step header + clickable stepper segments for completed steps + "Save and exit" returns to Drops list with state preserved. Guards on destructive back-navigation (e.g., scope is locked once uploads begin). Browser Back works as a bonus.

#### Review Queue Screen
One large card per row, sorted lowest-confidence first, color reference swatch inline next to the photo for visual comparison. Each card: photo + editable chips (Product, Color, Role) scoped to the Drop Scope + Accept / Reject buttons. No bulk actions or keyboard shortcuts at MVP.

#### Empty States
Per-surface, distinct illustration + one-line value statement + primary CTA + optional help-center link. Review-queue-empty is framed as a positive end-state (no CTA). In-progress section hides when empty rather than rendering a placeholder.

#### Responsive / Mobile
Full mobile support at 375px for: Drops list, Settings (all sections including plan changes, brand canvas upload, color references), Review Queue, Processing view, Summary. The **bulk upload step is desktop-only** with clear messaging ("DropShelf is designed for dragging hundreds of photos at once — please continue on a desktop browser").

#### Loading States
Polaris-standard. Skeleton screens for initial content loads. Inline spinners on action buttons. **Optimistic UI** for trivial actions (Review Queue accept/reject, Settings toggles). No loading state for transitions under 200ms.

#### Visual Style
Pure Polaris Web Components defaults for all in-app tokens (colors, fonts, spacing) — passes App Store review easily and feels native inside Shopify Admin. Brand personality lives in **illustrations** (empty states, onboarding) and the marketing site, not in in-app tokens.

### Wireframes
Layout sketches + Polaris WC component trees for the four key screens (Drops list, Upload, Processing, Review Queue) in [docs/wireframes.md](./docs/wireframes.md). Settings sections and minor screens described in prose.

### Microcopy
Style guide in [docs/microcopy.md](./docs/microcopy.md): direct, friendly, terse. Imperative CTAs. Blame-neutral errors. Numerals over words. No "please," no "sorry," no celebratory adjectives.

### Accessibility
WCAG 2.1 AA target. axe-core integrated in CI to catch a11y regressions on every PR. One manual NVDA/VoiceOver pass on the four key screens before public App Store launch.

### Brand Assets
DIY visual system to control costs:
- **Logo**: hand-composed in Figma using Phosphor/Lucide icons as building blocks; bold and readable at 64×64 for App Store thumbnail.
- **Illustrations**: [Storyset](https://storyset.com) for all empty-state and onboarding illustrations — one consistent style across the app and marketing site; customizable accent color; $5 one-time to remove attribution.
- **Icons in-app**: Polaris's built-in `<s-icon>` library.

### Marketing Site
- **Stack**: Astro + Starlight on Cloudflare Pages.
- **Domains**: `dropshelf.app` for marketing + docs + legal; `app.dropshelf.app` for the embedded Shopify app on Fly.
- **Home page structure**: hero → 90s autoplay-muted captioned video → problem → solution → pricing → FAQ → footer.
- **SEO targets**: `shopify bulk variant images`, `fashion product photo automation`. `SoftwareApplication` JSON-LD for App Store snippet enhancement.

### Transactional Email Copy
Five templates documented in [docs/emails.md](./docs/emails.md): Welcome, Drop Completed, Drop Needs Attention, Trial Ending in 2 Days, Credit Usage at 80%.
- **Sender**: `Mahmuda from DropShelf <hi@dropshelf.app>`
- **Reply path**: real inbox (founder reads), switched to noreply only when volume requires it.
- **Templates**: `@react-email/components` TSX files in `app/lib/email/templates/`; sent via Resend.
- **DNS**: SPF + DKIM + DMARC (quarantine policy) on `dropshelf.app` apex. Domain warmed up by sending first 20 emails to the beta cohort over a week before App Store launch.

### Help Center
Public help center on Mintlify (or Astro Starlight) with ~10 launch articles covering install, first Drop, color references, plan changes, troubleshooting. In-app "Need help?" link (Q47) deep-links to context-relevant article based on the current screen.

### Migration Discipline
Every Prisma migration must run safely with the **previous deploy's code** still executing — additive-only by default. Risky changes (rename column, drop enum value, semantic shift) require a two-PR expand/contract sequence. Postgres enums: `ADD VALUE` is safe; `DROP VALUE` follows expand/contract. Documented as a code-review checklist.

### Backup & Disaster Recovery
- **Neon PITR** on Pro tier (7-day window) — primary defense against accidental data corruption or bad migrations.
- **R2 versioning** on the assets bucket — recovers accidental object purges.
- **Weekly `pg_dump`** to a separate R2 bucket from the `ops` queue, retained 12 weeks via bucket lifecycle rule. Off-platform escape hatch for "Neon itself loses data."
- Total cost at MVP volume: <$15/month.

### Feature Flags
Database-backed `FeatureFlag` table with `key`, `default_enabled`, `enabled_for_shops` (allowlist), `enabled_percentage` (0–100). Helper `isEnabled(flag, shopId)`. Used for VLM model version rollouts, confidence-threshold experiments, provider A/B tests, and UI changes. Migrate to GrowthBook cloud when experiment-grade analytics or kill-switch SLAs become necessary.

### Data Export (GDPR Portability)
Self-service "Export my data" in Settings. Generates a ZIP of CSVs (`drops`, `bindings`, `color_references`, `credit_transactions`) + `account.json`. No photo files (already in Shopify CDN). Async via `ops` queue. Signed R2 URL valid 24h emailed to the merchant.

### Branding & Legal
- Name verification: domain availability (`.com`/`.app`), Shopify App Store collision search, USPTO TESS search for "DropShelf" in class 9 (software). Intent-to-use TM filed once name clears.
- ToS / Privacy Policy / Acceptable Use Policy: launched on credible templates (Stripe Atlas + iubenda, ~$30/yr). Nigerian commercial lawyer with SaaS experience reviews at first 10 paying customers (~$70–200 USD).
- AUP forbids non-apparel imagery, illegal content, content the merchant doesn't own. Pre-pipeline safety classifier (Gemini's free safety filter or OpenAI moderation) rejects obvious non-apparel before BG-removal costs accrue. AI disclaimer in ToS: merchant accepts AI output is best-effort and remains responsible for published content.

### Security Operations
- **Secret rotation**: quarterly (90 days) calendar reminder rotates Gemini, fal.ai, Replicate, Photoroom, Shopify API secret. Rotate-on-incident applies on top.
- **Audit log**: append-only `AuditLog` table captures non-financial mutable actions (canvas changes, exports, archives, ColorReference edits). Pruned on `shop/redact` and by `ops` job for entries older than 1 year.

### Cost Monitoring
Per-`Asset.costCents` populated as pipeline stages complete (BG-removal billing info, VLM token-derived cost, Photoroom fallback when invoked). Daily reconciliation alert fires if:
- `SUM(asset.costCents) / SUM(credit_revenue_cents)` exceeds 40% across the platform, OR
- Any single Shop's daily `costCents` exceeds 5000 (= $50).

**Provider cost constants (verified May 2026):**
- **fal.ai BiRefNet/v2 matting** — $0.00111/compute-second, ~$0.002–0.005/call; tracked as 1¢ (over-estimate, trued up by #27 against fal `billable_units`).
- **Photoroom fallback** — calls the **v2 `/edit` (Image Editing API)** endpoint, billed at Photoroom's **API "Plus" tier = $0.10/call** (NOT $0.02 — that is the Basic remove-bg endpoint, which is v1 POST-only multipart and can't pull a remote R2 URL). Photoroom's *API* billing tiers (Basic/Plus/Enterprise) are a separate product line from its *consumer-app* plans (Free/Pro/Max/Ultra); DropShelf is billed on the API line. `PHOTOROOM_COST_CENTS` must therefore be **10**, not 2. Because the fallback is the single most expensive op in the pipeline, the fallback fire-rate is the dominant lever on blended per-image cost — see the fallback-trigger note below.
- **Gemini safety (2.5-flash-lite) + VLM (2.5-flash)** — sub-cent real cost; floored to 1¢ in tracking. Token cost is NOT meaningfully reducible by downscaling above 384px (2.5 tiling is aspect-ratio-based, not pixel-based, above 384px).

**Safety-stage placement (decided — keep inline, measure first):** Safety runs as Step 1 inside the `bg-removal` job (serial, before matting). Splitting it into its own pre-stage queue is a real-but-marginal P95 optimization: safety is pure network I/O (no `sharp`/CPU), so a slot blocked on its `await fetch` isn't consuming the scarce resource (matting CPU/memory) — it just occupies a slot count, which can be raised. Decision: **do not split yet.** Raise `bg-removal` concurrency if needed and instrument whether the serial safety hop actually shows in P95 before adding a 5th queue + state + rejection-accounting. Split only if data justifies it (then it's a clean ADR 0008 amendment).

**Exact-hash dedup (decided — measure duplicate-rate passively first):** Re-running the full pipeline on an identical re-uploaded file wastes the full COGS (~2–13¢ incl. fallback). Exact SHA-256 dedup (keyed on shopId + contentHash) could skip it — but (a) it reverses the documented "Asset belongs to exactly one Drop" invariant (needs a new ADR + additive migration), (b) the dedup reuse path MUST still debit 1 credit (merchant pays per processed image regardless — ADR 0001; dedup is a COGS saving for the platform, never a merchant discount), and (c) ROI depends on an unknown exact-duplicate rate. Perceptual hashing is rejected: false collisions would bind the wrong variant to a live storefront. Decision: **hash + log collisions passively at upload-complete (no reuse, no invariant change)**; decide on real cross-Drop reuse once the duplicate-rate is measured (same #27 pass).

**Worker compute efficiency (decided — two pure wins):**
- **Single cutout decode** — `bgRemoval.ts` currently decodes the matted cutout twice per asset: once in `alphaCoverageFraction` (`raw().toBuffer()`) and again in `compositeOnCanvas`. Decode once and share the raw buffer + info between coverage scoring and compositing. Local refactor behind the `SharpSurface` seam; no contract or behavior change.
- **Per-shop brand-canvas cache** — for image-kind Brand Canvases the worker re-fetches and re-resizes the *identical* canvas image per asset. Cache the resized canvas base keyed on `brandCanvasR2Key` (self-invalidating on canvas change).

**Discarded optimizations (with reasons, so they aren't re-litigated):**
- **Downscaling Gemini inputs below 1568px for *cost*** — Gemini 2.5 tokenizes by aspect-ratio tiling, not pixels, above 384px: 1568px and 768px produce the *same* tile count and token cost. The only token break is ≤384px (1 tile, 258 tokens), and even that saves no *tracked* dollars because VLM/safety cost is sub-cent and floored to 1¢. Any resolution change is a latency/payload experiment gated on golden-set accuracy, not a cost lever.
- **Inline base64 "bloat" to Gemini** — unavoidable; the Gemini Developer API can't pull remote URLs (see [[project_gemini_fileuri_no_remote_url]]). Sub-cent impact.
- **Folding safety into the classify call** — defeats the reject-before-matting design (classify runs on the post-matting cutout, after the 1–10¢ spend).
- **Sampled safety enforcement** — brand-safety liability on a public Shopify app vastly exceeds the sub-cent savings.
- **Gemini Batch API** — 50% off sub-cent tokens nets ~nothing against the 1¢ floor and breaks the P95 < 5min SLO.
- **R2 egress as a cost concern** — Cloudflare R2 egress is free; the 3× fetch-per-asset is a latency/compute consideration, not a dollar one.
- **CDN/Cloudflare-Images composite** — adds a vendor + per-transform fee; cutout dims vary per asset, so caching the canvas (above) captures the real redundancy without the coupling.

**Photoroom fallback trigger (open — instrument before tuning):** The fallback fires on `confidenceFromCoverage(coverage) < 0.5`, where confidence is derived purely from alpha *coverage* falling outside the 0.40–0.85 "plausible garment" band. Coverage measures subject-size-in-frame, NOT matte cleanliness — so a perfect matte of a legitimately small (sandals, belt) or frame-filling (dress) garment mis-fires the 10¢ fallback. Decision (diagnose-before-fixing): **instrument first, tune later.** Capture three signals per asset — `mattingCoverage`, `fallbackFired`, `fallbackWon` (did Photoroom's mask actually beat the primary, `fbConfidence >= confidence`) — and only then decide whether to decouple the *fallback* trigger (a real matte-quality signal: alpha-edge gradient / mid-alpha halo fraction) from the *review-routing* trigger (keep coverage for plausibility). The "fallbackWon" rate is the killer metric: a high fire-rate with a low win-rate means the coverage signal is the wrong trigger. Telemetry lands as additive fields on `Asset` (adapter result widens to return them, worker persists; `emit()` is a no-op until #16 so the event bus can't be the surface yet); #27's daily reconciliation aggregates them in SQL.

### Webhook Subscriptions
Minimal set:
- `app/uninstalled` — cleanup
- `shop/redact`, `customers/redact`, `customers/data_request` — Shopify-mandatory GDPR
- `products/delete`, `products/update` — Drop integrity (handle orphaning and variant-grid drift)

No order, inventory, or customer webhooks at MVP.
