"use strict";

const path = require("node:path");
const NodeHelper = require("node_helper");
const { AnnouncementStore } = require("./lib/announcementStore");
const { createAnnouncementsRouter } = require("./lib/restRouter");
const { sanitizeRoutePrefix } = require("./lib/validation");

let Log;
try {
  Log = require("logger");
} catch (_err) {
  Log = console;
}

module.exports = NodeHelper.create({
  start() {
    this.store = null;
    this.routerMounted = false;
    this.mountedPrefix = null;
    this.configuredApiKey = "";
    this.sweepTimer = null;
    this.initPromise = null;
    Log.info(`[${this.name}] node_helper started.`);
  },

  stop() {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  },

  async initializeWithConfig(clientConfig = {}) {
    if (this.initPromise) {
      await this.initPromise;
      this.updateRuntimeApiKey(clientConfig);
      this.broadcastState("sync");
      return;
    }

    this.initPromise = (async () => {
      this.updateRuntimeApiKey(clientConfig);

      const persistenceEnabled = clientConfig.persistenceEnabled !== false;
      const persistenceFile = clientConfig.persistenceFile || "data/announcements.json";
      const maxStored = Number.isInteger(clientConfig.maxStored) ? clientConfig.maxStored : 200;

      this.store = new AnnouncementStore({
        baseDir: path.resolve(__dirname),
        persistenceEnabled,
        persistenceFile,
        maxStored,
        logger: Log
      });

      await this.store.init();

      if (!this.routerMounted && this.expressApp) {
        const prefix = sanitizeRoutePrefix(clientConfig.routePrefix);
        const router = createAnnouncementsRouter({
          store: this.store,
          getApiKey: () => this.resolveApiKey(),
          logger: Log,
          onMutate: (eventType) => {
            this.broadcastState(eventType);
          }
        });

        this.expressApp.use(prefix, router);
        this.routerMounted = true;
        this.mountedPrefix = prefix;
        Log.info(`[${this.name}] REST API mounted at ${prefix}`);
      }

      if (!this.sweepTimer) {
        this.sweepTimer = setInterval(() => {
          if (!this.store) {
            return;
          }
          const changed = this.store.sweep();
          if (changed) {
            this.broadcastState("lifecycle");
          }
        }, 1000);
        if (typeof this.sweepTimer.unref === "function") {
          this.sweepTimer.unref();
        }
      }
    })();

    try {
      await this.initPromise;
      this.broadcastState("init");
    } catch (err) {
      this.initPromise = null;
      Log.error(`[${this.name}] Initialization failed: ${err.message}`);
      this.sendSocketNotification("MMM_REST_ANNOUNCEMENTS_ERROR", {
        message: err.message
      });
    }
  },

  updateRuntimeApiKey(clientConfig) {
    if (typeof clientConfig.apiKey === "string" && clientConfig.apiKey.trim().length > 0) {
      this.configuredApiKey = clientConfig.apiKey.trim();
    }
  },

  resolveApiKey() {
    if (process.env.MMM_REST_ANNOUNCEMENTS_API_KEY) {
      return process.env.MMM_REST_ANNOUNCEMENTS_API_KEY.trim();
    }
    return this.configuredApiKey || "";
  },

  broadcastState(reason) {
    if (!this.store) {
      return;
    }
    const announcements = this.store.list({
      includeExpired: false,
      includeScheduled: true,
      includeAcknowledged: true
    });
    this.sendSocketNotification("MMM_REST_ANNOUNCEMENTS_UPDATE", {
      reason,
      routePrefix: this.mountedPrefix,
      stats: this.store.getStats(),
      announcements
    });
  },

  async socketNotificationReceived(notification, payload) {
    if (notification === "MMM_REST_ANNOUNCEMENTS_INIT") {
      await this.initializeWithConfig(payload || {});
      return;
    }

    if (notification === "MMM_REST_ANNOUNCEMENTS_REFRESH") {
      if (this.store) {
        this.broadcastState("refresh");
      }
      return;
    }

    if (notification === "MMM_REST_ANNOUNCEMENTS_ACK") {
      if (this.store && payload && typeof payload.id === "string") {
        try {
          const updated = await this.store.acknowledge(payload.id, {
            acknowledgedBy: payload.acknowledgedBy || "mirror-client"
          });
          if (updated) {
            this.broadcastState("acknowledged");
          }
        } catch (err) {
          Log.error(`[${this.name}] Failed to acknowledge announcement: ${err.message}`);
        }
      }
    }
  }
});
