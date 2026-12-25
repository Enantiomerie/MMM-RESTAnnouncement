"use strict";

const crypto = require("node:crypto");

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_ENTRIES = 1000;

class IdempotencyStore {
  constructor(options = {}) {
    this.ttlMs = Number.isFinite(options.ttlMs) ? options.ttlMs : DEFAULT_TTL_MS;
    this.maxEntries = Number.isInteger(options.maxEntries) ? options.maxEntries : MAX_ENTRIES;
    this.nowProvider = typeof options.nowProvider === "function" ? options.nowProvider : () => Date.now();
    this.entries = new Map();
  }

  computeFingerprint(method, pathKey, bodyBufferOrObj) {
    const hash = crypto.createHash("sha256");
    hash.update(`${method}:${pathKey}:`);
    if (Buffer.isBuffer(bodyBufferOrObj)) {
      hash.update(bodyBufferOrObj);
    } else if (bodyBufferOrObj !== undefined) {
      hash.update(JSON.stringify(bodyBufferOrObj));
    }
    return hash.digest("hex");
  }

  prune() {
    const cutoff = this.nowProvider() - this.ttlMs;
    for (const [key, record] of this.entries.entries()) {
      if (record.createdAtMs < cutoff) {
        this.entries.delete(key);
      }
    }
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      this.entries.delete(oldestKey);
    }
  }

  lookup(key, fingerprint) {
    this.prune();
    const record = this.entries.get(key);
    if (!record) return { hit: false };
    if (record.fingerprint !== fingerprint) {
      return { hit: true, conflict: true };
    }
    return {
      hit: true,
      conflict: false,
      status: record.status,
      contentType: record.contentType,
      body: record.body
    };
  }

  save(key, fingerprint, status, body, contentType = "application/json") {
    this.prune();
    this.entries.set(key, {
      fingerprint,
      status,
      contentType,
      body,
      createdAtMs: this.nowProvider()
    });
  }
}

module.exports = {
  IdempotencyStore
};
