// Credit Ledger — previewOverage.
//
// Projects how a pipeline of N photos would split against the shop's current
// balance: how many land within the allotment, how many exceed it, and what
// the overage costs in integer cents. Pure projection — no writes.
//
// Negative or non-integer photo counts are illegal input and throw
// InvalidPhotoCountError; integration callers (the upload UI's live credit
// estimate) treat 0 as legal (returns all zeros).

import { computeBalance } from "./computeBalance";
import { getPlan } from "../pricing/plans";
import { InvalidPhotoCountError } from "./errors";
import type { CreditTransactionRepository } from "./repository";
import type { PlanTier } from "../pricing/types";

export interface OveragePreview {
  readonly withinAllotment: number;
  readonly overagePhotos: number;
  readonly overageCostCents: number;
}

export async function previewOverage(
  repo: CreditTransactionRepository,
  shopId: string,
  photosToProcess: number,
  tier: PlanTier,
): Promise<OveragePreview> {
  if (!Number.isInteger(photosToProcess) || photosToProcess < 0) {
    throw new InvalidPhotoCountError(photosToProcess);
  }
  if (photosToProcess === 0) {
    return { withinAllotment: 0, overagePhotos: 0, overageCostCents: 0 };
  }

  const balance = await computeBalance(repo, shopId);
  const available = Math.max(balance, 0);
  const withinAllotment = Math.min(photosToProcess, available);
  const overagePhotos = photosToProcess - withinAllotment;
  const overageCostCents = overagePhotos * getPlan(tier).overageRateCents;

  return { withinAllotment, overagePhotos, overageCostCents };
}
