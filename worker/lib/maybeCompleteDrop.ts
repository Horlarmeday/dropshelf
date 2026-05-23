import type { PrismaClient, Prisma } from "@prisma/client";

export async function maybeCompleteDrop(
  tx: Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends">,
  dropId: string,
): Promise<void> {
  const drop = await tx.drop.findUniqueOrThrow({
    where: { id: dropId },
    select: { id: true, state: true },
  });

  if (drop.state !== "PROCESSING") return;

  const assets = await tx.asset.findMany({
    where: { dropId },
    select: { pipelineStatus: true },
  });

  const allTerminal = assets.every(
    (a) =>
      a.pipelineStatus === "BOUND" ||
      a.pipelineStatus === "REJECTED" ||
      a.pipelineStatus === "FAILED",
  );

  if (!allTerminal) return;

  const pendingReviewBindings = await tx.binding.count({
    where: { dropId, reviewState: "PENDING_REVIEW" },
  });

  if (pendingReviewBindings > 0) return;

  await tx.drop.update({
    where: { id: dropId },
    data: { state: "COMPLETED", completedAt: new Date() },
  });
}
