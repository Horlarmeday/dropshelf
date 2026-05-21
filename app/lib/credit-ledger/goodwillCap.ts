// Credit Ledger — applyGoodwillGrant.
//
// Support-discretion grant capped at 25 credits/shop/quarter per CONTEXT.md
// §"Refund Policy". A request that would push the quarter's total past 25
// rejects with GoodwillCapExceededError — no partial write.
//
// Reason: docs/data-model.md does not define a dedicated GOODWILL_GRANT
// enum value, so we reuse OVERAGE_GRANT with `metadata.goodwill = true` for
// queryability. Quarter is calendar-quarter in UTC; the boundary
// (e.g., 2026-04-01T00:00:00.000Z) belongs to the new quarter (Q2 here) as
// an inclusive lower bound.

import { applyTransaction } from "./applyTransaction";
import { GoodwillCapExceededError } from "./errors";
import type {
  CreditTransactionRepository,
  CreditTransactionRow,
} from "./repository";

const QUARTERLY_CAP = 25;

export async function applyGoodwillGrant(
  repo: CreditTransactionRepository,
  shopId: string,
  deltaCredits: number,
  reason: string,
  now: Date = new Date(),
): Promise<CreditTransactionRow> {
  if (!Number.isInteger(deltaCredits) || deltaCredits <= 0) {
    throw new Error(
      `goodwill grant delta must be a positive integer; received ${deltaCredits}`,
    );
  }

  return repo.transaction(async (tx) => {
    const quarterStart = startOfQuarterUtc(now);
    const quarterEnd = startOfQuarterUtc(addMonthsUtc(quarterStart, 3));

    const rows = await tx.listForShop(shopId);
    const grantedThisQuarter = rows
      .filter(
        (r) =>
          r.reason === "OVERAGE_GRANT" &&
          r.metadata !== null &&
          r.metadata.goodwill === true &&
          r.createdAt >= quarterStart &&
          r.createdAt < quarterEnd,
      )
      .reduce((acc, r) => acc + r.delta, 0);

    if (grantedThisQuarter + deltaCredits > QUARTERLY_CAP) {
      throw new GoodwillCapExceededError(
        shopId,
        deltaCredits,
        grantedThisQuarter,
      );
    }

    return applyTransaction(tx, {
      shopId,
      delta: deltaCredits,
      reason: "OVERAGE_GRANT",
      metadata: { goodwill: true, supportReason: reason },
    });
  });
}

function startOfQuarterUtc(d: Date): Date {
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth(); // 0-11
  const quarterStartMonth = Math.floor(month / 3) * 3;
  return new Date(Date.UTC(year, quarterStartMonth, 1, 0, 0, 0, 0));
}

function addMonthsUtc(d: Date, months: number): Date {
  return new Date(
    Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth() + months,
      d.getUTCDate(),
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds(),
      d.getUTCMilliseconds(),
    ),
  );
}
