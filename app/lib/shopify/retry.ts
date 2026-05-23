// Retry middleware for the Shopify Admin GraphQL client (issue #14).
//
// Policy (PRD §"Rate Limiting", issue #14 spec):
//   - RETRY on transient failures: HTTP 5xx, HTTP 429, and GraphQL responses
//     carrying a THROTTLED userError. Exponential backoff, base 500ms, max 3
//     attempts.
//   - SURFACE permanent failures immediately: HTTP 4xx (other than 429),
//     transport throws, and any other GraphQL userError. No retry.
//
// The retry happens INSIDE clientForShop, fast and in-process. Only after the
// 3 attempts are exhausted does the caller (the bind worker) see a failure —
// which BullMQ then records as its single attempt (ADR 0008 attempts:1). The
// two layers don't fight: middleware soaks transient blips in seconds; the
// queue does not blind-retry side-effectful Shopify mutations.

export const RETRY_BASE_MS = 500;
export const RETRY_MAX_ATTEMPTS = 3;

export interface ClassifiableResponse {
  status: number;
  json: unknown;
}

export type SleepFn = (ms: number) => Promise<void>;

const realSleep: SleepFn = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

// Pull every GraphQL userError `code` out of a response body, wherever it sits
// (top-level `errors`, or nested under any mutation payload's `userErrors`).
function collectUserErrorCodes(json: unknown): string[] {
  const codes: string[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node !== null && typeof node === "object") {
      const obj = node as Record<string, unknown>;
      if (Array.isArray(obj.userErrors)) {
        for (const ue of obj.userErrors) {
          if (ue !== null && typeof ue === "object") {
            const code = (ue as Record<string, unknown>).code;
            if (typeof code === "string") codes.push(code);
          }
        }
      }
      for (const value of Object.values(obj)) visit(value);
    }
  };
  visit(json);
  return codes;
}

export function isTransient(res: ClassifiableResponse): boolean {
  if (res.status === 429) return true;
  if (res.status >= 500) return true;
  if (res.status === 200) {
    return collectUserErrorCodes(res.json).includes("THROTTLED");
  }
  return false;
}

function backoffMs(attempt: number): number {
  // attempt is 1-based: 500, 1000, 2000…
  return RETRY_BASE_MS * 2 ** (attempt - 1);
}

// Run `fn` with retry on transient responses. `fn` returns a classifiable
// response (it must not throw on HTTP-level errors — the transport surfaces
// status, and the client decides what to do with non-2xx after retries are
// exhausted). A thrown transport error is treated as permanent (network
// failures on a single-attempt Shopify mutation are surfaced, not masked).
export async function withRetry(
  fn: () => Promise<ClassifiableResponse>,
  opts: { maxAttempts?: number; sleep?: SleepFn } = {},
): Promise<ClassifiableResponse> {
  const maxAttempts = opts.maxAttempts ?? RETRY_MAX_ATTEMPTS;
  const sleep = opts.sleep ?? realSleep;

  let last: ClassifiableResponse | undefined;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    last = await fn();
    if (!isTransient(last)) return last;
    if (attempt < maxAttempts) {
      await sleep(backoffMs(attempt));
    }
  }
  // Exhausted: return the last (still-transient) response; the client turns a
  // non-2xx / errored body into a thrown error for the caller.
  return last as ClassifiableResponse;
}
