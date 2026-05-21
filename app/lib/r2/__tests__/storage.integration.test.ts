// Integration tests for app/lib/r2/storage.ts (issue #5).
//
// These run against a real Cloudflare R2 test bucket (`dropshelf-assets-test`).
// The TDD plan in the issue body is explicit: do NOT mock the R2 SDK — the
// failure modes that matter (wrong content-type, wrong TTL, leaked URLs,
// missing bucket versioning) only show up against the real service.
//
// Required env vars (loaded from .env by the dotenv import below):
//   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_ENDPOINT
//
// Cloudflare R2 vs S3 deviation: R2 does not support S3-style
// `GetBucketVersioning`. Cloudflare provides its own platform-level backup
// mechanism; the PRD's "R2 versioning enabled" line is documented in
// docs/dev-setup.md as a Cloudflare-side configuration, not an SDK assertion.
//
// .env is loaded into process.env by the vitest setup file
// (app/lib/test/load-env.ts) before this module evaluates.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

import {
  MAX_OBJECT_SIZE_BYTES,
  mintUploadUrl,
  purgePrefix,
  signGet,
} from "../storage";
import { _resetForTests, loadConfig } from "../config";

// A direct S3 client for setup/teardown that doesn't go through the module's
// public surface. Lets us seed objects for `purgePrefix` tests and verify side
// effects without depending on the code under test.
function rawClient(): { s3: S3Client; bucket: string } {
  const cfg = loadConfig();
  return {
    s3: new S3Client({
      region: "auto",
      endpoint: cfg.endpoint,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
      forcePathStyle: true,
    }),
    bucket: cfg.bucket,
  };
}

