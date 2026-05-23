export function idempotencyKey(params: {
  assetId: string;
  stage: "safety" | "bg-removal" | "classify" | "bind";
}): string {
  return `${params.assetId}:${params.stage}`;
}
