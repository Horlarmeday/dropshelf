import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

import {
  makeAsset,
  makeAuditLog,
  makeBinding,
  makeColorReference,
  makeCreditTransaction,
  makeDrop,
  makeEmailLog,
  makeFeatureFlag,
  makeShop,
} from "./factories";

// Schema smoke test (issue #6).
//
// Proves every model from docs/data-model.md is wired up by creating one row
// per entity and reading it back. Validates enum defaults, foreign keys, and
// unique constraints. Later integration tests will exercise behavior; this
// test exists so a schema regression fails loudly here before any of them
// run.

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

describe("schema smoke (issue #6)", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("round-trips every domain entity through the factories", async () => {
    const shop = await makeShop(prisma);
    expect(shop.subscriptionStatus).toBe("NONE");
    expect(shop.creditBalanceCache).toBe(0);

    const drop = await makeDrop(prisma, shop.id);
    expect(drop.state).toBe("DRAFT");
    expect(drop.scopedProductIds).toEqual([]);

    const asset = await makeAsset(prisma, drop.id);
    expect(asset.pipelineStatus).toBe("PENDING_UPLOAD");
    expect(asset.costCents).toBe(0);

    const binding = await makeBinding(prisma, asset.id);
    expect(binding.reviewState).toBe("AUTO_BOUND");
    expect(binding.dropId).toBe(drop.id);

    const colorRef = await makeColorReference(
      prisma,
      shop.id,
      "gid://shopify/Product/test",
      "Sage",
      { hex: "#9CAF88" },
    );
    expect(colorRef.source).toBe("MERCHANT_HEX");

    const credit = await makeCreditTransaction(prisma, shop.id, {
      delta: 10,
      reason: "WELCOME_GRANT",
    });
    expect(credit.delta).toBe(10);

    const audit = await makeAuditLog(prisma, shop.id, { action: "drop.create" });
    expect(audit.action).toBe("drop.create");

    const email = await makeEmailLog(prisma, shop.id, { template: "welcome" });
    expect(email.status).toBe("QUEUED");

    const flag = await makeFeatureFlag(prisma, { defaultEnabled: true });
    expect(flag.defaultEnabled).toBe(true);

    // Cleanup so reruns stay isolated. Order matters: leaf rows first.
    await prisma.binding.delete({ where: { id: binding.id } });
    await prisma.asset.delete({ where: { id: asset.id } });
    await prisma.drop.delete({ where: { id: drop.id } });
    await prisma.colorReference.delete({ where: { id: colorRef.id } });
    await prisma.creditTransaction.delete({ where: { id: credit.id } });
    await prisma.auditLog.delete({ where: { id: audit.id } });
    await prisma.emailLog.delete({ where: { id: email.id } });
    await prisma.featureFlag.delete({ where: { id: flag.id } });
    await prisma.shop.delete({ where: { id: shop.id } });
  });

  it("enforces ColorReference uniqueness on (shopId, productShopifyId, colorLabel)", async () => {
    const shop = await makeShop(prisma);
    await makeColorReference(prisma, shop.id, "gid://shopify/Product/dup", "Sage");

    await expect(
      makeColorReference(prisma, shop.id, "gid://shopify/Product/dup", "Sage"),
    ).rejects.toThrow();

    await prisma.colorReference.deleteMany({ where: { shopId: shop.id } });
    await prisma.shop.delete({ where: { id: shop.id } });
  });
});