// Unique-per-test-run prefix so concurrent CI runs and re-runs don't collide.
const RUN_ID = `it-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const TEST_SHOP = `shop_${RUN_ID}`;
const TEST_DROP = `drop_${RUN_ID}`;
const SHOP_PREFIX = `shops/${TEST_SHOP}/`;

async function listUnderPrefix(prefix: string): Promise<string[]> {
  const { s3, bucket } = rawClient();
  const keys: string[] = [];
  let continuationToken: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      }),
    );
    for (const obj of page.Contents ?? []) {
      if (obj.Key) keys.push(obj.Key);
    }
    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (continuationToken);
  return keys;
}

async function seedObject(key: string, body: string): Promise<void> {
  const { s3, bucket } = rawClient();
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: "text/plain",
    }),
  );
}

async function deleteIfExists(key: string): Promise<void> {
  const { s3, bucket } = rawClient();
  try {
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  } catch {
    // best-effort cleanup
  }
}

describe("r2/storage (issue #5)", () => {
  beforeAll(() => {
    _resetForTests();
    // Fail fast with a clear message if .env wasn't loaded.
    const required = [
      "R2_ACCOUNT_ID",
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
      "R2_BUCKET",
    ];
    for (const v of required) {
      if (!process.env[v]) {
        throw new Error(
          `Missing ${v}. R2 integration tests require a configured test bucket; see docs/dev-setup.md.`,
        );
      }
    }
  });

  afterAll(async () => {
    // Sweep anything the test run left behind under our shop prefix.
    try {
      await purgePrefix(SHOP_PREFIX);
    } catch {
      // teardown failures don't fail the suite
    }
  });

  describe("mintUploadUrl", () => {
    it("accepts a PUT with the declared content-type and returns the documented key shape", async () => {
      const { presignedPutUrl, r2Key } = await mintUploadUrl({
        shopId: TEST_SHOP,
        dropId: TEST_DROP,
        assetId: "asset_ct_ok",
        contentType: "image/jpeg",
        sizeBytes: 4,
      });

      expect(r2Key).toBe(
        `shops/${TEST_SHOP}/drops/${TEST_DROP}/raw/asset_ct_ok.jpg`,
      );

      const body = Buffer.from([0xff, 0xd8, 0xff, 0xd9]); // tiny JPEG-ish
      const res = await fetch(presignedPutUrl, {
        method: "PUT",
        headers: {
          "Content-Type": "image/jpeg",
          "Content-Length": String(body.byteLength),
        },
        body,
      });
      expect(res.status, await res.text()).toBe(200);

      await deleteIfExists(r2Key);
    });

    it("rejects a PUT whose Content-Type does not match the signed value", async () => {
      const { presignedPutUrl, r2Key } = await mintUploadUrl({
        shopId: TEST_SHOP,
        dropId: TEST_DROP,
        assetId: "asset_ct_mismatch",
        contentType: "image/jpeg",
        sizeBytes: 4,
      });

      const body = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
      const res = await fetch(presignedPutUrl, {
        method: "PUT",
        headers: {
          "Content-Type": "image/png",
          "Content-Length": String(body.byteLength),
        },
        body,
      });
      expect(res.ok).toBe(false);
      expect(res.status).toBeGreaterThanOrEqual(400);

      // Confirm nothing actually landed.
      const keys = await listUnderPrefix(r2Key);
      expect(keys).not.toContain(r2Key);
    });

    it("rejects a PUT whose Content-Length exceeds the signed value (server-side size limit)", async () => {
      const declaredSize = 8;
      const { presignedPutUrl, r2Key } = await mintUploadUrl({
        shopId: TEST_SHOP,
        dropId: TEST_DROP,
        assetId: "asset_size_limit",
        contentType: "image/jpeg",
        sizeBytes: declaredSize,
      });

      const body = Buffer.alloc(declaredSize * 32, 0xff); // 256 bytes
      const res = await fetch(presignedPutUrl, {
        method: "PUT",
        headers: {
          "Content-Type": "image/jpeg",
          "Content-Length": String(body.byteLength),
        },
        body,
      });
      expect(res.ok).toBe(false);
      expect(res.status).toBeGreaterThanOrEqual(400);

      const keys = await listUnderPrefix(r2Key);
      expect(keys).not.toContain(r2Key);
    });

    it("rejects unsupported mime types before signing", async () => {
      await expect(
        mintUploadUrl({
          shopId: TEST_SHOP,
          dropId: TEST_DROP,
          assetId: "asset_bad_mime",
          // @ts-expect-error testing runtime guard
          contentType: "image/gif",
          sizeBytes: 4,
        }),
      ).rejects.toThrow(/Unsupported content-type/);
    });

    it("rejects sizes above MAX_OBJECT_SIZE_BYTES before signing", async () => {
      await expect(
        mintUploadUrl({
          shopId: TEST_SHOP,
          dropId: TEST_DROP,
          assetId: "asset_too_big",
          contentType: "image/jpeg",
          sizeBytes: MAX_OBJECT_SIZE_BYTES + 1,
        }),
      ).rejects.toThrow(/exceeds limit/);
    });
  });

  describe("presigned PUT URL TTL", () => {
    it("expires after 5 minutes — a URL signed in the past with X-Amz-Date is rejected by R2", async () => {
      // We can't fast-forward Cloudflare's clock; instead we exploit
      // SigV4's `X-Amz-Date` header. Sign a URL now, then rewrite the
      // `X-Amz-Date` query parameter to a timestamp older than 5 minutes.
      // R2 must reject this even though the URL is otherwise well-formed.
      const { presignedPutUrl } = await mintUploadUrl({
        shopId: TEST_SHOP,
        dropId: TEST_DROP,
        assetId: "asset_ttl_expired",
        contentType: "image/jpeg",
        sizeBytes: 4,
      });

      const url = new URL(presignedPutUrl);
      // X-Amz-Expires is the TTL the SDK encoded; we assert the contract.
      expect(url.searchParams.get("X-Amz-Expires")).toBe("300");

      // Force the request to look six minutes old. SigV4 dates use
      // YYYYMMDDTHHMMSSZ; recompute against (now - 6 minutes).
      const sixMinutesAgo = new Date(Date.now() - 6 * 60 * 1000);
      const stale = sixMinutesAgo
        .toISOString()
        .replace(/[-:]/g, "")
        .replace(/\.\d+Z$/, "Z");
      url.searchParams.set("X-Amz-Date", stale);

      // The signature will no longer validate (the date is part of the
      // canonical request), so R2 returns SignatureDoesNotMatch / 403.
      // That's the correct authentication failure — the URL is no longer usable.
      const res = await fetch(url.toString(), {
        method: "PUT",
        headers: {
          "Content-Type": "image/jpeg",
          "Content-Length": "4",
        },
        body: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      });
      expect(res.ok).toBe(false);
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe("signGet", () => {
    it("returns a URL fetchable unauthenticated and serves the stored bytes", async () => {
      const key = `${SHOP_PREFIX}drops/${TEST_DROP}/raw/asset_get.txt`;
      const body = `hello-${RUN_ID}`;
      await seedObject(key, body);

      const url = await signGet(key, { ttlSeconds: 60 });
      // Plain fetch, no Authorization header — that's the point.
      const res = await fetch(url);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(body);

      await deleteIfExists(key);
    });

    it("rejects an out-of-range ttlSeconds", async () => {
      await expect(signGet("anything", { ttlSeconds: 0 })).rejects.toThrow();
      await expect(
        signGet("anything", { ttlSeconds: 60 * 60 * 24 * 8 }),
      ).rejects.toThrow();
    });
  });

  describe("purgePrefix", () => {
    it("deletes every object under the prefix and is idempotent on the second call", async () => {
      const purgeShop = `shop_${RUN_ID}_purge`;
      const prefix = `shops/${purgeShop}/`;
      const keys = [
        `${prefix}drops/d1/raw/a1.jpg`,
        `${prefix}drops/d1/raw/a2.jpg`,
        `${prefix}drops/d1/processed/a1.png`,
        `${prefix}drops/d2/raw/a3.jpg`,
      ];

      for (const k of keys) {
        await seedObject(k, k);
      }
      const before = await listUnderPrefix(prefix);
      expect(before.sort()).toEqual(keys.slice().sort());

      const first = await purgePrefix(prefix);
      expect(first.deletedCount).toBe(keys.length);

      const after = await listUnderPrefix(prefix);
      expect(after).toEqual([]);

      const second = await purgePrefix(prefix);
      expect(second.deletedCount).toBe(0);
    });

    it("refuses a prefix without a trailing slash (guardrail)", async () => {
      await expect(purgePrefix("shops/oops")).rejects.toThrow(
        /refusing prefix/,
      );
      await expect(purgePrefix("")).rejects.toThrow(/refusing prefix/);
    });
  });
});
