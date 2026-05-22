// app/subscriptions/update webhook handler.
//
// HMAC verification is handled by authenticate.webhook (from #3's shopify
// config). On success, parses the Shopify payload into the wrapper's
// SubscriptionWebhookPayload shape and delegates to handleSubscriptionWebhook
// for idempotent state mirroring + PLAN_GRANT issuance.

import type { ActionFunctionArgs } from "react-router";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  handleSubscriptionWebhook,
  type SubscriptionWebhookPayload,
} from "../lib/shopify-billing";
import { PrismaCreditTransactionRepository } from "../lib/credit-ledger/repository";
import type { SubscriptionStatus } from "@prisma/client";

interface ShopifyWebhookEnvelope {
  readonly app_subscription?: {
    readonly admin_graphql_api_id?: string;
    readonly status?: string;
    readonly current_period_end?: string;
  };
}

function mapStatus(s: string | undefined): SubscriptionStatus | null {
  switch (s) {
    case "ACTIVE":
      return "ACTIVE";
    case "CANCELLED":
    case "EXPIRED":
    case "FROZEN":
      return "CANCELLED";
    case "PAST_DUE":
    case "DECLINED":
    case "PENDING":
      return "PAST_DUE";
    default:
      return null;
  }
}

function parsePayload(
  envelope: unknown,
): SubscriptionWebhookPayload | null {
  const sub = (envelope as ShopifyWebhookEnvelope | null)?.app_subscription;
  if (!sub) return null;
  const id = sub.admin_graphql_api_id;
  const status = mapStatus(sub.status);
  const periodEnd = sub.current_period_end;
  if (!id || status === null || !periodEnd) return null;
  const parsedDate = new Date(periodEnd);
  if (Number.isNaN(parsedDate.getTime())) return null;
  return {
    shopifySubscriptionId: id,
    status,
    currentPeriodEnd: parsedDate,
  };
}

export const action = async ({ request }: ActionFunctionArgs) => {
  let webhookResult;
  try {
    webhookResult = await authenticate.webhook(request);
  } catch (thrown) {
    if (thrown instanceof Response) return thrown;
    throw thrown;
  }

  const parsed = parsePayload(webhookResult.payload);
  if (parsed === null) {
    return new Response(null, { status: 200 });
  }

  await handleSubscriptionWebhook({
    payload: parsed,
    db,
    ledger: new PrismaCreditTransactionRepository(db),
    now: new Date(),
  });

  return new Response(null, { status: 200 });
};
