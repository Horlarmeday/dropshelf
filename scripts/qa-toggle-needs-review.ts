// One-off QA aid (#20 redesign): toggle a Drop into / out of the
// "needs review" state so the home view's attention treatment (caution badge,
// subdued background, sort-to-top) can be eyeballed without running a full
// pipeline. NOT part of the app; safe to delete after the screenshot.
//
// The home loader flags a drop as needsReview when it has ≥1 binding with
// reviewState = PENDING_REVIEW (findDropsNeedingReview). This script flips
// exactly one binding and remembers the original state so --revert restores it.
//
// Usage:
//   npx tsx scripts/qa-toggle-needs-review.ts            # auto-pick + flip one
//   npx tsx scripts/qa-toggle-needs-review.ts <dropId>   # target a drop
//   npx tsx scripts/qa-toggle-needs-review.ts --revert <dropId>
//
// Auto-pick chooses an in-progress drop that currently has NO pending review
// and ≥1 binding, so a normal run produces a visible state change.

import { PrismaClient, type BindingReviewState } from "@prisma/client";

const db = new PrismaClient();

// We stash the pre-flip reviewState in failureReason with this sentinel prefix
// so --revert is exact (restores AUTO_BOUND vs ACCEPTED etc.) and self-cleaning.
const SENTINEL = "__qa_prev__:";

async function pickDropId(): Promise<string | null> {
  const drops = await db.drop.findMany({
    where: { state: { in: ["SCOPED", "UPLOADING", "PROCESSING"] } },
    select: {
      id: true,
      name: true,
      bindings: { select: { id: true, reviewState: true } },
    },
    orderBy: { updatedAt: "desc" },
  });
  for (const d of drops) {
    if (d.bindings.length === 0) continue;
    const hasPending = d.bindings.some((b) => b.reviewState === "PENDING_REVIEW");
    if (!hasPending) return d.id;
  }
  return null;
}

async function flip(dropId: string): Promise<void> {
  const binding = await db.binding.findFirst({
    where: { dropId, reviewState: { not: "PENDING_REVIEW" } },
    select: { id: true, reviewState: true, failureReason: true },
  });
  if (!binding) {
    console.error(
      `No non-pending binding found on drop ${dropId} (already needs review?).`,
    );
    process.exitCode = 1;
    return;
  }
  await db.binding.update({
    where: { id: binding.id },
    data: {
      reviewState: "PENDING_REVIEW",
      // Remember the original state for an exact revert.
      failureReason: `${SENTINEL}${binding.reviewState}`,
    },
  });
  console.warn(
    `Flipped binding ${binding.id} on drop ${dropId}: ` +
      `${binding.reviewState} → PENDING_REVIEW. The home card should now show ` +
      `"Ready to review" (caution badge, subdued bg, sorted to top).`,
  );
}

async function revert(dropId: string): Promise<void> {
  const flipped = await db.binding.findMany({
    where: { dropId, failureReason: { startsWith: SENTINEL } },
    select: { id: true, failureReason: true },
  });
  if (flipped.length === 0) {
    console.error(`No QA-flipped bindings to revert on drop ${dropId}.`);
    process.exitCode = 1;
    return;
  }
  for (const b of flipped) {
    const prev = (b.failureReason ?? "").slice(SENTINEL.length) as
      | BindingReviewState
      | "";
    await db.binding.update({
      where: { id: b.id },
      data: {
        reviewState: prev === "" ? "AUTO_BOUND" : prev,
        failureReason: null,
      },
    });
    console.warn(`Reverted binding ${b.id} → ${prev || "AUTO_BOUND"}.`);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const isRevert = args.includes("--revert");
  const dropId = args.find((a) => !a.startsWith("--")) ?? null;

  if (isRevert) {
    if (!dropId) {
      console.error("--revert needs a <dropId>.");
      process.exitCode = 1;
      return;
    }
    await revert(dropId);
    return;
  }

  const target = dropId ?? (await pickDropId());
  if (!target) {
    console.error(
      "No eligible in-progress drop (need one with ≥1 binding and no pending review).",
    );
    process.exitCode = 1;
    return;
  }
  await flip(target);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
