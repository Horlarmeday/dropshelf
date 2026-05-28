import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signChannelToken, verifyChannelToken } from "../channelToken";

const SECRET = "test-secret-value";

describe("channelToken", () => {
  beforeEach(() => {
    process.env.SHOPIFY_API_SECRET = SECRET;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("round-trips a valid token", () => {
    const token = signChannelToken({ dropId: "drop_1", shop: "s.myshopify.com" });
    const payload = verifyChannelToken(token);
    expect(payload).toMatchObject({ dropId: "drop_1", shop: "s.myshopify.com" });
    expect(payload?.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("rejects a token with a tampered payload", () => {
    const token = signChannelToken({ dropId: "drop_1", shop: "s.myshopify.com" });
    const [, sig] = token.split(".");
    const forgedPayload = Buffer.from(
      JSON.stringify({ dropId: "drop_OTHER", shop: "s.myshopify.com", exp: 9_999_999_999 }),
    ).toString("base64url");
    expect(verifyChannelToken(`${forgedPayload}.${sig}`)).toBeNull();
  });

  it("rejects a token signed with a different secret", () => {
    const token = signChannelToken({ dropId: "drop_1", shop: "s.myshopify.com" });
    process.env.SHOPIFY_API_SECRET = "a-different-secret";
    expect(verifyChannelToken(token)).toBeNull();
  });

  it("rejects an expired token", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const token = signChannelToken({
      dropId: "drop_1",
      shop: "s.myshopify.com",
      ttlSeconds: 60,
    });
    vi.setSystemTime(new Date("2026-01-01T00:02:00Z")); // +120s, past the 60s TTL
    expect(verifyChannelToken(token)).toBeNull();
  });

  it("returns null for malformed input", () => {
    expect(verifyChannelToken("")).toBeNull();
    expect(verifyChannelToken("nodot")).toBeNull();
    expect(verifyChannelToken(".")).toBeNull();
    expect(verifyChannelToken("abc.")).toBeNull();
    expect(verifyChannelToken(".abc")).toBeNull();
    expect(verifyChannelToken("not-base64!.sig")).toBeNull();
  });
});
