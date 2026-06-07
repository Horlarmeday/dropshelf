// Backfill default Drop names for rows locked before auto-naming shipped (#20).
//
// `Drop.name` was always null at creation, and the auto-derive-at-scope-lock
// logic only stamps rows locked from now on. This script retro-fills a default
// name for already-scoped drops by reusing the SAME pure helper
// (`deriveName`) and the SAME i18n connectors (`makeNameConnectors`) the live
// scope action uses — so a backfilled name is byte-identical to one the app
// would have generated at lock time.
//
// Properties:
//   - No Shopify calls. Reads the persisted `variantSnapshot` only (the
//     point-in-time projection captured at scope-lock), so it's safe to run
//     offline and can't drift against the live catalog.
//   - Never clobbers: touches ONLY rows where `name IS NULL`. A merchant- or
//     app-set name is left alone.
//   - Idempotent: a second run finds no null-name rows (or only ones whose
//     snapshot still yields ""), so it's safe to re-run.
//
// Usage:
//   npx tsx scripts/backfill-drop-names.ts            # apply
//   npx tsx scripts/backfill-drop-names.ts --dry-run  # report only, no writes

import { Prisma, PrismaClient } from "@prisma/client";

import { deriveName, type DeriveNameRow } from "../app/lib/drops/deriveName";
import { makeNameConnectors } from "../app/lib/drops/nameConnectors";

const db = new PrismaClient();

// Pull the structural fields `deriveName` needs out of a persisted snapshot.
// The snapshot is `unknown` JSON; `deriveName` already skips malformed rows, so
// we just narrow to an array and hand each element through — a non-array (or a
// row missing productId/productTitle) degrades to "" rather than throwing.
function toRows(snapshot: unknown): readonly DeriveNameRow[] {
  return Array.isArray(snapshot) ? (snapshot as DeriveNameRow[]) : [];
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const connectors = makeNameConnectors();

  // Only rows that have a snapshot to derive from and no name yet.
  const candidates = await db.drop.findMany({
    where: { name: null, variantSnapshot: { not: Prisma.AnyNull } },
    select: { id: true, variantSnapshot: true },
  });

  let updated = 0;
  let skipped = 0;
  for (const drop of candidates) {
    const derived = deriveName(toRows(drop.variantSnapshot), connectors);
    if (derived === "") {
      // Empty/malformed snapshot — leave name null so the UI's "Untitled Drop"
      // fallback still applies. Re-running won't change this.
      skipped += 1;
      continue;
    }
    if (dryRun) {
      console.warn(`[dry-run] ${drop.id} → "${derived}"`);
    } else {
      await db.drop.update({ where: { id: drop.id }, data: { name: derived } });
    }
    updated += 1;
  }

  console.warn(
    `\n${dryRun ? "[dry-run] would update" : "Updated"} ${updated} drop name(s); ` +
      `${skipped} left null (empty snapshot). ${candidates.length} candidate(s) scanned.`,
  );
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
