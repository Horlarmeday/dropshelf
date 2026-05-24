// Builds the `returnUrl` Shopify redirects to after subscription approval.
//
// The merchant approves on admin.shopify.com, then Shopify performs a TOP-LEVEL
// browser navigation to `returnUrl` (appending only `charge_id`). The naive
// choice — a URL on our own app origin (the ngrok/Fly host) — fails: that
// request arrives with no session token, and because it carries `embedded=1`
// the SDK bounces it to /auth/session-token to re-acquire a token. Behind a
// tunnel that App Bridge bounce never completes and the merchant is stuck on a
// blank admin.shopify.com/.../auth/session-token page. (The SDK source even
// flags this tunnel issue with a TODO in redirect-to-bounce-page.)
//
// The Shopify-documented fix is to return to the app's EMBEDDED location inside
// the admin — `https://admin.shopify.com/store/<store>/apps/<app>/<path>`. That
// lands the merchant in the live admin frame where App Bridge is already
// running and the session is intact; no cold re-bootstrap, no bounce. See the
// `returnUrl` example in the shopify-app-react-router billing docs.
//
// The store handle is derived from the embedded request's `host` param, which
// base64-decodes to `admin.shopify.com/store/<store>`. The app handle is
// configured via SHOPIFY_APP_HANDLE (the segment Shopify assigns the app in the
// admin URL — for this app, "dropshelf-ai").

export interface BuildBillingReturnUrlInput {
  /** In-app path to land on after approval, e.g. "/app/drops". */
  readonly appPath: string;
  /** The incoming (embedded) request driving the subscription action. */
  readonly request: Request;
  /** Authenticated shop domain, e.g. "example.myshopify.com" (fallback only). */
  readonly shopDomain: string;
  /** App handle as it appears in the admin URL. Defaults to SHOPIFY_APP_HANDLE. */
  readonly appHandle?: string;
}

function decodeHost(host: string): string | null {
  try {
    // host is base64 (sometimes base64url); normalise then decode.
    const normalised = host.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = Buffer.from(normalised, "base64").toString("utf8");
    // Expect "admin.shopify.com/store/<store>" — reject anything that doesn't
    // look like an admin host so we never build an attacker-controlled URL.
    if (!/^admin\.shopify\.com\/store\/[A-Za-z0-9][A-Za-z0-9-]*$/.test(decoded)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function buildBillingReturnUrl(input: BuildBillingReturnUrlInput): string {
  const incoming = new URL(input.request.url);
  const host = incoming.searchParams.get("host");
  const appHandle =
    input.appHandle ?? process.env.SHOPIFY_APP_HANDLE ?? "";

  const decodedAdminHost = host !== null ? decodeHost(host) : null;
  const normalisedPath = input.appPath.startsWith("/")
    ? input.appPath
    : `/${input.appPath}`;

  if (decodedAdminHost !== null && appHandle !== "") {
    // https://admin.shopify.com/store/<store>/apps/<app>/<path>
    return `https://${decodedAdminHost}/apps/${appHandle}${normalisedPath}`;
  }

  // Fallback: no usable host or app handle. Return to the app origin with the
  // embedded context so the SDK can at least attempt re-auth. This path is the
  // degraded one the docs warn about, but it's better than a malformed URL.
  const fallback = new URL(normalisedPath, input.request.url);
  fallback.searchParams.set("shop", input.shopDomain);
  fallback.searchParams.set("embedded", "1");
  if (host !== null) {
    fallback.searchParams.set("host", host);
  }
  return fallback.toString();
}
