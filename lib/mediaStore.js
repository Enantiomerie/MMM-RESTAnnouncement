"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { inspectAndValidateMedia } = require("./mediaParser");

const DEFAULT_STORAGE_CAP_BYTES = 500 * 1024 * 1024; // 500 MB
const SHA256_REGEX = /^[a-f0-9]{64}$/;

function createStorageError(status, title, detail) {
  const err = new Error(detail);
  err.status = status;
  err.title = title;
  err.detail = detail;
  return err;
}

class MediaStore {
  constructor(options = {}) {
    this.dataDir = path.resolve(options.dataDir || path.join(process.cwd(), "data"));
    this.blobsDir = path.resolve(this.dataDir, "blobs");
    this.storageCapBytes =
      Number.isFinite(options.storageCapBytes) && options.storageCapBytes > 0
        ? options.storageCapBytes
        : DEFAULT_STORAGE_CAP_BYTES;
    this.logger = options.logger || null;
  }

  async init() {
    await fs.promises.mkdir(this.blobsDir, { recursive: true });
    return this;
  }

  resolveBlobPath(sha256) {
    if (typeof sha256 !== "string" || !SHA256_REGEX.test(sha256)) {
      throw createStorageError(400, "Bad Request", "Invalid sha256 media identifier.");
    }
    const candidate = path.resolve(this.blobsDir, sha256);
    if (!candidate.startsWith(this.blobsDir + path.sep)) {
      throw createStorageError(400, "Bad Request", "Media path escapes blob storage directory.");
    }
    return candidate;
  }

  async getUsageBytes() {
    try {
      const entries = await fs.promises.readdir(this.blobsDir, { withFileTypes: true });
      let total = 0;
      for (const entry of entries) {
        if (!entry.isFile() || !SHA256_REGEX.test(entry.name)) continue;
        const stat = await fs.promises.stat(path.join(this.blobsDir, entry.name));
        total += stat.size;
      }
      return total;
    } catch (err) {
      if (err && err.code === "ENOENT") return 0;
      throw err;
    }
  }

  /**
   * Validates magic bytes + <=10s MP3/MP4 duration, deduplicates by SHA-256,
   * enforces hard storageCapBytes wall (507 Insufficient Storage, never evicts).
   */
  async storeBuffer(buffer, originalName = null) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw createStorageError(400, "Bad Request", "Media upload body cannot be empty.");
    }

    const meta = inspectAndValidateMedia(buffer);
    const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
    const targetPath = this.resolveBlobPath(sha256);

    // Content-addressed deduplication: identical re-upload costs 0 extra bytes
    try {
      await fs.promises.access(targetPath, fs.constants.R_OK);
      return {
        sha256,
        ext: meta.ext,
        mimeType: meta.mimeType,
        kind: meta.kind,
        sizeBytes: meta.sizeBytes,
        durationSec: meta.durationSec,
        originalName: typeof originalName === "string" ? originalName.slice(0, 120) : null,
        deduplicated: true
      };
    } catch {
      // Not present yet — verify hard storage cap before writing
    }

    const usedBytes = await this.getUsageBytes();
    if (usedBytes + buffer.length > this.storageCapBytes) {
      if (this.logger) {
        this.logger.warn("media_rejected_storage_cap", {
          usedBytes,
          uploadBytes: buffer.length,
          storageCapBytes: this.storageCapBytes
        });
      }
      throw createStorageError(
        507,
        "Insufficient Storage",
        `Storage cap (${this.storageCapBytes} bytes) reached. No blobs were evicted.`
      );
    }

    if (usedBytes + buffer.length > this.storageCapBytes * 0.85 && this.logger) {
      this.logger.warn("storage_near_cap", {
        usedBytes: usedBytes + buffer.length,
        storageCapBytes: this.storageCapBytes
      });
    }

    await fs.promises.mkdir(this.blobsDir, { recursive: true });
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    await fs.promises.writeFile(tmpPath, buffer, { mode: 0o600 });
    await fs.promises.rename(tmpPath, targetPath);

    return {
      sha256,
      ext: meta.ext,
      mimeType: meta.mimeType,
      kind: meta.kind,
      sizeBytes: meta.sizeBytes,
      durationSec: meta.durationSec,
      originalName: typeof originalName === "string" ? originalName.slice(0, 120) : null,
      deduplicated: false
    };
  }

  async readBlob(sha256) {
    const targetPath = this.resolveBlobPath(sha256);
    try {
      return await fs.promises.readFile(targetPath);
    } catch (err) {
      if (err && err.code === "ENOENT") return null;
      throw err;
    }
  }

  async garbageCollect(referencedSha256Set) {
    let removedCount = 0;
    let freedBytes = 0;

    try {
      const entries = await fs.promises.readdir(this.blobsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !SHA256_REGEX.test(entry.name)) continue;
        if (!referencedSha256Set.has(entry.name)) {
          const fullPath = path.join(this.blobsDir, entry.name);
          const stat = await fs.promises.stat(fullPath);
          await fs.promises.unlink(fullPath);
          removedCount += 1;
          freedBytes += stat.size;
        }
      }
    } catch (err) {
      if (!err || err.code !== "ENOENT") {
        throw err;
      }
    }

    if (this.logger && removedCount > 0) {
      this.logger.info("media_gc_completed", { removedCount, freedBytes });
    }

    return { removedCount, freedBytes };
  }
}

module.exports = {
  DEFAULT_STORAGE_CAP_BYTES,
  SHA256_REGEX,
  MediaStore
};
