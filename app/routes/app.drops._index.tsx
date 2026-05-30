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
//
// Page-header "New Drop" button is suppressed while this empty-state view
// is showing — the empty state's own "Run your first Drop" button is the
// unambiguous CTA and a duplicate header button competes for attention.
// When #20 ships the populated list, restore the header button (and gate
// it on dropCount > 0 so the empty-state path keeps the single CTA).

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
      {/* No primary-action slot here on purpose — see header comment.
        TODO(#20): when the populated Drops list ships, render
        <s-button slot="primary-action"> conditionally on dropCount > 0. */}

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

      {/* Empty-state hero. Two-column grid: image left (fixed 380px),
        content right (flex). s-grid with explicit columns is more
        reliable than s-query-container for this — the earlier
        container-query attempt silently collapsed to the block-direction
        fallback even though the card was wide enough. The value-prop
        strip lives in its own row below the hero so it spans the full
        card width, separated by a divider. */}
      <s-section accessibilityLabel="Empty state section">
        <s-stack direction="block" gap="large">
          <s-grid
            gridTemplateColumns="380px 1fr"
            gap="large"
            alignItems="center"
          >
            <s-box maxInlineSize="380px">
              <s-image
                src="https://res.cloudinary.com/mahmud-ajao/image/upload/v1780043794/Dropshelf_Empty_Drop_swz6wo.png"
                alt="A cloud sorting apparel photos into neat grid variations"
              />
            </s-box>

            {/* Content column: heading + body + button row, top-aligned
              by the parent grid's alignItems="center" against the
              illustration's mid-point. */}
            <s-stack direction="block" gap="base">
              <s-stack direction="block" gap="small-200">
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
            </s-stack>
          </s-grid>

          {/* Value-prop strip — full card width, banner-style. Honest
            claims tied to real pipeline stages; same icon vocabulary as
            the Processing screen's thumbnail badges so the visual
            language carries across the app. */}
          <s-divider />
          <s-stack direction="inline" gap="large" alignItems="center">
            <s-stack direction="inline" gap="small-100" alignItems="center">
              <s-icon type="wand" tone="info" />
              <s-text color="subdued">
                {t("drops.empty.valueProps.bgRemoval")}
              </s-text>
            </s-stack>
            <s-stack direction="inline" gap="small-100" alignItems="center">
              <s-icon type="search" tone="info" />
              <s-text color="subdued">
                {t("drops.empty.valueProps.matching")}
              </s-text>
            </s-stack>
            <s-stack direction="inline" gap="small-100" alignItems="center">
              <s-icon type="upload" tone="info" />
              <s-text color="subdued">
                {t("drops.empty.valueProps.upload")}
              </s-text>
            </s-stack>
          </s-stack>
        </s-stack>
      </s-section>
    </s-page>
  );
}
