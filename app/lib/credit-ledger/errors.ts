// Credit Ledger — typed errors.
//
// Each error is a named class so callers can `instanceof`-discriminate and
// the integration layer (issue #10) can translate to user-facing UI states.

export class IllegalDowngradeError extends Error {
  readonly name = "IllegalDowngradeError";
  constructor(
    readonly fromTier: string,
    readonly toTier: string,
  ) {
    super(
      `Downgrade from ${fromTier} to ${toTier} cannot be applied via upgradeGrant. ` +
        `Downgrades are queued for the next billing cycle.`,
    );
  }
}

export class GoodwillCapExceededError extends Error {
  readonly name = "GoodwillCapExceededError";
  constructor(
    readonly shopId: string,
    readonly attemptedDelta: number,
    readonly grantedThisQuarter: number,
  ) {
    super(
      `goodwill cap of 25/quarter exceeded for shop ${shopId}: ` +
        `${grantedThisQuarter} already granted this quarter; +${attemptedDelta} would exceed`,
    );
  }
}

export class InvalidPhotoCountError extends Error {
  readonly name = "InvalidPhotoCountError";
  constructor(readonly value: number) {
    super(
      `photo count must be a non-negative integer; received ${value}`,
    );
  }
}
