export class NotImplementedError extends Error {
  constructor(adapterName: string) {
    super(`AI_PROVIDER=live — ${adapterName} not implemented yet. Real provider lands in a later issue.`);
    this.name = "NotImplementedError";
  }
}

export interface ShopifyUserError {
  field?: string | string[] | null;
  message: string;
}

// Raised by LiveShopifyBindAdapter when Shopify reports a non-retryable bind
// failure (userErrors, media never reaches READY, etc.). The worker maps this
// to `failureReason: 'shopify_bind_error: <message>'` and a single FAILED
// transition (ADR 0008 attempts:1 — no blind retry on a Shopify mutation).
export class ShopifyBindError extends Error {
  constructor(
    message: string,
    public readonly userErrors: readonly ShopifyUserError[] = [],
  ) {
    super(`shopify_bind_error: ${message}`);
    this.name = "ShopifyBindError";
  }
}
