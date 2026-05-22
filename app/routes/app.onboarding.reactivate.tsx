// Reactivate — placeholder destination for shops in CANCELLED / PAST_DUE.
// The full reactivation surface lives in #22; this route only exists so the
// requireActiveSubscription guard has a stable landing page.

import { useTranslation } from "react-i18next";

export const loader = async () => {
  return null;
};

export default function Reactivate() {
  const { t } = useTranslation();
  return (
    <s-page heading={t("onboarding.reactivate.title")}>
      <s-section>
        <s-paragraph>{t("onboarding.reactivate.placeholder")}</s-paragraph>
      </s-section>
    </s-page>
  );
}
