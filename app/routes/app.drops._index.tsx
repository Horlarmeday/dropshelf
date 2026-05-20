import { useTranslation } from "react-i18next";

// Auth boundary is the parent layout (`app/routes/app.tsx`). Child loaders
// do not re-call `authenticate.admin` — see app._index.tsx for the why.

export const loader = async () => {
  return null;
};

export default function DropsIndex() {
  const { t } = useTranslation();

  return (
    <s-page heading={t("drops.header.title")}>
      <s-button
        slot="primary-action"
        variant="primary"
        href="/app/drops/new"
      >
        {t("drops.header.newDrop")}
      </s-button>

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
              <s-button slot="primary-action" href="/app/drops/new">
                {" "}
                {t("drops.empty.cta")}
              </s-button>
            </s-button-group>
          </s-grid>
        </s-grid>
      </s-section>
    </s-page>
  );
}
