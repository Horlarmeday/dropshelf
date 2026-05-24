export function idempotencyKey(_params: {
  assetId: string;
  stage: "safety" | "bg-removal" | "classify" | "bind";
}): string {
  throw new Error("idempotencyKey not implemented");
}
