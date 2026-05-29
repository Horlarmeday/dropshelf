// One-off repair script for Asset rows whose r2KeyProcessed (or, defensively,
// r2KeyRaw) was stored as a full signed URL instead of a bare R2 key. Caused by
// the MockBgRemovalAdapter / LiveBgRemovalAdapter key-derivation bug that
// glued the host + bucket prefix onto the stored key, then double-prefixed on
// every signGet so the Processing-screen thumbnail grid rendered broken images.
//
// Strategy (two passes):
//   1. KEY REPAIR — scan every Asset row. For each malformed key (contains
//      "://" OR doesn't start with "shops/"), run keyFromAnchored to extract
//      the bare `shops/.../{raw|processed}/...` tail per the documented scheme.
//   2. OBJECT REPAIR (--backfill-objects) — for assets whose r2KeyProcessed is
//      a clean key but whose object is missing in R2 (the mock adapter used to
//      synthesize a key without ever writing bytes), server-side copy raw →
//      processed so the Processing screen renders the merchant's original.
//
// Rows we can't repair (no anchor match) are listed and skipped — never guess.
// The fixed adapter prevents both bugs from recurring; these stragglers can be
// re-processed manually or left as failed assets.
//
// Run with:
//   pnpm tsx prisma/scripts/repair-asset-keys.ts [--dry-run] [--backfill-objects]
//
// Idempotent: a second run on already-clean data is a no-op (HEAD-checks before
// copying; skips assets that already have a processed object).

import { HeadObjectCommand } from "@aws-sdk/client-s3";
import { PrismaClient } from "@prisma/client";

import { copyObject, keyFromAnchored } from "../../app/lib/r2/storage";
import { getClient } from "../../app/lib/r2/config";

const prisma = new PrismaClient();

interface RepairCounts {
  scanned: number;
  alreadyClean: number;
  repairedProcessed: number;
  repairedRaw: number;
  unrepairable: number;
  objectsBackfilled: number;
  objectsAlreadyPresent: number;
  objectsFailed: number;
}

function looksMalformed(value: string | null): boolean {
  if (!value) return false;
  return value.includes("://") || !value.startsWith("shops/");
}

async function objectExists(key: string): Promise<boolean> {
  const { client, bucket } = getClient();
  try {
    await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch (err) {
    const status =
      err && typeof err === "object" && "$metadata" in err
        ? ((err as { $metadata?: { httpStatusCode?: number } }).$metadata
            ?.httpStatusCode ?? 0)
        : 0;
    if (status === 404 || status === 403) return false;
    throw err;
  }
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const backfillObjects = process.argv.includes("--backfill-objects");
  const counts: RepairCounts = {
    scanned: 0,
    alreadyClean: 0,
    repairedProcessed: 0,
    repairedRaw: 0,
    unrepairable: 0,
    objectsBackfilled: 0,
    objectsAlreadyPresent: 0,
    objectsFailed: 0,
  };

  const assets = await prisma.asset.findMany({
    select: { id: true, r2KeyRaw: true, r2KeyProcessed: true },
  });

  for (const a of assets) {
    counts.scanned += 1;
    const rawBad = looksMalformed(a.r2KeyRaw);
    const procBad = looksMalformed(a.r2KeyProcessed);
    if (!rawBad && !procBad) {
      counts.alreadyClean += 1;
      continue;
    }

    const fixes: { r2KeyRaw?: string; r2KeyProcessed?: string } = {};

    if (rawBad) {
      const fixed = keyFromAnchored(a.r2KeyRaw);
      if (fixed) {
        fixes.r2KeyRaw = fixed;
      } else {
        console.warn(`[unrepairable] asset=${a.id} r2KeyRaw=${a.r2KeyRaw}`);
        counts.unrepairable += 1;
        continue;
      }
    }
    if (procBad && a.r2KeyProcessed) {
      const fixed = keyFromAnchored(a.r2KeyProcessed);
      if (fixed) {
        fixes.r2KeyProcessed = fixed;
      } else {
        console.warn(
          `[unrepairable] asset=${a.id} r2KeyProcessed=${a.r2KeyProcessed}`,
        );
        counts.unrepairable += 1;
        continue;
      }
    }

    if (fixes.r2KeyRaw) counts.repairedRaw += 1;
    if (fixes.r2KeyProcessed) counts.repairedProcessed += 1;

    console.log(
      `[${dryRun ? "dry-run" : "repair"}] asset=${a.id} ${JSON.stringify(fixes)}`,
    );
    if (!dryRun) {
      await prisma.asset.update({ where: { id: a.id }, data: fixes });
    }
  }

  // ─── Pass 2: backfill missing processed objects (opt-in) ────────────────
  if (backfillObjects) {
    const afterRepair = await prisma.asset.findMany({
      where: { r2KeyProcessed: { not: null } },
      select: { id: true, r2KeyRaw: true, r2KeyProcessed: true },
    });
    for (const a of afterRepair) {
      if (!a.r2KeyProcessed) continue;
      // Sanity-check both keys are clean before touching R2.
      if (looksMalformed(a.r2KeyRaw) || looksMalformed(a.r2KeyProcessed)) continue;

      try {
        if (await objectExists(a.r2KeyProcessed)) {
          counts.objectsAlreadyPresent += 1;
          continue;
        }
        const rawPresent = await objectExists(a.r2KeyRaw);
        if (!rawPresent) {
          // Can't backfill from a missing source. Log and move on.
          console.warn(
            `[backfill-skip] asset=${a.id} raw object missing: ${a.r2KeyRaw}`,
          );
          counts.objectsFailed += 1;
          continue;
        }
        console.log(
          `[${dryRun ? "dry-run" : "backfill"}] asset=${a.id} copy ${a.r2KeyRaw} -> ${a.r2KeyProcessed}`,
        );
        if (!dryRun) {
          await copyObject(a.r2KeyRaw, a.r2KeyProcessed);
        }
        counts.objectsBackfilled += 1;
      } catch (err) {
        console.error(`[backfill-error] asset=${a.id}`, err);
        counts.objectsFailed += 1;
      }
    }
  }

  console.log("---");
  console.log(JSON.stringify(counts, null, 2));
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
