// Subscription redirect guard.
//
// Wraps every authenticated /app/* loader. Looks up the shop by shopifyDomain
// and branches on subscriptionStatus:
//   NONE       → /app/onboarding/plan-picker
//   TRIAL      → pass through (returns shop context)
//   ACTIVE     → pass through
//   PAST_DUE   → /app/onboarding/reactivate
//   CANCELLED  → /app/onboarding/reactivate
//
// The guard NEVER redirects away from the destination page itself. Passing
// currentPath skips the redirect if it matches the would-be destination —
// otherwise the plan-picker loader would 302 → /app/onboarding/plan-picker in
// a loop.
//
// currentSearch must be the original request URL's `?...` string so the 302
// preserves Shopify's session-token params (embedded, host, id_token, shop).
// Without these the follow-up GET reaches the new route without a session
// token and the SDK bounces to /auth/login.

import type { PrismaClient, Shop, SubscriptionStatus } from "@prisma/client";

export interface RequireActiveSubscriptionInput {
  readonly shopDomain: string;
  readonly db: PrismaClient;
  readonly currentPath?: string;
  readonly currentSearch?: string;
}

export interface RequireActiveSubscriptionOk {
  readonly status: "ok";
  readonly shop: Shop;
}

const ONBOARDING_PATH = "/app/onboarding/plan-picker";
const REACTIVATE_PATH = "/app/onboarding/reactivate";

function destinationFor(status: SubscriptionStatus): string | null {
  switch (status) {
    case "NONE":
      return ONBOARDING_PATH;
    case "PAST_DUE":
    case "CANCELLED":
      return REACTIVATE_PATH;
    case "TRIAL":
    case "ACTIVE":
      return null;
  }
}

export async function requireActiveSubscription(
  input: RequireActiveSubscriptionInput,
): Promise<RequireActiveSubscriptionOk> {
  const shop = await input.db.shop.findUniqueOrThrow({
    where: { shopifyDomain: input.shopDomain },
  });

  const destination = destinationFor(shop.subscriptionStatus);
  if (destination !== null && destination !== input.currentPath) {
    const location = `${destination}${input.currentSearch ?? ""}`;
    throw new Response(null, {
      status: 302,
      headers: { Location: location },
    });
  }

  return { status: "ok", shop };
}
