// Integration tests for the Brand Canvas save module (issue #21). Real
// Postgres; `putObject` faked (R2 is not part of the test substrate — the fake
// records the key + bytes so we assert the upload happened without a bucket).
//
// The spec the prose can't pin: saving a hex sets `brandCanvasHex` and CLEARS
// `brandCanvasR2Key`; saving a texture does the reverse (mutual exclusion).
// Invalid hex / oversize / wrong-mime persist NOTHING and write NO audit row.
// Exactly one AuditLog row per successful save.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

import { makeShop } from "../../test/factories";
import {
  BRAND_CANVAS_AUDIT_ACTION,
  BrandCanvasValidationError,
  DEFAULT_BRAND_CANVAS_HEX,
  MAX_BRAND_CANVAS_BYTES,
  resolveBrandCanvasState,
  saveBrandCanvas,
  type SaveBrandCanvasDeps,
} from "../brandCanvas";

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

interface PutCall {
  key: string;
  bytes: Uint8Array;
  contentType: string;
}

function makeDeps(overrides: Partial<SaveBrandCanvasDeps> = {}): {
  deps: SaveBrandCanvasDeps;
  puts: PutCall[];
} {
  const puts: PutCall[] = [];
  const deps: SaveBrandCanvasDeps = {
    db: prisma,
    putObject: vi.fn(async (key: string, bytes: Uint8Array, contentType: string) => {
      puts.push({ key, bytes, contentType });
    }),
    staffId: "staff-42",
    now: new Date("2026-06-08T00:00:00.000Z"),
    ...overrides,
  };
  return { deps, puts };
}

async function auditRows(shopId: string) {
  return prisma.auditLog.findMany({
    where: { shopId, action: BRAND_CANVAS_AUDIT_ACTION },
    orderBy: { createdAt: "asc" },
  });
}

