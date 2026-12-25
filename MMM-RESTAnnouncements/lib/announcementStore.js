"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {
  PRIORITIES,
  PRIORITY_WEIGHT,
  validateCreatePayload,
  validatePatchPayload,
  validateAckPayload,
  resolveSafePersistencePath
} = require("./validation");

function computeAnnouncementStatus(item, nowMs = Date.now()) {
  const startsAtMs = item.startsAt ? Date.parse(item.startsAt) : null;
  const expiresAtMs = item.expiresAt ? Date.parse(item.expiresAt) : null;

  if (expiresAtMs !== null && nowMs >= expiresAtMs) {
    return "expired";
  }
  if (startsAtMs !== null && nowMs < startsAtMs) {
    return "scheduled";
  }
  if (item.acknowledged) {
    return "acknowledged";
  }
  return "active";
}

function computeAckDeadlineMs(item) {
  if (!item.requiresAck || !item.ackTimeout || item.acknowledged) {
    return null;
  }
  const activeSinceMs = item.startsAt
    ? Math.max(Date.parse(item.startsAt), Date.parse(item.createdAt))
    : Date.parse(item.createdAt);
  return activeSinceMs + item.ackTimeout * 1000;
}

class AnnouncementStore {
  constructor(options = {}) {
    this.baseDir = path.resolve(options.baseDir || process.cwd());
    this.persistenceEnabled = options.persistenceEnabled !== false;
    this.persistenceFile = this.persistenceEnabled
      ? resolveSafePersistencePath(this.baseDir, options.persistenceFile)
      : null;
    this.maxStored = Number.isInteger(options.maxStored) && options.maxStored > 0
      ? options.maxStored
      : 200;
    this.logger = options.logger || console;
    this.nowProvider = typeof options.nowProvider === "function" ? options.nowProvider : () => Date.now();
    this.items = new Map();
    this.lastStatusSnapshot = new Map();
    this.writeQueue = Promise.resolve();
  }

  async init() {
    if (this.persistenceEnabled && this.persistenceFile) {
      await this.loadFromDisk();
    }
    this.sweep();
    return this;
  }

