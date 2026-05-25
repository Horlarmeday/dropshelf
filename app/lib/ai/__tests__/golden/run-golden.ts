// Live golden-set runner (issue #15). HITL / weekly-workflow only — NOT a PR
// gate. Runs the LIVE AI adapters against the curated images in ./images and
// reports variant-match accuracy, matting confidence, and safety accuracy
// against manifest.json tolerances. Exits non-zero on a regression so the
// scheduled workflow can file an issue.
//
// Run locally with real keys:
//   AI_PROVIDER=live \
//   GEMINI_API_KEY=… FALAI_API_KEY=… PHOTOROOM_API_KEY=… OPENAI_API_KEY=… \
//   R2_ACCOUNT_ID=… R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… R2_BUCKET=… \
//   pnpm tsx app/lib/ai/__tests__/golden/run-golden.ts
//
// The live providers pull each image from R2 via a signed URL, so the runner
// uploads each local fixture to a temp R2 key, signs it, runs the adapters,
// then purges the temp prefix.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getSafetyAdapter, getBgRemovalAdapter, getVlmAdapter } from "../../index";
import { putObject, signGet, purgePrefix } from "../../../r2/storage";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMP_PREFIX = `golden-set/${Date.now()}/`;

interface GoldenCase {
  id: string;
  image: string;
  kind: "apparel" | "non-apparel";
  variantTargets?: Array<{
    productShopifyId: string;
    variantShopifyId: string;
    productTitle: string;
    color: string;
  }>;
  expect: {
    variantShopifyId?: string;
    role?: "HERO" | "GALLERY";
    minConfidence?: number;
    safetyAllowed?: boolean;
    safetyReason?: string;
  };
}

interface Manifest {
  tolerances: {
    minVariantMatchAccuracy: number;
    minMattingConfidence: number;
    minSafetyAccuracy: number;
  };
  cases: GoldenCase[];
}

async function main(): Promise<void> {
  if (process.env.AI_PROVIDER !== "live") {
    throw new Error("run-golden: set AI_PROVIDER=live (this runs the real providers)");
  }
  const manifest = JSON.parse(
    await readFile(path.join(HERE, "manifest.json"), "utf8"),
  ) as Manifest;

  const safety = await getSafetyAdapter();
  const bgRemoval = await getBgRemovalAdapter();
  const vlm = await getVlmAdapter();

  let variantTotal = 0;
  let variantHits = 0;
  let safetyTotal = 0;
  let safetyHits = 0;
  const mattingScores: number[] = [];
  const failures: string[] = [];

  for (const c of manifest.cases) {
    const bytes = new Uint8Array(await readFile(path.join(HERE, c.image)));
    const key = `${TEMP_PREFIX}${c.id}.png`;
    await putObject(key, bytes, "image/png");
    const url = await signGet(key, { ttlSeconds: 900 });

    // Safety.
    const safetyResult = await safety.classify(url);
    safetyTotal += 1;
    const safetyOk =
      c.expect.safetyAllowed === undefined || safetyResult.allowed === c.expect.safetyAllowed;
    if (safetyOk) safetyHits += 1;
    else failures.push(`${c.id}: safety expected allowed=${c.expect.safetyAllowed}, got ${safetyResult.allowed}`);

    if (c.kind === "non-apparel") continue;

    // BG-removal (matting confidence).
    const bg = await bgRemoval.remove(url, { kind: "hex", hex: "#FFFFFF" });
    mattingScores.push(bg.mattingConfidence);
    if (bg.mattingConfidence < manifest.tolerances.minMattingConfidence) {
      failures.push(`${c.id}: mattingConfidence ${bg.mattingConfidence} < ${manifest.tolerances.minMattingConfidence}`);
    }

    // VLM variant match.
    if (c.variantTargets && c.expect.variantShopifyId) {
      const v = await vlm.classifyVariant({ imageUrl: bg.processedUrl, variantTargets: c.variantTargets });
      variantTotal += 1;
      const hit =
        v.variantShopifyId === c.expect.variantShopifyId &&
        (c.expect.minConfidence === undefined || v.confidence >= c.expect.minConfidence);
      if (hit) variantHits += 1;
      else failures.push(`${c.id}: variant expected ${c.expect.variantShopifyId}@${c.expect.minConfidence}, got ${v.variantShopifyId}@${v.confidence}`);
    }
  }

  await purgePrefix(TEMP_PREFIX).catch(() => {});

  const variantAcc = variantTotal === 0 ? 1 : variantHits / variantTotal;
  const safetyAcc = safetyTotal === 0 ? 1 : safetyHits / safetyTotal;
  const avgMatting =
    mattingScores.length === 0 ? 1 : mattingScores.reduce((a, b) => a + b, 0) / mattingScores.length;

  const report = {
    variantMatchAccuracy: variantAcc,
    safetyAccuracy: safetyAcc,
    avgMattingConfidence: avgMatting,
    cases: manifest.cases.length,
    failures,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);

  const regressed =
    variantAcc < manifest.tolerances.minVariantMatchAccuracy ||
    safetyAcc < manifest.tolerances.minSafetyAccuracy ||
    avgMatting < manifest.tolerances.minMattingConfidence ||
    failures.length > 0;

  if (regressed) {
    process.stdout.write("GOLDEN_SET_REGRESSION\n");
    process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.stack : String(err)}\n`);
  process.exitCode = 1;
});
