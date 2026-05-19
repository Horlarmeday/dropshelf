import type { LoaderFunctionArgs } from "react-router";
import { useTranslation } from "react-i18next";

import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return null;
};

export default function HelpIndex() {
  const { t } = useTranslation();

  return (
    <s-page heading={t("help.title")}>
      <s-section>
        <s-paragraph>{t("help.placeholder")}</s-paragraph>
      </s-section>
    </s-page>
  );
}
