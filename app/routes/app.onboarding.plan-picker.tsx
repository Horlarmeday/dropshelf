// Plan picker — the post-install landing for shops with subscriptionStatus
// NONE. Renders three tiers from app/lib/pricing/plans.ts (single source of
// truth for money) and POSTs the merchant's choice through to
// createSubscription, then redirects to the Shopify approval URL.
//
// ADR 0005 exception: this route imports a small scoped stylesheet
// (`app.onboarding.plan-picker.css`) for three things Polaris Web Components
// cannot express — marketing-sized price typography, baseline-aligned inline
// price suffix, and equal card heights with bottom-anchored Includes block.
// Every override targets a `.dropshelf-plan-*` wrapper class, never a Polaris
// element directly. See the stylesheet header for details.
//
// Auth boundary is the parent layout (`app/routes/app.tsx`). The loader does
// not call `authenticate.admin` — every `/app/*` GET goes through the parent,
// which already validates the session token. Re-authenticating here would
// fail on the parent's own 302 redirects, which don't always carry the
// session-token query params. The action keeps `authenticate.admin` because
// form POSTs do not run parent loaders.

import type { ActionFunctionArgs, LinksFunction } from "react-router";
import { Form, redirect, useLoaderData } from "react-router";
import { useTranslation } from "react-i18next";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  createSubscription,
  SubscriptionAlreadyActiveError,
} from "../lib/shopify-billing";
import { getBillingClientForShop } from "../lib/shopify-billing/billingClient";
import { getPlan, RECOMMENDED_TIER } from "../lib/pricing/plans";
import type { PlanConfig, PlanTier } from "../lib/pricing/types";
import planPickerStylesUrl from "../styles/plan-picker.css?url";

export const links: LinksFunction = () => [
  { rel: "stylesheet", href: planPickerStylesUrl },
];

const TIERS: readonly PlanTier[] = ["STARTER", "GROWTH", "SCALE"];

function isPlanTier(v: string): v is PlanTier {
  return v === "STARTER" || v === "GROWTH" || v === "SCALE";
}

export const loader = async () => {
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

function formatDollars(cents: number): string {
  return `$${(cents / 100).toFixed(0)}`;
}

function formatOverageRate(cents: number): string {
  return (cents / 100).toFixed(2);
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
        {plans.map((plan) => {
          const tierName = t(`onboarding.planPicker.tiers.${plan.tier}.name`);
          const tagline = t(`onboarding.planPicker.tiers.${plan.tier}.tagline`);
          const isRecommended = plan.tier === RECOMMENDED_TIER;
          return (
            <s-section
              key={plan.tier}
              accessibilityLabel={`${tierName} plan`}
            >
              <div className="dropshelf-plan-card__stack">
                <s-stack direction="block" gap="base">
                  <span className="dropshelf-plan-card__heading">
                    <s-heading>{tierName}</s-heading>
                    {isRecommended && (
                      <s-badge tone="success">
                        {t("onboarding.planPicker.mostPopular")}
                      </s-badge>
                    )}
                  </span>
                  <span className="dropshelf-plan-price">
                    <span className="dropshelf-plan-price__amount">
                      {formatDollars(plan.monthlyPriceCents)}
                    </span>
                    <s-text color="subdued">
                      {t("onboarding.planPicker.perMonth")}
                    </s-text>
                  </span>
                  <s-paragraph>{tagline}</s-paragraph>
                  <Form method="post">
                    <input type="hidden" name="tier" value={plan.tier} />
                    <s-button type="submit" variant="primary" inlineSize="fill">
                      {t("onboarding.planPicker.cta")}
                    </s-button>
                  </Form>
                  <div className="dropshelf-plan-card__includes">
                    <s-stack direction="block" gap="small">
                      <s-text>{t("onboarding.planPicker.includes")}</s-text>
                      <s-paragraph>
                        {t("onboarding.planPicker.creditsPerMonth", {
                          count: plan.monthlyCreditAllotment,
                        })}
                      </s-paragraph>
                      <s-paragraph>
                        {t("onboarding.planPicker.overageRate", {
                          rate: formatOverageRate(plan.overageRateCents),
                        })}
                      </s-paragraph>
                    </s-stack>
                  </div>
                </s-stack>
              </div>
            </s-section>
          );
        })}
      </s-grid>
    </s-page>
  );
}
