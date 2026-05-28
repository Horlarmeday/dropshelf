// POST /app/api/drops/:dropId/email-when-done — issue #16.
//
// Toggles Drop.emailWhenDone from the Processing screen "Email me when done"
// affordance. The body carries the desired boolean (`{ enabled: true|false }`);
// the action persists it and returns the canonical persisted value so the
// client can reconcile its optimistic toggle.
//
// The actual transactional email send is a later emails slice — this issue only
// records the merchant's intent.
//
// Auth + shop-ownership gated, mirroring app.api.drops.$dropId.process.tsx:
// the session's shop must own the Drop or we 404 (no existence leak).

import type { ActionFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticate } from "../shopify.server";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export async function action({ request, params }: ActionFunctionArgs): Promise<Response> {
  const { session } = await authenticate.admin(request);

  const dropId = params.dropId;
  if (!dropId) {
    return json(400, { code: "missing_drop_id" });
  }

  const shop = await prisma.shop.findUniqueOrThrow({
    where: { shopifyDomain: session.shop },
    select: { id: true },
  });

  const drop = await prisma.drop.findFirst({
    where: { id: dropId, shopId: shop.id },
    select: { id: true },
  });
  if (!drop) {
    // Don't leak existence to other shops.
    return json(404, { code: "drop_not_found" });
  }

  let enabled = true;
  try {
    const body = (await request.json()) as { enabled?: unknown };
    if (typeof body.enabled === "boolean") {
      enabled = body.enabled;
    }
  } catch {
    // No/invalid JSON body → default to enabling (the button's primary intent).
  }

  const updated = await prisma.drop.update({
    where: { id: drop.id },
    data: { emailWhenDone: enabled },
    select: { emailWhenDone: true },
  });

  return json(200, { dropId: drop.id, emailWhenDone: updated.emailWhenDone });
}
