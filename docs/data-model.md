# DropShelf Data Model (MVP)

Prisma schema sketch reflecting decisions from the discovery interview. Field names are illustrative; types and relations are load-bearing.

```prisma
// ============================================================
// Shop & Subscription
// ============================================================

model Shop {
  id                  String   @id @default(cuid())
  shopifyDomain       String   @unique               // "acme.myshopify.com"
  shopifyShopId       String   @unique               // Shopify's numeric ID as string

  // Cached balance (materialized from CreditTransaction sum)
  creditBalanceCache  Int      @default(0)

  // Brand canvas (Settings)
  brandCanvasHex      String?                        // "#FFFFFF" default
  brandCanvasR2Key    String?                        // optional uploaded texture

  // Subscription state mirror (source of truth: Shopify Billing API)
  subscriptionStatus  SubscriptionStatus @default(NONE)
  shopifySubscriptionId String?
  planTier            PlanTier?                      // STARTER | GROWTH | SCALE
  trialEndsAt         DateTime?
  currentPeriodEnd    DateTime?
  cappedAmountCents   Int?                           // merchant-approved cap

  createdAt           DateTime @default(now())
  updatedAt           DateTime @updatedAt

  drops               Drop[]
  creditTransactions  CreditTransaction[]
  colorReferences     ColorReference[]
}

enum SubscriptionStatus {
  NONE              // pre-install / uninstalled
  TRIAL             // trialDays window
  ACTIVE            // first successful charge confirmed
  PAST_DUE
  CANCELLED
}

enum PlanTier {
  STARTER           // $49 / 500 credits
  GROWTH            // $129 / 2000 credits
  SCALE             // $249 / 5000 credits
}

// ============================================================
// Credit ledger (append-only)
// ============================================================

model CreditTransaction {
  id        String   @id @default(cuid())
  shopId    String
  shop      Shop     @relation(fields: [shopId], references: [id])

  delta     Int                                       // +grants, -debits
  reason    CreditReason
  dropId    String?                                   // present on debits/refunds
  assetId   String?                                   // present on per-asset debits
  metadata  Json?                                     // arbitrary context (e.g., overage rate)
  createdAt DateTime @default(now())

  @@index([shopId, createdAt])
}

enum CreditReason {
  WELCOME_GRANT          // +10 on subscription approval
  PLAN_GRANT             // monthly allotment, on charge confirmation
  OVERAGE_GRANT          // overage purchase via UsageCharge
  BG_REMOVAL_DEBIT       // -1 on successful BG removal
  REFUND                 // manual support refund
  EXPIRATION             // welcome credits expire at trial end if unused
}

// ============================================================
// Drop & Assets
// ============================================================

model Drop {
  id          String     @id @default(cuid())
  shopId      String
  shop        Shop       @relation(fields: [shopId], references: [id])

  state       DropState  @default(DRAFT)
  name        String?                                  // optional merchant label

  // Audit (Q20 — Shop-scoped, staff-attributed)
  createdByStaffId       String?
  lastEditedByStaffId    String?

  // Variant snapshot (Q43) — captured when Scope is locked
  variantSnapshot        Json?    // [{ productId, variantId, productTitle, color, size, position }, ...]

  // Scope locks (Q3 — selected Products + Q20 — Product-lock rule)
  scopedProductIds       String[] @default([])         // Shopify Product GIDs

  createdAt   DateTime   @default(now())
  updatedAt   DateTime   @updatedAt
  completedAt DateTime?

  assets      Asset[]
  bindings    Binding[]

  @@index([shopId, state])
}

enum DropState {
  DRAFT              // scope not yet locked
  SCOPED             // scope locked, variant snapshot captured, no uploads yet
  UPLOADING          // assets in upload phase
  PROCESSING         // BG removal + VLM + push to Shopify CDN in flight
  COMPLETED          // all assets reached BOUND/REJECTED, no pending reviews; merchant still publishes Products themselves in Shopify Admin
  ARCHIVED           // auto-archived 30 days after COMPLETED, or merchant action; R2 assets purged
}

// State transitions:
// DRAFT      → SCOPED       : merchant locks scope (variant snapshot captured)
// SCOPED     → UPLOADING    : first presigned URL minted
// UPLOADING  → PROCESSING   : all uploads received OR merchant clicks "process now"
// PROCESSING → UPLOADING    : merchant adds more photos (allowed until COMPLETED)
// PROCESSING → COMPLETED    : all assets at BOUND/REJECTED/FAILED, no PENDING_REVIEW bindings
// COMPLETED  → ARCHIVED     : 30-day inactivity OR merchant action
//
// "Review Needed" is a derived UI state — NOT a DB state:
//   needsReview = Drop.state == PROCESSING AND
//                 exists Binding(drop_id, reviewState=PENDING_REVIEW)

model Asset {
  id              String        @id @default(cuid())
  dropId          String
  drop            Drop          @relation(fields: [dropId], references: [id])

  // Storage
  r2KeyRaw        String                                  // shops/{shopId}/drops/{dropId}/raw/{assetId}.jpg
  r2KeyProcessed  String?                                 // post-BG-removal output
  originalFilename String
  sizeBytes       Int
  mimeType        String

  // Pipeline state (Q44 — Asset tracks where it is in processing)
  pipelineStatus  AssetPipelineStatus @default(PENDING_UPLOAD)
  failureReason   String?                                 // populated on FAILED

  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt

  binding         Binding?

  @@index([dropId, pipelineStatus])
}

enum AssetPipelineStatus {
  PENDING_UPLOAD       // presigned URL minted, browser hasn't uploaded yet
  UPLOADED             // browser confirmed upload
  BG_REMOVING          // BG-removal job in flight
  BG_REMOVED           // credit debited here
  CLASSIFYING          // VLM in flight
  CLASSIFIED           // binding row created
  BINDING_TO_SHOPIFY   // pushing to Shopify CDN
  BOUND                // success
  FAILED               // unrecoverable
  REJECTED             // merchant rejected in review
}

model Binding {
  id              String   @id @default(cuid())
  assetId         String   @unique
  asset           Asset    @relation(fields: [assetId], references: [id])
  dropId          String
  drop            Drop     @relation(fields: [dropId], references: [id])

  // VLM proposal
  proposedProductShopifyId  String?
  proposedVariantShopifyId  String?
  proposedRole              BindingRole?               // HERO | GALLERY
  proposedColor             String?                    // matched color label from snapshot
  confidence                Float?                     // 0..1

  // Final decision (set on auto-bind, or after merchant review)
  finalProductShopifyId     String?
  finalVariantShopifyId     String?
  finalRole                 BindingRole?

  reviewState     BindingReviewState @default(AUTO_BOUND)
  reviewedAt      DateTime?
  reviewedByStaffId String?

  // Generated alt text
  altText         String?

  // Shopify media ID after upload (for retry/cleanup)
  shopifyMediaId  String?

  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt

  @@index([dropId, reviewState])
}

// ============================================================
// Feature flags (Q61)
// ============================================================

model FeatureFlag {
  id                 String   @id @default(cuid())
  key                String   @unique
  defaultEnabled     Boolean  @default(false)
  enabledForShops    String[] @default([])       // explicit shop allowlist
  enabledPercentage  Int      @default(0)         // 0..100 percentage rollout
  description        String?
  createdAt          DateTime @default(now())
  updatedAt          DateTime @updatedAt
}

// ============================================================
// Audit log (Q65) — append-only, non-financial actions
// ============================================================

model AuditLog {
  id           String   @id @default(cuid())
  shopId       String
  staffId      String?
  action       String                              // "brand_canvas.update", "drop.archive", "color_ref.edit", "export.create", etc.
  targetType   String?                             // "Drop", "ColorReference", "Shop"
  targetId     String?                             // CUID of the target
  metadata     Json?                               // change details
  createdAt    DateTime @default(now())

  @@index([shopId, createdAt])
  @@index([shopId, action, createdAt])
}

// Pruned on shop/redact (Q49). Pruned by ops job for entries older than 1 year.

// Asset cost tracking (Q51) — per-asset actual cost accrued through the pipeline.
// Surfaced via daily reconciliation alert against credit revenue.
//
// Add to Asset:
//   costCents Int @default(0)
//
// Accumulated as pipeline stages complete:
//   - BG-removal cost from provider response
//   - VLM cost computed from token counts
//   - Fallback-path cost when Photoroom is invoked
//
// Daily job: alert if SUM(costCents) / SUM(revenueCents from CreditTransaction) > 40%
// Daily job: alert if any shop's daily costCents > 5000 (= $50) — runaway-shop guard.

enum BindingRole {
  HERO         // featured image for variant (Q4)
  GALLERY      // product-level gallery
}

enum BindingReviewState {
  AUTO_BOUND          // confidence above threshold, no review needed
  PENDING_REVIEW      // below threshold, in Review Queue
  ACCEPTED            // merchant accepted proposal
  CORRECTED           // merchant changed one or more chips
  REJECTED            // merchant rejected the photo entirely
}

// ============================================================
// Color references (Q11 / ADR 0002)
// ============================================================

model ColorReference {
  id                 String   @id @default(cuid())
  shopId             String
  shop               Shop     @relation(fields: [shopId], references: [id])

  productShopifyId   String                              // per-Product, not per-Shop
  colorLabel         String                              // "Sage"
  hex                String?                             // "#9CAF88"
  swatchR2Key        String?                             // uploaded swatch image
  source             ColorReferenceSource

  createdAt          DateTime @default(now())
  updatedAt          DateTime @updatedAt

  @@unique([shopId, productShopifyId, colorLabel])
}

enum ColorReferenceSource {
  MERCHANT_HEX
  MERCHANT_SWATCH_UPLOAD
  MERCHANT_EYEDROPPER
  AUTO_FROM_CONFIRMED_BINDING   // backfilled from a confirmed Review item
}
```

## Notes on choices

- **All Shopify references are GIDs as strings** (`gid://shopify/ProductVariant/12345`), never numeric ids. GraphQL API speaks GIDs natively.
- **No local Product or Variant table**: variant data is snapshotted into Drops at scope-lock; everywhere else, live GraphQL lookup (Q43).
- **`creditBalanceCache` is materialized**: written transactionally with every CreditTransaction. A periodic reconciliation job verifies cache against `SUM(delta)` and corrects drift.
- **`Asset` and `Binding` are 1:1**: every asset that reaches the matching step gets exactly one Binding. Pre-matching assets have `binding = null`.
- **Soft-delete via state, not deletion**: archived Drops keep their rows; only the R2 objects purge after 30 days.
```
