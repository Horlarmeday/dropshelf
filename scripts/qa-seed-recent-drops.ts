// One-off QA aid (#20 redesign): seed a handful of throwaway COMPLETED /
// ARCHIVED drops so the home "All drops" filter + sort (T6) can be exercised —
// a single recent drop makes filtering and sorting invisible. NOT part of the
// app; safe to delete after the screenshot.
//
// Seeded drops are tagged by a name prefix so --revert deletes ONLY them
// (and their assets), never your real data.
//
// Usage:
//   npx tsx scripts/qa-seed-recent-drops.ts [shopDomain]   # default: dropshelf-ai
//   npx tsx scripts/qa-seed-recent-drops.ts --revert [shopDomain]

import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();

const TAG = "[QA-SEED] ";
const DEFAULT_SHOP = "dropshelf-ai.myshopify.com";

// Varied states + dates + photo counts so filter (Completed/Archived) and sort
// (newest⇄oldest) both produce a visible change, and Time saved shows a range.
const FIXTURES = [
  { suffix: "Spring Lookbook", state: "COMPLETED" as const, daysAgo: 2, photos: 12 },
  { suffix: "Summer Tees", state: "COMPLETED" as const, daysAgo: 9, photos: 4 },
  { suffix: "Denim Refresh", state: "COMPLETED" as const, daysAgo: 21, photos: 48 },
  { suffix: "Old Winter Set", state: "ARCHIVED" as const, daysAgo: 40, photos: 7 },
  { suffix: "Archived Sample", state: "ARCHIVED" as const, daysAgo: 60, photos: 1 },
];

async function shopIdFor(domain: string): Promise<string> {
  const shop = await db.shop.findFirst({
    where: { shopifyDomain: domain },
    select: { id: true },
  });
  if (!shop) throw new Error(`No shop ${domain} in the dev DB.`);
  return shop.id;
}

async function seed(domain: string): Promise<void> {
  const shopId = await shopIdFor(domain);
  for (const f of FIXTURES) {
    const completedAt = new Date(Date.now() - f.daysAgo * 24 * 60 * 60 * 1000);
    const drop = await db.drop.create({
      data: {
        shopId,
        name: `${TAG}${f.suffix}`,
        state: f.state,
        completedAt,
        // BOUND assets drive the recent "Photos" column + time-saved label.
        assets: {
          create: Array.from({ length: f.photos }, (_, i) => ({
            r2KeyRaw: `qa-seed/${f.suffix}/${i}.jpg`,
            originalFilename: `${i}.jpg`,
            sizeBytes: 1024,
            mimeType: "image/jpeg",
            pipelineStatus: "BOUND" as const,
          })),
        },
      },
    });
    console.warn(`seeded ${f.state} "${f.suffix}" (${f.photos} photos) → ${drop.id}`);
  }
  console.warn(
    `\nDone. Reload the Drops home view — "All drops" now has ${FIXTURES.length} ` +
      `rows across Completed/Archived. Try the filter chips + sort toggle.`,
  );
}

async function revert(domain: string): Promise<void> {
  const shopId = await shopIdFor(domain);
  const seeded = await db.drop.findMany({
    where: { shopId, name: { startsWith: TAG } },
    select: { id: true },
  });
  if (seeded.length === 0) {
    console.warn("No QA-seeded drops to remove.");
    return;
  }
  const ids = seeded.map((d) => d.id);
  // Assets first (FK), then the drops.
  const assets = await db.asset.deleteMany({ where: { dropId: { in: ids } } });
  const drops = await db.drop.deleteMany({ where: { id: { in: ids } } });
  console.warn(`Removed ${drops.count} seeded drops + ${assets.count} assets.`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const isRevert = args.includes("--revert");
  const domain = args.find((a) => !a.startsWith("--")) ?? DEFAULT_SHOP;
  if (isRevert) await revert(domain);
  else await seed(domain);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
