import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Bell,
  CalendarCheck,
  Check,
  ChevronRight,
  Code2,
  Droplet,
  Eye,
  Info,
  Package,
  Pause,
  Play,
  Shield,
  Wrench,
  Zap
} from "lucide-react";
import type {
  Announcement,
  AnnouncementStats,
  MirrorConfig,
  MirrorRegion
} from "../types/announcements";
import { formatDurationCompact, priorityLabelDe } from "../types/announcements";

interface MirrorSimulatorProps {
  announcements: Announcement[];
  stats: AnnouncementStats;
  config: MirrorConfig;
  onChangeConfig: (next: Partial<MirrorConfig>) => void;
  onAcknowledge: (id: string) => void;
}

function renderAnnouncementIcon(iconClass: string, priority: Announcement["priority"]) {
  const colorClass =
    priority === "critical"
      ? "text-red-400"
      : priority === "warning"
        ? "text-amber-400"
        : "text-sky-300";
  const cls = `w-4 h-4 shrink-0 ${colorClass}`;

  if (iconClass.includes("wrench")) return <Wrench className={cls} />;
  if (iconClass.includes("droplet")) return <Droplet className={cls} />;
  if (iconClass.includes("box")) return <Package className={cls} />;
  if (iconClass.includes("calendar")) return <CalendarCheck className={cls} />;
  if (iconClass.includes("bell")) return <Bell className={cls} />;
  if (iconClass.includes("shield")) return <Shield className={cls} />;
  if (iconClass.includes("bolt")) return <Zap className={cls} />;
  if (iconClass.includes("triangle")) return <AlertTriangle className={cls} />;
  if (iconClass.includes("circle-exclamation")) return <AlertCircle className={cls} />;
  return <Info className={cls} />;
}

