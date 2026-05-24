import type {
  SafetyAdapter,
  BgRemovalAdapter,
  VlmAdapter,
  ShopifyBindAdapter,
} from "./types";

function resolveProvider(): "mock" | "live" {
  const raw = process.env.AI_PROVIDER;
  if (raw === "live") return "live";
  return "mock";
}

// Per-stage overrides flip a single stage live while the rest stay mock, so
// #14 (Shopify bind) could ship before #15, and so the weekly golden-set
// workflow can exercise one provider at a time / a partial outage degrades
// gracefully. Each falls back to the global AI_PROVIDER.
//
// AI_PROVIDER (and these AI_PROVIDER_* overrides) are read ONLY in this module
// — verified by a CI grep. No other module reads process.env.AI_PROVIDER*.
function resolveStageProvider(envVar: string): "mock" | "live" {
  const raw = process.env[envVar];
  if (raw === "live") return "live";
  if (raw === "mock") return "mock";
  return resolveProvider();
}

export async function getSafetyAdapter(): Promise<SafetyAdapter> {
  if (resolveStageProvider("AI_PROVIDER_SAFETY") === "live") {
    const { LiveSafetyAdapter } = await import("./live/safety");
    return new LiveSafetyAdapter();
  }
  const { MockSafetyAdapter } = await import("./mock/safety");
  return new MockSafetyAdapter();
}

export async function getBgRemovalAdapter(): Promise<BgRemovalAdapter> {
  if (resolveStageProvider("AI_PROVIDER_BG_REMOVAL") === "live") {
    const { LiveBgRemovalAdapter } = await import("./live/bgRemoval");
    return new LiveBgRemovalAdapter();
  }
  const { MockBgRemovalAdapter } = await import("./mock/bgRemoval");
  return new MockBgRemovalAdapter();
}

export async function getVlmAdapter(): Promise<VlmAdapter> {
  if (resolveStageProvider("AI_PROVIDER_VLM") === "live") {
    const { LiveVlmAdapter } = await import("./live/vlm");
    return new LiveVlmAdapter();
  }
  const { MockVlmAdapter } = await import("./mock/vlm");
  return new MockVlmAdapter();
}

export async function getShopifyBindAdapter(): Promise<ShopifyBindAdapter> {
  if (resolveStageProvider("AI_PROVIDER_SHOPIFY_BIND") === "live") {
    const { LiveShopifyBindAdapter } = await import("./live/shopifyBind");
    return new LiveShopifyBindAdapter();
  }
  const { MockShopifyBindAdapter } = await import("./mock/shopifyBind");
  return new MockShopifyBindAdapter();
}
