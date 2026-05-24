import { NotImplementedError } from "./errors";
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

// Per-stage override: AI_PROVIDER_SHOPIFY_BIND flips only the bind adapter,
// so #14 (live Shopify bind) can ship before #15 (live BG-removal/VLM/safety)
// without going fully live. Falls back to the global AI_PROVIDER.
function resolveShopifyBindProvider(): "mock" | "live" {
  const raw = process.env.AI_PROVIDER_SHOPIFY_BIND;
  if (raw === "live") return "live";
  if (raw === "mock") return "mock";
  return resolveProvider();
}

export async function getSafetyAdapter(): Promise<SafetyAdapter> {
  if (resolveProvider() === "live") throw new NotImplementedError("SafetyAdapter");
  const { MockSafetyAdapter } = await import("./mock/safety");
  return new MockSafetyAdapter();
}

export async function getBgRemovalAdapter(): Promise<BgRemovalAdapter> {
  if (resolveProvider() === "live") throw new NotImplementedError("BgRemovalAdapter");
  const { MockBgRemovalAdapter } = await import("./mock/bgRemoval");
  return new MockBgRemovalAdapter();
}

export async function getVlmAdapter(): Promise<VlmAdapter> {
  if (resolveProvider() === "live") throw new NotImplementedError("VlmAdapter");
  const { MockVlmAdapter } = await import("./mock/vlm");
  return new MockVlmAdapter();
}

export async function getShopifyBindAdapter(): Promise<ShopifyBindAdapter> {
  if (resolveShopifyBindProvider() === "live") {
    const { LiveShopifyBindAdapter } = await import("./live/shopifyBind");
    return new LiveShopifyBindAdapter();
  }
  const { MockShopifyBindAdapter } = await import("./mock/shopifyBind");
  return new MockShopifyBindAdapter();
}
