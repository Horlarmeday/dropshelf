// Drops service — public surface.
//
// Consumed by the wizard routes (#11, #12, #16, #18, #20) and the
// products/update webhook (#24). Persistence is encapsulated; routes
// never touch @prisma/client directly for Drop rows.

export { createDraftDrop } from "./createDraft";
export type { CreateDraftDropInput } from "./createDraft";
export { lockScope } from "./lockScope";
export type { LockScopeInput } from "./lockScope";
export {
  DropNotEditableError,
  DropNotFoundError,
  ProductLockConflictError,
} from "./errors";
export type { ProductLockConflict } from "./errors";
