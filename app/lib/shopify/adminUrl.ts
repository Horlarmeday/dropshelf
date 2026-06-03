// Shopify Admin deep-link builders (issue #20).
//
// In an embedded app a plain <a href> to myshopify.com/admin/... tries to load
// the Admin inside our sandboxed iframe (X-Frame-Options blocks it). The link
// must open the TOP frame — render it with target="_top" (App Bridge v4
// intercepts _top and navigates the parent admin window; same mechanism as
// useBillingRedirect). These helpers only build the URL string.
//
// Products are stored as GIDs (gid://shopify/Product/123); per-product admin
// URLs use the numeric id, so we extract it from the GID.

// Pull the trailing numeric id out of a Shopify GID. Returns null for a GID
// that doesn't end in digits (defensive — the caller falls back to the list).
export function numericIdFromGid(gid: string): string | null {
  const match = /\/(\d+)(?:\?.*)?$/.exec(gid);
  return match ? match[1] : null;
}

// The Admin products list for a shop:
//   https://<shop>.myshopify.com/admin/products
// When exactly one product GID is supplied, deep-link to that product:
//   https://<shop>.myshopify.com/admin/products/<numericId>
// With multiple products there is no single canonical filtered list URL that's
// stable across Admin versions, so we open the full products list and let the
// merchant see all of them (the Drop's products are the recent ones).
export function buildAdminProductsUrl(
  shopDomain: string,
  productGids: readonly string[] = [],
): string {
  const base = `https://${shopDomain}/admin/products`;
  if (productGids.length === 1) {
    const numericId = numericIdFromGid(productGids[0]);
    if (numericId !== null) {
      return `${base}/${numericId}`;
    }
  }
  return base;
}
