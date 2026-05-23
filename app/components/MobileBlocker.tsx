// MobileBlocker — desktop-only guard for the upload step (issue #12).
//
// At viewport widths below 768px, renders a full-page banner directing the
// merchant to continue on a desktop browser. At desktop widths, renders nothing.
//
// The parent component uses a matchMedia listener to conditionally render
// either this banner or the upload content. No custom CSS classes.

import { useTranslation } from "react-i18next";

export function MobileBlocker() {
  const { t } = useTranslation();

  return (
    <s-page>
      <s-banner tone="warning">
        <s-paragraph>
          {t("drops.upload.mobileBlocker")}
        </s-paragraph>
      </s-banner>
    </s-page>
  );
}
