// Shopify Billing wrapper — public surface.
//
// Routes and worker code consume billing through this module exclusively.
// Direct imports from sibling files (createSubscription.ts, etc.) are
// permitted within the module's own __tests__ folder; everything outside the
// module imports from here.

export { createSubscription } from "./createSubscription";
export type {
  CreateSubscriptionInput,
  CreateSubscriptionResult,
} from "./createSubscription";

export { skipTrial } from "./skipTrial";
export type { SkipTrialInput, SkipTrialResult } from "./skipTrial";

export { cancelSubscription } from "./cancelSubscription";
export type { CancelSubscriptionInput } from "./cancelSubscription";

export { recordPlanChange } from "./recordPlanChange";
export type { RecordPlanChangeInput } from "./recordPlanChange";

export { handleSubscriptionWebhook } from "./handleSubscriptionWebhook";
export type { HandleSubscriptionWebhookInput } from "./handleSubscriptionWebhook";

export {
  ShopifyBillingClientImpl,
  getBillingClientForShop,
} from "./billingClient";
export type {
  ShopifyBillingClient,
  SubscriptionCreateInput,
  SubscriptionCreateResult,
  SubscriptionCancelInput,
  SubscriptionCancelResult,
  GetSubscriptionInput,
  GetSubscriptionResult,
  UsageRecordCreateInput,
  UsageRecordCreateResult,
} from "./billingClient";

export {
  BillingClientError,
  NoActiveSubscriptionError,
  SubscriptionAlreadyActiveError,
} from "./errors";

export type {
  AppRecurringInterval,
  AppRecurringPricingDetails,
  AppSubscriptionLineItem,
  ShopifyMoney,
  SubscriptionWebhookPayload,
  UserError,
} from "./types";
