// Credit Ledger — public surface.
//
// The ledger is the single source of truth for billing math. Issues #10,
// #22, #27, and the pipeline workers (#13/#15) consume credit math
// exclusively through this module — no direct CreditTransaction inserts
// elsewhere in the codebase.

export { applyTransaction } from "./applyTransaction";
export { computeBalance } from "./computeBalance";
export { welcomeGrant } from "./welcomeGrant";
export { upgradeGrant } from "./upgradeGrant";
export { monthlyReset } from "./monthlyReset";
export type { MonthlyResetResult } from "./monthlyReset";
export { previewOverage } from "./previewOverage";
export type { OveragePreview } from "./previewOverage";
export { applyGoodwillGrant } from "./goodwillCap";
export {
  GoodwillCapExceededError,
  IllegalDowngradeError,
  InvalidPhotoCountError,
} from "./errors";
export type { CreditReason } from "./types";
export type {
  CreditTransactionRepository,
  CreditTransactionRow,
  NewCreditTransaction,
} from "./repository";
export {
  InMemoryCreditTransactionRepository,
  PrismaCreditTransactionRepository,
} from "./repository";