describe("saveBrandCanvas (issue #21)", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "AuditLog", "Shop" RESTART IDENTITY CASCADE',
    );
  });

  it("hex save: sets normalized hex, clears r2key, writes one audit row", async () => {
    const shop = await makeShop(prisma);
    const { deps } = makeDeps();

    // Mixed-case 6-digit → normalized to lowercase #rrggbb.
    const result = await saveBrandCanvas(shop.id, { kind: "hex", hex: "#1A2B3C" }, deps);

    expect(result.state).toEqual({ kind: "hex", hex: "#1a2b3c", r2Key: null });

    const fresh = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(fresh.brandCanvasHex).toBe("#1a2b3c");
    expect(fresh.brandCanvasR2Key).toBeNull();

    const audits = await auditRows(shop.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: BRAND_CANVAS_AUDIT_ACTION,
      targetType: "Shop",
      targetId: shop.id,
      staffId: "staff-42",
      metadata: { kind: "hex", hex: "#1a2b3c" },
    });
  });

  it("hex save: 3-digit shorthand is expanded to #rrggbb", async () => {
    const shop = await makeShop(prisma);
    const { deps } = makeDeps();

    const result = await saveBrandCanvas(shop.id, { kind: "hex", hex: "#0AF" }, deps);

    expect(result.state.hex).toBe("#00aaff");
    const fresh = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(fresh.brandCanvasHex).toBe("#00aaff");
  });

  it("texture save: uploads bytes, sets r2key, clears hex, writes one audit row", async () => {
    const shop = await makeShop(prisma, { brandCanvasHex: "#123456" });
    const { deps, puts } = makeDeps();
    const bytes = new Uint8Array(200 * 1024).fill(7); // ~200 KB sentinel

    const result = await saveBrandCanvas(
      shop.id,
      { kind: "texture", bytes, contentType: "image/png" },
      deps,
    );

    expect(result.state.kind).toBe("texture");
    expect(result.state.r2Key).toMatch(
      new RegExp(`^shops/${shop.id}/brand-canvas/[0-9a-f]{12}\\.png$`),
    );

    // Bytes landed in R2 (the fake) at the persisted key, as PNG.
    expect(puts).toHaveLength(1);
    expect(puts[0].key).toBe(result.state.r2Key);
    expect(puts[0].bytes).toBe(bytes);
    expect(puts[0].contentType).toBe("image/png");

    const fresh = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(fresh.brandCanvasR2Key).toBe(result.state.r2Key);
    expect(fresh.brandCanvasHex).toBeNull();

    expect(await auditRows(shop.id)).toHaveLength(1);
  });

  it("mutual exclusion: texture-then-hex ends with r2key null", async () => {
    const shop = await makeShop(prisma);
    const { deps } = makeDeps();

    await saveBrandCanvas(
      shop.id,
      { kind: "texture", bytes: new Uint8Array(64).fill(1), contentType: "image/jpeg" },
      deps,
    );
    await saveBrandCanvas(shop.id, { kind: "hex", hex: "#abcdef" }, deps);

    const fresh = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(fresh.brandCanvasHex).toBe("#abcdef");
    expect(fresh.brandCanvasR2Key).toBeNull();
    expect(await auditRows(shop.id)).toHaveLength(2);
  });

  it("mutual exclusion: hex-then-texture ends with hex null", async () => {
    const shop = await makeShop(prisma);
    const { deps } = makeDeps();

    await saveBrandCanvas(shop.id, { kind: "hex", hex: "#abcdef" }, deps);
    await saveBrandCanvas(
      shop.id,
      { kind: "texture", bytes: new Uint8Array(64).fill(1), contentType: "image/png" },
      deps,
    );

    const fresh = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(fresh.brandCanvasR2Key).not.toBeNull();
    expect(fresh.brandCanvasHex).toBeNull();
  });

  it("invalid hex: rejected, nothing persisted, no audit row", async () => {
    const shop = await makeShop(prisma, { brandCanvasHex: "#000000" });
    const { deps } = makeDeps();

    for (const bad of ["#GGGGGG", "red", "#12345", "1a2b3c"]) {
      await expect(
        saveBrandCanvas(shop.id, { kind: "hex", hex: bad }, deps),
      ).rejects.toMatchObject({ code: "invalid_hex" });
    }

    const fresh = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(fresh.brandCanvasHex).toBe("#000000"); // unchanged
    expect(await auditRows(shop.id)).toHaveLength(0);
  });

  it("oversize texture: >5 MB rejected, nothing persisted, no upload, no audit", async () => {
    const shop = await makeShop(prisma);
    const { deps, puts } = makeDeps();
    const bytes = new Uint8Array(MAX_BRAND_CANVAS_BYTES + 1).fill(9);

    await expect(
      saveBrandCanvas(shop.id, { kind: "texture", bytes, contentType: "image/png" }, deps),
    ).rejects.toMatchObject({ code: "texture_too_large" });

    expect(puts).toHaveLength(0);
    const fresh = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(fresh.brandCanvasR2Key).toBeNull();
    expect(await auditRows(shop.id)).toHaveLength(0);
  });

  it("wrong mime: image/gif and application/pdf rejected, nothing persisted", async () => {
    const shop = await makeShop(prisma);
    const { deps, puts } = makeDeps();

    for (const mime of ["image/gif", "application/pdf"]) {
      await expect(
        saveBrandCanvas(
          shop.id,
          { kind: "texture", bytes: new Uint8Array(64).fill(1), contentType: mime },
          deps,
        ),
      ).rejects.toMatchObject({ code: "unsupported_mime" });
    }

    expect(puts).toHaveLength(0);
    const fresh = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(fresh.brandCanvasR2Key).toBeNull();
    expect(await auditRows(shop.id)).toHaveLength(0);
  });

  it("empty texture: 0 bytes rejected, nothing persisted, no upload, no audit", async () => {
    const shop = await makeShop(prisma);
    const { deps, puts } = makeDeps();

    await expect(
      saveBrandCanvas(
        shop.id,
        { kind: "texture", bytes: new Uint8Array(0), contentType: "image/png" },
        deps,
      ),
    ).rejects.toMatchObject({ code: "missing_texture" });

    expect(puts).toHaveLength(0);
    const fresh = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(fresh.brandCanvasR2Key).toBeNull();
    expect(await auditRows(shop.id)).toHaveLength(0);
  });

  it("empty hex string: rejected as invalid_hex, nothing persisted", async () => {
    const shop = await makeShop(prisma, { brandCanvasHex: "#000000" });
    const { deps } = makeDeps();

    await expect(
      saveBrandCanvas(shop.id, { kind: "hex", hex: "" }, deps),
    ).rejects.toMatchObject({ code: "invalid_hex" });

    const fresh = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(fresh.brandCanvasHex).toBe("#000000");
    expect(await auditRows(shop.id)).toHaveLength(0);
  });

  it("default: a shop with both fields null resolves to the #ffffff solid default", async () => {
    const shop = await makeShop(prisma);
    const fresh = await prisma.shop.findUniqueOrThrow({ where: { id: shop.id } });

    expect(resolveBrandCanvasState(fresh)).toEqual({
      kind: "hex",
      hex: DEFAULT_BRAND_CANVAS_HEX,
      r2Key: null,
    });
  });

  it("BrandCanvasValidationError is thrown (typed) for invalid hex", async () => {
    const shop = await makeShop(prisma);
    const { deps } = makeDeps();
    await expect(
      saveBrandCanvas(shop.id, { kind: "hex", hex: "nope" }, deps),
    ).rejects.toBeInstanceOf(BrandCanvasValidationError);
  });
});
