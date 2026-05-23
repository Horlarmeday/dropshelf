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
  colorReferences?: Array<{
    productShopifyId: string;
    colorLabel: string;
    imageR2Key: string;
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
