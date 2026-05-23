export class NotImplementedError extends Error {
  constructor(adapterName: string) {
    super(`AI_PROVIDER=live — ${adapterName} not implemented yet. Real provider lands in a later issue.`);
    this.name = "NotImplementedError";
  }
}
