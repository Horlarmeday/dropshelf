import { Form, useRouteLoaderData } from "react-router";
import { useTranslation } from "react-i18next";

// Auth boundary is the parent layout (`app/routes/app.tsx`). Child loaders
// do not re-call `authenticate.admin` — see app._index.tsx for the why.
//
// The Skip-trial banner is a placeholder. Replaced by #20: the full Drops
// list UI (paginated rows, smart routing on click, time-saved badge)
// replaces this view; the skip-trial banner moves into the empty-state
// composition there.

import type { loader as appLoader } from "./app";

export const loader = async () => {
  return null;
};

export default function DropsIndex() {
  const { t } = useTranslation();
  const parent = useRouteLoaderData<typeof appLoader>("routes/app");
  const banner = parent?.skipTrialBanner ?? null;

  return (
    <s-page heading={t("drops.header.title")}>
      <Form method="post" action="/app/drops/new" slot="primary-action">
        <s-button type="submit" variant="primary">
          {t("drops.header.newDrop")}
        </s-button>
      </Form>

      {banner !== null ? (
        <s-banner tone="info">
          <s-paragraph>
            {t("billing.skipTrial.banner", {
              tier: banner.tier,
              price: banner.priceLabel,
            })}
          </s-paragraph>
          <form method="post" action="/app/subscription/skip-trial">
            <s-button type="submit" variant="primary">
              {t("billing.skipTrial.cta")}
            </s-button>
          </form>
        </s-banner>
      ) : null}

      <s-section accessibilityLabel="Empty state section">
        <s-grid gap="base" justifyItems="center" paddingBlock="large-400">
          <s-box maxInlineSize="250px" maxBlockSize="250px">
            <s-image
              aspectRatio="1/0.5"
              src="https://cdn.shopify.com/static/images/polaris/patterns/callout.png"
              alt="A stylized graphic of four characters, each holding a puzzle piece"
            />
          </s-box>
          <s-grid justifyItems="center" maxInlineSize="450px" gap="base">
            <s-stack alignItems="center">
              <s-heading>{t("drops.empty.title")}</s-heading>
              <s-paragraph>
                {t("drops.empty.value")}
              </s-paragraph>
            </s-stack>
            <s-button-group>
              <s-button
                href="/app/help"
                slot="secondary-actions"
                aria-label="Learn how it works"
              >
                {" "}
                {t("drops.empty.howItWorks")}
              </s-button>
              <Form method="post" action="/app/drops/new" slot="primary-action">
                <s-button type="submit" variant="primary">
                  {t("drops.empty.cta")}
                </s-button>
              </Form>
            </s-button-group>
          </s-grid>
        </s-grid>
      </s-section>
    </s-page>
  );
}
