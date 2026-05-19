import type { LoaderFunctionArgs } from "react-router";
import { useTranslation } from "react-i18next";

import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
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
