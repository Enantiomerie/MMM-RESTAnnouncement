"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { listCronOccurrences, matchesCronAt, parseCronExpression, validateTimeZone } = require("./cron");
const {
  validateCreateAnnouncement,
  validatePatchAnnouncement,
  validateMediaAttachmentCombination
} = require("./validation");

function computeEffectiveSafetyTimeoutSec(announcement) {
  const durationSec = announcement.durationSec || 15;
  const repeatCount = announcement.repeatCount || 1;
  const repeatGapTime = announcement.repeatGapTime ?? 500;
  const timedMedia = (announcement.media || []).find(
    (m) => m.kind === "audio" || m.kind === "video"
  );
  if (!timedMedia) {
    return durationSec + 3;
  }
  const clipSec = typeof timedMedia.durationSec === "number" ? timedMedia.durationSec : 10;
  const mediaTotalSec = Math.ceil(
    repeatCount * clipSec + Math.max(0, repeatCount - 1) * (repeatGapTime / 1000)
  );
  return Math.max(durationSec, mediaTotalSec) + 5;
}

class AnnouncementService {
  constructor(options = {}) {
    this.dataDir = path.resolve(options.dataDir || path.join(process.cwd(), "data"));
    this.announcementsFile = path.resolve(this.dataDir, "announcements.json");
    this.scheduleFile = path.resolve(this.dataDir, "schedule.json");
    this.timeZone = validateTimeZone(options.timeZone || "Europe/Berlin");
    this.mediaStore = options.mediaStore;
    this.logger = options.logger;
    this.nowProvider = typeof options.nowProvider === "function" ? options.nowProvider : () => Date.now();
    this.onPlaybackStart = typeof options.onPlaybackStart === "function" ? options.onPlaybackStart : null;
    this.onStateChange = typeof options.onStateChange === "function" ? options.onStateChange : null;

    this.announcements = new Map();
    // Schedule execution log: recent played/skipped occurrences (persisted in schedule.json)
    this.scheduleLog = [];
    this.lastProcessedMinuteKey = null;
    this.activePlayback = null;
    this.safetyTimer = null;
    this.writeQueue = Promise.resolve();
  }

  async init() {
    await fs.promises.mkdir(this.dataDir, { recursive: true });
    if (this.mediaStore) {
      await this.mediaStore.init();
    }
    await this.loadFromDisk();

    if (this.mediaStore) {
      await this.runGarbageCollection();
    }

    await this.resumeOnBoot();
    return this;
  }

  async loadFromDisk() {
    this.announcements.clear();
    this.scheduleLog = [];

    try {
      const raw = await fs.promises.readFile(this.announcementsFile, "utf8");
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed?.announcements) ? parsed.announcements : [];
      for (const ann of list) {
        if (ann && typeof ann.id === "string") {
          this.announcements.set(ann.id, ann);
        }
      }
    } catch (err) {
      if (err && err.code !== "ENOENT" && this.logger) {
        this.logger.error("announcements_load_failed", { reason: err.message });
      }
    }

