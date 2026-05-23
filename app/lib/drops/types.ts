// Drops module — shared types.
//
// DropStateLiteral mirrors the Prisma enum of the same name, listed
// locally to keep non-repository files in this module from importing
// @prisma/client. Credit-ledger uses the same pattern for CreditReason.
// The drift between this literal and the Prisma enum is guarded by
// noEnumDrift.test.ts in app/lib/drop-state.

export type DropStateLiteral =
  | "DRAFT"
  | "SCOPED"
  | "UPLOADING"
  | "PROCESSING"
  | "COMPLETED"
  | "ARCHIVED";
