// Plan picker — the post-install landing for shops with subscriptionStatus
// NONE. Renders three tiers from app/lib/pricing/plans.ts (single source of
// truth for money) and POSTs the merchant's choice through to
// createSubscription, then redirects to the Shopify approval URL.
//
// Polaris Web Components only (ADR 0005).

import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
} from "react-router";
import { redirect, useLoaderData } from "react-router";
import { useTranslation } from "react-i18next";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  createSubscription,
  SubscriptionAlreadyActiveError,
} from "../lib/shopify-billing";
import { getBillingClientForShop } from "../lib/shopify-billing/billingClient";
import { getPlan } from "../lib/pricing/plans";
import type { PlanConfig, PlanTier } from "../lib/pricing/types";

const TIERS: readonly PlanTier[] = ["STARTER", "GROWTH", "SCALE"];

function isPlanTier(v: string): v is PlanTier {
  return v === "STARTER" || v === "GROWTH" || v === "SCALE";
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return { plans: TIERS.map((t) => getPlan(t)) };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const tier = form.get("tier");
  if (typeof tier !== "string" || !isPlanTier(tier)) {
    return new Response(
      JSON.stringify({ error: "invalid tier" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  const shop = await db.shop.findUnique({
    where: { shopifyDomain: session.shop },
  });
  if (shop === null) {
    return new Response(
      JSON.stringify({ error: "unknown shop" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  const returnUrl = new URL("/app/onboarding/return", request.url).toString();
  try {
    const result = await createSubscription({
      shopId: shop.id,
      planTier: tier,
      withTrial: true,
      returnUrl,
      billingClient: getBillingClientForShop(session.shop),
      db,
      now: new Date(),
    });
    return redirect(result.confirmationUrl);
  } catch (err) {
    if (err instanceof SubscriptionAlreadyActiveError) {
      return redirect("/app/drops");
    }
    throw err;
  }
};

function formatMoney(cents: number): string {
  return `$${(cents / 100).toFixed(0)}`;
}

export default function PlanPicker() {
  const { plans } = useLoaderData<typeof loader>() as { plans: PlanConfig[] };
  const { t } = useTranslation();

  return (
    <s-page heading={t("onboarding.planPicker.title")}>
      <s-section>
        <s-paragraph>{t("onboarding.planPicker.subtitle")}</s-paragraph>
      </s-section>
      <s-grid gap="base" gridTemplateColumns="1fr 1fr 1fr">
        {plans.map((plan) => (
          <s-section
            key={plan.tier}
            heading={`DropShelf ${plan.tier}`}
            accessibilityLabel={`${plan.tier} plan`}
          >
            <s-heading>{`${formatMoney(plan.monthlyPriceCents)} / month`}</s-heading>
            <s-paragraph>
              {`${plan.monthlyCreditAllotment} credits / month`}
            </s-paragraph>
            <s-paragraph>
              {`${formatMoney(plan.overageRateCents)} per overage photo`}
            </s-paragraph>
            <s-paragraph>{`${plan.trialDays}-day trial`}</s-paragraph>
            <form method="post">
              <input type="hidden" name="tier" value={plan.tier} />
              <s-button type="submit" variant="primary">
                {t("onboarding.planPicker.choose", { tier: plan.tier })}
              </s-button>
            </form>
          </s-section>
        ))}
      </s-grid>
    </s-page>
  );
}
