// Test factories for DropShelf domain objects.
//
// These are intentionally stubbed for issue #2. Issue #6 (Prisma schema +
// first migration) fills them in once the real models exist. Until then,
// calling any factory throws so a misuse can't silently pass.
//
// Factory rules established now so #6 can drop in implementations without
// churning callers:
//   - Each factory returns a fully-populated, valid domain object by default.
//   - Each accepts a `Partial<T>` overrides argument for per-test variation.
//   - Factories are pure — they construct objects in memory; persistence is
//     the caller's responsibility (integration tests will pair a factory
//     with `prisma.shop.create({ data: makeShop() })`).

export interface Shop {
  id: string;
  shopifyDomain: string;
  creditBalanceCache: number;
}

export interface Drop {
  id: string;
  shopId: string;
  state: "DRAFT" | "SCOPED" | "UPLOADING" | "PROCESSING" | "COMPLETED" | "ARCHIVED";
}

export interface Asset {
  id: string;
  dropId: string;
  pipelineStatus: string;
}

export interface Binding {
  id: string;
  assetId: string;
  reviewState: "AUTO_BOUND" | "PENDING_REVIEW" | "ACCEPTED" | "CORRECTED" | "REJECTED";
}

export interface ColorReference {
  id: string;
  shopId: string;
  productId: string;
  color: string;
  hex: string;
}

function notImplemented(name: string): never {
  throw new Error(
    `${name} not implemented — test factories are filled in by issue #6 (Prisma schema).`,
  );
}

export function makeShop(_overrides: Partial<Shop> = {}): Shop {
  return notImplemented("makeShop");
}

export function makeDrop(_overrides: Partial<Drop> = {}): Drop {
  return notImplemented("makeDrop");
}

export function makeAsset(_overrides: Partial<Asset> = {}): Asset {
  return notImplemented("makeAsset");
}

export function makeBinding(_overrides: Partial<Binding> = {}): Binding {
  return notImplemented("makeBinding");
}

export function makeColorReference(
  _overrides: Partial<ColorReference> = {},
): ColorReference {
  return notImplemented("makeColorReference");
}
