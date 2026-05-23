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
  if (resolveProvider() === "live") throw new NotImplementedError("ShopifyBindAdapter");
  const { MockShopifyBindAdapter } = await import("./mock/shopifyBind");
  return new MockShopifyBindAdapter();
}
