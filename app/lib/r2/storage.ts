// R2 Storage module — public surface for the rest of the app.
//
// PRD §"R2 Storage module" requires three operations behind this interface:
//   - mintUploadUrl: presigned PUT URL with 5-min TTL, content-type + size
//     constraints baked into the signature.
//   - signGet: short-lived signed GET URL for AI providers and Shopify CDN
//     pulls. Default 1h; data export job (#28) overrides to 24h.
//   - purgePrefix: bulk delete used by retention (#27) and GDPR redact (#25).
//
// Key scheme follows docs/data-model.md exactly:
//   shops/{shopId}/drops/{dropId}/raw/{assetId}.{ext}
//   shops/{shopId}/drops/{dropId}/processed/{assetId}.{ext}
//
// Bytes never flow through this module's host process. The browser PUTs
// directly to R2; AI providers and Shopify pull directly via signed GET.
// Only `purgePrefix` does any byte-adjacent work (list + delete metadata).

import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type ObjectIdentifier,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { getClient } from "./config";

const PUT_URL_TTL_SECONDS = 5 * 60;
const DEFAULT_GET_URL_TTL_SECONDS = 60 * 60;

export const SUPPORTED_MIME_TYPES = ["image/jpeg", "image/png"] as const;
export type SupportedMimeType = (typeof SUPPORTED_MIME_TYPES)[number];

export const MAX_OBJECT_SIZE_BYTES = 50 * 1024 * 1024;

export interface MintUploadUrlParams {
  shopId: string;
  dropId: string;
  assetId: string;
  contentType: SupportedMimeType;
  sizeBytes: number;
  // Optional file extension override (defaults to one derived from contentType).
  extension?: string;
}

export interface MintUploadUrlResult {
  presignedPutUrl: string;
  r2Key: string;
}

export function rawKey(params: {
  shopId: string;
  dropId: string;
  assetId: string;
  extension: string;
}): string {
  return `shops/${params.shopId}/drops/${params.dropId}/raw/${params.assetId}.${params.extension}`;
}

export function processedKey(params: {
  shopId: string;
  dropId: string;
  assetId: string;
  extension: string;
}): string {
  return `shops/${params.shopId}/drops/${params.dropId}/processed/${params.assetId}.${params.extension}`;
}

// Extract the bare R2 key from a signed URL OR a key-with-extras (e.g. a key
// that still has a bucket prefix from path-style addressing). Anchors on the
// `shops/` segment that begins every key per the documented scheme above. Used
// by the BG-removal adapters, which receive a signed raw URL and need to derive
// the matching processed key — naive `replace(/^https?:\/\/[^/]+\//, "")`
// leaves the bucket prefix in place (R2 uses forcePathStyle), and naive
// `split("?")` leaves the host. Returns null if the input doesn't contain a
// recognizable `shops/{id}/drops/{id}/(raw|processed)/...` segment.
export function keyFromAnchored(urlOrKey: string): string | null {
  const pathOnly = urlOrKey.split("?")[0];
  const match = pathOnly.match(/(shops\/[^/]+\/drops\/[^/]+\/(?:raw|processed)\/[^/]+)$/);
  return match ? match[1] : null;
}

function extensionFor(contentType: SupportedMimeType): string {
  return contentType === "image/jpeg" ? "jpg" : "png";
}

export async function mintUploadUrl(
  params: MintUploadUrlParams,
): Promise<MintUploadUrlResult> {
  if (!SUPPORTED_MIME_TYPES.includes(params.contentType)) {
    throw new Error(`Unsupported content-type: ${params.contentType}`);
  }
  if (params.sizeBytes <= 0) {
    throw new Error("sizeBytes must be positive");
  }
  if (params.sizeBytes > MAX_OBJECT_SIZE_BYTES) {
    throw new Error(
      `sizeBytes ${params.sizeBytes} exceeds limit ${MAX_OBJECT_SIZE_BYTES}`,
    );
  }

  const { client, bucket } = getClient();
  const extension = params.extension ?? extensionFor(params.contentType);
  const r2Key = rawKey({
    shopId: params.shopId,
    dropId: params.dropId,
    assetId: params.assetId,
    extension,
  });

  // ContentType and ContentLength are bound into the signature. R2 rejects
  // PUTs whose actual headers don't match the signed values, which is what
  // gives us server-side mime + size enforcement on the presigned URL.
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: r2Key,
    ContentType: params.contentType,
    ContentLength: params.sizeBytes,
  });

  const presignedPutUrl = await getSignedUrl(client, command, {
    expiresIn: PUT_URL_TTL_SECONDS,
    signableHeaders: new Set(["content-type", "content-length"]),
  });

  return { presignedPutUrl, r2Key };
}

