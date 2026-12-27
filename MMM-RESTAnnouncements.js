/* global Module, Log */

Module.register("MMM-RESTAnnouncements", {
  requiresVersion: "2.38.0",

  defaults: {
    // Dedicated backend REST server port (separate from MagicMirror² :8080)
    apiPort: 8791,
    apiHost: "0.0.0.0",
    // List of allowed Bearer tokens for /api/v1/* (fail-closed HTTP 401 when empty)
    apiTokens: [],
    // Optional backend log level ("info" | "debug")
    logLevel: "info",
    // Timezone used for Cron evaluation (never falls back blindly to Pi system clock)
    timeZone: "Europe/Berlin",
    // Hard media storage cap in bytes (default 500 MB; 507 when full, never evicts)
    storageCapBytes: 500 * 1024 * 1024,

    // Compact 1-line CSS Grid overview in the configured MagicMirror² region
    showOverview: true,
    overviewLimit: 6,
    overviewHorizonHours: 24,
    showCompleted: true,
    showSkipped: true,
    showDisabled: false,

    // Fullscreen Overlay (Layer 3 only — no background layer)
    overlayBlur: true,
    monochromeOverview: false,
    animationSpeed: 250
  },

  start() {
    Log.info(`[${this.name}] Starting module instance (${this.identifier})`);
    this.loaded = false;
    this.errorMessage = null;
    this.suspended = false;
    this.schedule = null;
    this.announcements = [];
    this.apiBaseUrl = `http://127.0.0.1:${this.config.apiPort}/api/v1`;

    // Active Layer-3 fullscreen playback handles (never rebuilt on repeatCount iterations)
    this.overlayRoot = null;
    this.activePlayback = null;
    this.minDurationTimer = null;
    this.repeatGapTimer = null;
    this.textProgressRaf = null;
    this.activeMediaEl = null;

    this.sendSocketNotification("MMM_RESTANNOUNCEMENTS_INIT", {
      apiPort: this.config.apiPort,
      apiHost: this.config.apiHost,
      apiTokens: this.config.apiTokens,
      logLevel: this.config.logLevel,
      timeZone: this.config.timeZone,
      storageCapBytes: this.config.storageCapBytes
    });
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
    return "MMM-RESTAnnouncements.njk";
  },

  getTemplateData() {
    const rows = this.buildOverviewRows();
    const safeConfig = { ...this.config };
    delete safeConfig.apiTokens;
    return {
      loaded: this.loaded,
      errorMessage: this.errorMessage,
      config: safeConfig,
      rows,
      strings: {
        loading: this.translate("LOADING"),
        empty: this.translate("NO_ANNOUNCEMENTS")
      }
    };
  },

  buildOverviewRows() {
    if (!this.config.showOverview || !this.schedule) {
      return [];
    }

    const rows = [];
    const limit = Math.max(1, Number(this.config.overviewLimit) || 6);
    const upcoming = Array.isArray(this.schedule.upcoming) ? this.schedule.upcoming : [];
    const history = Array.isArray(this.schedule.recentHistory) ? this.schedule.recentHistory : [];

    for (const entry of upcoming) {
      if (entry.status === "disabled" && !this.config.showDisabled) continue;
      rows.push(this.formatOverviewRow(entry));
    }

    for (const hist of history) {
      if (hist.status === "played" && !this.config.showCompleted) continue;
      if (hist.status === "skipped" && !this.config.showSkipped) continue;
      rows.push(
        this.formatOverviewRow({
          ...hist,
          mediaKinds: [],
          repeatCount: 1
        })
      );
    }

    return rows.slice(0, limit);
  },

  formatOverviewRow(entry) {
    const typeIcon =
      entry.triggerType === "series"
        ? "fa-solid fa-repeat"
        : entry.triggerType === "instant"
          ? "fa-solid fa-bolt"
          : "fa-regular fa-calendar";

    const statusIconMap = {
      playing: "fa-solid fa-play",
      scheduled: "fa-regular fa-clock",
      played: "fa-solid fa-check",
      skipped: "fa-solid fa-forward-step",
      disabled: "fa-regular fa-eye-slash"
    };

    const timeLabel = entry.dueAt ? this.formatTime(entry.dueAt) : "—";
    const kinds = Array.isArray(entry.mediaKinds) ? entry.mediaKinds : [];

    return {
      key: `${entry.announcementId}-${entry.dueAt || entry.status}`,
      title: entry.title || this.translate("UNTITLED"),
      timeLabel,
      status: entry.status || "scheduled",
      typeIcon,
      statusIcon: statusIconMap[entry.status] || "fa-regular fa-clock",
      hasAudio: kinds.includes("audio"),
      hasVideo: kinds.includes("video"),
      hasImage: kinds.includes("image"),
      repeatLabel: entry.repeatCount > 1 ? `${entry.repeatCount}×` : null,
      dimmed: entry.status === "played" || entry.status === "skipped" || entry.status === "disabled"
    };
  },

  formatTime(isoString) {
    try {
      return new Intl.DateTimeFormat("de-DE", {
        timeZone: this.config.timeZone || "Europe/Berlin",
        hour: "2-digit",
        minute: "2-digit"
      }).format(new Date(isoString));
    } catch {
      return isoString.slice(11, 16);
    }
  },

  formatClipSeconds(seconds) {
    const safe = Math.max(0, Math.floor(Number(seconds) || 0));
    const mins = Math.floor(safe / 60);
    const secs = safe % 60;
    return `${mins}:${String(secs).padStart(2, "0")}`;
  },

  suspend() {
    this.suspended = true;
    this.teardownActiveOverlay(false);
    Log.info(`[${this.name}] Suspended.`);
  },

  resume() {
    this.suspended = false;
    this.sendSocketNotification("MMM_RESTANNOUNCEMENTS_REFRESH");
    Log.info(`[${this.name}] Resumed.`);
  },

  socketNotificationReceived(notification, payload) {
    if (notification === "MMM_RESTANNOUNCEMENTS_STATE" && payload) {
      this.loaded = true;
      this.errorMessage = null;
      this.schedule = payload.schedule || null;
      this.announcements = Array.isArray(payload.announcements) ? payload.announcements : [];
      if (payload.apiBaseUrl) {
        this.apiBaseUrl = payload.apiBaseUrl;
      }
      this.updateDom(this.config.animationSpeed);
      return;
    }

    if (notification === "MMM_RESTANNOUNCEMENTS_PLAY" && payload && payload.announcement) {
      if (this.suspended) return;
      if (payload.apiBaseUrl) {
        this.apiBaseUrl = payload.apiBaseUrl;
      }
      this.startFullscreenPlayback(payload);
      return;
    }

    if (notification === "MMM_RESTANNOUNCEMENTS_ERROR" && payload) {
      this.loaded = true;
      this.errorMessage = payload.message || "Error";
      this.updateDom(this.config.animationSpeed);
    }
  },

  ensureOverlayRoot() {
    if (this.overlayRoot && document.body.contains(this.overlayRoot)) {
      return this.overlayRoot;
    }
    const existing = document.getElementById("mmm-restann-overlay");
    if (existing) {
      this.overlayRoot = existing;
      return existing;
    }
    const root = document.createElement("div");
    root.id = "mmm-restann-overlay";
    root.className = "mmm-restann-overlay";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-live", "assertive");
    document.body.appendChild(root);
    this.overlayRoot = root;
    return root;
  },

  /**
   * Renders the Layer-3 fullscreen announcement ONCE.
   * Repeat cycles (repeatCount + repeatGapTime ms) reuse the exact same DOM
   * and only update the SVG progress ring stroke-dashoffset + counter text.
   */
  startFullscreenPlayback(payload) {
    // Preempt any running announcement immediately
    this.teardownActiveOverlay(false);

    const ann = payload.announcement;
    const playbackId = payload.playbackId;
    const repeatCount = Math.max(1, Number(ann.repeatCount) || 1);
    const repeatGapTime = Math.max(0, Number(ann.repeatGapTime ?? 500)); // ms
    const durationSec = Math.max(1, Number(ann.durationSec) || 15);

    const media = Array.isArray(ann.media) ? ann.media : [];
    const imageMedia = media.find((m) => m.kind === "image") || null;
    const audioMedia = media.find((m) => m.kind === "audio") || null;
    const videoMedia = media.find((m) => m.kind === "video") || null;
    const hasText = Boolean(ann.title || ann.text);

    const mediaUrl = (m) =>
      `${this.apiBaseUrl}/announcements/${encodeURIComponent(ann.id)}/media/${encodeURIComponent(m.sha256)}`;

    const root = this.ensureOverlayRoot();
    root.replaceChildren();
    root.classList.toggle("mmm-restann-overlay-blur", Boolean(this.config.overlayBlur));

    const stage = document.createElement("div");
    stage.className = "mmm-restann-stage";

    // Build layout depending on allowed combination
    if (videoMedia) {
      stage.classList.add(hasText ? "mmm-restann-layout-text-video" : "mmm-restann-layout-video-only");
      if (hasText) {
        stage.appendChild(this.createTextBlock(ann, true));
      }
      const videoEl = document.createElement("video");
      videoEl.className = "mmm-restann-video";
      videoEl.src = mediaUrl(videoMedia);
      videoEl.playsInline = true;
      videoEl.autoplay = false;
      videoEl.controls = false;
      stage.appendChild(videoEl);
      this.activeMediaEl = videoEl;
    } else if (imageMedia) {
      stage.classList.add("mmm-restann-layout-image");
      if (hasText) {
        stage.appendChild(this.createTextBlock(ann, true));
      }
      const imgEl = document.createElement("img");
      imgEl.className = "mmm-restann-image";
      imgEl.src = mediaUrl(imageMedia);
      imgEl.alt = ann.title || "Announcement";
      stage.appendChild(imgEl);

      if (audioMedia) {
        const audioEl = document.createElement("audio");
        audioEl.src = mediaUrl(audioMedia);
        audioEl.controls = false;
        stage.appendChild(audioEl);
        this.activeMediaEl = audioEl;
      }
    } else if (audioMedia && !hasText) {
      stage.classList.add("mmm-restann-layout-audio-only");
      const iconWrap = document.createElement("div");
      iconWrap.className = "mmm-restann-audio-hero";
      const iconEl = document.createElement("i");
      iconEl.className = "fa-solid fa-volume-high";
      iconWrap.appendChild(iconEl);
      stage.appendChild(iconWrap);

      const labelEl = document.createElement("div");
      labelEl.className = "mmm-restann-audio-label";
      labelEl.textContent = this.translate("AUDIO_ANNOUNCEMENT");
      stage.appendChild(labelEl);

      const audioEl = document.createElement("audio");
      audioEl.src = mediaUrl(audioMedia);
      audioEl.controls = false;
      stage.appendChild(audioEl);
      this.activeMediaEl = audioEl;
    } else {
      stage.classList.add("mmm-restann-layout-text");
      stage.appendChild(this.createTextBlock(ann, false));
      if (audioMedia) {
        const audioEl = document.createElement("audio");
        audioEl.src = mediaUrl(audioMedia);
        audioEl.controls = false;
        stage.appendChild(audioEl);
        this.activeMediaEl = audioEl;
      }
    }

    // Compact SVG Radial Progress Ring HUD (always visible, zero DOM rebuild on repeats)
    const hud = this.createProgressRingHud({
      repeatCount,
      hasAudio: Boolean(audioMedia),
      hasVideo: Boolean(videoMedia)
    });
    root.appendChild(stage);
    root.appendChild(hud.container);

    // Trigger smooth compositor fade-in
    root.classList.add("mmm-restann-visible");

    const state = {
      playbackId,
      currentIteration: 1,
      repeatCount,
      repeatGapTime,
      durationSec,
      startedMs: Date.now(),
      mediaCompleted: !this.activeMediaEl,
      minDurationReached: false
    };
    this.activePlayback = state;

    const tryComplete = () => {
      if (this.activePlayback !== state) return;
      if (state.mediaCompleted && state.minDurationReached) {
        this.teardownActiveOverlay(true, playbackId);
      }
    };

    // Variant A: Minimum display duration timer
    this.minDurationTimer = window.setTimeout(() => {
      state.minDurationReached = true;
      tryComplete();
    }, durationSec * 1000);

    // If timed media (MP3 or MP4) is attached, drive ring + repeat cycles via DOM events
    if (this.activeMediaEl) {
      const mediaEl = this.activeMediaEl;
      const fallbackDuration = (audioMedia || videoMedia)?.durationSec || durationSec;

      const updateMediaHud = () => {
        if (this.activePlayback !== state) return;
        const total =
          Number.isFinite(mediaEl.duration) && mediaEl.duration > 0
            ? mediaEl.duration
            : fallbackDuration;
        const current = Math.min(total, mediaEl.currentTime || 0);
        const fraction = total > 0 ? current / total : 0;
        hud.setProgress(fraction, `${this.formatClipSeconds(current)} / ${this.formatClipSeconds(total)}`);
      };

      mediaEl.addEventListener("timeupdate", updateMediaHud);
      mediaEl.addEventListener("loadedmetadata", updateMediaHud);

      mediaEl.addEventListener("ended", () => {
        if (this.activePlayback !== state) return;
        hud.setProgress(
          1,
          `${this.formatClipSeconds(mediaEl.duration || fallbackDuration)} / ${this.formatClipSeconds(
            mediaEl.duration || fallbackDuration
          )}`
        );

        if (state.currentIteration < state.repeatCount) {
          this.repeatGapTimer = window.setTimeout(() => {
            if (this.activePlayback !== state) return;
            state.currentIteration += 1;
            hud.setRepeat(state.currentIteration, state.repeatCount);
            mediaEl.currentTime = 0;
            mediaEl.play().catch((err) => {
              Log.error(`[${this.name}] Media repeat play failed: ${err.message}`);
              state.mediaCompleted = true;
              tryComplete();
            });
          }, state.repeatGapTime);
        } else {
          state.mediaCompleted = true;
          tryComplete();
        }
      });

      mediaEl.addEventListener("error", () => {
        Log.error(`[${this.name}] Media playback error for announcement ${ann.id}`);
        state.mediaCompleted = true;
        tryComplete();
      });

      hud.setRepeat(1, repeatCount);
      hud.setProgress(0, `0:00 / ${this.formatClipSeconds(fallbackDuration)}`);
      mediaEl.play().catch((err) => {
        Log.error(`[${this.name}] Media autoplay failed: ${err.message}`);
        state.mediaCompleted = true;
        tryComplete();
      });
    } else {
      // Text / Image-only announcement: smoothly animate circular ring over durationSec
      const tick = () => {
        if (this.activePlayback !== state) return;
        const elapsedSec = (Date.now() - state.startedMs) / 1000;
        const fraction = Math.min(1, elapsedSec / durationSec);
        hud.setProgress(
          fraction,
          `${this.formatClipSeconds(Math.min(durationSec, elapsedSec))} / ${this.formatClipSeconds(
            durationSec
          )}`
        );
        if (fraction < 1) {
          this.textProgressRaf = window.requestAnimationFrame(tick);
        }
      };
      this.textProgressRaf = window.requestAnimationFrame(tick);
    }
  },

  createTextBlock(ann, compact) {
    const wrap = document.createElement("div");
    wrap.className = compact ? "mmm-restann-text-block mmm-restann-text-compact" : "mmm-restann-text-block";

    if (ann.title) {
      const h = document.createElement("div");
      h.className = "mmm-restann-overlay-title";
      h.textContent = ann.title;
      wrap.appendChild(h);
    }
    if (ann.text) {
      const p = document.createElement("div");
      p.className = "mmm-restann-overlay-text";
      p.textContent = ann.text;
      wrap.appendChild(p);
    }
    return wrap;
  },

  createProgressRingHud({ repeatCount, hasAudio, hasVideo }) {
    const SVG_NS = "http://www.w3.org/2000/svg";
    const radius = 22;
    const circumference = 2 * Math.PI * radius;

    const container = document.createElement("div");
    container.className = "mmm-restann-progress-hud";

    const svgWrap = document.createElement("div");
    svgWrap.className = "mmm-restann-ring-wrap";

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 56 56");
    svg.setAttribute("class", "mmm-restann-ring-svg");

    const bgCircle = document.createElementNS(SVG_NS, "circle");
    bgCircle.setAttribute("cx", "28");
    bgCircle.setAttribute("cy", "28");
    bgCircle.setAttribute("r", String(radius));
    bgCircle.setAttribute("class", "mmm-restann-ring-track");

    const fgCircle = document.createElementNS(SVG_NS, "circle");
    fgCircle.setAttribute("cx", "28");
    fgCircle.setAttribute("cy", "28");
    fgCircle.setAttribute("r", String(radius));
    fgCircle.setAttribute("class", "mmm-restann-ring-fill");
    fgCircle.style.strokeDasharray = `${circumference}`;
    fgCircle.style.strokeDashoffset = `${circumference}`;

    svg.appendChild(bgCircle);
    svg.appendChild(fgCircle);
    svgWrap.appendChild(svg);

    const centerEl = document.createElement("div");
    centerEl.className = "mmm-restann-ring-center";
    if (repeatCount > 1) {
      centerEl.textContent = `1/${repeatCount}`;
    } else if (hasAudio) {
      const i = document.createElement("i");
      i.className = "fa-solid fa-volume-high";
      centerEl.appendChild(i);
    } else if (hasVideo) {
      const i = document.createElement("i");
      i.className = "fa-solid fa-film";
      centerEl.appendChild(i);
    } else {
      const i = document.createElement("i");
      i.className = "fa-regular fa-clock";
      centerEl.appendChild(i);
    }
    svgWrap.appendChild(centerEl);

    const timeEl = document.createElement("div");
    timeEl.className = "mmm-restann-ring-time";
    timeEl.textContent = "0:00";

    container.appendChild(svgWrap);
    container.appendChild(timeEl);

    return {
      container,
      setProgress(fraction, timeLabel) {
        const clamped = Math.max(0, Math.min(1, fraction));
        fgCircle.style.strokeDashoffset = `${circumference * (1 - clamped)}`;
        timeEl.textContent = timeLabel;
      },
      setRepeat(current, total) {
        if (total > 1) {
          centerEl.textContent = `${current}/${total}`;
        }
      }
    };
  },

  teardownActiveOverlay(notifyBackend, playbackId = null) {
    if (this.minDurationTimer) {
      clearTimeout(this.minDurationTimer);
      this.minDurationTimer = null;
    }
    if (this.repeatGapTimer) {
      clearTimeout(this.repeatGapTimer);
      this.repeatGapTimer = null;
    }
    if (this.textProgressRaf) {
      window.cancelAnimationFrame(this.textProgressRaf);
      this.textProgressRaf = null;
    }
    if (this.activeMediaEl) {
      try {
        this.activeMediaEl.pause();
        this.activeMediaEl.removeAttribute("src");
        this.activeMediaEl.load();
      } catch {
        // Ignore teardown errors
      }
      this.activeMediaEl = null;
    }

    const finishedId = playbackId || (this.activePlayback ? this.activePlayback.playbackId : null);
    this.activePlayback = null;

    if (this.overlayRoot) {
      this.overlayRoot.classList.remove("mmm-restann-visible");
      this.overlayRoot.replaceChildren();
    }

    if (notifyBackend && finishedId) {
      this.sendSocketNotification("MMM_RESTANNOUNCEMENTS_PLAYBACK_FINISHED", {
        playbackId: finishedId,
        reason: "completed"
      });
    }
  }
});
