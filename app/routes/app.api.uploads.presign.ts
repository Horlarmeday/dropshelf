// POST /app/api/uploads/presign — issue #12.
//
// Accepts `{ dropId, files: [{ name, size, mime }] }` from an authenticated
// Shopify session. For each file:
//   1. Validate mime (image/jpeg | image/png) and size (≤ 50 MB).
//   2. Guard drop state: must be SCOPED or UPLOADING.
//   3. If SCOPED, transition drop to UPLOADING via State Machine.
//   4. Create Asset rows inside a Prisma transaction (atomic batch).
//   5. Mint 5-min presigned PUT URLs for each asset.
// Returns `[{ assetId, presignedPutUrl, r2Key }]` in input order.
//
// All-or-nothing: if any file fails validation, zero Asset rows are written
// and zero presign URLs are minted.
//
// The browser-side upload step PUTs directly to R2, then hits
// /app/api/uploads/:assetId/complete to flip the asset to UPLOADED and
// enqueue BG-removal. This route never sees the file bytes.

import type { ActionFunctionArgs } from "react-router";

import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { requireActiveSubscription } from "../lib/auth/requireActiveSubscription";
import {
  MAX_OBJECT_SIZE_BYTES,
  SUPPORTED_MIME_TYPES,
  mintUploadUrl,
  type SupportedMimeType,
} from "../lib/r2/storage";
import { transition } from "../lib/drop-state";
import type { DropLike, AssetLike, DropTransitionContext } from "../lib/drop-state";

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
  expiresAt: string;
}

interface PresignError {
  code: string;
  file?: string;
  detail?: unknown;
}

function jsonCode(status: number, error: PresignError): Response {
  return new Response(JSON.stringify(error), {
    status,
    headers: { "Content-Type": "application/json" },
  });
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
    return jsonCode(405, { code: "method_not_allowed" });
  }

  const { session } = await authenticate.admin(request);

  const { shop } = await requireActiveSubscription({
    shopDomain: session.shop,
    db: prisma,
  });

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonCode(400, { code: "invalid_json" });
  }

  const parsed = parseBody(rawBody);
  if ("error" in parsed) {
    return jsonCode(400, { code: "invalid_body", detail: { message: parsed.error } });
  }

  // Pre-validate every file. This is the "all-or-nothing" gate: if any file
  // fails validation, the entire request is rejected before any DB writes.
  for (const f of parsed.files) {
    if (!isSupportedMime(f.mime)) {
      return jsonCode(400, { code: "unsupported_mime", file: f.name });
    }
    if (f.size > MAX_OBJECT_SIZE_BYTES) {
      return jsonCode(400, { code: "file_too_large", file: f.name });
    }
  }

  // Load drop and enforce state guards.
  const drop = await prisma.drop.findFirst({
    where: { id: parsed.dropId, shopId: shop.id },
    select: { id: true, state: true, updatedAt: true },
  });
  if (!drop) {
    return jsonCode(404, { code: "drop_not_found" });
  }

  if (drop.state === "DRAFT") {
    return jsonCode(409, { code: "scope_not_locked" });
  }
  if (drop.state !== "SCOPED" && drop.state !== "UPLOADING") {
    return jsonCode(409, { code: "drop_not_accepting_uploads" });
  }

  // Execute everything inside a Prisma transaction for atomicity. If the drop
  // is SCOPED, we transition it to UPLOADING in the same transaction as the
  // Asset row inserts. Re-read the drop state inside the transaction to
  // handle concurrent presign calls: only the first one actually performs the
  // transition; the second sees UPLOADING and skips it.
  const baseResults = await prisma.$transaction(async (tx) => {
    const txDrop = await tx.drop.findUniqueOrThrow({
      where: { id: drop.id },
      select: { id: true, state: true, updatedAt: true },
    });

    if (txDrop.state === "SCOPED") {
      const dropLike: DropLike = {
        id: txDrop.id,
        state: txDrop.state,
        updatedAt: txDrop.updatedAt,
      };
      const ctx: DropTransitionContext = {
        now: new Date(),
        drop: dropLike,
        assets: [],
        bindings: [],
      };
      transition(dropLike, { kind: "MINT_FIRST_PRESIGN" }, ctx);

      await tx.drop.update({
        where: { id: drop.id },
        data: { state: "UPLOADING" },
      });
    }

    const results: Array<{ assetId: string; presignedPutUrl: string; r2Key: string }> = [];
    for (const file of parsed.files) {
      // Create the Asset row inside the transaction.
      const asset = await tx.asset.create({
        data: {
          dropId: drop.id,
          r2KeyRaw: "",
          originalFilename: file.name,
          sizeBytes: file.size,
          mimeType: file.mime,
          pipelineStatus: "PENDING_UPLOAD",
        },
        select: { id: true },
      });

      // Mint the presigned PUT URL against R2.
      const { presignedPutUrl, r2Key } = await mintUploadUrl({
        shopId: shop.id,
        dropId: drop.id,
        assetId: asset.id,
        contentType: file.mime as SupportedMimeType,
        sizeBytes: file.size,
      });

      await tx.asset.update({
        where: { id: asset.id },
        data: { r2KeyRaw: r2Key },
      });

      results.push({ assetId: asset.id, presignedPutUrl, r2Key });
    }

    return results;
  });

  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  const results: PresignResultItem[] = baseResults.map((r) => ({ ...r, expiresAt }));

  return new Response(JSON.stringify(results), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}
