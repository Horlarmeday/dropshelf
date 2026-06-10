// Brand Canvas save module (issue #21) — SERVER-ONLY.
//
// Imports `node:crypto` for the content-addressed R2 key, so it must never be
// imported into the client bundle. The Settings route's component imports the
// canvas constants/types from `brandCanvas.shared.ts` (crypto-free) instead;
// only the route's `action` imports this module. See brandCanvas.shared.ts for
// the why (the "node:crypto externalized for browser" trap).
//
// This module owns the *decision* part under the Settings action: validate the
// submitted canvas, enforce the hex/texture mutual-exclusion invariant, write
// the bytes (texture only), persist, and append one AuditLog row. Extracted so
// the integration test drives it with real Postgres + a fake `putObject`.
//
// Mutual exclusion is enforced HERE, not in the schema: a hex save nulls
// `brandCanvasR2Key`, a texture save nulls `brandCanvasHex`. This function is
// the single writer that guarantees at most one is ever set.
//
// Validation is server-authoritative: the 5 MB cap and the JPEG/PNG mime gate
// live here (stricter than r2/storage's shared 50 MB cap), so a client that
// skips its own check still can't persist an oversize or wrong-type texture.

import { createHash } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

import { normalizeHex } from "../color-references/hex";
import { SUPPORTED_MIME_TYPES, type SupportedMimeType } from "../r2/storage";
import {
  BRAND_CANVAS_AUDIT_ACTION,
  DEFAULT_BRAND_CANVAS_HEX,
  MAX_BRAND_CANVAS_BYTES,
  type BrandCanvasErrorCode,
  type BrandCanvasState,
} from "./brandCanvas.shared";

// Re-export the client-safe surface so existing importers (tests, the action's
// error handling) keep a single entry point, while the values themselves carry
// no node: dependency.
export {
  BRAND_CANVAS_AUDIT_ACTION,
  DEFAULT_BRAND_CANVAS_HEX,
  MAX_BRAND_CANVAS_BYTES,
  resolveBrandCanvasState,
} from "./brandCanvas.shared";
export type {
  BrandCanvasErrorCode,
  BrandCanvasKind,
  BrandCanvasState,
} from "./brandCanvas.shared";

// Short content hash for the R2 key. 12 hex chars = 48 bits — collision-safe
// for the one-canvas-per-shop cardinality, and keeps the key short. Content-
// addressed so re-uploading identical bytes is idempotent on the key.
const SHORT_HASH_LENGTH = 12;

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
