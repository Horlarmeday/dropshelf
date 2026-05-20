import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);
  const shop = url.searchParams.get("shop");

  if (shop) {
    throw redirect(`/app?${url.searchParams.toString()}`);
  }

  // No shop param means the user landed here directly (not from the Shopify
  // Admin). For an embedded App Store app with managed installation there is
  // no merchant-facing login surface — send them to the App Store listing.
  throw redirect("https://apps.shopify.com");
};

export default function Index() {
  return null;
}
