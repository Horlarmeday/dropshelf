import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { useTranslation } from "react-i18next";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";
import { getPlan } from "../lib/pricing/plans";

async function ensureShop(shopifyDomain: string) {
  // The Shopify session is created by the SDK at OAuth time. The Shop row is
  // DropShelf-owned and is materialized lazily on the first authenticated
  // /app/* hit. shopifyShopId comes from the Admin GraphQL client (#14) once
  // wired through; for now we use shopifyDomain as a stable unique fallback,
  // which #14 reconciles when it lands.
  return db.shop.upsert({
    where: { shopifyDomain },
    update: {},
    create: {
      shopifyDomain,
      shopifyShopId: shopifyDomain,
    },
  });
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  await ensureShop(session.shop);

  const url = new URL(request.url);
  const { shop } = await requireActiveSubscription({
    shopDomain: session.shop,
    db,
    currentPath: url.pathname,
    currentSearch: url.search,
  });

  const skipTrialBanner =
    shop.subscriptionStatus === "TRIAL" && shop.planTier !== null
      ? {
          tier: shop.planTier,
          priceLabel: `$${(
            getPlan(shop.planTier).monthlyPriceCents / 100
          ).toFixed(0)}`,
        }
      : null;

  return {
    // eslint-disable-next-line no-undef
    apiKey: process.env.SHOPIFY_API_KEY || "",
    shopDomain: session.shop,
    skipTrialBanner,
  };
};

export default function App() {
  const { apiKey } = useLoaderData<typeof loader>();
  const { t } = useTranslation();

  return (
    <AppProvider embedded apiKey={apiKey}>
      <s-app-nav>
        <s-link href="/app/drops">{t("nav.drops")}</s-link>
        <s-link href="/app/settings">{t("nav.settings")}</s-link>
        <s-link href="/app/help">{t("nav.help")}</s-link>
      </s-app-nav>
      <Outlet />
    </AppProvider>
  );
}

// Shopify needs React Router to catch some thrown responses, so that their headers are included in the response.
export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
