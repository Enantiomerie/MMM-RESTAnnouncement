/* global Module, Log */

Module.register("MMM-RESTAnnouncements", {
  requiresVersion: "2.38.0",

  defaults: {
    // Dedicated backend REST server port (separate from MagicMirror² :8080)
    apiPort: 8791,
    apiHost: "0.0.0.0",
    // List of allowed Bearer tokens for /api/v1/* (fail-closed HTTP 401 when empty)
    apiTokens: [],
    // Optional backend log level ("error" | "warn" | "info" | "debug")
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

    // Persistent line & persistent fullscreen display options
    // Default visibility for ISO expiresAt (1/4 font size after message); overridable per announcement
    showExpiry: false,
    // Existing MagicMirror² DOM region containers used for displayMode: "line" (single config block)
    lineRegionSelectors: {
      top: ".region.top.bar > .container",
      center: ".region.middle.center > .container",
      bottom: ".region.bottom.bar > .container"
    },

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
    this.activePersistent = {
      line: { top: [], center: [], bottom: [] },
      fullscreen: []
    };
    this.apiBaseUrl = `http://127.0.0.1:${this.config.apiPort}/api/v1`;

    // Active Layer-3 fullscreen playback handles (never rebuilt on repeatCount iterations)
    this.overlayRoot = null;
    this.persistentFullscreenRoot = null;
    this.lineSlotElements = {};
    this.activePlayback = null;
    this.minDurationTimer = null;
    this.repeatGapTimer = null;
    this.textProgressRaf = null;
    this.activeMediaEl = null;

    // Dedicated background MP3 chime handles for persistent line/fullscreen notifications (max 3×)
    this.chimeAudioEl = null;
    this.chimeGapTimer = null;
    this.activeChimeToken = null;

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

  getHeader() {
    if (!this.config.showOverview) {
      return "";
    }
    if (this.data && typeof this.data.header === "string") {
      return this.data.header;
    }
    return this.translate("HEADER");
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
      // Hide persistent announcements from the 1-line overview so they do not appear twice on the mirror
      if (entry.persistent || entry.displayMode === "line") continue;
      if (entry.status === "disabled" && !this.config.showDisabled) continue;
      rows.push(this.formatOverviewRow(entry));
    }

    for (const hist of history) {
      if (hist.persistent || hist.displayMode === "line") continue;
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

  shouldShowExpiry(announcement) {
    if (!announcement || !announcement.expiresAt) return false;
    if (typeof announcement.showExpiry === "boolean") {
      return announcement.showExpiry;
    }
    return Boolean(this.config.showExpiry);
  },

  suspend() {
    this.suspended = true;
    this.teardownActiveOverlay(false);
    this.teardownChimeAudio();
    this.renderPersistentViews();
    Log.info(`[${this.name}] Suspended.`);
  },

  resume() {
    this.suspended = false;
    this.renderPersistentViews();
    this.sendSocketNotification("MMM_RESTANNOUNCEMENTS_REFRESH");
    Log.info(`[${this.name}] Resumed.`);
  },

  socketNotificationReceived(notification, payload) {
    if (notification === "MMM_RESTANNOUNCEMENTS_STATE" && payload) {
      this.loaded = true;
      this.errorMessage = null;
      this.schedule = payload.schedule || null;
      this.announcements = Array.isArray(payload.announcements) ? payload.announcements : [];
      this.activePersistent = payload.activePersistent ||
        payload.schedule?.activePersistent || {
          line: { top: [], center: [], bottom: [] },
          fullscreen: []
        };
      if (payload.apiBaseUrl) {
        this.apiBaseUrl = payload.apiBaseUrl;
      }
      this.updateDom(this.config.animationSpeed);
      this.renderPersistentViews();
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

    if (notification === "MMM_RESTANNOUNCEMENTS_CHIME" && payload && payload.announcement) {
      if (this.suspended) return;
      if (payload.apiBaseUrl) {
        this.apiBaseUrl = payload.apiBaseUrl;
      }
      this.playPersistentChime(payload);
      return;
    }

    if (notification === "MMM_RESTANNOUNCEMENTS_ERROR" && payload) {
      this.loaded = true;
      this.errorMessage = payload.message || "Error";
      this.updateDom(this.config.animationSpeed);
    }
  },

  /**
   * Renders both:
   * - Persistent "line" announcements dynamically mounted into MagicMirror²'s top_bar, middle_center, bottom_bar
   *   (zero DOM footprint when a position has no active items).
   * - Persistent "fullscreen" announcements on a full-screen layer beneath timed Layer-3 announcements.
   */
  renderPersistentViews() {
    this.renderPersistentLineSlots();
    this.renderPersistentFullscreenLayer();
  },

  renderPersistentLineSlots() {
    const positions = ["top", "center", "bottom"];
    const selectors = this.config.lineRegionSelectors || {};
    const lineGroups = this.activePersistent?.line || {};

    for (const pos of positions) {
      const items = !this.suspended && Array.isArray(lineGroups[pos]) ? lineGroups[pos] : [];
      const slotId = `mmm-restann-line-slot-${pos}`;
      let slotEl = this.lineSlotElements[pos] || document.getElementById(slotId);

      // Empty position consumes zero space (remove slot completely from DOM)
      if (items.length === 0) {
        if (slotEl && slotEl.parentNode) {
          slotEl.remove();
        }
        delete this.lineSlotElements[pos];
        continue;
      }

      const selector =
        selectors[pos] ||
        (pos === "top"
          ? ".region.top.bar > .container"
          : pos === "center"
            ? ".region.middle.center > .container"
            : ".region.bottom.bar > .container");
      const regionContainer = document.querySelector(selector);
      if (!regionContainer) {
        Log.warn(`[${this.name}] MagicMirror region container not found for line position '${pos}' (${selector})`);
        continue;
      }

      if (!slotEl) {
        slotEl = document.createElement("div");
        slotEl.id = slotId;
        slotEl.className = `mmm-restann-line-slot mmm-restann-line-pos-${pos}`;
        slotEl.setAttribute("role", "region");
        slotEl.setAttribute("aria-live", "polite");
      }

      if (slotEl.parentNode !== regionContainer) {
        regionContainer.appendChild(slotEl);
      }

      slotEl.replaceChildren();
      for (const ann of items) {
        slotEl.appendChild(this.createPersistentLineItem(ann));
      }

      this.lineSlotElements[pos] = slotEl;
    }
  },

  createPersistentLineItem(ann) {
    const row = document.createElement("div");
    row.className = "mmm-restann-line-item";

    if (ann.sender) {
      const senderEl = document.createElement("span");
      senderEl.className = "mmm-restann-line-sender";
      senderEl.textContent = `${ann.sender}:`;
      row.appendChild(senderEl);
      row.appendChild(document.createTextNode(" "));
    }

    const bodyText =
      ann.title && ann.text
        ? `${ann.title} — ${ann.text}`
        : ann.text || ann.title || this.translate("UNTITLED");

    const msgEl = document.createElement("span");
    msgEl.className = "mmm-restann-line-message";
    msgEl.textContent = bodyText;
    row.appendChild(msgEl);

    if (this.shouldShowExpiry(ann)) {
      row.appendChild(document.createTextNode(" "));
      const expEl = document.createElement("span");
      expEl.className = "mmm-restann-expiry";
      expEl.textContent = ann.expiresAt;
      row.appendChild(expEl);
    }

    return row;
  },

  ensurePersistentFullscreenRoot() {
    if (this.persistentFullscreenRoot && document.body.contains(this.persistentFullscreenRoot)) {
      return this.persistentFullscreenRoot;
    }
    const existing = document.getElementById("mmm-restann-persistent-fullscreen");
    if (existing) {
      this.persistentFullscreenRoot = existing;
      return existing;
    }
    const root = document.createElement("div");
    root.id = "mmm-restann-persistent-fullscreen";
    root.className = "mmm-restann-persistent-fullscreen";
    root.setAttribute("role", "region");
    root.setAttribute("aria-live", "polite");
    document.body.appendChild(root);
    this.persistentFullscreenRoot = root;
    return root;
  },

  renderPersistentFullscreenLayer() {
    const items =
      !this.suspended && Array.isArray(this.activePersistent?.fullscreen)
        ? this.activePersistent.fullscreen
        : [];

    if (items.length === 0) {
      if (this.persistentFullscreenRoot) {
        this.persistentFullscreenRoot.classList.remove("mmm-restann-visible");
        this.persistentFullscreenRoot.replaceChildren();
      }
      return;
    }

    const root = this.ensurePersistentFullscreenRoot();
    root.classList.toggle("mmm-restann-overlay-blur", Boolean(this.config.overlayBlur));
    root.replaceChildren();

    const stage = document.createElement("div");
    stage.className = "mmm-restann-persistent-stage";

    for (const ann of items) {
      const card = document.createElement("div");
      card.className = "mmm-restann-persistent-item";

      if (ann.sender) {
        const senderEl = document.createElement("div");
        senderEl.className = "mmm-restann-persistent-sender";
        senderEl.textContent = ann.sender;
        card.appendChild(senderEl);
      }

      const showExp = this.shouldShowExpiry(ann);

      if (ann.title) {
        const titleEl = document.createElement("div");
        titleEl.className = "mmm-restann-overlay-title";
        titleEl.textContent = ann.title;
        if (!ann.text && showExp) {
          titleEl.appendChild(document.createTextNode(" "));
          const expEl = document.createElement("span");
          expEl.className = "mmm-restann-expiry";
          expEl.textContent = ann.expiresAt;
          titleEl.appendChild(expEl);
        }
        card.appendChild(titleEl);
      }

      if (ann.text) {
        const textEl = document.createElement("div");
        textEl.className = "mmm-restann-overlay-text";
        textEl.textContent = ann.text;
        if (showExp) {
          textEl.appendChild(document.createTextNode(" "));
          const expEl = document.createElement("span");
          expEl.className = "mmm-restann-expiry";
          expEl.textContent = ann.expiresAt;
          textEl.appendChild(expEl);
        }
        card.appendChild(textEl);
      }

      stage.appendChild(card);
    }

    root.appendChild(stage);
    root.classList.add("mmm-restann-visible");
  },

  /**
   * Plays an MP3 arrival chime (1–3× with repeatGapTime ms) for persistent line or fullscreen announcements
   * without opening the timed Layer-3 progress overlay.
   */
  playPersistentChime(payload) {
    this.teardownChimeAudio();

    const ann = payload.announcement;
    const audioMedia = (Array.isArray(ann.media) ? ann.media : []).find((m) => m.kind === "audio");
    if (!audioMedia) return;

    const repeatCount = Math.min(3, Math.max(1, Number(ann.repeatCount) || 1));
    const repeatGapTime = Math.max(0, Number(ann.repeatGapTime ?? 500));
    const audioUrl = `${this.apiBaseUrl}/announcements/${encodeURIComponent(ann.id)}/media/${encodeURIComponent(audioMedia.sha256)}`;

    const token = Symbol("chime");
    this.activeChimeToken = token;

    const audioEl = document.createElement("audio");
    audioEl.src = audioUrl;
    audioEl.controls = false;
    this.chimeAudioEl = audioEl;

    let currentIteration = 1;
    audioEl.addEventListener("ended", () => {
      if (this.activeChimeToken !== token) return;
      if (currentIteration < repeatCount) {
        this.chimeGapTimer = window.setTimeout(() => {
          if (this.activeChimeToken !== token) return;
          currentIteration += 1;
          audioEl.currentTime = 0;
          audioEl.play().catch((err) => {
            Log.error(`[${this.name}] Persistent chime repeat failed: ${err.message}`);
            this.teardownChimeAudio();
          });
        }, repeatGapTime);
      } else {
        this.teardownChimeAudio();
      }
    });

    audioEl.addEventListener("error", () => {
      Log.error(`[${this.name}] Persistent chime audio error for announcement ${ann.id}`);
      this.teardownChimeAudio();
    });

    audioEl.play().catch((err) => {
      Log.error(`[${this.name}] Persistent chime autoplay failed: ${err.message}`);
      this.teardownChimeAudio();
    });
  },

  teardownChimeAudio() {
    this.activeChimeToken = null;
    if (this.chimeGapTimer) {
      clearTimeout(this.chimeGapTimer);
      this.chimeGapTimer = null;
    }
    if (this.chimeAudioEl) {
      try {
        this.chimeAudioEl.pause();
        this.chimeAudioEl.removeAttribute("src");
        this.chimeAudioEl.load();
      } catch {
        // Ignore chime teardown errors
      }
      this.chimeAudioEl = null;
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
   * Renders the Layer-3 timed fullscreen announcement ONCE.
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

    if (ann.sender) {
      const s = document.createElement("div");
      s.className = "mmm-restann-persistent-sender";
      s.textContent = ann.sender;
      wrap.appendChild(s);
    }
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
