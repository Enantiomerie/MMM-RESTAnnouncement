/* global Module, Log */

Module.register("MMM-RESTAnnouncements", {
  requiresVersion: "2.25.0",

  defaults: {
    // Namespaced REST endpoint mounted on MagicMirror² Express server
    routePrefix: "/MMM-RESTAnnouncements/api/v1",

    // Optional API key (leave empty to rely on MagicMirror² ipWhitelist or set MMM_REST_ANNOUNCEMENTS_API_KEY env var)
    apiKey: "",

    // Local JSON persistence inside the module folder
    persistenceEnabled: true,
    persistenceFile: "data/announcements.json",
    maxStored: 200,

    // Display, rotation, and filtering behavior
    maxVisible: 3,
    rotateInterval: 10000,
    hideAcknowledged: true,
    showIcons: true,
    showSource: true,
    showCountdown: true,
    showHeader: false,
    hideWhenEmpty: false,
    animationSpeed: 300,

    // Template hook for integrating custom skeleton layouts ("Rumpfdaten")
    templatePath: "MMM-RESTAnnouncements.njk",
    customClassName: ""
  },

  start() {
    Log.info(`[${this.name}] Starting module instance (${this.identifier})`);
    this.announcements = [];
    this.stats = {
      total: 0,
      active: 0,
      scheduled: 0,
      acknowledged: 0,
      expired: 0,
      criticalActive: 0
    };
    this.loaded = false;
    this.errorMessage = null;
    this.suspended = false;
    this.currentPage = 0;
    this.rotateTimer = null;
    this.countdownTimer = null;

    // Pass relevant backend settings to the singleton node_helper
    this.sendSocketNotification("MMM_REST_ANNOUNCEMENTS_INIT", {
      routePrefix: this.config.routePrefix,
      apiKey: this.config.apiKey,
      persistenceEnabled: this.config.persistenceEnabled,
      persistenceFile: this.config.persistenceFile,
      maxStored: this.config.maxStored
    });

    this.startTimers();
  },

  getStyles() {
    return [this.file("MMM-RESTAnnouncements.css"), "font-awesome.css"];
  },

  getTranslations() {
    return {
      de: "translations/de.json",
      en: "translations/en.json"
    };
  },

  getTemplate() {
    return this.config.templatePath || "MMM-RESTAnnouncements.njk";
  },

  /**
   * Builds the normalized View-Model passed into MMM-RESTAnnouncements.njk.
   * Designed as a stable contract so custom skeleton templates ("Rumpfdaten")
   * can bind directly to displayItems, pagination, stats, and metadata.
   */
  getTemplateData() {
    const nowMs = Date.now();
    const displayable = this.getDisplayableAnnouncements(nowMs);
    const maxVisible = Math.max(1, Number(this.config.maxVisible) || 3);
    const pageCount = Math.max(1, Math.ceil(displayable.length / maxVisible));

    if (this.currentPage >= pageCount) {
      this.currentPage = 0;
    }

    const startIndex = this.currentPage * maxVisible;
    const visibleItems = displayable.slice(startIndex, startIndex + maxVisible).map((item) => {
      const remainingSeconds = item.expiresAt
        ? Math.max(0, Math.ceil((Date.parse(item.expiresAt) - nowMs) / 1000))
        : null;

      return {
        ...item,
        remainingSeconds,
        remainingLabel: remainingSeconds !== null ? this.formatDuration(remainingSeconds) : null,
        priorityLabel: this.translate(`PRIORITY_${String(item.priority || "info").toUpperCase()}`),
        ackStatusLabel: item.acknowledged
          ? this.translate("STATUS_ACKNOWLEDGED")
          : item.requiresAck
            ? this.translate("STATUS_ACK_REQUIRED")
            : null
      };
    });

    return {
      loaded: this.loaded,
      suspended: this.suspended,
      errorMessage: this.errorMessage,
      config: this.config,
      stats: this.stats,
      hasCritical: visibleItems.some((item) => item.priority === "critical"),
      totalVisibleCount: displayable.length,
      visibleItems,
      pagination: {
        currentPage: this.currentPage + 1,
        pageCount,
        hasMultiplePages: pageCount > 1
      },
      strings: {
        loading: this.translate("LOADING"),
        empty: this.translate("NO_ANNOUNCEMENTS"),
        header: this.translate("HEADER_TITLE"),
        pageIndicator: this.translate("PAGE_INDICATOR", {
          current: this.currentPage + 1,
          total: pageCount
        })
      }
    };
  },

  getDisplayableAnnouncements(nowMs = Date.now()) {
    return this.announcements.filter((item) => {
      const startsAtMs = item.startsAt ? Date.parse(item.startsAt) : null;
      const expiresAtMs = item.expiresAt ? Date.parse(item.expiresAt) : null;

      if (startsAtMs !== null && nowMs < startsAtMs) {
        return false;
      }
      if (expiresAtMs !== null && nowMs >= expiresAtMs) {
        return false;
      }
      if (item.acknowledged && this.config.hideAcknowledged) {
        return false;
      }
      return true;
    });
  },

  formatDuration(totalSeconds) {
    if (totalSeconds <= 0) {
      return "0s";
    }
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (hours > 0) {
      return `${hours}h ${minutes}m`;
    }
    if (minutes > 0) {
      return `${minutes}m ${seconds}s`;
    }
    return `${seconds}s`;
  },

  startTimers() {
    this.stopTimers();

    const rotateMs = Number(this.config.rotateInterval) || 0;
    if (rotateMs >= 2000) {
      this.rotateTimer = setInterval(() => {
        if (this.suspended) {
          return;
        }
        const displayable = this.getDisplayableAnnouncements();
        const maxVisible = Math.max(1, Number(this.config.maxVisible) || 3);
        const pageCount = Math.ceil(displayable.length / maxVisible);
        if (pageCount > 1) {
          this.currentPage = (this.currentPage + 1) % pageCount;
          this.updateDom(this.config.animationSpeed);
        }
      }, rotateMs);
    }

    if (this.config.showCountdown) {
      this.countdownTimer = setInterval(() => {
        if (this.suspended) {
          return;
        }
        const hasTimedItem = this.getDisplayableAnnouncements().some((item) => Boolean(item.expiresAt));
        if (hasTimedItem) {
          this.updateDom(0);
        }
      }, 1000);
    }
  },

  stopTimers() {
    if (this.rotateTimer) {
      clearInterval(this.rotateTimer);
      this.rotateTimer = null;
    }
    if (this.countdownTimer) {
      clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    }
  },

  suspend() {
    this.suspended = true;
    this.stopTimers();
    Log.info(`[${this.name}] Suspended — paused rotation and countdown timers.`);
  },

  resume() {
    this.suspended = false;
    this.startTimers();
    this.sendSocketNotification("MMM_REST_ANNOUNCEMENTS_REFRESH");
    this.updateDom(this.config.animationSpeed);
    Log.info(`[${this.name}] Resumed — timers active and state refreshed.`);
  },

  notificationReceived(notification, payload) {
    if (notification === "REST_ANNOUNCEMENTS_REFRESH") {
      this.sendSocketNotification("MMM_REST_ANNOUNCEMENTS_REFRESH");
    } else if (notification === "REST_ANNOUNCEMENTS_ACK" && payload && payload.id) {
      this.sendSocketNotification("MMM_REST_ANNOUNCEMENTS_ACK", {
        id: payload.id,
        acknowledgedBy: payload.acknowledgedBy || "notification"
      });
    }
  },

  socketNotificationReceived(notification, payload) {
    if (notification === "MMM_REST_ANNOUNCEMENTS_UPDATE" && payload) {
      this.loaded = true;
      this.errorMessage = null;
      this.announcements = Array.isArray(payload.announcements) ? payload.announcements : [];
      this.stats = payload.stats || this.stats;

      const displayable = this.getDisplayableAnnouncements();
      const maxVisible = Math.max(1, Number(this.config.maxVisible) || 3);
      const pageCount = Math.max(1, Math.ceil(displayable.length / maxVisible));
      if (this.currentPage >= pageCount) {
        this.currentPage = 0;
      }

      this.updateDom(this.config.animationSpeed);
      return;
    }

    if (notification === "MMM_REST_ANNOUNCEMENTS_ERROR" && payload) {
      this.loaded = true;
      this.errorMessage = payload.message || "Unknown error";
      this.updateDom(this.config.animationSpeed);
    }
  }
});
