// Token-redacting structured logger for the Shopify Admin client.
//
// Every log line that touches the client passes through `redact` first, so an
// access token can never reach stdout, Axiom, or a BullMQ job log. The hard
// constraint (issue #14): no raw `shpat_…` token strings anywhere in worker
// output. We redact two ways:
//   1. Known key names (`accessToken`, `X-Shopify-Access-Token`, case-insensitive)
//      are replaced wholesale — we never even serialize the value.
//   2. As a backstop, any `shpat_`-prefixed substring that slips through (e.g.
//      embedded in an error message) is masked.
//
// The logger is injectable (`ShopifyLogLine` sink) so tests can capture lines
// without scraping stdout, and so the worker can route lines through its own
// transport.

const REDACTED = "[REDACTED]";

// Shopify offline/online access tokens are `shpat_…` / `shpua_…`. Mask the
// token body but keep the prefix so logs stay debuggable ("a token was here").
const TOKEN_PATTERN = /\b(shp(?:at|ua|ca|ss|pa)_)[A-Za-z0-9]+/g;

const SENSITIVE_KEYS = new Set([
  "accesstoken",
  "x-shopify-access-token",
  "refreshtoken",
]);

export type ShopifyLogSink = (line: string) => void;

function maskString(value: string): string {
  return value.replace(TOKEN_PATTERN, (_match, prefix: string) => `${prefix}${REDACTED}`);
}

// Recursively redact an arbitrary value: drop sensitive keys, mask token-shaped
// strings. Returns a structurally-cloned, safe-to-serialize value.
export function redact(value: unknown): unknown {
  if (typeof value === "string") {
    return maskString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact(item));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(key.toLowerCase())) {
        out[key] = REDACTED;
        continue;
      }
      out[key] = redact(val);
    }
    return out;
  }
  return value;
}

export interface ShopifyLogger {
  log(fields: Record<string, unknown>): void;
}

// Default sink: a single JSON line on stdout, matching the worker's
// line-delimited ingest schema (see worker/lib/jobLogger.ts).
const defaultSink: ShopifyLogSink = (line) => {
  process.stdout.write(`${line}\n`);
};

export function makeShopifyLogger(sink: ShopifyLogSink = defaultSink): ShopifyLogger {
  return {
    log(fields) {
      sink(JSON.stringify(redact(fields)));
    },
  };
}
