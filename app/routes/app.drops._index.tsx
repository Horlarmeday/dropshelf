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

  // The New Drop button submits to the `/app/drops/new` action route, which
  // creates a DRAFT and redirects into the wizard. It must be a bare `s-button`
  // in the `primary-action` slot — Polaris hoists slot content into the page
  // title bar and rejects anything that isn't a button/link (a wrapping
  // `<Form>` triggers "Only Button elements ... allowed in the primary-action
  // slot" and the button never renders). Since the hoisted button has no
  // "closest form" to submit, we POST programmatically via a fetcher. The
  // fetcher (not useSubmit/useNavigation) scopes the pending state to this
  // action so the button shows a loader and blocks double-clicks while the
  // draft is being created.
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
        <s-banner tone="info" heading={t("billing.skipTrial.title")}>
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
            {/* Plain inline stack, not s-button-group: a free-standing
                s-button-group in the page body renders empty (it is meant for
                Page/Banner action slots). s-stack lays the buttons out without
                hoisting their children. */}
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
