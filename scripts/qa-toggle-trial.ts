// One-off QA aid (#20 redesign, T7): flip a shop's subscriptionStatus to TRIAL
// so the skip-trial upsell banner becomes visible, to confirm it now renders on
// the POPULATED home view (a shop with existing drops), not just the empty
// state. NOT part of the app; safe to delete after the screenshot.
//
// The banner shows when subscriptionStatus === "TRIAL" && planTier !== null
// (see app/routes/app.tsx). The TRIAL state passes the subscription guard, so
// the populated home view still renders. --revert restores ACTIVE.
//
// Usage:
//   npx tsx scripts/qa-toggle-trial.ts [shopDomain]            # → TRIAL
//   npx tsx scripts/qa-toggle-trial.ts --revert [shopDomain]   # → ACTIVE

import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();
const DEFAULT_SHOP = "dropshelf-ai.myshopify.com";

async function setStatus(
  domain: string,
  status: "TRIAL" | "ACTIVE",
): Promise<void> {
  const shop = await db.shop.findFirst({
    where: { shopifyDomain: domain },
    select: { id: true, subscriptionStatus: true, planTier: true },
  });
  if (!shop) throw new Error(`No shop ${domain} in the dev DB.`);
  if (status === "TRIAL" && shop.planTier === null) {
    throw new Error(
      `Shop ${domain} has no planTier — the banner needs one. Pick a plan first.`,
    );
  }
  await db.shop.update({
    where: { id: shop.id },
    data: { subscriptionStatus: status },
  });
  console.warn(
    `${domain}: subscriptionStatus ${shop.subscriptionStatus} → ${status}. ` +
      (status === "TRIAL"
        ? `Skip-trial banner should now show on the populated home view (planTier=${shop.planTier}).`
        : `Banner hidden again.`),
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const isRevert = args.includes("--revert");
  const domain = args.find((a) => !a.startsWith("--")) ?? DEFAULT_SHOP;
  await setStatus(domain, isRevert ? "ACTIVE" : "TRIAL");
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
