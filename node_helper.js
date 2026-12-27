"use strict";

const express = require("express");
const http = require("node:http");
const path = require("node:path");
const NodeHelper = require("node_helper");
const { createLogger } = require("./lib/logger");
const { MediaStore, DEFAULT_STORAGE_CAP_BYTES } = require("./lib/mediaStore");
const { AnnouncementService } = require("./lib/announcementStore");
const { createApiV1Router } = require("./lib/restRouter");
const { validateTimeZone } = require("./lib/cron");
const { normalizeApiTokens } = require("./lib/validation");

let CoreLog;
try {
  CoreLog = require("logger");
} catch {
  CoreLog = console;
}

const MONTHLY_GC_MS = 30 * 24 * 60 * 60 * 1000;
const HEARTBEAT_MS = 15 * 60 * 1000;

module.exports = NodeHelper.create({
  start() {
    this.logger = createLogger(CoreLog);
    this.httpServer = null;
    this.service = null;
    this.mediaStore = null;
    this.schedulerTimer = null;
    this.heartbeatTimer = null;
    this.gcTimer = null;
    this.initPromise = null;
    this.runtimeConfig = {
      apiPort: 8791,
      apiHost: "0.0.0.0",
      apiTokens: [],
      logLevel: "info",
      timeZone: "Europe/Berlin",
      storageCapBytes: DEFAULT_STORAGE_CAP_BYTES
    };
    this.logger.info("node_helper_started");
  },

  getActiveApiTokens() {
    return this.runtimeConfig.apiTokens;
  },

  stop() {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.gcTimer) {
      clearInterval(this.gcTimer);
      this.gcTimer = null;
    }
    if (this.service) {
      this.service.stop();
    }
    if (this.httpServer) {
      this.httpServer.close();
      this.httpServer = null;
    }
  },

  async initialize(clientConfig = {}) {
    if (this.initPromise) {
      await this.initPromise;
      this.broadcastOverview("sync");
      return;
    }

    this.initPromise = (async () => {
      const apiPort = Number(clientConfig.apiPort) || 8791;
      const apiHost =
        typeof clientConfig.apiHost === "string" && clientConfig.apiHost.trim()
          ? clientConfig.apiHost.trim()
          : "0.0.0.0";
      const apiTokens = normalizeApiTokens(clientConfig.apiTokens);
      const logLevel = typeof clientConfig.logLevel === "string" ? clientConfig.logLevel.trim() : "info";
      this.logger.setLevel(logLevel);
      const timeZone = validateTimeZone(clientConfig.timeZone || "Europe/Berlin");
      const storageCapBytes =
        Number.isFinite(Number(clientConfig.storageCapBytes)) && Number(clientConfig.storageCapBytes) > 0
          ? Number(clientConfig.storageCapBytes)
          : DEFAULT_STORAGE_CAP_BYTES;

      this.runtimeConfig = { apiPort, apiHost, apiTokens, logLevel, timeZone, storageCapBytes };

      const dataDir = path.resolve(__dirname, "data");
      this.mediaStore = new MediaStore({
        dataDir,
        storageCapBytes,
        logger: this.logger
      });

      this.service = new AnnouncementService({
        dataDir,
        timeZone,
        mediaStore: this.mediaStore,
        logger: this.logger,
        onPlaybackStart: (playback) => {
          this.sendSocketNotification("MMM_RESTANNOUNCEMENTS_PLAY", {
            playbackId: playback.playbackId,
            trigger: playback.trigger,
            startedAt: playback.startedAt,
            safetyEndsAt: playback.safetyEndsAt,
            apiBaseUrl: `http://127.0.0.1:${this.runtimeConfig.apiPort}/api/v1`,
            announcement: playback.announcement
          });
        },
        onPersistentChime: (chime) => {
          this.sendSocketNotification("MMM_RESTANNOUNCEMENTS_CHIME", {
            playbackId: chime.playbackId,
            trigger: chime.trigger,
            startedAt: chime.startedAt,
            apiBaseUrl: `http://127.0.0.1:${this.runtimeConfig.apiPort}/api/v1`,
            announcement: chime.announcement
          });
        },
        onStateChange: (reason) => {
          this.broadcastOverview(reason);
        }
      });

      await this.service.init();
      await this.startDedicatedApiServer();

      this.schedulerTimer = setInterval(() => {
        if (this.service) {
          this.service.evaluateDueMinute().catch((err) => {
            this.logger.error("scheduler_tick_error", { reason: err.message });
          });
        }
      }, 1000);
      if (typeof this.schedulerTimer.unref === "function") {
        this.schedulerTimer.unref();
      }

      this.heartbeatTimer = setInterval(() => {
        if (this.service) {
          this.service.logNextDueHeartbeat();
        }
      }, HEARTBEAT_MS);
      if (typeof this.heartbeatTimer.unref === "function") {
        this.heartbeatTimer.unref();
      }

      this.gcTimer = setInterval(() => {
        if (this.service) {
          this.service.runGarbageCollection().catch((err) => {
            this.logger.error("monthly_gc_failed", { reason: err.message });
          });
        }
      }, MONTHLY_GC_MS);
      if (typeof this.gcTimer.unref === "function") {
        this.gcTimer.unref();
      }
    })();

    try {
      await this.initPromise;
      this.broadcastOverview("init");
    } catch (err) {
      this.initPromise = null;
      this.logger.error("init_failed", { reason: err.message });
      this.sendSocketNotification("MMM_RESTANNOUNCEMENTS_ERROR", { message: err.message });
    }
  },

  async startDedicatedApiServer() {
    if (this.httpServer) return;

    const app = express();
    app.disable("x-powered-by");

    const apiRouter = createApiV1Router({
      service: this.service,
      mediaStore: this.mediaStore,
      getTokens: () => this.getActiveApiTokens(),
      getPublicConfig: () => ({
        apiPort: this.runtimeConfig.apiPort,
        timeZone: this.runtimeConfig.timeZone
      }),
      openApiPath: path.resolve(__dirname, "openapi.yaml"),
      logger: this.logger
    });

    app.use("/api/v1", apiRouter);
    app.get("/docs", (_req, res) => res.redirect(302, "/api/v1/docs"));

    await new Promise((resolve, reject) => {
      const server = http.createServer(app);
      server.once("error", reject);
      server.listen(this.runtimeConfig.apiPort, this.runtimeConfig.apiHost, () => {
        this.httpServer = server;
        this.logger.info("api_server_listening", {
          host: this.runtimeConfig.apiHost,
          port: this.runtimeConfig.apiPort,
          authConfigured: this.getActiveApiTokens().length > 0
        });
        resolve();
      });
    });
  },

  broadcastOverview(reason) {
    if (!this.service) return;
    const schedule = this.service.getSchedule(48);
    this.sendSocketNotification("MMM_RESTANNOUNCEMENTS_STATE", {
      reason,
      apiBaseUrl: `http://127.0.0.1:${this.runtimeConfig.apiPort}/api/v1`,
      schedule,
      activePersistent: schedule.activePersistent,
      announcements: this.service.listAnnouncements()
    });
  },

  async socketNotificationReceived(notification, payload) {
    if (notification === "MMM_RESTANNOUNCEMENTS_INIT") {
      await this.initialize(payload || {});
      return;
    }
    if (notification === "MMM_RESTANNOUNCEMENTS_REFRESH") {
      this.broadcastOverview("refresh");
      return;
    }
    if (notification === "MMM_RESTANNOUNCEMENTS_PLAYBACK_FINISHED" && payload) {
      if (this.service) {
        await this.service.finishPlayback(payload.playbackId, payload.reason || "completed");
      }
    }
  }
});
