// Test factories for DropShelf domain objects.
//
// Each factory:
//   - persists a row via the provided Prisma client and returns it
//   - applies sane defaults aligned with the data model (e.g. Drop defaults
//     to DRAFT, Asset to PENDING_UPLOAD, Binding to AUTO_BOUND)
//   - accepts a partial Prisma `*UncheckedCreateInput` overrides argument so
//     tests pin only the fields they care about and Prisma's JSON null
//     semantics line up with `prisma.*.create`
//   - generates unique values for unique columns via a monotonic counter so
//     two calls in the same test never collide
//
// Used by integration tests (real Postgres). Pure unit modules should not
// reach for these — they have no I/O dependency.

import type { Prisma, PrismaClient } from "@prisma/client";

let counter = 0;
function uniq(): string {
  counter += 1;
  return `${Date.now().toString(36)}-${counter.toString(36)}`;
}

export async function makeShop(
  prisma: PrismaClient,
  overrides: Partial<Prisma.ShopUncheckedCreateInput> = {},
) {
  const tag = uniq();
  return prisma.shop.create({
    data: {
      shopifyDomain: `test-${tag}.myshopify.com`,
      shopifyShopId: `shopify-shop-${tag}`,
      creditBalanceCache: 0,
      ...overrides,
    },
  });
}

export async function makeDrop(
  prisma: PrismaClient,
  shopId: string,
  overrides: Partial<Prisma.DropUncheckedCreateInput> = {},
) {
  return prisma.drop.create({
    data: {
      shopId,
      state: "DRAFT",
      ...overrides,
    },
  });
}

export async function makeAsset(
  prisma: PrismaClient,
  dropId: string,
  overrides: Partial<Prisma.AssetUncheckedCreateInput> = {},
) {
  const tag = uniq();
  return prisma.asset.create({
    data: {
      dropId,
      r2KeyRaw: `shops/test/drops/${dropId}/raw/${tag}.jpg`,
      originalFilename: `${tag}.jpg`,
      sizeBytes: 1024,
      mimeType: "image/jpeg",
      pipelineStatus: "PENDING_UPLOAD",
      ...overrides,
    },
  });
}

export async function makeBinding(
  prisma: PrismaClient,
  assetId: string,
  overrides: Partial<Prisma.BindingUncheckedCreateInput> = {},
) {
  const asset = await prisma.asset.findUniqueOrThrow({
    where: { id: assetId },
    select: { dropId: true },
  });
  return prisma.binding.create({
    data: {
      assetId,
      dropId: asset.dropId,
      reviewState: "AUTO_BOUND",
      ...overrides,
    },
  });
}

export async function makeColorReference(
  prisma: PrismaClient,
  shopId: string,
  productShopifyId: string,
  colorLabel: string,
  overrides: Partial<Prisma.ColorReferenceUncheckedCreateInput> = {},
) {
  return prisma.colorReference.create({
    data: {
      shopId,
      productShopifyId,
      colorLabel,
      source: "MERCHANT_HEX",
      ...overrides,
    },
  });
}

export async function makeCreditTransaction(
  prisma: PrismaClient,
  shopId: string,
  overrides: Partial<Prisma.CreditTransactionUncheckedCreateInput> = {},
) {
  return prisma.creditTransaction.create({
    data: {
      shopId,
      delta: 10,
      reason: "WELCOME_GRANT",
      ...overrides,
    },
  });
}

export async function makeAuditLog(
  prisma: PrismaClient,
  shopId: string,
  overrides: Partial<Prisma.AuditLogUncheckedCreateInput> = {},
) {
  return prisma.auditLog.create({
    data: {
      shopId,
      action: "test.action",
      ...overrides,
    },
  });
}

export async function makeEmailLog(
  prisma: PrismaClient,
  shopId: string,
  overrides: Partial<Prisma.EmailLogUncheckedCreateInput> = {},
) {
  const tag = uniq();
  return prisma.emailLog.create({
    data: {
      shopId,
      template: "welcome",
      recipientEmail: `test-${tag}@example.com`,
      ...overrides,
    },
  });
}

export async function makeFeatureFlag(
  prisma: PrismaClient,
  overrides: Partial<Prisma.FeatureFlagUncheckedCreateInput> = {},
) {
  return prisma.featureFlag.create({
    data: {
      key: `flag-${uniq()}`,
      defaultEnabled: false,
      ...overrides,
    },
  });
}

export async function makeSession(
  prisma: PrismaClient,
  overrides: Partial<Prisma.SessionUncheckedCreateInput> = {},
) {
  const tag = uniq();
  return prisma.session.create({
    data: {
      id: `session-${tag}`,
      shop: `test-${tag}.myshopify.com`,
      state: "test",
      accessToken: "test-token",
      ...overrides,
    },
  });
}
