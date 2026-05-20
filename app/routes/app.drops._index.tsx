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

      <s-section>
        <s-stack direction="block" gap="large-100" alignItems="center">
          <s-heading>{t("drops.empty.value")}</s-heading>
          <s-button variant="primary" href="/app/drops/new">
            {t("drops.empty.cta")}
          </s-button>
          <s-link href="/app/help">{t("drops.empty.howItWorks")}</s-link>
        </s-stack>
      </s-section>
    </s-page>
  );
}
