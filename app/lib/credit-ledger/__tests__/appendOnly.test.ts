import { describe, expect, it } from "vitest";

import * as creditLedger from "../index";
import { InMemoryCreditTransactionRepository } from "../repository";

// The ledger is append-only. Tests below assert there is no public surface
// that mutates an existing CreditTransaction row. Per the schema comment
// (prisma/schema.prisma lines 14-19), enforcement lives at the application
// layer — this module — and is doubled at the Prisma client layer by a
// client extension that rejects update/updateMany/delete/deleteMany on the
// CreditTransaction model (verified in repository.integration.test.ts).

describe("append-only invariant", () => {
  it("public ledger surface exposes no update/delete function", () => {
    const exported = Object.keys(creditLedger);
    for (const name of exported) {
      expect(name.toLowerCase()).not.toMatch(/update|delete|patch|modify/);
    }
  });

  it("InMemoryCreditTransactionRepository exposes no update/delete on transactions", () => {
    const repo = new InMemoryCreditTransactionRepository();
    // Names that would indicate a mutable code path on CreditTransaction.
    const forbidden = [
      "updateTransaction",
      "deleteTransaction",
      "updateMany",
      "deleteMany",
      "patchTransaction",
      "modifyTransaction",
    ];
    for (const name of forbidden) {
      expect(name in repo).toBe(false);
    }
  });
});
