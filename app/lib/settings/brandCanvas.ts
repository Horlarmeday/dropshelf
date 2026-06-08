// Brand Canvas save module (issue #21).
//
// The testable seam under the Settings route's action. The route handles
// `authenticate.admin` + shop resolution + form parsing; this module owns the
// *decision* part: validate the submitted canvas, enforce the hex/texture
// mutual-exclusion invariant, write the bytes (texture only), persist, and
// append one AuditLog row. Extracted so the integration test drives it with
// real Postgres + a fake `putObject` rather than booting the whole route.
//
// Mutual exclusion is enforced HERE, not in the schema: a hex save nulls
// `brandCanvasR2Key`, a texture save nulls `brandCanvasHex`. The schema keeps
// both columns nullable; this function is the single writer that guarantees at
// most one is ever set.
//
// Validation is server-authoritative: the 5 MB cap and the JPEG/PNG mime gate
// live here (stricter than r2/storage's shared 50 MB cap), so a client that
// skips its own check still can't persist an oversize or wrong-type texture.

import { createHash } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

import { normalizeHex } from "../color-references/hex";
import { SUPPORTED_MIME_TYPES, type SupportedMimeType } from "../r2/storage";

// 5 MB — the Brand Canvas texture cap (issue #21 AC). Deliberately stricter
// than r2/storage's shared MAX_OBJECT_SIZE_BYTES (50 MB); enforced here so the
// gate is server-authoritative for this surface.
export const MAX_BRAND_CANVAS_BYTES = 5 * 1024 * 1024;

// Short content hash for the R2 key. 12 hex chars = 48 bits — collision-safe
// for the one-canvas-per-shop cardinality, and keeps the key short. Content-
// addressed so re-uploading identical bytes is idempotent on the key.
const SHORT_HASH_LENGTH = 12;

export const BRAND_CANVAS_AUDIT_ACTION = "settings.brand_canvas_updated";

export type BrandCanvasKind = "hex" | "texture";

export interface BrandCanvasState {
  readonly kind: BrandCanvasKind;
  // Canonical lowercase #rrggbb when kind === "hex" (default #ffffff).
  readonly hex: string;
  // Present when kind === "texture".
  readonly r2Key: string | null;
}

// The default applied to any shop with neither field set.
export const DEFAULT_BRAND_CANVAS_HEX = "#ffffff";

export function resolveBrandCanvasState(shop: {
  brandCanvasHex?: string | null;
  brandCanvasR2Key?: string | null;
}): BrandCanvasState {
  // Treat undefined like null: the DB always returns null for an unset column,
  // but a partial caller (or a test mock) may omit the field entirely.
  if (shop.brandCanvasR2Key != null) {
    return { kind: "texture", hex: DEFAULT_BRAND_CANVAS_HEX, r2Key: shop.brandCanvasR2Key };
  }
  return {
    kind: "hex",
    hex: shop.brandCanvasHex ?? DEFAULT_BRAND_CANVAS_HEX,
    r2Key: null,
  };
}

// Discriminated validation-error codes. The route maps these to a fetcher
// payload the component renders; the test asserts the code + that nothing was
// persisted.
export type BrandCanvasErrorCode =
  | "invalid_hex"
  | "missing_texture"
  | "unsupported_mime"
  | "texture_too_large"
  | "invalid_kind";

export class BrandCanvasValidationError extends Error {
  readonly code: BrandCanvasErrorCode;
  constructor(code: BrandCanvasErrorCode, message: string) {
    super(message);
    this.name = "BrandCanvasValidationError";
    this.code = code;
  }
}

export type SaveBrandCanvasInput =
  | { readonly kind: "hex"; readonly hex: string }
  | {
      readonly kind: "texture";
      readonly bytes: Uint8Array;
      readonly contentType: string;
    };

