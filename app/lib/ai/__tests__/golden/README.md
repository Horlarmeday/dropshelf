# Live golden set (issue #15)

A small curated set of real apparel (and one non-apparel) photos used to catch
**model drift** in the live AI providers. This is **HITL** — it requires real
provider keys and is run by a **weekly** GitHub Actions workflow
(`.github/workflows/live-golden-set.yml`), never as a PR gate.

## Layout

- `manifest.json` — the cases: each names an image under `images/`, the
  candidate `variantTargets`, and the `expect`ed classification + tolerances.
- `images/` — the actual photos. **Not committed in the initial PR** (binaries +
  HITL); add real photos here and fill in the `expect` values. The runner skips
  cleanly if an image is missing only insofar as it errors loudly — keep the
  manifest and the directory in sync.
- `run-golden.ts` — the runner. Uploads each image to a temp R2 key, signs a
  GET URL (so the live providers pull from R2 exactly as in production), runs
  the live Safety → BG-removal → VLM adapters, scores against the tolerances,
  purges the temp prefix, and exits non-zero on a regression.

## Run locally

```bash
AI_PROVIDER=live \
GEMINI_API_KEY=… FALAI_API_KEY=… PHOTOROOM_API_KEY=… OPENAI_API_KEY=… \
R2_ACCOUNT_ID=… R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… R2_BUCKET=… \
pnpm tsx app/lib/ai/__tests__/golden/run-golden.ts
```

It prints a JSON report (`variantMatchAccuracy`, `safetyAccuracy`,
`avgMattingConfidence`, `failures`) and prints `GOLDEN_SET_REGRESSION` + exits 1
when any tolerance is missed.

## Tolerances

Set in `manifest.json → tolerances`:

- `minVariantMatchAccuracy` (default 0.80) — fraction of apparel cases whose
  VLM variant match equals the expected variant at/above its `minConfidence`.
- `minMattingConfidence` (default 0.60) — average matting confidence floor.
- `minSafetyAccuracy` (default 1.0) — every safety verdict must match `expect`.
