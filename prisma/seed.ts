// Local development seed.
//
// Run via `pnpm prisma db seed`. Idempotent: running multiple times produces
// the same DB state, no duplicate rows. Uses `upsert` keyed on the natural
// unique columns (Shop.shopifyDomain, Shop.shopifyShopId, FeatureFlag.key,
// ColorReference unique tuple).
//
// What this seed covers:
//   - one test Shop (matches the Shopify dev store domain configured via
//     SEED_SHOP_DOMAIN, falling back to a sensible default)
//   - the Shop is ACTIVE on the STARTER plan with creditBalanceCache=500 so
//     local dev can exercise the Drop flows without onboarding wiring
//   - sample ColorReference rows pointing at fixture Shopify Product GIDs so
//     the Drop scope picker has something to bind against during development
//   - one FeatureFlag row to prove the table is wired up
//
// What this seed deliberately does NOT cover:
//   - CreditTransaction rows — the Credit Ledger module (#8) owns ledger
//     writes; seeding here would let drift creep in around the
//     creditBalanceCache invariant
//   - Session rows — owned by the Shopify session storage adapter; the local
//     `shopify app dev` flow populates them on first install
//   - Drops, Assets, Bindings — produced by the wizard (#11 onward); seeding
//     them would mask wizard bugs

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const SHOP_DOMAIN = process.env.SEED_SHOP_DOMAIN ?? "dropshelf-dev.myshopify.com";
const SHOPIFY_SHOP_ID = process.env.SEED_SHOPIFY_SHOP_ID ?? "seed-shopify-shop-id";

// Fixture Shopify Product GIDs. Real GIDs from the dev store can replace these
// once the store has products; for now they exist so ColorReference rows have
// a stable productShopifyId to attach to.
const FIXTURE_PRODUCTS = [
  {
    gid: "gid://shopify/Product/seed-heavyweight-crewneck",
    title: "Heavyweight Crewneck",
    colors: [
      { label: "Stone", hex: "#C8C2B6" },
      { label: "Sage", hex: "#9CAF88" },
      { label: "Charcoal", hex: "#36454F" },
      { label: "Black", hex: "#000000" },
    ],
  },
  {
    gid: "gid://shopify/Product/seed-classic-tee",
    title: "Classic Tee",
    colors: [
      { label: "White", hex: "#FFFFFF" },
      { label: "Heather Grey", hex: "#B2B2B2" },
      { label: "Navy", hex: "#1F2A44" },
      { label: "Olive", hex: "#708238" },
    ],
  },
];

async function main(): Promise<void> {
  const shop = await prisma.shop.upsert({
    where: { shopifyDomain: SHOP_DOMAIN },
    update: {
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      creditBalanceCache: 500,
    },
    create: {
      shopifyDomain: SHOP_DOMAIN,
      shopifyShopId: SHOPIFY_SHOP_ID,
      subscriptionStatus: "ACTIVE",
      planTier: "STARTER",
      creditBalanceCache: 500,
    },
  });

  for (const product of FIXTURE_PRODUCTS) {
    for (const color of product.colors) {
      await prisma.colorReference.upsert({
        where: {
          shopId_productShopifyId_colorLabel: {
            shopId: shop.id,
            productShopifyId: product.gid,
            colorLabel: color.label,
          },
        },
        update: { hex: color.hex, source: "MERCHANT_HEX" },
        create: {
          shopId: shop.id,
          productShopifyId: product.gid,
          colorLabel: color.label,
          hex: color.hex,
          source: "MERCHANT_HEX",
        },
      });
    }
  }

  await prisma.featureFlag.upsert({
    where: { key: "priority-queue" },
    update: {},
    create: {
      key: "priority-queue",
      defaultEnabled: false,
      description: "Bumps a shop's jobs to the priority lane on every BullMQ queue.",
    },
  });

  console.log(
    `Seed complete. Shop ${shop.shopifyDomain} (${shop.id}) with ${FIXTURE_PRODUCTS.reduce(
      (n, p) => n + p.colors.length,
      0,
    )} color references and 1 feature flag.`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
