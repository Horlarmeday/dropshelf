// UploadController — client-side upload orchestrator (issue #12).
//
// Plain TypeScript class (no React state ownership). Manages a queue of files,
// polling a max of UPLOAD_CONCURRENCY (6) simultaneous uploads. Each file goes
// through: presign → direct PUT to R2 via XMLHttpRequest (for upload progress)
// → completion ping. Emits state changes via a callback so the React component
// can re-render.
//
// Retry restarts a file from the beginning (fresh presign → fresh PUT; the
// 5-min TTL on the old presigned URL may have expired).

const UPLOAD_CONCURRENCY = 6;

export interface UploadFileState {
  id: string;
  file: File;
  status: "queued" | "uploading" | "done" | "failed";
  progress: number;
  assetId: string | null;
  error: string | null;
}

export interface UploadState {
  files: UploadFileState[];
  uploadingCount: number;
  doneCount: number;
  failedCount: number;
  totalCount: number;
  // Set when the upload-complete endpoint returns 429 (issue #54 reject-rate
  // gate). A screen-level "uploads paused" notice rather than marking every
  // queued file failed — the merchant hasn't done anything wrong with these
  // specific files; the shop has tripped the abuse guard and should wait for
  // the window to roll. null when not throttled.
  blockedMessage: string | null;
}

type StateListener = (state: UploadState) => void;

let fileIdCounter = 0;
function nextFileId(): string {
  fileIdCounter += 1;
  return `file-${fileIdCounter}`;
}

function deriveState(
  files: UploadFileState[],
  blockedMessage: string | null,
): UploadState {
  let uploadingCount = 0;
  let doneCount = 0;
  let failedCount = 0;
  for (const f of files) {
    if (f.status === "uploading") uploadingCount += 1;
    else if (f.status === "done") doneCount += 1;
    else if (f.status === "failed") failedCount += 1;
  }
  return {
    files,
    uploadingCount,
    doneCount,
    failedCount,
    totalCount: files.length,
    blockedMessage,
  };
}

// Thrown internally when complete returns 429 so upload() can distinguish the
// reject-rate block from a genuine per-file failure.
class RejectRateBlockedError extends Error {
  constructor(public readonly friendlyMessage: string) {
    super(friendlyMessage);
    this.name = "RejectRateBlockedError";
  }
}

export class UploadController {
  private dropId: string;
  private files: UploadFileState[] = [];
  private active = 0;
  private listeners: Set<StateListener> = new Set();
  private aborted = false;
  private activeControllers: Map<string, AbortController> = new Map();
  private blockedMessage: string | null = null;

  constructor(dropId: string) {
    this.dropId = dropId;
  }

  onStateChange(listener: StateListener): () => void {
    // Re-arm after a prior destroy(). React Strict Mode (dev) double-invokes
    // effects — mount → cleanup → mount — and the cleanup calls destroy(),
    // which would otherwise leave this.aborted = true on the surviving
    // instance and silently block every future upload (drain() exits on
    // !this.aborted). Re-subscribing means the controller is live again.
    this.aborted = false;
    this.listeners.add(listener);
    listener(deriveState(this.files, this.blockedMessage));
    return () => {
      this.listeners.delete(listener);
    };
  }

  enqueue(file: File): void {
    const entry: UploadFileState = {
      id: nextFileId(),
      file,
      status: "queued",
      progress: 0,
      assetId: null,
      error: null,
    };
    this.files.push(entry);
    this.emit();
    this.drain();
  }

  retry(id: string): void {
    const entry = this.files.find((f) => f.id === id);
    if (!entry) return;
    // A manual retry is the merchant's signal that they've waited out the
    // reject-rate window — clear the paused notice so the next attempt can
    // surface a fresh result (it re-blocks if the window hasn't rolled).
    this.blockedMessage = null;
    entry.status = "queued";
    entry.progress = 0;
    entry.error = null;
    entry.assetId = null;
    this.emit();
    this.drain();
  }

  destroy(): void {
    this.aborted = true;
    for (const ctrl of this.activeControllers.values()) {
      ctrl.abort();
    }
    this.activeControllers.clear();
  }