    try {
      const raw = await fs.promises.readFile(this.scheduleFile, "utf8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.entries)) {
        this.scheduleLog = parsed.entries.slice(-300);
      }
      if (typeof parsed?.lastProcessedMinuteKey === "string") {
        this.lastProcessedMinuteKey = parsed.lastProcessedMinuteKey;
      }
    } catch (err) {
      if (err && err.code !== "ENOENT" && this.logger) {
        this.logger.error("schedule_load_failed", { reason: err.message });
      }
    }
  }

  async persistFileAtomically(filePath, dataObj) {
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(this.dataDir + path.sep)) {
      throw new Error("Persistence path escapes data directory.");
    }
    const serialized = JSON.stringify(dataObj, null, 2);

    this.writeQueue = this.writeQueue
      .catch(() => undefined)
      .then(async () => {
        await fs.promises.mkdir(this.dataDir, { recursive: true });
        const tmpFile = `${resolved}.${process.pid}.${Date.now()}.tmp`;
        await fs.promises.writeFile(tmpFile, serialized, { encoding: "utf8", mode: 0o600 });
        await fs.promises.rename(tmpFile, resolved);
      });

    return this.writeQueue;
  }

  async persistAnnouncements() {
    await this.persistFileAtomically(this.announcementsFile, {
      version: 1,
      updatedAt: new Date(this.nowProvider()).toISOString(),
      announcements: Array.from(this.announcements.values())
    });
  }

  async persistSchedule() {
    await this.persistFileAtomically(this.scheduleFile, {
      version: 1,
      timeZone: this.timeZone,
      updatedAt: new Date(this.nowProvider()).toISOString(),
      lastProcessedMinuteKey: this.lastProcessedMinuteKey,
      entries: this.scheduleLog.slice(-300)
    });
  }

  getReferencedSha256Set() {
    const refs = new Set();
    for (const ann of this.announcements.values()) {
      for (const m of ann.media || []) {
        if (m && typeof m.sha256 === "string") {
          refs.add(m.sha256);
        }
      }
    }
    return refs;
  }

  async runGarbageCollection() {
    if (!this.mediaStore) return { removedCount: 0, freedBytes: 0 };
    return this.mediaStore.garbageCollect(this.getReferencedSha256Set());
  }

  /**
   * Boot resume:
   * - Missed single-occurrence entries before the current minute are marked skipped (never played late).
   * - Any still-due entry within the current minute plays immediately.
   */
  async resumeOnBoot() {
    const nowMs = this.nowProvider();
    const currentMinuteStartMs = Math.floor(nowMs / 60000) * 60000;
    let skippedMissed = 0;

    for (const ann of this.announcements.values()) {
      if (!ann.enabled || !ann.scheduledAt) continue;
      if (ann.lastExecutedAt) continue;
      const schedMs = Date.parse(ann.scheduledAt);
      if (schedMs < currentMinuteStartMs) {
        this.recordScheduleOutcome(ann, ann.scheduledAt, "skipped", "missed_on_boot");
        ann.lastExecutedAt = new Date(nowMs).toISOString();
        ann.lastStatus = "skipped";
        skippedMissed += 1;
      }
    }

    if (skippedMissed > 0) {
      await this.persistAnnouncements();
      await this.persistSchedule();
    }

    if (this.logger) {
      this.logger.info("boot_resume_summary", {
        announcements: this.announcements.size,
        skippedMissed,
        timeZone: this.timeZone
      });
    }

    // Evaluate current minute right away in case an entry is still due
    await this.evaluateDueMinute(nowMs);
  }

  listAnnouncements() {
    return Array.from(this.announcements.values()).sort(
      (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)
    );
  }

  getAnnouncement(id) {
    return this.announcements.get(id) || null;
  }

  async createAnnouncement(payload) {
    const validated = validateCreateAnnouncement(payload);
    const nowIso = new Date(this.nowProvider()).toISOString();
    const id = crypto.randomUUID();

    const announcement = {
      id,
      title: validated.title,
      text: validated.text,
      scheduledAt: validated.scheduledAt,
      cron: validated.cron,
      durationSec: validated.durationSec,
      repeatCount: validated.repeatCount,
      repeatGapTime: validated.repeatGapTime, // Pause zwischen Wiederholungen in Millisekunden (ms)
      enabled: validated.enabled,
      media: [],
      lastStatus: validated.enabled ? "scheduled" : "disabled",
      lastExecutedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    this.announcements.set(id, announcement);
    await this.persistAnnouncements();

    if (this.logger) {
      this.logger.info("announcement_created", {
        announcementId: id,
        mode: announcement.cron ? "cron" : announcement.scheduledAt ? "single" : "manual"
      });
    }

    this.notifyStateChange("created");
    return announcement;
  }

  async updateAnnouncement(id, payload) {
    const existing = this.announcements.get(id);
    if (!existing) return null;

    const patch = validatePatchAnnouncement(payload, existing);
    const updated = {
      ...existing,
      ...patch,
      updatedAt: new Date(this.nowProvider()).toISOString()
    };

    if (Object.prototype.hasOwnProperty.call(patch, "scheduledAt") && patch.scheduledAt) {
      updated.lastExecutedAt = null;
      updated.lastStatus = updated.enabled ? "scheduled" : "disabled";
    } else if (Object.prototype.hasOwnProperty.call(patch, "enabled")) {
      if (!updated.enabled) {
        updated.lastStatus = "disabled";
      } else if (updated.lastStatus === "disabled") {
        updated.lastStatus = "scheduled";
      }
    }

    this.announcements.set(id, updated);
    await this.persistAnnouncements();

    if (this.logger) {
      this.logger.info("announcement_updated", {
        announcementId: id,
        enabled: updated.enabled
      });
    }

    this.notifyStateChange("updated");
    return updated;
  }

  async deleteAnnouncement(id) {
    if (!this.announcements.has(id)) return false;
    this.announcements.delete(id);
    await this.persistAnnouncements();

    if (this.logger) {
      this.logger.info("announcement_deleted", { announcementId: id });
    }

    this.notifyStateChange("deleted");
    return true;
  }

  async attachMedia(id, buffer, originalName = null) {
    const existing = this.announcements.get(id);
    if (!existing) return null;
    if (!this.mediaStore) {
      throw new Error("MediaStore is not initialized.");
    }

    // Validate bytes & <=10s MP3/MP4 limit first, then check combination BEFORE storing
    const { inspectAndValidateMedia } = require("./mediaParser");
    const previewMeta = inspectAndValidateMedia(buffer);
    validateMediaAttachmentCombination(existing.media || [], previewMeta);

    const stored = await this.mediaStore.storeBuffer(buffer, originalName);
    const record = {
      sha256: stored.sha256,
      ext: stored.ext,
      mimeType: stored.mimeType,
      kind: stored.kind,
      sizeBytes: stored.sizeBytes,
      durationSec: stored.durationSec,
      originalName: stored.originalName,
      attachedAt: new Date(this.nowProvider()).toISOString()
    };

    existing.media = [...(existing.media || []), record];
    existing.updatedAt = record.attachedAt;
    await this.persistAnnouncements();

    if (this.logger) {
      this.logger.info("media_attached", {
        announcementId: id,
        kind: record.kind,
        ext: record.ext,
        durationSec: record.durationSec,
        deduplicated: stored.deduplicated
      });
    }

    this.notifyStateChange("media_attached");
    return { announcement: existing, media: record, deduplicated: stored.deduplicated };
  }

  async detachMedia(id, sha256) {
    const existing = this.announcements.get(id);
    if (!existing) return null;
    const before = (existing.media || []).length;
    existing.media = (existing.media || []).filter((m) => m.sha256 !== sha256);
    if (existing.media.length === before) return false;
    existing.updatedAt = new Date(this.nowProvider()).toISOString();
    await this.persistAnnouncements();
    this.notifyStateChange("media_detached");
    return existing;
  }

  /**
   * Instant play (POST /api/v1/announcements/:id/play):
   * Highest priority — preempts any active playback immediately.
   */
  async playNow(id) {
    const announcement = this.announcements.get(id);
    if (!announcement) return null;

    const preemptedId = this.activePlayback ? this.activePlayback.announcementId : null;
    this.startPlaybackInternal(announcement, "instant", preemptedId);
    return {
      announcement,
      playback: this.activePlayback
    };
  }

  startPlaybackInternal(announcement, trigger, preemptedId = null) {
    if (this.safetyTimer) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = null;
    }

    const nowMs = this.nowProvider();
    const nowIso = new Date(nowMs).toISOString();
    const playbackId = crypto.randomUUID();
    const safetyTimeoutSec = computeEffectiveSafetyTimeoutSec(announcement);

    this.activePlayback = {
      playbackId,
      announcementId: announcement.id,
      trigger,
      startedAt: nowIso,
      safetyEndsAt: new Date(nowMs + safetyTimeoutSec * 1000).toISOString(),
      safetyTimeoutSec,
      announcement
    };

    announcement.lastStatus = "playing";
    announcement.lastExecutedAt = nowIso;

    if (this.logger) {
      this.logger.info("playback_started", {
        announcementId: announcement.id,
        playbackId,
        trigger,
        preemptedId,
        repeatCount: announcement.repeatCount,
        durationSec: announcement.durationSec
      });
    }

    this.safetyTimer = setTimeout(() => {
      if (this.activePlayback && this.activePlayback.playbackId === playbackId) {
        if (this.logger) {
          this.logger.warn("playback_safety_timeout", {
            announcementId: announcement.id,
            playbackId
          });
        }
        this.finishPlayback(playbackId, "safety_timeout").catch(() => undefined);
      }
    }, safetyTimeoutSec * 1000);
    if (typeof this.safetyTimer.unref === "function") {
      this.safetyTimer.unref();
    }

    if (this.onPlaybackStart) {
      this.onPlaybackStart(this.activePlayback);
    }
    this.notifyStateChange("playback_started");
  }

  async finishPlayback(playbackId, reason = "completed") {
    if (!this.activePlayback) return false;
    if (playbackId && this.activePlayback.playbackId !== playbackId) {
      return false;
    }

    const finished = this.activePlayback;
    this.activePlayback = null;
    if (this.safetyTimer) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = null;
    }

    const ann = this.announcements.get(finished.announcementId);
    if (ann) {
      ann.lastStatus = "played";
      this.recordScheduleOutcome(ann, finished.startedAt, "played", reason);
      await this.persistAnnouncements();
      await this.persistSchedule();
    }

    if (this.logger) {
      this.logger.info("playback_finished", {
        announcementId: finished.announcementId,
        playbackId: finished.playbackId,
        reason
      });
    }

    this.notifyStateChange("playback_finished");
    return true;
  }

  recordScheduleOutcome(announcement, dueAtIso, status, reason) {
    this.scheduleLog.push({
      id: crypto.randomUUID(),
      announcementId: announcement.id,
      title:
        announcement.title ||
        announcement.text?.slice(0, 60) ||
        announcement.media?.[0]?.originalName ||
        "Announcement",
      triggerType: announcement.cron ? "series" : announcement.scheduledAt ? "single" : "instant",
      dueAt: dueAtIso,
      status,
      reason,
      recordedAt: new Date(this.nowProvider()).toISOString()
    });
    if (this.scheduleLog.length > 300) {
      this.scheduleLog = this.scheduleLog.slice(-300);
    }
  }

  /**
   * Evaluates announcements due in the current minute (timezone-aware).
   * - Slot busy -> dropped & logged as warn.
   * - Same-minute collision -> oldest createdAt wins, rest dropped & logged as warn.
   */
  async evaluateDueMinute(nowMs = this.nowProvider()) {
    const minuteStartMs = Math.floor(nowMs / 60000) * 60000;
    const minuteKey = new Date(minuteStartMs).toISOString().slice(0, 16);

    if (this.lastProcessedMinuteKey === minuteKey) {
      return;
    }
    this.lastProcessedMinuteKey = minuteKey;

    const dueCandidates = [];

    for (const ann of this.announcements.values()) {
      if (!ann.enabled) continue;

      if (ann.scheduledAt) {
        const schedMinuteMs = Math.floor(Date.parse(ann.scheduledAt) / 60000) * 60000;
        if (schedMinuteMs === minuteStartMs && !ann.lastExecutedAt) {
          dueCandidates.push({ announcement: ann, dueAtIso: ann.scheduledAt });
        }
      } else if (ann.cron) {
        try {
          const parsed = parseCronExpression(ann.cron);
          if (matchesCronAt(parsed, minuteStartMs, this.timeZone)) {
            dueCandidates.push({
              announcement: ann,
              dueAtIso: new Date(minuteStartMs).toISOString()
            });
          }
        } catch (err) {
          if (this.logger) {
            this.logger.error("cron_eval_failed", {
              announcementId: ann.id,
              reason: err.message
            });
          }
        }
      }
    }

    if (this.logger) {
      this.logger.debug("scheduler_minute_tick", {
        minuteKey,
        dueCount: dueCandidates.length,
        slotBusy: Boolean(this.activePlayback)
      });
    }

    if (dueCandidates.length === 0) {
      await this.persistSchedule();
      return;
    }

    // Deterministic winner: oldest createdAt first
    dueCandidates.sort(
      (a, b) => Date.parse(a.announcement.createdAt) - Date.parse(b.announcement.createdAt)
    );

    if (this.activePlayback) {
      for (const entry of dueCandidates) {
        entry.announcement.lastStatus = "skipped";
        if (entry.announcement.scheduledAt) {
          entry.announcement.lastExecutedAt = new Date(nowMs).toISOString();
        }
        this.recordScheduleOutcome(entry.announcement, entry.dueAtIso, "skipped", "slot_busy");
        if (this.logger) {
          this.logger.warn("occurrence_dropped_slot_busy", {
            announcementId: entry.announcement.id,
            activeAnnouncementId: this.activePlayback.announcementId,
            dueAt: entry.dueAtIso
          });
        }
      }
      await this.persistAnnouncements();
      await this.persistSchedule();
      this.notifyStateChange("dropped_slot_busy");
      return;
    }

    const [winner, ...losers] = dueCandidates;
    for (const loser of losers) {
      loser.announcement.lastStatus = "skipped";
      if (loser.announcement.scheduledAt) {
        loser.announcement.lastExecutedAt = new Date(nowMs).toISOString();
      }
      this.recordScheduleOutcome(loser.announcement, loser.dueAtIso, "skipped", "minute_collision");
      if (this.logger) {
        this.logger.warn("occurrence_dropped_collision", {
          announcementId: loser.announcement.id,
          winnerAnnouncementId: winner.announcement.id,
          dueAt: loser.dueAtIso
        });
      }
    }

    this.startPlaybackInternal(winner.announcement, winner.announcement.cron ? "cron" : "scheduled");
    await this.persistAnnouncements();
    await this.persistSchedule();
  }

  /**
   * Builds upcoming + recent schedule view for GET /api/v1/schedule?hours=24 and the 1-line Mirror grid.
   */
  getSchedule(hours = 24) {
    const safeHours = Math.min(168, Math.max(1, Number(hours) || 24));
    const nowMs = this.nowProvider();
    const horizonMs = nowMs + safeHours * 3600 * 1000;
    const upcoming = [];

    for (const ann of this.announcements.values()) {
      const mediaKinds = (ann.media || []).map((m) => m.kind);
      const baseMeta = {
        announcementId: ann.id,
        title:
          ann.title ||
          ann.text?.slice(0, 60) ||
          ann.media?.[0]?.originalName ||
          "Announcement",
        text: ann.text,
        triggerType: ann.cron ? "series" : ann.scheduledAt ? "single" : "manual",
        repeatCount: ann.repeatCount,
        repeatGapTime: ann.repeatGapTime,
        durationSec: ann.durationSec,
        mediaKinds,
        enabled: ann.enabled
      };

      if (!ann.enabled) {
        upcoming.push({
          ...baseMeta,
          dueAt: ann.scheduledAt || null,
          status: "disabled"
        });
        continue;
      }

      if (this.activePlayback && this.activePlayback.announcementId === ann.id) {
        upcoming.push({
          ...baseMeta,
          dueAt: this.activePlayback.startedAt,
          status: "playing"
        });
      }

      if (ann.scheduledAt && !ann.lastExecutedAt) {
        const schedMs = Date.parse(ann.scheduledAt);
        if (schedMs >= nowMs - 60000 && schedMs <= horizonMs) {
          upcoming.push({
            ...baseMeta,
            dueAt: ann.scheduledAt,
            status: "scheduled"
          });
        }
      } else if (ann.cron) {
        try {
          const occurrences = listCronOccurrences(ann.cron, nowMs, horizonMs, this.timeZone, 12);
          for (const occMs of occurrences) {
            upcoming.push({
              ...baseMeta,
              dueAt: new Date(occMs).toISOString(),
              status: "scheduled"
            });
          }
        } catch {
          // Ignore malformed cron
        }
      }
    }

    upcoming.sort((a, b) => {
      if (a.status === "playing" && b.status !== "playing") return -1;
      if (b.status === "playing" && a.status !== "playing") return 1;
      if (a.status === "disabled" && b.status !== "disabled") return 1;
      if (b.status === "disabled" && a.status !== "disabled") return -1;
      const aTime = a.dueAt ? Date.parse(a.dueAt) : Number.MAX_SAFE_INTEGER;
      const bTime = b.dueAt ? Date.parse(b.dueAt) : Number.MAX_SAFE_INTEGER;
      return aTime - bTime;
    });

    const recentCutoffMs = nowMs - safeHours * 3600 * 1000;
    const recentHistory = this.scheduleLog
      .filter((entry) => Date.parse(entry.recordedAt) >= recentCutoffMs)
      .slice()
      .reverse();

    return {
      timeZone: this.timeZone,
      hours: safeHours,
      generatedAt: new Date(nowMs).toISOString(),
      activePlayback: this.activePlayback
        ? {
            playbackId: this.activePlayback.playbackId,
            announcementId: this.activePlayback.announcementId,
            trigger: this.activePlayback.trigger,
            startedAt: this.activePlayback.startedAt,
            safetyEndsAt: this.activePlayback.safetyEndsAt
          }
        : null,
      upcoming,
      recentHistory
    };
  }

  logNextDueHeartbeat() {
    if (!this.logger) return;
    const sched = this.getSchedule(24);
    const next = sched.upcoming.find((u) => u.status === "scheduled");
    this.logger.info("scheduler_heartbeat", {
      nextAnnouncementId: next ? next.announcementId : "none",
      nextDueAt: next ? next.dueAt : "none",
      upcoming24h: sched.upcoming.filter((u) => u.status === "scheduled").length
    });
  }

  async exportSnapshot() {
    const usageBytes = this.mediaStore ? await this.mediaStore.getUsageBytes() : 0;
    return {
      exportedAt: new Date(this.nowProvider()).toISOString(),
      version: 1,
      timeZone: this.timeZone,
      storage: {
        usedBytes: usageBytes,
        storageCapBytes: this.mediaStore ? this.mediaStore.storageCapBytes : 0
      },
      announcements: this.listAnnouncements(),
      scheduleHistory: this.scheduleLog
    };
  }

  notifyStateChange(reason) {
    if (this.onStateChange) {
      this.onStateChange(reason);
    }
  }

  stop() {
    if (this.safetyTimer) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = null;
    }
  }
}

module.exports = {
  AnnouncementService,
  computeEffectiveSafetyTimeoutSec
};