// Put bytes directly to R2 from the worker process (issue #15).
//
// This is a deliberate, narrowly-scoped extension to the "bytes never flow
// through this host process" rule stated at the top of the module. The
// browser upload and the AI-provider / Shopify pulls all use presigned URLs so
// bytes never touch Fly. The BG-removal composite is the one exception: `sharp`
// must pull the matted cutout and the Brand Canvas locally to composite them
// (presigned PUT can't express a server-side write of freshly-composed bytes),
// then the composed PNG is written here. Scoped to processed cutouts only —
// not a general-purpose byte conduit. (ADR 0004 byte-handoff documentation.)
export async function putObject(
  r2Key: string,
  bytes: Uint8Array,
  contentType: SupportedMimeType,
): Promise<void> {
  const { client, bucket } = getClient();
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: r2Key,
      Body: bytes,
      ContentType: contentType,
    }),
  );
}

// Server-side copy between two keys in the same bucket. Used by the mock
// BG-removal adapter so a dev run produces a real object at the processed key
// (the live adapter writes composed bytes via putObject; the mock has no bytes
// to write so it duplicates the raw upload). Server-side: bytes never traverse
// this process. R2 supports the standard S3 CopyObject API.
export async function copyObject(srcKey: string, destKey: string): Promise<void> {
  const { client, bucket } = getClient();
  await client.send(
    new CopyObjectCommand({
      Bucket: bucket,
      // CopySource format is `<bucket>/<key>` per the S3 contract; URL-encode the
      // key so any future scheme-character (`+`, space, etc.) survives the wire.
      CopySource: `${bucket}/${encodeURIComponent(srcKey).replace(/%2F/g, "/")}`,
      Key: destKey,
    }),
  );
}

// Read an object's bytes into the worker/host process (issue #19).
//
// A second, narrowly-scoped exception to the "bytes never flow through this
// host process" rule (see putObject's note). The color-reference auto-backfill
// (ADR 0002) must sample the dominant color of a confirmed photo's *processed*
// (background-removed) cutout to synthesize a swatch — that needs the raw bytes
// locally so `sharp` can decode them. Scoped to that read; not a general byte
// conduit. The browser upload and AI/Shopify pulls still use presigned URLs.
export async function readObject(r2Key: string): Promise<Buffer> {
  const { client, bucket } = getClient();
  const result = await client.send(
    new GetObjectCommand({ Bucket: bucket, Key: r2Key }),
  );
  if (!result.Body) {
    throw new Error(`readObject: empty body for key ${r2Key}`);
  }
  const bytes = await result.Body.transformToByteArray();
  return Buffer.from(bytes);
}

export async function signGet(
  r2Key: string,
  opts: { ttlSeconds?: number } = {},
): Promise<string> {
  const { client, bucket } = getClient();
  const ttl = opts.ttlSeconds ?? DEFAULT_GET_URL_TTL_SECONDS;
  if (ttl <= 0 || ttl > 7 * 24 * 60 * 60) {
    throw new Error(`signGet ttlSeconds out of range: ${ttl}`);
  }
  const command = new GetObjectCommand({ Bucket: bucket, Key: r2Key });
  return getSignedUrl(client, command, { expiresIn: ttl });
}

export interface PurgePrefixResult {
  deletedCount: number;
}

export async function purgePrefix(prefix: string): Promise<PurgePrefixResult> {
  if (!prefix || !prefix.endsWith("/")) {
    // Guardrail: a typo'd prefix without a trailing slash could wipe siblings.
    // Callers (#25, #27) always pass shop- or drop-scoped prefixes that end in
    // `/`; reject anything else.
    throw new Error(
      `purgePrefix: refusing prefix without trailing slash: ${JSON.stringify(prefix)}`,
    );
  }

  const { client, bucket } = getClient();
  let continuationToken: string | undefined;
  let deletedCount = 0;

  do {
    const page = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      }),
    );

    const contents = page.Contents ?? [];
    if (contents.length > 0) {
      const objects: ObjectIdentifier[] = contents
        .filter((o): o is { Key: string } => typeof o.Key === "string")
        .map((o) => ({ Key: o.Key }));

      // R2 supports DeleteObjects with up to 1000 keys per call. ListObjectsV2
      // already caps at 1000 by default, so this loops at the pagination layer
      // rather than slicing here.
      const result = await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: objects, Quiet: true },
        }),
      );
      deletedCount += objects.length - (result.Errors?.length ?? 0);
      if (result.Errors && result.Errors.length > 0) {
        throw new Error(
          `purgePrefix: ${result.Errors.length} deletes failed under ${prefix}; first error: ${
            result.Errors[0].Message ?? result.Errors[0].Code
          }`,
        );
      }
    }

    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (continuationToken);

  return { deletedCount };
}