export function MirrorSimulator({
  announcements,
  stats,
  config,
  onChangeConfig,
  onAcknowledge
}: MirrorSimulatorProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [suspended, setSuspended] = useState(false);
  const [currentPage, setCurrentPage] = useState(0);
  const [previewMode, setPreviewMode] = useState<"template" | "viewmodel">("template");

  // Live clock & countdown tick (respects MagicMirror² suspend() lifecycle)
  useEffect(() => {
    if (suspended) {
      return;
    }
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [suspended]);

  const displayable = useMemo(() => {
    return announcements.filter((item) => {
      const startsAtMs = item.startsAt ? Date.parse(item.startsAt) : null;
      const expiresAtMs = item.expiresAt ? Date.parse(item.expiresAt) : null;
      if (startsAtMs !== null && nowMs < startsAtMs) return false;
      if (expiresAtMs !== null && nowMs >= expiresAtMs) return false;
      if (item.acknowledged && config.hideAcknowledged) return false;
      return true;
    });
  }, [announcements, nowMs, config.hideAcknowledged]);

  const pageCount = Math.max(1, Math.ceil(displayable.length / Math.max(1, config.maxVisible)));

  useEffect(() => {
    if (currentPage >= pageCount) {
      setCurrentPage(0);
    }
  }, [currentPage, pageCount]);

  // Rotation timer (paused automatically when suspended)
  useEffect(() => {
    if (suspended || config.rotateInterval < 2000 || pageCount <= 1) {
      return;
    }
    const rot = window.setInterval(() => {
      setCurrentPage((prev) => (prev + 1) % pageCount);
    }, config.rotateInterval);
    return () => window.clearInterval(rot);
  }, [suspended, config.rotateInterval, pageCount]);

  const visibleItems = useMemo(() => {
    const safePage = currentPage >= pageCount ? 0 : currentPage;
    const start = safePage * config.maxVisible;
    return displayable.slice(start, start + config.maxVisible).map((item) => {
      const remainingSeconds = item.expiresAt
        ? Math.max(0, Math.ceil((Date.parse(item.expiresAt) - nowMs) / 1000))
        : null;
      return {
        ...item,
        remainingSeconds,
        remainingLabel: formatDurationCompact(remainingSeconds),
        priorityLabel: priorityLabelDe(item.priority),
        ackStatusLabel: item.acknowledged
          ? "Quittiert"
          : item.requiresAck
            ? "Quittierung offen"
            : null
      };
    });
  }, [displayable, currentPage, pageCount, config.maxVisible, nowMs]);

  // Exact View-Model matching MMM-RESTAnnouncements.js -> getTemplateData()
  const templateViewModel = useMemo(
    () => ({
      loaded: true,
      suspended,
      hasCritical: visibleItems.some((item) => item.priority === "critical"),
      totalVisibleCount: displayable.length,
      pagination: {
        currentPage: Math.min(currentPage + 1, pageCount),
        pageCount,
        hasMultiplePages: pageCount > 1
      },
      stats,
      visibleItems: visibleItems.map((item) => ({
        id: item.id,
        title: item.title,
        message: item.message,
        source: item.source,
        priority: item.priority,
        priorityLabel: item.priorityLabel,
        icon: item.icon,
        remainingSeconds: item.remainingSeconds,
        remainingLabel: item.remainingLabel,
        requiresAck: item.requiresAck,
        acknowledged: item.acknowledged,
        ackStatusLabel: item.ackStatusLabel,
        metadata: item.metadata
      }))
    }),
    [suspended, visibleItems, displayable.length, currentPage, pageCount, stats]
  );

  const nowDate = new Date(nowMs);
  const timeFormatted = nowDate.toLocaleTimeString("de-DE", {
    hour: "2-digit",
    minute: "2-digit"
  });
  const secondsFormatted = nowDate.toLocaleTimeString("de-DE", { second: "2-digit" }).padStart(2, "0");
  const dateFormatted = nowDate.toLocaleDateString("de-DE", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric"
  });

  const renderModuleWidget = () => (
    <div className="w-full max-w-[460px]">
      {config.showHeader && (
        <div className="flex items-center justify-between mb-2.5 text-xs text-neutral-400 tabular-nums">
          <span>Ankündigungen</span>
          {pageCount > 1 && (
            <button
              type="button"
              onClick={() => setCurrentPage((prev) => (prev + 1) % pageCount)}
              className="inline-flex items-center gap-1 text-neutral-400 hover:text-white transition-colors whitespace-nowrap"
              title="Nächste Rotationsseite"
            >
              <span>
                Seite {Math.min(currentPage + 1, pageCount)} / {pageCount}
              </span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {visibleItems.length === 0 ? (
        !config.hideWhenEmpty ? (
          <div className="py-4 text-sm text-neutral-500">Keine aktiven Ankündigungen</div>
        ) : (
          <div className="py-3 text-xs text-neutral-600 italic">
            Modul ausgeblendet (hideWhenEmpty aktiv)
          </div>
        )
      ) : (
        <ul className="flex flex-col gap-2.5" role="list">
          {visibleItems.map((item) => {
            const borderTone =
              item.priority === "critical"
                ? "border-red-400/60 bg-red-500/[0.08]"
                : item.priority === "warning"
                  ? "border-amber-400/45 bg-white/[0.04]"
                  : "border-white/15 bg-white/[0.035]";
            return (
              <li
                key={item.id}
                className={`flex items-start gap-3 px-3.5 py-3 rounded-md border transition-opacity duration-200 ${borderTone} ${
                  item.acknowledged ? "opacity-60" : "opacity-100"
                }`}
              >
                {config.showIcons && (
                  <div className="pt-0.5">{renderAnnouncementIcon(item.icon, item.priority)}</div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2 mb-0.5">
                    <span className="text-sm font-semibold text-white leading-snug break-words">
                      {item.title || "Mitteilung"}
                    </span>
                    <span
                      className={`text-[11px] shrink-0 ${
                        item.priority === "critical"
                          ? "text-red-300"
                          : item.priority === "warning"
                            ? "text-amber-300"
                            : "text-sky-300"
                      }`}
                    >
                      {item.priorityLabel}
                    </span>
                  </div>
                  <p className="text-[13px] text-neutral-200 leading-relaxed break-words">
                    {item.message}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-400 tabular-nums">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {config.showSource && item.source && <span>{item.source}</span>}
                      {config.showSource && item.source && config.showCountdown && item.remainingLabel && (
                        <span aria-hidden="true">·</span>
                      )}
                      {config.showCountdown && item.remainingLabel && (
                        <span className="font-mono">{item.remainingLabel}</span>
                      )}
                      {item.ackStatusLabel && (
                        <>
                          {((config.showSource && item.source) ||
                            (config.showCountdown && item.remainingLabel)) && (
                            <span aria-hidden="true">·</span>
                          )}
                          <span className={item.acknowledged ? "text-emerald-400" : "text-neutral-300"}>
                            {item.ackStatusLabel}
                          </span>
                        </>
                      )}
                    </div>
                    {item.requiresAck && !item.acknowledged && (
                      <button
                        type="button"
                        onClick={() => onAcknowledge(item.id)}
                        className="inline-flex items-center gap-1 text-[11px] text-neutral-300 hover:text-white underline underline-offset-2 whitespace-nowrap"
                      >
                        <Check className="w-3 h-3" />
                        Quittieren
                      </button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {!config.showHeader && pageCount > 1 && (
        <div className="mt-2 flex justify-end text-xs text-neutral-400 tabular-nums">
          <button
            type="button"
            onClick={() => setCurrentPage((prev) => (prev + 1) % pageCount)}
            className="inline-flex items-center gap-1 hover:text-white transition-colors whitespace-nowrap"
          >
            <span>
              Seite {Math.min(currentPage + 1, pageCount)} / {pageCount}
            </span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="flex flex-col gap-4">
      {/* Simulator Mode & Lifecycle Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
          <button
            type="button"
            onClick={() => setPreviewMode("template")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              previewMode === "template"
                ? "bg-slate-800 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Eye className="w-3.5 h-3.5" />
            Standard-Template
          </button>
          <button
            type="button"
            onClick={() => setPreviewMode("viewmodel")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              previewMode === "viewmodel"
                ? "bg-slate-800 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            Rumpfdaten View-Model
          </button>
        </div>

        <div className="flex items-center gap-2">
          <select
            aria-label="MagicMirror² Region"
            value={config.position}
            onChange={(e) => onChangeConfig({ position: e.target.value as MirrorRegion })}
            className="bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-sky-500"
          >
            <option value="top_bar">Region: top_bar</option>
            <option value="middle_center">Region: middle_center</option>
            <option value="lower_third">Region: lower_third</option>
          </select>

          <button
            type="button"
            onClick={() => setSuspended((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
              suspended
                ? "bg-amber-500/10 border-amber-500/40 text-amber-300 hover:bg-amber-500/20"
                : "bg-slate-900 border-slate-800 text-slate-200 hover:border-slate-700"
            }`}
          >
            {suspended ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
            {suspended ? "resume() auslösen" : "suspend() testen"}
          </button>
        </div>
      </div>

      {/* Authentic MagicMirror² Dark Glass Canvas */}
      {previewMode === "template" ? (
        <div className="relative rounded-xl border border-slate-700/80 bg-black p-6 min-h-[540px] flex flex-col justify-between overflow-hidden">
          {/* Top Region: Clock + optional top_bar placement */}
          <div className="flex flex-col gap-5">
            <div className="flex items-start justify-between gap-4 border-b border-white/[0.06] pb-4">
              <div>
                <div className="text-xs text-neutral-400">{dateFormatted}</div>
                <div className="flex items-baseline gap-1 mt-0.5 tabular-nums font-mono">
                  <span className="text-4xl font-light tracking-tight text-white">
                    {timeFormatted}
                  </span>
                  <span className="text-lg text-neutral-500">{secondsFormatted}</span>
                </div>
              </div>
              <div className="text-right text-xs text-neutral-500 tabular-nums">
                <div>MagicMirror² Display</div>
                <div className="font-mono mt-0.5">{config.position}</div>
              </div>
            </div>

            {config.position === "top_bar" && (
              <div className="flex justify-center pt-1">
                {suspended ? (
                  <div className="w-full max-w-[460px] py-8 px-4 border border-dashed border-neutral-800 rounded-md text-center text-xs text-neutral-400">
                    Modul im Zustand <span className="font-mono text-amber-300">suspend()</span> –
                    Rotations- und Countdown-Timer wurden gestoppt.
                  </div>
                ) : (
                  renderModuleWidget()
                )}
              </div>
            )}
          </div>

          {/* Middle Region */}
          {config.position === "middle_center" && (
            <div className="flex-1 flex items-center justify-center py-6">
              {suspended ? (
                <div className="w-full max-w-[460px] py-8 px-4 border border-dashed border-neutral-800 rounded-md text-center text-xs text-neutral-400">
                  Modul im Zustand <span className="font-mono text-amber-300">suspend()</span> –
                  Rotations- und Countdown-Timer wurden gestoppt.
                </div>
              ) : (
                renderModuleWidget()
              )}
            </div>
          )}

          {/* Lower Third Region */}
          <div className="pt-4">
            {config.position === "lower_third" && (
              <div className="flex justify-center pb-2">
                {suspended ? (
                  <div className="w-full max-w-[460px] py-8 px-4 border border-dashed border-neutral-800 rounded-md text-center text-xs text-neutral-400">
                    Modul im Zustand <span className="font-mono text-amber-300">suspend()</span> –
                    Rotations- und Countdown-Timer wurden gestoppt.
                  </div>
                ) : (
                  renderModuleWidget()
                )}
              </div>
            )}
            <div className="flex items-center justify-between text-[11px] text-neutral-600 pt-3 border-t border-white/[0.06] tabular-nums">
              <span>MMM-RESTAnnouncements.njk</span>
              <span>
                {displayable.length} sichtbar · Rotation {Math.round(config.rotateInterval / 1000)}s
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-slate-800 bg-[#0B1120] p-5 min-h-[540px] flex flex-col">
          <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-800">
            <div>
              <h3 className="text-sm font-semibold text-white">
                getTemplateData() — Rumpfdaten-Vertrag
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Exakte Datenstruktur, die live an MMM-RESTAnnouncements.njk übergeben wird.
              </p>
            </div>
            <span className="text-xs font-mono text-slate-400 tabular-nums">
              {visibleItems.length} / {displayable.length} Einträge
            </span>
          </div>
          <pre className="flex-1 overflow-auto text-xs font-mono text-slate-200 leading-relaxed">
            {JSON.stringify(templateViewModel, null, 2)}
          </pre>
        </div>
      )}

      {/* Live Display Configuration Bar */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
          <label className="flex flex-col gap-1.5">
            <span className="text-slate-400">maxVisible</span>
            <select
              value={config.maxVisible}
              onChange={(e) => onChangeConfig({ maxVisible: Number(e.target.value) })}
              className="bg-slate-950 border border-slate-800 rounded-md px-2.5 py-1.5 text-slate-100 font-mono tabular-nums"
            >
              {[1, 2, 3, 4, 5].map((num) => (
                <option key={num} value={num}>
                  {num} Einträge
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-slate-400">rotateInterval</span>
            <select
              value={config.rotateInterval}
              onChange={(e) => onChangeConfig({ rotateInterval: Number(e.target.value) })}
              className="bg-slate-950 border border-slate-800 rounded-md px-2.5 py-1.5 text-slate-100 font-mono tabular-nums"
            >
              <option value={4000}>4 Sekunden</option>
              <option value={8000}>8 Sekunden</option>
              <option value={15000}>15 Sekunden</option>
              <option value={0}>Aus (statisch)</option>
            </select>
          </label>

          <label className="flex items-center gap-2 self-end pb-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={config.hideAcknowledged}
              onChange={(e) => onChangeConfig({ hideAcknowledged: e.target.checked })}
              className="rounded border-slate-700 bg-slate-950 text-sky-500 focus:ring-sky-500"
            />
            <span className="text-slate-300">Quittierte ausblenden</span>
          </label>

          <label className="flex items-center gap-2 self-end pb-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={config.showCountdown}
              onChange={(e) => onChangeConfig({ showCountdown: e.target.checked })}
              className="rounded border-slate-700 bg-slate-950 text-sky-500 focus:ring-sky-500"
            />
            <span className="text-slate-300">Countdown zeigen</span>
          </label>
        </div>
      </div>
    </div>
  );
}
