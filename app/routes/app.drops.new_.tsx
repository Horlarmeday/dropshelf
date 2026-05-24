// POST /app/drops/new — creates a fresh DRAFT drop and redirects into
// the wizard at /app/drops/new/scope. The handler is action-only; the
// "New Drop" affordance on /app/drops posts here.
//
// Filename note: the trailing underscore (`new_`) keeps the URL at
// `/app/drops/new` while opting OUT of being a layout parent for the
// wizard steps (`app.drops.new.scope`, `app.drops.new.upload`). Without
// it, flat-routes nests those steps under THIS route, so every client
// navigation into the wizard runs this loader's `redirect("/app/drops")`
// and bounces the merchant straight back to the list — the drop is created
// but the wizard never renders. See git history for the diagnosis.
//
// Auth: actions don't run parent loaders, so we re-authenticate here.

import type { ActionFunctionArgs } from "react-router";
import { redirect } from "react-router";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { createDraftDrop } from "../lib/drops";

function staffIdFromSession(session: {
  onlineAccessInfo?: { associated_user?: { id?: number | string } };
}): string {
  const userId = session.onlineAccessInfo?.associated_user?.id;
  if (userId === undefined || userId === null) {
    return "unknown";
  }
  return String(userId);
}

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);

  const shop = await db.shop.findUniqueOrThrow({
    where: { shopifyDomain: session.shop },
  });

  const drop = await createDraftDrop({
    shopId: shop.id,
    staffId: staffIdFromSession(session as Parameters<typeof staffIdFromSession>[0]),
    db,
    now: new Date(),
  });

  return redirect(`/app/drops/new/scope?dropId=${drop.id}`);
};

// A GET to /app/drops/new just bounces to the scope page is impossible
// without a dropId — we redirect back to the list so refresh-loops can't
// occur. The "New Drop" button is the only legitimate entry.
export const loader = async () => {
  return redirect("/app/drops");
};
