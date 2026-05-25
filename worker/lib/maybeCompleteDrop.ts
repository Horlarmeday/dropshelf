import type { PrismaClient } from "@prisma/client";

import {
  transition,
} from "../../app/lib/drop-state/index";
import type {
  AssetLike,
  BindingLike,
  DropLike,
} from "../../app/lib/drop-state/index";
import { emit } from "./events";

export async function maybeCompleteDrop(
  tx: Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends">,
  dropId: string,
): Promise<void> {
  const drop = await tx.drop.findUniqueOrThrow({
    where: { id: dropId },
    select: { id: true, shopId: true, state: true, updatedAt: true },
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

    // Notify the processing screen the Drop advanced (issue #16). The only
    // worker-side logic addition this issue makes: the Drop-completion path
    // didn't previously surface a live event, so a watching client had no
    // signal to auto-redirect. Fire-and-forget like every other emit — the
    // authoritative state is already persisted above. We publish only on a
    // real transition (PIPELINE_DRAINED → COMPLETED); the catch below covers
    // the expected "still in-flight" case where no transition happens.
    emit({
      type: "drop.state",
      shopId: drop.shopId,
      dropId,
      assetId: "",
      attempt: 0,
      payload: { state: nextState },
    });
  } catch {
    // Guards failed: not all assets terminal or pending reviews remain.
    // This is expected — another asset is still in-flight.
  }
}
