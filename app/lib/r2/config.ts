// R2 module internal config.
//
// Env vars live here and only here. Nothing outside `app/lib/r2/` references
// `R2_*` directly — that boundary is verified by a grep in CI (see PR
// verification step 11). The module's public surface (`mintUploadUrl`,
// `signGet`, `purgePrefix`) is the only way to interact with R2.

import { S3Client } from "@aws-sdk/client-s3";

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  endpoint: string;
}

function read(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `R2 config: missing required env var ${name}. See .env.example for the full list.`,
    );
  }
  return value;
}

export function loadConfig(): R2Config {
  const accountId = read("R2_ACCOUNT_ID");
  return {
    accountId,
    accessKeyId: read("R2_ACCESS_KEY_ID"),
    secretAccessKey: read("R2_SECRET_ACCESS_KEY"),
    bucket: read("R2_BUCKET"),
    // Empty string in .env counts as unset — fall back to the derived endpoint
    // rather than handing a malformed empty string to the S3 client (which
    // then routes to the AWS-default `s3.auto.amazonaws.com`).
    endpoint:
      process.env.R2_ENDPOINT && process.env.R2_ENDPOINT.length > 0
        ? process.env.R2_ENDPOINT
        : `https://${accountId}.r2.cloudflarestorage.com`,
  };
}

// Lazy singleton so the module can be imported in code paths that never touch
// R2 (e.g. healthz) without forcing env-var presence at import time.
let cachedClient: S3Client | undefined;
let cachedConfig: R2Config | undefined;

export function getClient(): { client: S3Client; bucket: string } {
  if (!cachedClient || !cachedConfig) {
    cachedConfig = loadConfig();
    cachedClient = new S3Client({
      region: "auto",
      endpoint: cachedConfig.endpoint,
      credentials: {
        accessKeyId: cachedConfig.accessKeyId,
        secretAccessKey: cachedConfig.secretAccessKey,
      },
      // R2 requires path-style addressing on the S3-compatible endpoint.
      forcePathStyle: true,
    });
  }
  return { client: cachedClient, bucket: cachedConfig.bucket };
}

// Test seam: integration tests reset the cache when they swap env vars.
export function _resetForTests(): void {
  cachedClient = undefined;
  cachedConfig = undefined;
}
