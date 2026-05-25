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

// Raised by the live AI adapters (safety / BG-removal / VLM) on a provider
// failure. The numeric `statusCode` is load-bearing: the bg-removal and
// classify workers branch on `err.statusCode >= 500` to decide retryable
// (rethrow → BullMQ retries) vs permanent (UnrecoverableError → asset FAILED).
// Mapping convention (issue #15, "When you're stuck"):
//   - 5xx / 429 / network timeout  → statusCode >= 500 (retryable). For SDK
//     errors without a clear HTTP code, classify a network timeout as 503.
//   - 4xx content / validation rejection, or a structured-output parse failure
//     → statusCode < 500 (permanent). Use 422 for an unparseable/invalid
//     provider response (a re-call returns the same garbage).
export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly provider: string,
  ) {
    super(`provider_error[${provider}]: ${message}`);
    this.name = "ProviderError";
  }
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
