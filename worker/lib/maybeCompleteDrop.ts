import type { PrismaClient } from "@prisma/client";

import {
  transition,
} from "../../app/lib/drop-state/index";
import type {
  AssetLike,
  BindingLike,
  DropLike,
} from "../../app/lib/drop-state/index";

export async function maybeCompleteDrop(
  tx: Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends">,
  dropId: string,
): Promise<void> {
  const drop = await tx.drop.findUniqueOrThrow({
    where: { id: dropId },
    select: { id: true, state: true, updatedAt: true },
  });

  if (drop.state !== "PROCESSING") return;

  const assets = await tx.asset.findMany({
    where: { dropId },
    select: { id: true, pipelineStatus: true },
  });

  const bindings = await tx.binding.findMany({
    where: { dropId },
    select: { id: true, reviewState: true },
  });

  const dropLike: DropLike = { id: drop.id, state: drop.state, updatedAt: drop.updatedAt };
  const assetLikes: readonly AssetLike[] = assets;
  const bindingLikes: readonly BindingLike[] = bindings;

  try {
    const nextState = transition(
      dropLike,
      { kind: "PIPELINE_DRAINED" },
      { now: new Date(), drop: dropLike, assets: assetLikes, bindings: bindingLikes },
    );

    await tx.drop.update({
      where: { id: dropId },
      data: { state: nextState, completedAt: new Date() },
    });
  } catch {
    // Guards failed: not all assets terminal or pending reviews remain.
    // This is expected — another asset is still in-flight.
  }
}
