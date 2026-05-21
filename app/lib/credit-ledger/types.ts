// Credit Ledger — shared types.
//
// CreditReason mirrors the Prisma enum of the same name. Listing it locally
// keeps the pure ledger module from importing @prisma/client.

export type CreditReason =
  | "WELCOME_GRANT"
  | "PLAN_GRANT"
  | "OVERAGE_GRANT"
  | "BG_REMOVAL_DEBIT"
  | "REFUND"
  | "EXPIRATION";
