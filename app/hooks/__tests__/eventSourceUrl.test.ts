import { describe, expect, it } from "vitest";

import {
  CHANNEL_TOKEN_PARAM,
  buildEventsUrl,
  channelTokenUrl,
} from "../eventSourceUrl";

describe("buildEventsUrl", () => {
  it("targets the drop's events endpoint", () => {
    const url = new URL(buildEventsUrl("drop_123", "tok"), "https://app.test");
    expect(url.pathname).toBe("/app/api/drops/drop_123/events");
  });

  it("carries the channel token as the token query param", () => {
    const url = new URL(buildEventsUrl("drop_123", "payload.sig"), "https://app.test");
    expect(CHANNEL_TOKEN_PARAM).toBe("token");
    expect(url.searchParams.get("token")).toBe("payload.sig");
  });

  it("url-encodes a token containing reserved characters", () => {
    const token = "a+b/c=d&e";
    const url = new URL(buildEventsUrl("drop_1", token), "https://app.test");
    expect(url.searchParams.get("token")).toBe(token);
  });

  it("encodes the drop id segment", () => {
    const url = new URL(buildEventsUrl("a/b", "tok"), "https://app.test");
    expect(url.pathname).toBe("/app/api/drops/a%2Fb/events");
  });
});

describe("channelTokenUrl", () => {
  it("targets the drop's channel-token endpoint", () => {
    const url = new URL(channelTokenUrl("drop_123"), "https://app.test");
    expect(url.pathname).toBe("/app/api/drops/drop_123/channel-token");
  });

  it("encodes the drop id segment", () => {
    const url = new URL(channelTokenUrl("a/b"), "https://app.test");
    expect(url.pathname).toBe("/app/api/drops/a%2Fb/channel-token");
  });
});
