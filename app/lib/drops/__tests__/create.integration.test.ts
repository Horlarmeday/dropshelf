// Integration tests for createDraftDrop.
//
// Red phase: this file is committed before app/lib/drops/createDraft.ts
// exists. The whole suite fails with "module not found" until the green
// phase lands the implementation.
//
// Assertions are pinned to the issue #11 prompt:
//   - row inserted at state = DRAFT (Prisma default, no SM call)
//   - audit fields (createdByStaffId, lastEditedByStaffId) populated from input
//   - scopedProductIds defaults to []
//   - variantSnapshot defaults to null
//   - two consecutive calls return distinct ids (no deduping)
//   - createDraft.ts does NOT import the Drop State Machine (DRAFT is the
//     Prisma default; only transitions go through the SM)

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createDraftDrop } from "../createDraft";
import { makeShop } from "../../test/factories";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

describe("createDraftDrop (integration)", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "AuditLog", "Binding", "Asset", "Drop", "CreditTransaction", "ColorReference", "Shop" RESTART IDENTITY CASCADE',
    );
  });

  it("inserts one Drop row at state = DRAFT with the supplied audit fields", async () => {
    const shop = await makeShop(prisma);
    const now = new Date("2026-05-23T10:00:00Z");

    const drop = await createDraftDrop({
      shopId: shop.id,
      staffId: "staff-abc",
      db: prisma,
      now,
    });

    expect(drop.state).toBe("DRAFT");
    expect(drop.shopId).toBe(shop.id);
    expect(drop.createdByStaffId).toBe("staff-abc");
    expect(drop.lastEditedByStaffId).toBe("staff-abc");
    expect(drop.scopedProductIds).toEqual([]);
    expect(drop.variantSnapshot).toBeNull();
    expect(drop.name).toBeNull();

    const reloaded = await prisma.drop.findUniqueOrThrow({ where: { id: drop.id } });
    expect(reloaded.state).toBe("DRAFT");
    expect(reloaded.createdByStaffId).toBe("staff-abc");
    expect(reloaded.lastEditedByStaffId).toBe("staff-abc");
    expect(reloaded.scopedProductIds).toEqual([]);
    expect(reloaded.variantSnapshot).toBeNull();
  });

  it("two consecutive calls for the same shop return distinct drop ids", async () => {
    const shop = await makeShop(prisma);
    const now = new Date("2026-05-23T10:00:00Z");

    const a = await createDraftDrop({
      shopId: shop.id,
      staffId: "staff-1",
      db: prisma,
      now,
    });
    const b = await createDraftDrop({
      shopId: shop.id,
      staffId: "staff-1",
      db: prisma,
      now,
    });

    expect(a.id).not.toBe(b.id);
    const rows = await prisma.drop.findMany({ where: { shopId: shop.id } });
    expect(rows).toHaveLength(2);
  });

  it("createDraft.ts does not import the Drop State Machine (DRAFT is Prisma default)", () => {
    // Static grep against the source. The State Machine governs transitions;
    // creation is not a transition. Importing `transition` here would suggest
    // we're trying to "transition into DRAFT", which is wrong.
    const src = readFileSync(
      join(process.cwd(), "app/lib/drops/createDraft.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/from\s+["']\.\.\/drop-state["']/);
    expect(src).not.toMatch(/\btransition\b/);
  });
});
