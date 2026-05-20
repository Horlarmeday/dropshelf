import { useTranslation } from "react-i18next";

// Auth boundary is the parent layout (`app/routes/app.tsx`). Child loaders
// do not re-call `authenticate.admin` — see app._index.tsx for the why.

export const loader = async () => {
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