  private emit(): void {
    const state = deriveState(this.files, this.blockedMessage);
    for (const listener of this.listeners) {
      listener(state);
    }
  }

  private async drain(): Promise<void> {
    // While the shop is reject-rate blocked (#54), stop pulling new work — every
    // complete call would 429. The merchant's explicit retry() clears
    // blockedMessage and re-drains once they've waited out the window.
    while (
      this.active < UPLOAD_CONCURRENCY &&
      !this.aborted &&
      this.blockedMessage === null
    ) {
      const entry = this.files.find((f) => f.status === "queued");
      if (!entry) break;
      this.active += 1;
      this.upload(entry).finally(() => {
        this.active -= 1;
        this.drain();
      });
    }
  }

  private async upload(entry: UploadFileState): Promise<void> {
    if (this.aborted) return;

    entry.status = "uploading";
    entry.progress = 0;
    this.emit();

    try {
      // Step 1: presign
      const presignRes = await fetch("/app/api/uploads/presign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dropId: this.dropId,
          files: [{ name: entry.file.name, size: entry.file.size, mime: entry.file.type }],
        }),
      });

      if (!presignRes.ok) {
        const errBody = await presignRes.json().catch(() => ({}));
        throw new Error(errBody.code ?? `presign failed: ${presignRes.status}`);
      }

      const presignData = (await presignRes.json()) as Array<{
        assetId: string;
        presignedPutUrl: string;
        r2Key: string;
      }>;
      const { assetId, presignedPutUrl } = presignData[0];
      entry.assetId = assetId;

      // Step 2: PUT directly to R2 via XMLHttpRequest for upload progress
      await this.putToR2(presignedPutUrl, entry.file, entry);

      // Step 3: completion ping
      const completeRes = await fetch(`/app/api/uploads/${assetId}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });

      if (completeRes.status === 429) {
        // Reject-rate gate (#54): the shop has tripped the abuse guard. This is
        // not a fault of this file — surface a screen-level paused notice and
        // hold the file as queued so a later retry (after the window rolls) can
        // complete it, rather than marking it failed.
        const errBody = (await completeRes.json().catch(() => ({}))) as {
          message?: string;
        };
        throw new RejectRateBlockedError(
          errBody.message ?? "Uploads are paused. Try again in a little while.",
        );
      }

      if (!completeRes.ok && completeRes.status !== 409) {
        // 409 means the asset is already past UPLOADED — treat as success.
        const errBody = await completeRes.json().catch(() => ({}));
        throw new Error(errBody.code ?? `complete failed: ${completeRes.status}`);
      }

      entry.status = "done";
      entry.progress = 100;
    } catch (err) {
      if (this.aborted) return;
      if (err instanceof RejectRateBlockedError) {
        // Don't fail the file — pause it (back to queued) and raise the
        // screen-level notice. drain() won't re-pick it because we leave it
        // queued only after setting blockedMessage; the merchant retries
        // explicitly once the window rolls.
        this.blockedMessage = err.friendlyMessage;
        entry.status = "queued";
        entry.progress = 0;
        return;
      }
      entry.status = "failed";
      entry.error = err instanceof Error ? err.message : "Upload failed";
    } finally {
      this.emit();
    }
  }

  private putToR2(url: string, file: File, entry: UploadFileState): Promise<void> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", url);

      xhr.upload.addEventListener("progress", (e) => {
        if (e.lengthComputable) {
          entry.progress = Math.round((e.loaded / e.total) * 100);
          this.emit();
        }
      });

      xhr.addEventListener("load", () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve();
        } else {
          reject(new Error(`R2 PUT returned ${xhr.status}`));
        }
      });

      xhr.addEventListener("error", () => {
        reject(new Error("Network error during upload"));
      });

      xhr.addEventListener("abort", () => {
        reject(new Error("Upload aborted"));
      });

      const ctrl = new AbortController();
      this.activeControllers.set(entry.id, ctrl);

      ctrl.signal.addEventListener("abort", () => {
        xhr.abort();
      });

      xhr.addEventListener("loadend", () => {
        this.activeControllers.delete(entry.id);
      });

      xhr.send(file);
    });
  }
}
