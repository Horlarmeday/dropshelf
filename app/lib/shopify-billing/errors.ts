// Shopify Billing wrapper — typed errors.

import type { UserError } from "./types";

export class SubscriptionAlreadyActiveError extends Error {
  constructor(shopId: string) {
    super(`Shop ${shopId} already has an active subscription`);
    this.name = "SubscriptionAlreadyActiveError";
  }
}

export class NoActiveSubscriptionError extends Error {
  constructor(shopId: string) {
    super(`Shop ${shopId} has no active subscription`);
    this.name = "NoActiveSubscriptionError";
  }
}

export class BillingClientError extends Error {
  readonly userErrors: readonly UserError[];

  constructor(userErrors: readonly UserError[]) {
    super(
      `Shopify billing rejected the request: ${userErrors
        .map((e) => e.message)
        .join("; ")}`,
    );
    this.name = "BillingClientError";
    this.userErrors = userErrors;
  }
}
