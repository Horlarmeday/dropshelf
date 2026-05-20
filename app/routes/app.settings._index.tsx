import { useTranslation } from "react-i18next";

// Auth boundary is the parent layout (`app/routes/app.tsx`). Child loaders
// do not re-call `authenticate.admin` — see app._index.tsx for the why.

export const loader = async () => {
  return null;
};

export default function SettingsIndex() {
  const { t } = useTranslation();

  return (
    <s-page heading={t("settings.title")}>
      <s-section heading={t("settings.brandCanvas.heading")}>
        <s-paragraph>{t("settings.brandCanvas.placeholder")}</s-paragraph>
      </s-section>

      <s-section heading={t("settings.planBilling.heading")}>
        <s-paragraph>{t("settings.planBilling.placeholder")}</s-paragraph>
      </s-section>

      <s-section heading={t("settings.colorLibrary.heading")}>
        <s-paragraph>{t("settings.colorLibrary.placeholder")}</s-paragraph>
      </s-section>
    </s-page>
  );
}
