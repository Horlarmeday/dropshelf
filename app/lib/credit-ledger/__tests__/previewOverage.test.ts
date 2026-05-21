import { describe, expect, it } from "vitest";

import { applyTransaction } from "../applyTransaction";
import { InvalidPhotoCountError } from "../errors";
import { previewOverage } from "../previewOverage";
import { InMemoryCreditTransactionRepository } from "../repository";

const SHOP_ID = "shop_test";

async function seedBalance(
  repo: InMemoryCreditTransactionRepository,
  credits: number,
): Promise<void> {
  if (credits === 0) return;
  await applyTransaction(repo, {
    shopId: SHOP_ID,
    delta: credits,
    reason: "PLAN_GRANT",
  });
}

function fresh(): InMemoryCreditTransactionRepository {
  const repo = new InMemoryCreditTransactionRepository();
  repo.seedShop(SHOP_ID);
  return repo;
}

describe("previewOverage", () => {
  it("100 credits, 50 photos on Starter → all within allotment", async () => {
    const repo = fresh();
    await seedBalance(repo, 100);
    const result = await previewOverage(repo, SHOP_ID, 50, "STARTER");
    expect(result).toEqual({
      withinAllotment: 50,
      overagePhotos: 0,
      overageCostCents: 0,
    });
  });

  it("100 credits, 150 photos on Starter → 100 within, 50 over, 750¢", async () => {
    const repo = fresh();
    await seedBalance(repo, 100);
    const result = await previewOverage(repo, SHOP_ID, 150, "STARTER");
    expect(result).toEqual({
      withinAllotment: 100,
      overagePhotos: 50,
      overageCostCents: 750,
    });
  });

  it("0 credits, 200 photos on Growth → 0 within, 200 over, 1800¢", async () => {
    const repo = fresh();
    const result = await previewOverage(repo, SHOP_ID, 200, "GROWTH");
    expect(result).toEqual({
      withinAllotment: 0,
      overagePhotos: 200,
      overageCostCents: 1800,
    });
  });

  it("0 credits, 500 photos on Scale → 0 within, 500 over, 3500¢", async () => {
    const repo = fresh();
    const result = await previewOverage(repo, SHOP_ID, 500, "SCALE");
    expect(result).toEqual({
      withinAllotment: 0,
      overagePhotos: 500,
      overageCostCents: 3500,
    });
  });

  it("0 photos → all zeros", async () => {
    const repo = fresh();
    await seedBalance(repo, 100);
    const result = await previewOverage(repo, SHOP_ID, 0, "STARTER");
    expect(result).toEqual({
      withinAllotment: 0,
      overagePhotos: 0,
      overageCostCents: 0,
    });
  });

  it("negative photo count throws InvalidPhotoCountError", async () => {
    const repo = fresh();
    await expect(
      previewOverage(repo, SHOP_ID, -1, "STARTER"),
    ).rejects.toBeInstanceOf(InvalidPhotoCountError);
  });

  it("non-integer photo count throws InvalidPhotoCountError", async () => {
    const repo = fresh();
    await expect(
      previewOverage(repo, SHOP_ID, 1.5, "STARTER"),
    ).rejects.toBeInstanceOf(InvalidPhotoCountError);
  });

  it("exactly-at-allotment boundary: balance 50, 50 photos → all within, 0 over", async () => {
    const repo = fresh();
    await seedBalance(repo, 50);
    const result = await previewOverage(repo, SHOP_ID, 50, "STARTER");
    expect(result).toEqual({
      withinAllotment: 50,
      overagePhotos: 0,
      overageCostCents: 0,
    });
  });
});
