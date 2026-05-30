import { useFetcher, useRouteLoaderData } from "react-router";
import { useTranslation } from "react-i18next";

import { useBillingRedirect } from "../hooks/useBillingRedirect";
import type { action as skipTrialAction } from "./app.subscription.skip-trial";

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

  const skipTrial = useFetcher<typeof skipTrialAction>();
  const skipTrialData = skipTrial.data;
  useBillingRedirect(
    skipTrialData && "confirmationUrl" in skipTrialData
      ? skipTrialData.confirmationUrl
      : undefined,
  );

  const createDrop = useFetcher();
  const creatingDrop = createDrop.state !== "idle";
  const startNewDrop = () =>
    createDrop.submit(null, { method: "post", action: "/app/drops/new" });

  return (
    <s-page heading={t("drops.header.title")}>
      <s-button
        slot="primary-action"
        variant="primary"
        loading={creatingDrop}
        onClick={startNewDrop}
      >
        {t("drops.header.newDrop")}
      </s-button>

      {banner !== null ? (
        <s-banner tone="info">
          <s-stack direction="inline" gap="small-200">
            <s-paragraph>
              {t("billing.skipTrial.banner", {
                tier: banner.tier,
                price: banner.priceLabel,
              })}
            </s-paragraph>
            <skipTrial.Form method="post" action="/app/subscription/skip-trial">
              <s-button
                type="submit"
                variant="primary"
                loading={skipTrial.state !== "idle"}
              >
                {t("billing.skipTrial.cta")}
              </s-button>
            </skipTrial.Form>
          </s-stack>
        </s-banner>
      ) : null}

      <s-section accessibilityLabel="Empty state section">
        <s-grid gap="base" justifyItems="center">
          <s-box maxInlineSize="450px" maxBlockSize="450px">
            <s-image
              src="https://res.cloudinary.com/mahmud-ajao/image/upload/v1780043794/Dropshelf_Empty_Drop_swz6wo.png"
              alt="A cloud sorting apparel photos into neat grid variations"
            />
          </s-box>
          <s-grid justifyItems="center" maxInlineSize="450px" gap="base">
            <s-stack alignItems="center" alignContent="center">
              <s-heading>{t("drops.empty.title")}</s-heading>
              <s-paragraph>{t("drops.empty.value")}</s-paragraph>
            </s-stack>
            <s-stack direction="inline" gap="base">
              <s-button href="/app/help" aria-label="Learn how it works">
                {t("drops.empty.howItWorks")}
              </s-button>
              <s-button
                variant="primary"
                loading={creatingDrop}
                onClick={startNewDrop}
              >
                {t("drops.empty.cta")}
              </s-button>
            </s-stack>
          </s-grid>
        </s-grid>
      </s-section>
    </s-page>
  );
}
