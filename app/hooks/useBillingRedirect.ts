// Breaks an embedded app out of the Shopify-admin iframe to the billing
// approval page.
//
// Billing confirmation URLs live on admin.shopify.com, which sends
// `X-Frame-Options: deny` and so cannot render inside our embedded iframe.
// A server-side 302 to the confirmation URL is intercepted by the iframe and
// fails. App Bridge v4 (loaded by `AppProvider embedded` in app.tsx) patches
// `window.open` so a `_top` target navigates the parent admin window instead;
// that is the supported way to reach the approval page.
//
// Usage: action returns `{ confirmationUrl }` as data; the component passes
// that value here. The redirect fires once per distinct URL.

import { useEffect } from "react";

export function useBillingRedirect(confirmationUrl: string | undefined): void {
  useEffect(() => {
    if (!confirmationUrl) return;
    // `_top` targets the outermost frame. App Bridge intercepts this and
    // navigates the admin parent window, escaping our sandboxed iframe.
    window.open(confirmationUrl, "_top");
  }, [confirmationUrl]);
}
