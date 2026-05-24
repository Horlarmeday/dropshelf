// Unit tests for buildBillingReturnUrl.
//
// The billing returnUrl must point at the app's EMBEDDED admin location
// (admin.shopify.com/store/<store>/apps/<app>/<path>), derived from the
// embedded request's base64 `host` param. Returning to our own app origin gets
// the merchant stuck on the App Bridge /auth/session-token bounce page after
// approval — that's the bug this helper fixes.

import { describe, expect, it } from "vitest";

import { buildBillingReturnUrl } from "../buildBillingReturnUrl";

const SHOP = "dropshelf-ai.myshopify.com";
// base64("admin.shopify.com/store/dropshelf-ai")
const HOST = "YWRtaW4uc2hvcGlmeS5jb20vc3RvcmUvZHJvcHNoZWxmLWFp";
const APP_HANDLE = "dropshelf-ai";

function embeddedRequest(host: string | null): Request {
  const url = new URL("https://app.dropshelf.io/app/onboarding/plan-picker");
  url.searchParams.set("embedded", "1");
  url.searchParams.set("id_token", "jwt");
  url.searchParams.set("shop", SHOP);
  if (host !== null) url.searchParams.set("host", host);
  return new Request(url.toString(), { method: "POST" });
}

describe("buildBillingReturnUrl", () => {
  it("builds the embedded admin URL from the host param", () => {
    const result = buildBillingReturnUrl({
      appPath: "/app/drops",
      request: embeddedRequest(HOST),
      shopDomain: SHOP,
      appHandle: APP_HANDLE,
    });

    expect(result).toBe(
      "https://admin.shopify.com/store/dropshelf-ai/apps/dropshelf-ai/app/drops",
    );
  });

  it("normalises an appPath without a leading slash", () => {
    const result = buildBillingReturnUrl({
      appPath: "app/drops",
      request: embeddedRequest(HOST),
      shopDomain: SHOP,
      appHandle: APP_HANDLE,
    });

    expect(result).toBe(
      "https://admin.shopify.com/store/dropshelf-ai/apps/dropshelf-ai/app/drops",
    );
  });

  it("does not carry id_token, embedded, or host into the admin URL", () => {
    const result = buildBillingReturnUrl({
      appPath: "/app/drops",
      request: embeddedRequest(HOST),
      shopDomain: SHOP,
      appHandle: APP_HANDLE,
    });

    expect(result).not.toContain("id_token");
    expect(result).not.toContain("embedded");
    expect(result).not.toContain("host=");
  });

  it("rejects a host that does not decode to an admin.shopify.com store path", () => {
    // base64("evil.example.com/store/x") — must NOT be used to build the URL.
    const evilHost = Buffer.from("evil.example.com/store/x").toString("base64");
    const result = buildBillingReturnUrl({
      appPath: "/app/drops",
      request: embeddedRequest(evilHost),
      shopDomain: SHOP,
      appHandle: APP_HANDLE,
    });

    expect(result).not.toContain("evil.example.com");
    // Falls back to the app-origin URL.
    expect(result).toContain("app.dropshelf.io");
  });

  it("falls back to the app-origin URL when host is absent", () => {
    const result = buildBillingReturnUrl({
      appPath: "/app/drops",
      request: embeddedRequest(null),
      shopDomain: SHOP,
      appHandle: APP_HANDLE,
    });

    const url = new URL(result);
    expect(url.origin).toBe("https://app.dropshelf.io");
    expect(url.pathname).toBe("/app/drops");
    expect(url.searchParams.get("shop")).toBe(SHOP);
    expect(url.searchParams.get("embedded")).toBe("1");
  });

  it("reads the app handle from SHOPIFY_APP_HANDLE when not passed", () => {
    const prev = process.env.SHOPIFY_APP_HANDLE;
    process.env.SHOPIFY_APP_HANDLE = "from-env";
    try {
      const result = buildBillingReturnUrl({
        appPath: "/app/drops",
        request: embeddedRequest(HOST),
        shopDomain: SHOP,
      });
      expect(result).toBe(
        "https://admin.shopify.com/store/dropshelf-ai/apps/from-env/app/drops",
      );
    } finally {
      process.env.SHOPIFY_APP_HANDLE = prev;
    }
  });
});