  async loadFromDisk() {
    if (!this.persistenceFile) {
      return;
    }
    try {
      const raw = await fs.promises.readFile(this.persistenceFile, "utf8");
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed?.announcements) ? parsed.announcements : [];
      this.items.clear();
      for (const entry of list) {
        if (entry && typeof entry.id === "string" && typeof entry.message === "string") {
          this.items.set(entry.id, entry);
        }
      }
    } catch (err) {
      if (err && err.code === "ENOENT") {
        return;
      }
      if (this.logger && typeof this.logger.warn === "function") {
        this.logger.warn(
          `[MMM-RESTAnnouncements] Failed to load persistence file (${err.message}); starting with empty store.`
        );
      }
      this.items.clear();
    }
  }

  async persistToDisk() {
    if (!this.persistenceEnabled || !this.persistenceFile) {
      return;
    }
    const payload = JSON.stringify(
      {
        version: 1,
        updatedAt: new Date(this.nowProvider()).toISOString(),
        announcements: Array.from(this.items.values())
      },
      null,
      2
    );

    this.writeQueue = this.writeQueue
      .catch(() => undefined)
      .then(async () => {
        const dir = path.dirname(this.persistenceFile);
        await fs.promises.mkdir(dir, { recursive: true });
        const tmpFile = `${this.persistenceFile}.${process.pid}.${Date.now()}.tmp`;
        await fs.promises.writeFile(tmpFile, payload, { encoding: "utf8", mode: 0o600 });
        await fs.promises.rename(tmpFile, this.persistenceFile);
      });

    return this.writeQueue;
  }

  enrich(item, nowMs = this.nowProvider()) {
    const status = computeAnnouncementStatus(item, nowMs);
    const expiresAtMs = item.expiresAt ? Date.parse(item.expiresAt) : null;
    const startsAtMs = item.startsAt ? Date.parse(item.startsAt) : null;
    const ackDeadlineMs = computeAckDeadlineMs(item);

    return {
      ...item,
      status,
      remainingSeconds:
        expiresAtMs !== null ? Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000)) : null,
      startsInSeconds:
        startsAtMs !== null && startsAtMs > nowMs
          ? Math.max(0, Math.ceil((startsAtMs - nowMs) / 1000))
          : 0,
      ackRemainingSeconds:
        ackDeadlineMs !== null && status === "active"
          ? Math.max(0, Math.ceil((ackDeadlineMs - nowMs) / 1000))
          : null
    };
  }

  sortEnriched(list) {
    return list.sort((a, b) => {
      const weightDiff = (PRIORITY_WEIGHT[b.priority] || 0) - (PRIORITY_WEIGHT[a.priority] || 0);
      if (weightDiff !== 0) {
        return weightDiff;
      }
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
  }

  sweep() {
    const nowMs = this.nowProvider();
    let changed = false;
    let persistedChange = false;

    for (const item of this.items.values()) {
      const statusBefore = computeAnnouncementStatus(item, nowMs);
      if (statusBefore === "active" && item.requiresAck && item.ackTimeout && !item.acknowledged) {
        const ackDeadlineMs = computeAckDeadlineMs(item);
        if (ackDeadlineMs !== null && nowMs >= ackDeadlineMs) {
          item.acknowledged = true;
          item.acknowledgedAt = new Date(nowMs).toISOString();
          item.acknowledgedBy = "auto-timer";
          item.updatedAt = item.acknowledgedAt;
          changed = true;
          persistedChange = true;
        }
      }

      const statusAfter = computeAnnouncementStatus(item, nowMs);
      if (this.lastStatusSnapshot.get(item.id) !== statusAfter) {
        this.lastStatusSnapshot.set(item.id, statusAfter);
        changed = true;
      }
    }

    for (const trackedId of Array.from(this.lastStatusSnapshot.keys())) {
      if (!this.items.has(trackedId)) {
        this.lastStatusSnapshot.delete(trackedId);
        changed = true;
      }
    }

    if (persistedChange) {
      this.persistToDisk().catch((err) => {
        if (this.logger && typeof this.logger.error === "function") {
          this.logger.error(`[MMM-RESTAnnouncements] Failed to persist auto-ack: ${err.message}`);
        }
      });
    }

    return changed;
  }

  list(filters = {}) {
    this.sweep();
    const nowMs = this.nowProvider();
    const statusFilter = typeof filters.status === "string" ? filters.status.trim() : null;
    const priorityFilter = typeof filters.priority === "string" ? filters.priority.trim() : null;
    const includeExpired = filters.includeExpired === true || filters.includeExpired === "true";
    const includeScheduled =
      filters.includeScheduled === undefined
        ? true
        : filters.includeScheduled === true || filters.includeScheduled === "true";
    const includeAcknowledged =
      filters.includeAcknowledged === undefined
        ? true
        : filters.includeAcknowledged === true || filters.includeAcknowledged === "true";

    let enriched = Array.from(this.items.values()).map((item) => this.enrich(item, nowMs));

    if (statusFilter && statusFilter !== "all") {
      enriched = enriched.filter((item) => item.status === statusFilter);
    } else {
      enriched = enriched.filter((item) => {
        if (item.status === "expired" && !includeExpired) {
          return false;
        }
        if (item.status === "scheduled" && !includeScheduled) {
          return false;
        }
        if (item.status === "acknowledged" && !includeAcknowledged) {
          return false;
        }
        return true;
      });
    }

    if (priorityFilter && PRIORITIES.includes(priorityFilter)) {
      enriched = enriched.filter((item) => item.priority === priorityFilter);
    }

    return this.sortEnriched(enriched);
  }

  getById(id) {
    this.sweep();
    const item = this.items.get(id);
    if (!item) {
      return null;
    }
    return this.enrich(item, this.nowProvider());
  }

  async create(payload) {
    const nowMs = this.nowProvider();
    const validated = validateCreatePayload(payload, nowMs);
    const nowIso = new Date(nowMs).toISOString();

    this.evictIfNeeded(nowMs);

    const id = `ann_${crypto.randomUUID().slice(0, 12)}`;
    const record = {
      id,
      title: validated.title,
      message: validated.message,
      source: validated.source,
      priority: validated.priority,
      icon: validated.icon,
      startsAt: validated.startsAt,
      ttl: validated.ttl,
      expiresAt: validated.expiresAt,
      requiresAck: validated.requiresAck,
      ackTimeout: validated.ackTimeout,
      acknowledged: false,
      acknowledgedAt: null,
      acknowledgedBy: null,
      metadata: validated.metadata,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    this.items.set(id, record);
    this.lastStatusSnapshot.set(id, computeAnnouncementStatus(record, nowMs));
    await this.persistToDisk();

    return this.enrich(record, nowMs);
  }

  async update(id, payload) {
    const existing = this.items.get(id);
    if (!existing) {
      return null;
    }
    const nowMs = this.nowProvider();
    const patch = validatePatchPayload(payload, existing, nowMs);

    const updated = {
      ...existing,
      ...patch,
      updatedAt: new Date(nowMs).toISOString()
    };

    this.items.set(id, updated);
    this.lastStatusSnapshot.set(id, computeAnnouncementStatus(updated, nowMs));
    await this.persistToDisk();

    return this.enrich(updated, nowMs);
  }

  async acknowledge(id, payload) {
    const existing = this.items.get(id);
    if (!existing) {
      return null;
    }
    const { acknowledgedBy } = validateAckPayload(payload);
    const nowMs = this.nowProvider();
    const nowIso = new Date(nowMs).toISOString();

    existing.acknowledged = true;
    existing.acknowledgedAt = nowIso;
    existing.acknowledgedBy = acknowledgedBy || "rest-api";
    existing.updatedAt = nowIso;

    this.lastStatusSnapshot.set(id, computeAnnouncementStatus(existing, nowMs));
    await this.persistToDisk();

    return this.enrich(existing, nowMs);
  }

  async remove(id) {
    if (!this.items.has(id)) {
      return false;
    }
    this.items.delete(id);
    this.lastStatusSnapshot.delete(id);
    await this.persistToDisk();
    return true;
  }

  async clear(filters = {}) {
    const nowMs = this.nowProvider();
    const statusFilter = typeof filters.status === "string" ? filters.status.trim() : null;
    const priorityFilter = typeof filters.priority === "string" ? filters.priority.trim() : null;
    let removedCount = 0;

    for (const [id, item] of Array.from(this.items.entries())) {
      const status = computeAnnouncementStatus(item, nowMs);
      const matchesStatus = !statusFilter || statusFilter === "all" || status === statusFilter;
      const matchesPriority = !priorityFilter || item.priority === priorityFilter;
      if (matchesStatus && matchesPriority) {
        this.items.delete(id);
        this.lastStatusSnapshot.delete(id);
        removedCount += 1;
      }
    }

    if (removedCount > 0) {
      await this.persistToDisk();
    }

    return removedCount;
  }

  getStats() {
    this.sweep();
    const nowMs = this.nowProvider();
    const counts = {
      total: this.items.size,
      active: 0,
      scheduled: 0,
      acknowledged: 0,
      expired: 0,
      criticalActive: 0
    };

    for (const item of this.items.values()) {
      const status = computeAnnouncementStatus(item, nowMs);
      if (Object.prototype.hasOwnProperty.call(counts, status)) {
        counts[status] += 1;
      }
      if (status === "active" && item.priority === "critical") {
        counts.criticalActive += 1;
      }
    }

    return counts;
  }

  evictIfNeeded(nowMs) {
    if (this.items.size < this.maxStored) {
      return;
    }
    // Prefer evicting expired items first, then acknowledged, then oldest created
    const ordered = Array.from(this.items.values()).sort((a, b) => {
      const rank = (item) => {
        const st = computeAnnouncementStatus(item, nowMs);
        if (st === "expired") return 0;
        if (st === "acknowledged") return 1;
        return 2;
      };
      const rankDiff = rank(a) - rank(b);
      if (rankDiff !== 0) return rankDiff;
      return Date.parse(a.createdAt) - Date.parse(b.createdAt);
    });

    while (this.items.size >= this.maxStored && ordered.length > 0) {
      const victim = ordered.shift();
      this.items.delete(victim.id);
      this.lastStatusSnapshot.delete(victim.id);
    }
  }
}

module.exports = {
  AnnouncementStore,
  computeAnnouncementStatus
};
