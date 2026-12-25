import { useEffect, useMemo, useRef, useState } from "react";
import {
  Calendar,
  Check,
  Clock,
  EyeOff,
  FastForward,
  Film,
  Image as ImageIcon,
  Play,
  Repeat,
  Volume2,
  Zap
} from "lucide-react";
import type {
  MirrorDisplayConfig,
  PlayEventPayload,
  ScheduleSnapshot,
  ScheduleStatus
} from "../types/announcements";
import { formatClipTime, formatClockTime } from "../types/announcements";

interface MirrorSimulatorProps {
  schedule: ScheduleSnapshot | null;
  playEvent: PlayEventPayload | null;
  config: MirrorDisplayConfig;
  onChangeConfig: (patch: Partial<MirrorDisplayConfig>) => void;
  onPlaybackFinished: (playbackId: string) => void;
}

const RING_RADIUS = 22;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export function MirrorSimulator({
  schedule,
  playEvent,
  config,
  onChangeConfig,
  onPlaybackFinished
}: MirrorSimulatorProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Live playback state driven purely by refs + minimal progress HUD state (zero DOM rebuild on repeats!)
  const mediaElRef = useRef<HTMLAudioElement | HTMLVideoElement | null>(null);
  const playbackSessionRef = useRef<{
    playbackId: string;
    iteration: number;
    repeatCount: number;
    repeatGapTime: number;
    durationSec: number;
    startedMs: number;
    mediaDone: boolean;
    minDurationDone: boolean;
  } | null>(null);

  const [ringFraction, setRingFraction] = useState(0);
  const [ringTimeText, setRingTimeText] = useState("0:00");
  const [currentIteration, setCurrentIteration] = useState(1);
  const [inGapPause, setInGapPause] = useState(false);

  // Clock tick
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  // Manage Layer-3 fullscreen playback lifecycle (Variant A + repeatCount + repeatGapTime ms)
  useEffect(() => {
    if (!playEvent) {
      playbackSessionRef.current = null;
      setRingFraction(0);
      setRingTimeText("0:00");
      setCurrentIteration(1);
      setInGapPause(false);
      return;
    }

    const ann = playEvent.announcement;
    const media = ann.media || [];
    const timedMedia = media.find((m) => m.kind === "audio" || m.kind === "video") || null;
    const repeatCount = Math.max(1, ann.repeatCount || 1);
    const repeatGapTime = Math.max(0, ann.repeatGapTime ?? 500); // ms
    const durationSec = Math.max(1, ann.durationSec || 15);

    const session = {
      playbackId: playEvent.playbackId,
      iteration: 1,
      repeatCount,
      repeatGapTime,
      durationSec,
      startedMs: Date.now(),
      mediaDone: !timedMedia,
      minDurationDone: false
    };
    playbackSessionRef.current = session;
    setCurrentIteration(1);
    setInGapPause(false);
    setRingFraction(0);
    setRingTimeText(`0:00 / ${formatClipTime(timedMedia?.durationSec || durationSec)}`);

    let minTimer: number | null = null;
    let gapTimer: number | null = null;
    let rafId: number | null = null;
    let finishedNotified = false;

    const tryFinish = () => {
      if (finishedNotified || playbackSessionRef.current !== session) return;
      if (session.mediaDone && session.minDurationDone) {
        finishedNotified = true;
        onPlaybackFinished(session.playbackId);
      }
    };

    // Variant A: minimum display duration
    minTimer = window.setTimeout(() => {
      session.minDurationDone = true;
      tryFinish();
    }, durationSec * 1000);

    const mediaEl = mediaElRef.current;

    if (timedMedia && mediaEl) {
      const fallbackDur = timedMedia.durationSec || durationSec;

      const onTimeUpdate = () => {
        if (playbackSessionRef.current !== session) return;
        const total =
          Number.isFinite(mediaEl.duration) && mediaEl.duration > 0
            ? mediaEl.duration
            : fallbackDur;
        const cur = Math.min(total, mediaEl.currentTime || 0);
        setRingFraction(total > 0 ? cur / total : 0);
        setRingTimeText(`${formatClipTime(cur)} / ${formatClipTime(total)}`);
      };

      const onEnded = () => {
        if (playbackSessionRef.current !== session) return;
        const total =
          Number.isFinite(mediaEl.duration) && mediaEl.duration > 0
            ? mediaEl.duration
            : fallbackDur;
        setRingFraction(1);
        setRingTimeText(`${formatClipTime(total)} / ${formatClipTime(total)}`);

        if (session.iteration < session.repeatCount) {
          setInGapPause(true);
          gapTimer = window.setTimeout(() => {
            if (playbackSessionRef.current !== session) return;
            setInGapPause(false);
            session.iteration += 1;
            setCurrentIteration(session.iteration);
            mediaEl.currentTime = 0;
            mediaEl.play().catch(() => {
              session.mediaDone = true;
              tryFinish();
            });
          }, session.repeatGapTime);
        } else {
          session.mediaDone = true;
          tryFinish();
        }
      };

      const onError = () => {
        if (playbackSessionRef.current !== session) return;
        session.mediaDone = true;
        tryFinish();
      };

      mediaEl.addEventListener("timeupdate", onTimeUpdate);
      mediaEl.addEventListener("loadedmetadata", onTimeUpdate);
      mediaEl.addEventListener("ended", onEnded);
      mediaEl.addEventListener("error", onError);

      mediaEl.currentTime = 0;
      mediaEl.play().catch(() => {
        // Browser autoplay blocked in preview tab -> fall back to timed progress simulation
        const startSim = () => {
          const clipMs = Math.max(1000, (timedMedia.durationSec || 3) * 1000);
          let iterStart = Date.now();
          const step = () => {
            if (playbackSessionRef.current !== session) return;
            const elapsed = Date.now() - iterStart;
            const frac = Math.min(1, elapsed / clipMs);
            setRingFraction(frac);
            setRingTimeText(
              `${formatClipTime((elapsed / 1000) % (clipMs / 1000 + 0.01))} / ${formatClipTime(
                clipMs / 1000
              )}`
            );
            if (frac < 1) {
              rafId = window.requestAnimationFrame(step);
            } else if (session.iteration < session.repeatCount) {
              setInGapPause(true);
              gapTimer = window.setTimeout(() => {
                if (playbackSessionRef.current !== session) return;
                setInGapPause(false);
                session.iteration += 1;
                setCurrentIteration(session.iteration);
                iterStart = Date.now();
                rafId = window.requestAnimationFrame(step);
              }, session.repeatGapTime);
            } else {
              session.mediaDone = true;
              tryFinish();
            }
          };
          rafId = window.requestAnimationFrame(step);
        };
        startSim();
      });

      return () => {
        if (minTimer) clearTimeout(minTimer);
        if (gapTimer) clearTimeout(gapTimer);
        if (rafId) cancelAnimationFrame(rafId);
        mediaEl.removeEventListener("timeupdate", onTimeUpdate);
        mediaEl.removeEventListener("loadedmetadata", onTimeUpdate);
        mediaEl.removeEventListener("ended", onEnded);
        mediaEl.removeEventListener("error", onError);
        try {
          mediaEl.pause();
        } catch {
          // ignore
        }
      };
    }

    // Text / Image only: smooth circular progress over durationSec
    const tick = () => {
      if (playbackSessionRef.current !== session) return;
      const elapsedSec = (Date.now() - session.startedMs) / 1000;
      const frac = Math.min(1, elapsedSec / durationSec);
      setRingFraction(frac);
      setRingTimeText(
        `${formatClipTime(Math.min(durationSec, elapsedSec))} / ${formatClipTime(durationSec)}`
      );
      if (frac < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);

    return () => {
      if (minTimer) clearTimeout(minTimer);
      if (gapTimer) clearTimeout(gapTimer);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [playEvent, onPlaybackFinished]);

  const overviewRows = useMemo(() => {
    if (!config.showOverview || !schedule) return [];
    const rows: Array<{
      key: string;
      title: string;
      timeLabel: string;
      triggerType: string;
      status: ScheduleStatus;
      mediaKinds: string[];
      repeatCount: number;
    }> = [];

    for (const u of schedule.upcoming) {
      if (u.status === "disabled" && !config.showDisabled) continue;
      rows.push({
        key: `${u.announcementId}-${u.dueAt || u.status}`,
        title: u.title,
        timeLabel: formatClockTime(u.dueAt, config.timeZone),
        triggerType: u.triggerType,
        status: u.status,
        mediaKinds: u.mediaKinds,
        repeatCount: u.repeatCount
      });
    }

    for (const h of schedule.recentHistory) {
      if (h.status === "played" && !config.showCompleted) continue;
      if (h.status === "skipped" && !config.showSkipped) continue;
      rows.push({
        key: h.id,
        title: h.title,
        timeLabel: formatClockTime(h.dueAt, config.timeZone),
        triggerType: h.triggerType,
        status: h.status,
        mediaKinds: [],
        repeatCount: 1
      });
    }

    return rows.slice(0, config.overviewLimit);
  }, [schedule, config]);

  const nowDate = new Date(nowMs);
  const clockHm = nowDate.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  const clockSec = nowDate.toLocaleTimeString("de-DE", { second: "2-digit" }).padStart(2, "0");
  const dateLabel = nowDate.toLocaleDateString("de-DE", {
    weekday: "long",
    day: "numeric",
    month: "long"
  });

  const activeAnn = playEvent?.announcement || null;
  const activeImage = activeAnn?.media.find((m) => m.kind === "image") || null;
  const activeAudio = activeAnn?.media.find((m) => m.kind === "audio") || null;
  const activeVideo = activeAnn?.media.find((m) => m.kind === "video") || null;
  const hasActiveText = Boolean(activeAnn?.title || activeAnn?.text);

  const mediaUrl = (annId: string, sha256: string) =>
    `/api/v1/announcements/${encodeURIComponent(annId)}/media/${encodeURIComponent(sha256)}`;

  const renderTypeIcon = (triggerType: string) => {
    const cls = "w-3.5 h-3.5 text-neutral-400";
    if (triggerType === "series") return <Repeat className={cls} />;
    if (triggerType === "instant") return <Zap className={cls} />;
    return <Calendar className={cls} />;
  };

  const renderStatusIcon = (status: ScheduleStatus) => {
    const mono = config.monochromeOverview;
    if (status === "playing") {
      return <Play className={`w-3.5 h-3.5 ${mono ? "text-white" : "text-sky-400"}`} />;
    }
    if (status === "played") {
      return <Check className="w-3.5 h-3.5 text-neutral-400" />;
    }
    if (status === "skipped") {
      return <FastForward className={`w-3.5 h-3.5 ${mono ? "text-neutral-300" : "text-amber-400"}`} />;
    }
    if (status === "disabled") {
      return <EyeOff className="w-3.5 h-3.5 text-neutral-500" />;
    }
    return <Clock className="w-3.5 h-3.5 text-neutral-400" />;
  };

  const dashOffset = RING_CIRCUMFERENCE * (1 - Math.max(0, Math.min(1, ringFraction)));

  return (
    <div className="flex flex-col gap-4">
      {/* Authentic MagicMirror² Viewport (Black Glass + 1-Line Grid + Layer-3 Fullscreen Overlay) */}
      <div className="relative rounded-xl border border-slate-700/80 bg-black min-h-[540px] p-6 flex flex-col justify-between overflow-hidden">
        {/* Normal MagicMirror² Regions (Layer 2) */}
        <div className="flex flex-col gap-6">
          <div className="flex items-start justify-between gap-4 border-b border-white/[0.06] pb-4">
            <div>
              <div className="text-xs text-neutral-400">{dateLabel}</div>
              <div className="flex items-baseline gap-1 mt-0.5 tabular-nums font-mono">
                <span className="text-4xl font-light tracking-tight text-white">{clockHm}</span>
                <span className="text-lg text-neutral-500">{clockSec}</span>
              </div>
            </div>
            <div className="text-right text-xs text-neutral-500 tabular-nums">
              <div>MagicMirror²</div>
              <div className="font-mono mt-0.5">{config.timeZone}</div>
            </div>
          </div>

          {/* Compact 1-Line CSS Grid Overview (visible when no announcement is active) */}
          {config.showOverview && (
            <div className="w-full max-w-[440px]">
              <div className="text-[11px] text-neutral-500 mb-2">
                Anstehende Durchsagen (1-Zeilen-CSS-Grid)
              </div>
              {overviewRows.length === 0 ? (
                <div className="text-xs text-neutral-500 py-2">Keine anstehenden Durchsagen</div>
              ) : (
                <ul className="flex flex-col gap-1" role="list">
                  {overviewRows.map((row) => {
                    const dimmed =
                      row.status === "played" ||
                      row.status === "skipped" ||
                      row.status === "disabled";
                    return (
                      <li
                        key={row.key}
                        className={`grid grid-cols-[18px_46px_minmax(0,1fr)_auto_18px] items-center gap-2 min-h-[26px] text-xs ${
                          dimmed ? "opacity-45" : "opacity-100"
                        }`}
                      >
                        <span className="flex justify-center" title={row.triggerType}>
                          {renderTypeIcon(row.triggerType)}
                        </span>
                        <span className="font-mono tabular-nums text-neutral-300">
                          {row.timeLabel}
                        </span>
                        <span className="text-white truncate">{row.title}</span>
                        <span className="inline-flex items-center gap-1 text-neutral-400 font-mono tabular-nums text-[11px]">
                          {row.mediaKinds.includes("image") && <ImageIcon className="w-3 h-3" />}
                          {row.mediaKinds.includes("audio") && <Volume2 className="w-3 h-3" />}
                          {row.mediaKinds.includes("video") && <Film className="w-3 h-3" />}
                          {row.repeatCount > 1 && (
                            <span className="text-neutral-200">{row.repeatCount}×</span>
                          )}
                        </span>
                        <span className="flex justify-center" title={row.status}>
                          {renderStatusIcon(row.status)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="pt-4 border-t border-white/[0.06] flex items-center justify-between text-[11px] text-neutral-500 tabular-nums">
          <span>MMM-Announcements · Ebene 2 (Übersicht)</span>
          <span>{activeAnn ? "Ebene 3 Overlay aktiv" : "Ruhezustand"}</span>
        </div>

        {/* Layer 3: Fullscreen Announcement Overlay (NO Background Layer!) */}
        {activeAnn && (
          <div
            className={`absolute inset-0 z-20 flex flex-col items-center justify-center p-6 text-center bg-black/[0.88] transition-opacity duration-300 ${
              config.overlayBlur ? "backdrop-blur-[6px]" : ""
            }`}
          >
            <div className="w-full h-full flex flex-col items-center justify-center gap-4">
              {/* Video combinations: MP4 only or Text + MP4 */}
              {activeVideo ? (
                <>
                  {hasActiveText && (
                    <div className="max-w-lg">
                      {activeAnn.title && (
                        <h3 className="text-xl font-semibold text-white">{activeAnn.title}</h3>
                      )}
                      {activeAnn.text && (
                        <p className="text-sm text-slate-200 mt-1 leading-relaxed">
                          {activeAnn.text}
                        </p>
                      )}
                    </div>
                  )}
                  <video
                    ref={(el) => {
                      mediaElRef.current = el;
                    }}
                    src={mediaUrl(activeAnn.id, activeVideo.sha256)}
                    playsInline
                    className={`rounded-md object-contain max-w-full ${
                      hasActiveText ? "max-h-[300px]" : "max-h-[430px]"
                    }`}
                  />
                </>
              ) : activeImage ? (
                /* Image combinations: Image only, Text + Image, Image + MP3, Text + Image + MP3 */
                <>
                  {hasActiveText && (
                    <div className="max-w-lg">
                      {activeAnn.title && (
                        <h3 className="text-xl font-semibold text-white">{activeAnn.title}</h3>
                      )}
                      {activeAnn.text && (
                        <p className="text-sm text-slate-200 mt-1 leading-relaxed">
                          {activeAnn.text}
                        </p>
                      )}
                    </div>
                  )}
                  <img
                    src={mediaUrl(activeAnn.id, activeImage.sha256)}
                    alt={activeAnn.title || "Announcement"}
                    referrerPolicy="no-referrer"
                    className={`max-w-full object-contain rounded-md ${
                      hasActiveText ? "max-h-[280px]" : "max-h-[410px]"
                    }`}
                  />
                  {activeAudio && (
                    <audio
                      ref={(el) => {
                        mediaElRef.current = el;
                      }}
                      src={mediaUrl(activeAnn.id, activeAudio.sha256)}
                    />
                  )}
                </>
              ) : activeAudio && !hasActiveText ? (
                /* MP3 only */
                <>
                  <div
                    className={`w-20 h-20 rounded-full border border-white/25 flex items-center justify-center text-white transition-opacity ${
                      inGapPause ? "opacity-40" : "opacity-100"
                    }`}
                  >
                    <Volume2 className="w-9 h-9" />
                  </div>
                  <div className="text-lg font-medium text-slate-200">Audio-Durchsage</div>
                  <audio
                    ref={(el) => {
                      mediaElRef.current = el;
                    }}
                    src={mediaUrl(activeAnn.id, activeAudio.sha256)}
                  />
                </>
              ) : (
                /* Text only or Text + MP3 */
                <>
                  <div className="max-w-lg px-2">
                    {activeAnn.title && (
                      <h3 className="text-2xl sm:text-3xl font-semibold text-white leading-tight">
                        {activeAnn.title}
                      </h3>
                    )}
                    {activeAnn.text && (
                      <p className="text-base sm:text-lg text-slate-200 mt-3 leading-relaxed">
                        {activeAnn.text}
                      </p>
                    )}
                  </div>
                  {activeAudio && (
                    <audio
                      ref={(el) => {
                        mediaElRef.current = el;
                      }}
                      src={mediaUrl(activeAnn.id, activeAudio.sha256)}
                    />
                  )}
                </>
              )}
            </div>

            {/* Compact SVG Circular Progress Ring + Time & 1/3 Repeat Counter */}
            <div className="absolute right-4 bottom-4 flex items-center gap-2.5 pl-1.5 pr-3 py-1.5 rounded-full bg-slate-900/85 border border-white/15">
              <div className="relative w-12 h-12 shrink-0">
                <svg viewBox="0 0 56 56" className="w-12 h-12 -rotate-90">
                  <circle
                    cx="28"
                    cy="28"
                    r={RING_RADIUS}
                    fill="none"
                    stroke="rgba(255,255,255,0.16)"
                    strokeWidth="4"
                  />
                  <circle
                    cx="28"
                    cy="28"
                    r={RING_RADIUS}
                    fill="none"
                    stroke="#38BDF8"
                    strokeWidth="4"
                    strokeLinecap="round"
                    strokeDasharray={RING_CIRCUMFERENCE}
                    strokeDashoffset={dashOffset}
                    className="transition-[stroke-dashoffset] duration-100 ease-linear"
                  />
                </svg>
                <div className="absolute inset-0 flex items-center justify-center text-[11px] font-semibold font-mono tabular-nums text-white">
                  {activeAnn.repeatCount > 1 ? (
                    `${currentIteration}/${activeAnn.repeatCount}`
                  ) : activeAudio ? (
                    <Volume2 className="w-3.5 h-3.5" />
                  ) : activeVideo ? (
                    <Film className="w-3.5 h-3.5" />
                  ) : (
                    <Clock className="w-3.5 h-3.5" />
                  )}
                </div>
              </div>
              <div className="text-left">
                <div className="text-xs font-mono tabular-nums text-slate-100">{ringTimeText}</div>
                {inGapPause && (
                  <div className="text-[10px] text-sky-300 font-mono tabular-nums">
                    Pause {activeAnn.repeatGapTime} ms
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Mirror Display Settings Bar */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5 text-xs">
          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={config.showOverview}
              onChange={(e) => onChangeConfig({ showOverview: e.target.checked })}
              className="rounded border-slate-700 bg-slate-950 text-sky-500"
            />
            <span className="text-slate-200">1-Zeilen-Übersicht</span>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={config.showCompleted}
              onChange={(e) => onChangeConfig({ showCompleted: e.target.checked })}
              className="rounded border-slate-700 bg-slate-950 text-sky-500"
            />
            <span className="text-slate-300">Abgespielte</span>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={config.showSkipped}
              onChange={(e) => onChangeConfig({ showSkipped: e.target.checked })}
              className="rounded border-slate-700 bg-slate-950 text-sky-500"
            />
            <span className="text-slate-300">Übersprungene</span>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={config.showDisabled}
              onChange={(e) => onChangeConfig({ showDisabled: e.target.checked })}
              className="rounded border-slate-700 bg-slate-950 text-sky-500"
            />
            <span className="text-slate-300">Pausierte (disabled)</span>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={config.overlayBlur}
              onChange={(e) => onChangeConfig({ overlayBlur: e.target.checked })}
              className="rounded border-slate-700 bg-slate-950 text-sky-500"
            />
            <span className="text-slate-300">Overlay Blur</span>
          </label>
        </div>
      </div>
    </div>
  );
}
