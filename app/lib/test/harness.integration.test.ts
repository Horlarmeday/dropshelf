import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";

// Issue #2 harness smoke test.
//
// Proves the integration substrate works end-to-end:
//   - Prisma can connect to the test Postgres
//   - The Session model (only table in #2's schema) round-trips a row
//
// Issue #6 fills in the real domain models and replaces this with proper
// contract tests for each.

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/dropshelf_test?schema=public";

const prisma = new PrismaClient({
  datasources: { db: { url: TEST_DATABASE_URL } },
});

describe("integration harness (issue #2 placeholder)", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.session.deleteMany({ where: { id: { startsWith: "harness-" } } });
    await prisma.$disconnect();
  });

  it("round-trips a Session row through Postgres", async () => {
    const id = `harness-${Date.now()}`;
    await prisma.session.create({
      data: {
        id,
        shop: "harness.myshopify.com",
        state: "test",
        accessToken: "test-token",
      },
    });

    const row = await prisma.session.findUnique({ where: { id } });
    expect(row?.shop).toBe("harness.myshopify.com");

    await prisma.session.delete({ where: { id } });
  });
});