export interface SaveBrandCanvasDeps {
  readonly db: PrismaClient;
  readonly putObject: (
    key: string,
    bytes: Uint8Array,
    contentType: SupportedMimeType,
  ) => Promise<void>;
  readonly staffId: string | null;
  readonly now?: Date;
}

export interface SaveBrandCanvasResult {
  readonly state: BrandCanvasState;
}

function shortHash(bytes: Uint8Array): string {
  return createHash("sha256")
    .update(bytes)
    .digest("hex")
    .slice(0, SHORT_HASH_LENGTH);
}

function brandCanvasKey(shopId: string, bytes: Uint8Array): string {
  return `shops/${shopId}/brand-canvas/${shortHash(bytes)}.png`;
}

function isSupportedMime(value: string): value is SupportedMimeType {
  return (SUPPORTED_MIME_TYPES as readonly string[]).includes(value);
}

// Persist a Brand Canvas change for `shopId`, enforcing mutual exclusion and
// appending one AuditLog row. Throws BrandCanvasValidationError (and persists
// nothing) on an invalid hex / missing / oversize / wrong-mime texture.
export async function saveBrandCanvas(
  shopId: string,
  input: SaveBrandCanvasInput,
  deps: SaveBrandCanvasDeps,
): Promise<SaveBrandCanvasResult> {
  const now = deps.now ?? new Date();

  if (input.kind === "hex") {
    const normalized = normalizeHex(input.hex);
    if (normalized === null) {
      throw new BrandCanvasValidationError(
        "invalid_hex",
        `not a valid hex color: ${JSON.stringify(input.hex)}`,
      );
    }

    await deps.db.$transaction(async (tx) => {
      await tx.shop.update({
        where: { id: shopId },
        data: { brandCanvasHex: normalized, brandCanvasR2Key: null },
      });
      await tx.auditLog.create({
        data: {
          shopId,
          staffId: deps.staffId,
          action: BRAND_CANVAS_AUDIT_ACTION,
          targetType: "Shop",
          targetId: shopId,
          metadata: { kind: "hex", hex: normalized },
          createdAt: now,
        },
      });
    });

    return { state: { kind: "hex", hex: normalized, r2Key: null } };
  }

  if (input.kind === "texture") {
    if (input.bytes.byteLength === 0) {
      throw new BrandCanvasValidationError(
        "missing_texture",
        "texture upload is empty",
      );
    }
    if (!isSupportedMime(input.contentType)) {
      throw new BrandCanvasValidationError(
        "unsupported_mime",
        `unsupported content-type: ${input.contentType}`,
      );
    }
    if (input.bytes.byteLength > MAX_BRAND_CANVAS_BYTES) {
      throw new BrandCanvasValidationError(
        "texture_too_large",
        `texture ${input.bytes.byteLength} bytes exceeds ${MAX_BRAND_CANVAS_BYTES}`,
      );
    }

    const r2Key = brandCanvasKey(shopId, input.bytes);
    // Write bytes BEFORE the DB mutation: if the upload fails we throw and
    // persist nothing; if the DB write fails afterward the orphaned object is
    // harmless (content-addressed, overwritten on the next identical save).
    await deps.putObject(r2Key, input.bytes, input.contentType);

    await deps.db.$transaction(async (tx) => {
      await tx.shop.update({
        where: { id: shopId },
        data: { brandCanvasR2Key: r2Key, brandCanvasHex: null },
      });
      await tx.auditLog.create({
        data: {
          shopId,
          staffId: deps.staffId,
          action: BRAND_CANVAS_AUDIT_ACTION,
          targetType: "Shop",
          targetId: shopId,
          metadata: { kind: "texture", r2Key },
          createdAt: now,
        },
      });
    });

    return { state: { kind: "texture", hex: DEFAULT_BRAND_CANVAS_HEX, r2Key } };
  }

  throw new BrandCanvasValidationError(
    "invalid_kind",
    `unknown brand canvas kind: ${JSON.stringify((input as { kind: unknown }).kind)}`,
  );
}
