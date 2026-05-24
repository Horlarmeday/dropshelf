import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  handleSubscriptionWebhook,
  getBillingClientForShop,
  type SubscriptionWebhookPayload,
} from "../lib/shopify-billing";
import { PrismaCreditTransactionRepository } from "../lib/credit-ledger/repository";
import { logger } from "../lib/logger";
import type { SubscriptionStatus } from "@prisma/client";

interface ShopifyWebhookEnvelope {
  readonly app_subscription?: {
    readonly admin_graphql_api_id?: string;
    readonly status?: string;
  };
}

interface ParsedWebhook {
  readonly shopifySubscriptionId: string;
  readonly status: SubscriptionStatus;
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

function parsePayload(envelope: unknown): ParsedWebhook | null {
  const sub = (envelope as ShopifyWebhookEnvelope | null)?.app_subscription;
  if (!sub) return null;

  const id = sub.admin_graphql_api_id;
  const status = mapStatus(sub.status);
  if (!id || status === null) return null;

  return { shopifySubscriptionId: id, status };
}

export const action = async ({ request }: ActionFunctionArgs) => {
  let webhookResult;
  try {
    webhookResult = await authenticate.webhook(request);
  } catch (thrown) {
    if (thrown instanceof Response) {
      logger.warn(
        { status: thrown.status },
        "subscription webhook: authenticate.webhook rejected (HMAC/auth)",
      );
      return thrown;
    }
    logger.error(
      { err: thrown },
      "subscription webhook: authenticate.webhook threw",
    );
    throw thrown;
  }

  const log = logger.child({
    shopDomain: webhookResult.shop,
    topic: webhookResult.topic,
  });

  const parsed = parsePayload(webhookResult.payload);
  if (parsed === null) {
    log.warn(
      { payload: webhookResult.payload },
      "subscription webhook: payload missing admin_graphql_api_id or unmappable status — acking without action",
    );
    return new Response(null, { status: 200 });
  }

  try {
    const periodEnd = await resolveCurrentPeriodEnd({
      shopDomain: webhookResult.shop,
      parsed,
      log,
    });

    const payload: SubscriptionWebhookPayload = {
      shopifySubscriptionId: parsed.shopifySubscriptionId,
      status: parsed.status,
      currentPeriodEnd: periodEnd,
    };

    await handleSubscriptionWebhook({
      payload,
      db,
      ledger: new PrismaCreditTransactionRepository(db),
      now: new Date(),
      log,
    });
  } catch (err) {
    log.error(
      { err, shopifySubscriptionId: parsed.shopifySubscriptionId },
      "subscription webhook: handler failed — acking 200 to stop retries",
    );
    return new Response(null, { status: 200 });
  }

  return new Response(null, { status: 200 });
};

async function resolveCurrentPeriodEnd(input: {
  shopDomain: string;
  parsed: ParsedWebhook;
  log: typeof logger;
}): Promise<Date> {
  if (input.parsed.status !== "ACTIVE") {
    return new Date();
  }

  const billingClient = getBillingClientForShop(input.shopDomain);
  const sub = await billingClient.getSubscription({
    shopDomain: input.shopDomain,
    subscriptionId: input.parsed.shopifySubscriptionId,
  });

  if (sub.currentPeriodEnd === null) {
    input.log.warn(
      { shopifySubscriptionId: input.parsed.shopifySubscriptionId },
      "subscription webhook: Admin API returned null currentPeriodEnd for ACTIVE subscription — using now()",
    );
    return new Date();
  }
  return sub.currentPeriodEnd;
}
