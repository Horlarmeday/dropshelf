-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('NONE', 'TRIAL', 'ACTIVE', 'PAST_DUE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PlanTier" AS ENUM ('STARTER', 'GROWTH', 'SCALE');

-- CreateEnum
CREATE TYPE "CreditReason" AS ENUM ('WELCOME_GRANT', 'PLAN_GRANT', 'OVERAGE_GRANT', 'BG_REMOVAL_DEBIT', 'REFUND', 'EXPIRATION');

-- CreateEnum
CREATE TYPE "DropState" AS ENUM ('DRAFT', 'SCOPED', 'UPLOADING', 'PROCESSING', 'COMPLETED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "AssetPipelineStatus" AS ENUM ('PENDING_UPLOAD', 'UPLOADED', 'BG_REMOVING', 'BG_REMOVED', 'CLASSIFYING', 'CLASSIFIED', 'BINDING_TO_SHOPIFY', 'BOUND', 'FAILED', 'REJECTED');

-- CreateEnum
CREATE TYPE "BindingRole" AS ENUM ('HERO', 'GALLERY');

-- CreateEnum
CREATE TYPE "BindingReviewState" AS ENUM ('AUTO_BOUND', 'PENDING_REVIEW', 'ACCEPTED', 'CORRECTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ColorReferenceSource" AS ENUM ('MERCHANT_HEX', 'MERCHANT_SWATCH_UPLOAD', 'MERCHANT_EYEDROPPER', 'AUTO_FROM_CONFIRMED_BINDING');

-- CreateEnum
CREATE TYPE "EmailStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED');

-- CreateTable
CREATE TABLE "Shop" (
    "id" TEXT NOT NULL,
    "shopifyDomain" TEXT NOT NULL,
    "shopifyShopId" TEXT NOT NULL,
    "creditBalanceCache" INTEGER NOT NULL DEFAULT 0,
    "brandCanvasHex" TEXT,
    "brandCanvasR2Key" TEXT,
    "subscriptionStatus" "SubscriptionStatus" NOT NULL DEFAULT 'NONE',
    "shopifySubscriptionId" TEXT,
    "planTier" "PlanTier",
    "trialEndsAt" TIMESTAMP(3),
    "currentPeriodEnd" TIMESTAMP(3),
    "cappedAmountCents" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Shop_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreditTransaction" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "delta" INTEGER NOT NULL,
    "reason" "CreditReason" NOT NULL,
    "dropId" TEXT,
    "assetId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreditTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Drop" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "state" "DropState" NOT NULL DEFAULT 'DRAFT',
    "name" TEXT,
    "createdByStaffId" TEXT,
    "lastEditedByStaffId" TEXT,
    "variantSnapshot" JSONB,
    "scopedProductIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "Drop_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Asset" (
    "id" TEXT NOT NULL,
    "dropId" TEXT NOT NULL,
    "r2KeyRaw" TEXT NOT NULL,
    "r2KeyProcessed" TEXT,
    "originalFilename" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "mimeType" TEXT NOT NULL,
    "pipelineStatus" "AssetPipelineStatus" NOT NULL DEFAULT 'PENDING_UPLOAD',
    "failureReason" TEXT,
    "costCents" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Asset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Binding" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "dropId" TEXT NOT NULL,
    "proposedProductShopifyId" TEXT,
    "proposedVariantShopifyId" TEXT,
    "proposedRole" "BindingRole",
    "proposedColor" TEXT,
    "confidence" DOUBLE PRECISION,
    "finalProductShopifyId" TEXT,
    "finalVariantShopifyId" TEXT,
    "finalRole" "BindingRole",
    "reviewState" "BindingReviewState" NOT NULL DEFAULT 'AUTO_BOUND',
    "reviewedAt" TIMESTAMP(3),
    "reviewedByStaffId" TEXT,
    "altText" TEXT,
    "shopifyMediaId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Binding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ColorReference" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "productShopifyId" TEXT NOT NULL,
    "colorLabel" TEXT NOT NULL,
    "hex" TEXT,
    "swatchR2Key" TEXT,
    "source" "ColorReferenceSource" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ColorReference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FeatureFlag" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "defaultEnabled" BOOLEAN NOT NULL DEFAULT false,
    "enabledForShops" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "enabledPercentage" INTEGER NOT NULL DEFAULT 0,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FeatureFlag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "staffId" TEXT,
    "action" TEXT NOT NULL,
    "targetType" TEXT,
    "targetId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailLog" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "recipientEmail" TEXT NOT NULL,
    "status" "EmailStatus" NOT NULL DEFAULT 'QUEUED',
    "providerMessageId" TEXT,
    "errorMessage" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Shop_shopifyDomain_key" ON "Shop"("shopifyDomain");

-- CreateIndex
CREATE UNIQUE INDEX "Shop_shopifyShopId_key" ON "Shop"("shopifyShopId");

-- CreateIndex
CREATE INDEX "CreditTransaction_shopId_createdAt_idx" ON "CreditTransaction"("shopId", "createdAt");

-- CreateIndex
CREATE INDEX "Drop_shopId_state_idx" ON "Drop"("shopId", "state");

-- CreateIndex
CREATE INDEX "Asset_dropId_pipelineStatus_idx" ON "Asset"("dropId", "pipelineStatus");

-- CreateIndex
CREATE UNIQUE INDEX "Binding_assetId_key" ON "Binding"("assetId");

-- CreateIndex
CREATE INDEX "Binding_dropId_reviewState_idx" ON "Binding"("dropId", "reviewState");

-- CreateIndex
CREATE UNIQUE INDEX "ColorReference_shopId_productShopifyId_colorLabel_key" ON "ColorReference"("shopId", "productShopifyId", "colorLabel");

-- CreateIndex
CREATE UNIQUE INDEX "FeatureFlag_key_key" ON "FeatureFlag"("key");

-- CreateIndex
CREATE INDEX "AuditLog_shopId_createdAt_idx" ON "AuditLog"("shopId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_shopId_action_createdAt_idx" ON "AuditLog"("shopId", "action", "createdAt");

-- CreateIndex
CREATE INDEX "EmailLog_shopId_createdAt_idx" ON "EmailLog"("shopId", "createdAt");

-- CreateIndex
CREATE INDEX "EmailLog_shopId_template_createdAt_idx" ON "EmailLog"("shopId", "template", "createdAt");

-- AddForeignKey
ALTER TABLE "CreditTransaction" ADD CONSTRAINT "CreditTransaction_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Drop" ADD CONSTRAINT "Drop_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_dropId_fkey" FOREIGN KEY ("dropId") REFERENCES "Drop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Binding" ADD CONSTRAINT "Binding_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Binding" ADD CONSTRAINT "Binding_dropId_fkey" FOREIGN KEY ("dropId") REFERENCES "Drop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ColorReference" ADD CONSTRAINT "ColorReference_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
