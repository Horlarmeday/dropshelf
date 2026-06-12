// Shopify Billing wrapper — cap-raise detection (issue #22).
//
// When a plan-change charge exceeds the merchant's approved capped amount,
// Shopify's `appSubscriptionCreate` returns a `userErrors` entry whose message
// references the capped amount, while still providing a `confirmationUrl` the
// merchant uses to approve the higher cap. The Plan & Billing surface must
// detect this specific userError and route the merchant to that approval URL
// (via App Bridge / useBillingRedirect) rather than showing a dead error toast.
//
// The exact userErrors shape we key off: an entry whose `field` targets the
// capped amount (`["lineItems", N, "plan", "appRecurringPricingDetails",
// "cappedAmount"]`) OR whose `message` mentions the capped amount. Both forms
// are observed across API versions; matching either keeps detection robust.

import type { UserError } from "./types";

const CAPPED_AMOUNT_FIELD = "cappedAmount";
const CAPPED_AMOUNT_MESSAGE = /capped amount/i;

export function isCapExceededError(error: UserError): boolean {
  const fieldMatch =
    error.field?.some((f) => f.toLowerCase().includes(CAPPED_AMOUNT_FIELD.toLowerCase())) ??
    false;
  return fieldMatch || CAPPED_AMOUNT_MESSAGE.test(error.message);
}

export function hasCapExceededError(
  userErrors: readonly UserError[],
): boolean {
  return userErrors.some(isCapExceededError);
}
