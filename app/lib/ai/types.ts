export interface BrandCanvas {
  kind: "hex" | "image";
  hex?: string;
  imageR2Key?: string;
}

export interface SafetyAdapter {
  classify(imageUrl: string): Promise<{
    allowed: boolean;
    reason?: string;
    costCents: number;
  }>;
}

export interface BgRemovalAdapter {
  remove(imageUrl: string, canvas: BrandCanvas): Promise<{
    processedUrl: string;
    processedR2Key: string;
    costCents: number;
    // #13-contract amendment (issue #15, policy comment): the BG-removal stage
    // now reports the *quality* of the matte so the worker can route a
    // low-confidence or degenerate result to review instead of silently
    // auto-binding. The adapter stays pure — it reports these two values; the
    // bg-removal worker owns the PENDING_REVIEW / LOW_MATTING_CONFIDENCE
    // routing. Photoroom being invoked does NOT by itself mean low confidence:
    // the score reflects the *final* mask quality (primary or Photoroom).
    mattingConfidence: number; // 0..1; quality of the final mask.
    degenerateMask: boolean; // mask empty / near-empty / near-full coverage.
  }>;
}

export interface VlmInput {
  imageUrl: string;
  variantTargets: Array<{
    productShopifyId: string;
    variantShopifyId: string;
    productTitle: string;
    color: string;
    size?: string;
    position?: number;
  }>;
  // Ground-truth color references (ADR 0002). Each carries a hex, a swatch
  // image key, or both — issue #19 widened this so a hex-only reference (the
  // dominant JIT-capture path) reaches the VLM instead of being silently
  // dropped by an image-only filter. The live adapter renders a hex as a
  // textual prompt hint and an imageR2Key as an attached grounding image.
  colorReferences?: Array<{
    productShopifyId: string;
    colorLabel: string;
    hex?: string;
    imageR2Key?: string;
  }>;
}

export interface VlmAdapter {
  classifyVariant(input: VlmInput): Promise<{
    productShopifyId: string;
    variantShopifyId: string;
    color: string;
    role: "HERO" | "GALLERY";
    confidence: number;
    altText: string;
    costCents: number;
  }>;
}

export interface BindInput {
  shopId: string;
  processedR2Key: string;
  productShopifyId: string;
  variantShopifyId: string;
  role: "HERO" | "GALLERY";
  altText: string;
  existingShopifyMediaId?: string;
}

export interface ShopifyBindAdapter {
  bind(input: BindInput): Promise<{
    shopifyMediaId: string;
    costCents: number;
  }>;
}
