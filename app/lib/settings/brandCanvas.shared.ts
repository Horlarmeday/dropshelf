// Brand Canvas — client-safe constants and types (issue #21).
//
// Split out from `brandCanvas.ts` because that module imports `node:crypto`
// (`createHash` for the content-addressed R2 key) and is therefore SERVER-ONLY.
// The Settings route's component needs the canvas constants/types too, and
// React Router only strips a server module from the client bundle if it's
// reached *exclusively* via loader/action — a top-level component import of the
// crypto-bearing module pulls `node:crypto` into the browser bundle and the
// route module fails to evaluate client-side (the "node:crypto externalized"
// error). Keeping the shared, dependency-free pieces here lets the component
// import from this file and the action import the server logic from
// `brandCanvas.ts`. Mirrors the server-module-split trap documented in
// app.drops.new.scope.tsx.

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

// 5 MB — the Brand Canvas texture cap (issue #21 AC). Deliberately stricter
// than r2/storage's shared MAX_OBJECT_SIZE_BYTES (50 MB); enforced server-side
// in the save module so the gate is authoritative.
export const MAX_BRAND_CANVAS_BYTES = 5 * 1024 * 1024;

export const BRAND_CANVAS_AUDIT_ACTION = "settings.brand_canvas_updated";

// Discriminated validation-error codes. The route maps these to a fetcher
// payload the component renders; the save module throws the matching error.
export type BrandCanvasErrorCode =
  | "invalid_hex"
  | "missing_texture"
  | "unsupported_mime"
  | "texture_too_large"
  | "invalid_kind";

// Resolve the persisted canvas columns to a UI-facing state. Pure, no I/O, no
// node: deps — safe in both client and server bundles. Treats undefined like
// null (the DB returns null for an unset column; a partial caller may omit it).
export function resolveBrandCanvasState(shop: {
  brandCanvasHex?: string | null;
  brandCanvasR2Key?: string | null;
}): BrandCanvasState {
  if (shop.brandCanvasR2Key != null) {
    return { kind: "texture", hex: DEFAULT_BRAND_CANVAS_HEX, r2Key: shop.brandCanvasR2Key };
  }
  return {
    kind: "hex",
    hex: shop.brandCanvasHex ?? DEFAULT_BRAND_CANVAS_HEX,
    r2Key: null,
  };
}
