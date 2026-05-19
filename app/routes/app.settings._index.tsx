import type { LoaderFunctionArgs } from "react-router";
import { useTranslation } from "react-i18next";

import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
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
