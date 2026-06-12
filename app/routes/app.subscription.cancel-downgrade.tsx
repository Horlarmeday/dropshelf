// /app/subscription/cancel-downgrade — clears a pending scheduled downgrade
// (issue #22). In-app DB write, no Shopify redirect. The merchant keeps their
// current tier; no credits were ever lost, so nothing is restored.

import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { cancelScheduledDowngrade } from "../lib/shopify-billing";

export interface CancelDowngradeActionData {
  readonly ok?: true;
  readonly error?: string;
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = await db.shop.findUnique({
    where: { shopifyDomain: session.shop },
  });
  if (shop === null) {
    return Response.json(
      { error: "unknown shop" } satisfies CancelDowngradeActionData,
      { status: 400 },
    );
  }

  await cancelScheduledDowngrade({
    shopId: shop.id,
    db,
    now: new Date(),
  });
  return Response.json({ ok: true as const } satisfies CancelDowngradeActionData);
};
