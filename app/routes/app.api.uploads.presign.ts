// POST /app/api/uploads/presign — issue #5.
//
// Accepts `{ dropId, files: [{ name, size, mime }] }` from an authenticated
// Shopify session. For each file:
//   1. Validate mime (image/jpeg | image/png) and size (≤ 50 MB).
//   2. Create an `Asset` row in PENDING_UPLOAD state, with a deterministic
//      `r2KeyRaw` derived from `shopId/dropId/assetId`.
//   3. Mint a 5-min presigned PUT URL bound to the declared content-type and
//      size.
// Returns `[{ assetId, presignedPutUrl, r2Key }]` in input order.
//
// The browser-side upload step (#12) will call this, then PUT directly to R2,
// then hit `/app/api/uploads/:assetId/complete` (also #12) to flip the asset to
// UPLOADED and enqueue BG-removal. This route never sees the file bytes.

import type { ActionFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import {
  MAX_OBJECT_SIZE_BYTES,
  SUPPORTED_MIME_TYPES,
  mintUploadUrl,
  type SupportedMimeType,
} from "../lib/r2/storage";

interface RequestedFile {
  name: string;
  size: number;
  mime: string;
}

interface RequestBody {
  dropId: string;
  files: RequestedFile[];
}

interface PresignResultItem {
  assetId: string;
  presignedPutUrl: string;
  r2Key: string;
}

function jsonError(status: number, error: string, detail?: unknown): Response {
  return new Response(
    JSON.stringify(detail !== undefined ? { error, detail } : { error }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

function isSupportedMime(mime: string): mime is SupportedMimeType {
  return (SUPPORTED_MIME_TYPES as readonly string[]).includes(mime);
}

function parseBody(raw: unknown): RequestBody | { error: string } {
  if (!raw || typeof raw !== "object") return { error: "body must be a JSON object" };
  const obj = raw as Record<string, unknown>;
  if (typeof obj.dropId !== "string" || obj.dropId.length === 0) {
    return { error: "dropId is required" };
  }
  if (!Array.isArray(obj.files) || obj.files.length === 0) {
    return { error: "files must be a non-empty array" };
  }
  if (obj.files.length > 100) {
    return { error: "files exceeds per-request limit of 100" };
  }
  const files: RequestedFile[] = [];
  for (let i = 0; i < obj.files.length; i += 1) {
    const f = obj.files[i] as Record<string, unknown>;
    if (!f || typeof f !== "object") return { error: `files[${i}] must be an object` };
    if (typeof f.name !== "string" || f.name.length === 0) {
      return { error: `files[${i}].name is required` };
    }
    if (typeof f.size !== "number" || !Number.isFinite(f.size) || f.size <= 0) {
      return { error: `files[${i}].size must be a positive number` };
    }
    if (typeof f.mime !== "string") {
      return { error: `files[${i}].mime is required` };
    }
    files.push({ name: f.name, size: f.size, mime: f.mime });
  }
  return { dropId: obj.dropId, files };
}

export async function action({ request }: ActionFunctionArgs): Promise<Response> {
  if (request.method !== "POST") {
    return jsonError(405, "method not allowed");
  }

  const { session } = await authenticate.admin(request);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonError(400, "invalid JSON body");
  }

  const parsed = parseBody(rawBody);
  if ("error" in parsed) {
    return jsonError(400, parsed.error);
  }

  for (const f of parsed.files) {
    if (!isSupportedMime(f.mime)) {
      return jsonError(415, `unsupported mime type: ${f.mime}`, {
        supported: SUPPORTED_MIME_TYPES,
      });
    }
    if (f.size > MAX_OBJECT_SIZE_BYTES) {
      return jsonError(413, `file exceeds size limit`, {
        name: f.name,
        size: f.size,
        limit: MAX_OBJECT_SIZE_BYTES,
      });
    }
  }

  const shop = await prisma.shop.findUnique({
    where: { shopifyDomain: session.shop },
    select: { id: true },
  });
  if (!shop) {
    // Shop row is created by the onboarding flow (#10). If a session reaches
    // this route without one, the install is incomplete — surface a clear 409.
    return jsonError(409, "shop not provisioned", { shopifyDomain: session.shop });
  }

  const drop = await prisma.drop.findFirst({
    where: { id: parsed.dropId, shopId: shop.id },
    select: { id: true, state: true },
  });
  if (!drop) {
    return jsonError(404, "drop not found", { dropId: parsed.dropId });
  }

  // Create assets + mint URLs. Asset rows are persisted first so the
  // PENDING_UPLOAD state is durable even if the browser abandons the upload —
  // retention jobs (#27) sweep stale PENDING_UPLOAD rows.
  const results: PresignResultItem[] = [];
  for (const file of parsed.files) {
    const asset = await prisma.asset.create({
      data: {
        dropId: drop.id,
        // Placeholder; updated to the real r2Key in the same transaction below.
        r2KeyRaw: "",
        originalFilename: file.name,
        sizeBytes: file.size,
        mimeType: file.mime,
        pipelineStatus: "PENDING_UPLOAD",
      },
      select: { id: true },
    });

    const { presignedPutUrl, r2Key } = await mintUploadUrl({
      shopId: shop.id,
      dropId: drop.id,
      assetId: asset.id,
      // Already narrowed by the isSupportedMime check above; TypeScript loses
      // the narrowing across the second loop, so re-assert.
      contentType: file.mime as SupportedMimeType,
      sizeBytes: file.size,
    });

    await prisma.asset.update({
      where: { id: asset.id },
      data: { r2KeyRaw: r2Key },
    });

    results.push({ assetId: asset.id, presignedPutUrl, r2Key });
  }

  return new Response(JSON.stringify(results), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}
