// Hand-walk seed for the Review Queue (issue #18 QA).
//
// Creates one Drop in PROCESSING with three PENDING_REVIEW bindings spanning
// the three interesting cases:
//   1. low VLM confidence (0.45) — typical
//   2. low VLM confidence (0.71) — typical, higher
//   3. null confidence + failureReason set — the #17 bind-failure-driven path
//
// Reuses the FIXTURE_PRODUCTS seeded by prisma/seed.ts. One color (Sage) has
// a reference (▣ in the dropdown); another (Charcoal) deliberately does not
// (▢ in the dropdown — exercise the swatch-decoration parity).
//
// Idempotent: re-running deletes the previously-seeded review Drop for the
// same shop and re-creates it from scratch.
//
// Usage:
//   pnpm tsx bin/seed-review-queue.ts
//
// Outputs the Drop ID. Visit /app/drops/<ID>/review.

/* eslint-disable no-console */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const SHOP_DOMAIN = process.env.SEED_SHOP_DOMAIN ?? "dropshelf-dev.myshopify.com";

// Match the FIXTURE_PRODUCTS in prisma/seed.ts.
const PRODUCT_A = {
  gid: "gid://shopify/Product/seed-heavyweight-crewneck",
  title: "Heavyweight Crewneck",
  variants: [
    { id: "gid://shopify/ProductVariant/seed-crew-sage", color: "Sage" },
    { id: "gid://shopify/ProductVariant/seed-crew-charcoal", color: "Charcoal" },
    { id: "gid://shopify/ProductVariant/seed-crew-stone", color: "Stone" },
    { id: "gid://shopify/ProductVariant/seed-crew-black", color: "Black" },
  ],
};

const PRODUCT_B = {
  gid: "gid://shopify/Product/seed-classic-tee",
  title: "Classic Tee",
  variants: [
    { id: "gid://shopify/ProductVariant/seed-tee-white", color: "White" },
    { id: "gid://shopify/ProductVariant/seed-tee-grey", color: "Heather Grey" },
    { id: "gid://shopify/ProductVariant/seed-tee-navy", color: "Navy" },
    { id: "gid://shopify/ProductVariant/seed-tee-olive", color: "Olive" },
  ],
};

const VARIANT_SNAPSHOT = [
  ...PRODUCT_A.variants.map((v, i) => ({
    productId: PRODUCT_A.gid,
    variantId: v.id,
    productTitle: PRODUCT_A.title,
    color: v.color,
    size: null,
    position: i,
  })),
  ...PRODUCT_B.variants.map((v, i) => ({
    productId: PRODUCT_B.gid,
    variantId: v.id,
    productTitle: PRODUCT_B.title,
    color: v.color,
    size: null,
    position: i,
  })),
];

async function main(): Promise<void> {
  const shop = await prisma.shop.findUnique({
    where: { shopifyDomain: SHOP_DOMAIN },
  });
  if (!shop) {
    throw new Error(
      `Shop ${SHOP_DOMAIN} not found. Run \`pnpm prisma db seed\` first.`,
    );
  }

  // Drop any prior QA Drop for this shop so the script is idempotent. We tag
  // the QA Drop with a known title we can scrub on subsequent runs.
  const QA_NAME = "Review Queue QA fixture";
  await prisma.drop.deleteMany({
    where: { shopId: shop.id, name: QA_NAME },
  });

  const drop = await prisma.drop.create({
    data: {
      shopId: shop.id,
      name: QA_NAME,
      state: "PROCESSING",
      scopedProductIds: [PRODUCT_A.gid, PRODUCT_B.gid],
      variantSnapshot: VARIANT_SNAPSHOT,
    },
  });

  // Three assets — each with a Binding in PENDING_REVIEW spanning the three
  // cases. The thumbnail URLs come back signed by the loader; for the QA
  // walkthrough we just need r2KeyProcessed populated so signGet has
  // something to hand back. The dev R2 bucket may not actually have the
  // object — the <s-thumbnail> will render a broken image but the layout
  // and chip behavior still verify cleanly.

  const a1 = await prisma.asset.create({
    data: {
      dropId: drop.id,
      r2KeyRaw: `shops/${shop.id}/drops/${drop.id}/raw/qa-1.jpg`,
      r2KeyProcessed: `shops/${shop.id}/drops/${drop.id}/processed/qa-1.png`,
      originalFilename: "qa-1.jpg",
      sizeBytes: 1024,
      mimeType: "image/jpeg",
      pipelineStatus: "CLASSIFIED",
    },
  });
  await prisma.binding.create({
    data: {
      assetId: a1.id,
      dropId: drop.id,
      proposedProductShopifyId: PRODUCT_A.gid,
      proposedVariantShopifyId: PRODUCT_A.variants[0].id, // Sage (has ref)
      proposedColor: "Sage",
      proposedRole: "HERO",
      confidence: 0.45,
      reviewState: "PENDING_REVIEW",
    },
  });

  const a2 = await prisma.asset.create({
    data: {
      dropId: drop.id,
      r2KeyRaw: `shops/${shop.id}/drops/${drop.id}/raw/qa-2.jpg`,
      r2KeyProcessed: `shops/${shop.id}/drops/${drop.id}/processed/qa-2.png`,
      originalFilename: "qa-2.jpg",
      sizeBytes: 1024,
      mimeType: "image/jpeg",
      pipelineStatus: "CLASSIFIED",
    },
  });
  await prisma.binding.create({
    data: {
      assetId: a2.id,
      dropId: drop.id,
      proposedProductShopifyId: PRODUCT_A.gid,
      proposedVariantShopifyId: PRODUCT_A.variants[1].id, // Charcoal (no ref)
      proposedColor: "Charcoal",
      proposedRole: "GALLERY",
      confidence: 0.71,
      reviewState: "PENDING_REVIEW",
    },
  });

  // Third binding mimics #17: persistent bind-shopify failure leaves the
  // asset at BINDING_TO_SHOPIFY and the Binding at PENDING_REVIEW with
  // failureReason populated. Null confidence → sorts first per #18 policy.
  const a3 = await prisma.asset.create({
    data: {
      dropId: drop.id,
      r2KeyRaw: `shops/${shop.id}/drops/${drop.id}/raw/qa-3.jpg`,
      r2KeyProcessed: `shops/${shop.id}/drops/${drop.id}/processed/qa-3.png`,
      originalFilename: "qa-3.jpg",
      sizeBytes: 1024,
      mimeType: "image/jpeg",
      pipelineStatus: "BINDING_TO_SHOPIFY",
    },
  });
  await prisma.binding.create({
    data: {
      assetId: a3.id,
      dropId: drop.id,
      proposedProductShopifyId: PRODUCT_B.gid,
      proposedVariantShopifyId: PRODUCT_B.variants[0].id, // White
      proposedColor: "White",
      proposedRole: "HERO",
      confidence: null,
      failureReason: "variant not found",
      reviewState: "PENDING_REVIEW",
    },
  });

  console.log(`Seeded Review Queue QA fixture.`);
  console.log(`Shop: ${SHOP_DOMAIN}`);
  console.log(`Drop ID: ${drop.id}`);
  console.log(`Visit: /app/drops/${drop.id}/review`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
