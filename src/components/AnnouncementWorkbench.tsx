import { useMemo, useState } from "react";
import {
  Check,
  Clock,
  Edit3,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X
} from "lucide-react";
import type {
  Announcement,
  AnnouncementStats,
  AnnouncementStatus,
  Priority
} from "../types/announcements";
import {
  ICON_PRESETS,
  formatDurationCompact,
  priorityLabelDe,
  statusLabelDe
} from "../types/announcements";

interface AnnouncementWorkbenchProps {
  announcements: Announcement[];
  stats: AnnouncementStats;
  loading: boolean;
  error: string | null;
  onCreate: (payload: Record<string, unknown>) => Promise<boolean>;
  onUpdate: (id: string, payload: Record<string, unknown>) => Promise<boolean>;
  onAcknowledge: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClearExpired: () => Promise<void>;
  onReseed: () => Promise<void>;
}

type StatusFilter = "all" | AnnouncementStatus;

interface ComposerState {
  editingId: string | null;
  title: string;
  message: string;
  source: string;
  priority: Priority;
  icon: string;
  expiryMode: "none" | "ttl" | "expiresAt";
  ttlSeconds: string;
  expiresAtLocal: string;
  startsAtLocal: string;
  requiresAck: boolean;
  ackTimeoutSeconds: string;
  metadataText: string;
}

const EMPTY_COMPOSER: ComposerState = {
  editingId: null,
  title: "",
  message: "",
  source: "Workbench",
  priority: "info",
  icon: "fa-solid fa-circle-info",
  expiryMode: "ttl",
  ttlSeconds: "600",
  expiresAtLocal: "",
  startsAtLocal: "",
  requiresAck: false,
  ackTimeoutSeconds: "",
  metadataText: ""
};

function toLocalDateTimeInput(isoString: string | null): string {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

export function AnnouncementWorkbench({
  announcements,
  stats,
  loading,
  error,
  onCreate,
  onUpdate,
  onAcknowledge,
  onDelete,
  onClearExpired,
  onReseed
}: AnnouncementWorkbenchProps) {
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [query, setQuery] = useState("");
  const [composerOpen, setComposerOpen] = useState(false);
  const [composer, setComposer] = useState<ComposerState>(EMPTY_COMPOSER);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const filteredAnnouncements = useMemo(() => {
    const q = query.trim().toLowerCase();
    return announcements.filter((item) => {
      if (filter !== "all" && item.status !== filter) {
        return false;
      }
      if (!q) return true;
      return (
        (item.title || "").toLowerCase().includes(q) ||
        item.message.toLowerCase().includes(q) ||
        (item.source || "").toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q)
      );
    });
  }, [announcements, filter, query]);

  const openNewComposer = () => {
    setFormError(null);
    setComposer(EMPTY_COMPOSER);
    setComposerOpen(true);
  };

  const openEditComposer = (item: Announcement) => {
    setFormError(null);
    setComposer({
      editingId: item.id,
      title: item.title || "",
      message: item.message,
      source: item.source || "",
      priority: item.priority,
      icon: item.icon,
      expiryMode: item.ttl ? "ttl" : item.expiresAt ? "expiresAt" : "none",
      ttlSeconds: item.ttl ? String(item.ttl) : "600",
      expiresAtLocal: toLocalDateTimeInput(item.expiresAt),
      startsAtLocal: toLocalDateTimeInput(item.startsAt),
      requiresAck: item.requiresAck,
      ackTimeoutSeconds: item.ackTimeout ? String(item.ackTimeout) : "",
      metadataText:
        item.metadata && Object.keys(item.metadata).length > 0
          ? JSON.stringify(item.metadata, null, 2)
          : ""
    });
    setComposerOpen(true);
  };

  const applyQuickStartOffset = (seconds: number) => {
    const target = new Date(Date.now() + seconds * 1000);
    setComposer((prev) => ({ ...prev, startsAtLocal: toLocalDateTimeInput(target.toISOString()) }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!composer.message.trim()) {
      setFormError("Bitte einen Nachrichtentext eingeben.");
      return;
    }

    let parsedMetadata: Record<string, unknown> = {};
    if (composer.metadataText.trim()) {
      try {
        const parsed = JSON.parse(composer.metadataText);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          setFormError("Metadaten müssen ein JSON-Objekt sein (z. B. {\"room\": \"Flur\"}).");
          return;
        }
        parsedMetadata = parsed;
      } catch {
        setFormError("Metadaten enthalten ungültiges JSON.");
        return;
      }
    }

    const payload: Record<string, unknown> = {
      title: composer.title.trim() || null,
      message: composer.message.trim(),
      source: composer.source.trim() || null,
      priority: composer.priority,
      icon: composer.icon,
      startsAt: composer.startsAtLocal ? new Date(composer.startsAtLocal).toISOString() : null,
      requiresAck: composer.requiresAck,
      ackTimeout:
        composer.requiresAck && composer.ackTimeoutSeconds.trim()
          ? Number(composer.ackTimeoutSeconds)
          : null,
      metadata: parsedMetadata
    };

    if (composer.expiryMode === "ttl" && composer.ttlSeconds.trim()) {
      payload.ttl = Number(composer.ttlSeconds);
    } else if (composer.expiryMode === "expiresAt" && composer.expiresAtLocal) {
      payload.expiresAt = new Date(composer.expiresAtLocal).toISOString();
    } else if (composer.editingId) {
      payload.ttl = null;
    }

    setSubmitting(true);
    try {
      const ok = composer.editingId
        ? await onUpdate(composer.editingId, payload)
        : await onCreate(payload);
      if (ok) {
        setComposerOpen(false);
        setComposer(EMPTY_COMPOSER);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Compact Stats Bar (Flat Surface, Tabular Numerals, Zero Pill Boxes) */}
      <div className="grid grid-cols-5 divide-x divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/70">
        {[
          { label: "Aktiv", value: stats.active, tone: "text-white" },
          { label: "Kritisch", value: stats.criticalActive, tone: "text-red-400" },
          { label: "Geplant", value: stats.scheduled, tone: "text-sky-400" },
          { label: "Quittiert", value: stats.acknowledged, tone: "text-emerald-400" },
          { label: "Abgelaufen", value: stats.expired, tone: "text-slate-400" }
        ].map((metric) => (
          <div key={metric.label} className="px-3.5 py-3">
            <div className="text-[11px] text-slate-400">{metric.label}</div>
            <div className={`text-lg font-semibold font-mono tabular-nums mt-0.5 ${metric.tone}`}>
              {metric.value}
            </div>
          </div>
        ))}
      </div>

      {/* Action Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg overflow-x-auto">
          {(["all", "active", "scheduled", "acknowledged", "expired"] as StatusFilter[]).map(
            (key) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  filter === key ? "bg-slate-800 text-white" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {key === "all" ? "Alle" : statusLabelDe(key)}
              </button>
            )
          )}
        </div>

        <button
          type="button"
          onClick={composerOpen ? () => setComposerOpen(false) : openNewComposer}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-sky-500 text-slate-950 hover:bg-sky-400 transition-colors whitespace-nowrap shrink-0"
        >
          {composerOpen ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
          {composerOpen ? "Formular schließen" : "Neue Ankündigung"}
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-200">
          {error}
        </div>
      )}

      {/* Composer Form */}
      {composerOpen && (
        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-slate-700 bg-slate-900/90 p-5 flex flex-col gap-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">
              {composer.editingId ? "Ankündigung bearbeiten (PATCH)" : "Ankündigung senden (POST)"}
            </h3>
            <span className="text-xs font-mono text-slate-400">
              {composer.editingId || "/announcements"}
            </span>
          </div>

          {formError && (
            <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-slate-400">Titel (optional)</span>
              <input
                type="text"
                maxLength={120}
                value={composer.title}
                onChange={(e) => setComposer((p) => ({ ...p, title: e.target.value }))}
                placeholder="z. B. Paketdienst oder Wartung"
                className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs">
              <span className="text-slate-400">Quelle / Absender</span>
              <input
                type="text"
                maxLength={80}
                value={composer.source}
                onChange={(e) => setComposer((p) => ({ ...p, source: e.target.value }))}
                placeholder="Home Assistant, Node-RED …"
                className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
              />
            </label>
          </div>

          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-400">Nachrichtentext *</span>
            <textarea
              rows={2}
              maxLength={1000}
              required
              value={composer.message}
              onChange={(e) => setComposer((p) => ({ ...p, message: e.target.value }))}
              placeholder="Wichtige Meldung für das MagicMirror²-Display …"
              className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-slate-400">Priorität</span>
              <select
                value={composer.priority}
                onChange={(e) => {
                  const priority = e.target.value as Priority;
                  const defaultIcon =
                    priority === "critical"
                      ? "fa-solid fa-circle-exclamation"
                      : priority === "warning"
                        ? "fa-solid fa-triangle-exclamation"
                        : "fa-solid fa-circle-info";
                  setComposer((p) => ({ ...p, priority, icon: defaultIcon }));
                }}
                className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-sky-500"
              >
                <option value="info">Info (Standard)</option>
                <option value="warning">Warnung (Bernstein)</option>
                <option value="critical">Kritisch (Priorisiert)</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-xs">
              <span className="text-slate-400">FontAwesome-Icon</span>
              <select
                value={composer.icon}
                onChange={(e) => setComposer((p) => ({ ...p, icon: e.target.value }))}
                className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-sky-500"
              >
                {ICON_PRESETS.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    {preset.label} ({preset.value})
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Timing: Expiry & Scheduled Start */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-800">
            <div className="flex flex-col gap-1.5 text-xs">
              <span className="text-slate-400">Automatischer Ablauf</span>
              <div className="flex gap-2">
                <select
                  value={composer.expiryMode}
                  onChange={(e) =>
                    setComposer((p) => ({
                      ...p,
                      expiryMode: e.target.value as ComposerState["expiryMode"]
                    }))
                  }
                  className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-white"
                >
                  <option value="ttl">TTL (Sek.)</option>
                  <option value="expiresAt">Zeitpunkt</option>
                  <option value="none">Kein Ablauf</option>
                </select>
                {composer.expiryMode === "ttl" && (
                  <input
                    type="number"
                    min={5}
                    max={31536000}
                    value={composer.ttlSeconds}
                    onChange={(e) => setComposer((p) => ({ ...p, ttlSeconds: e.target.value }))}
                    className="flex-1 min-w-0 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 text-xs font-mono tabular-nums text-white"
                    placeholder="600"
                  />
                )}
                {composer.expiryMode === "expiresAt" && (
                  <input
                    type="datetime-local"
                    value={composer.expiresAtLocal}
                    onChange={(e) => setComposer((p) => ({ ...p, expiresAtLocal: e.target.value }))}
                    className="flex-1 min-w-0 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 text-xs font-mono text-white"
                  />
                )}
              </div>
            </div>

            <div className="flex flex-col gap-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Geplante Startzeit (startsAt)</span>
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => applyQuickStartOffset(20)}
                    className="text-sky-400 hover:underline"
                  >
                    +20s
                  </button>
                  <button
                    type="button"
                    onClick={() => applyQuickStartOffset(120)}
                    className="text-sky-400 hover:underline"
                  >
                    +2m
                  </button>
                  {composer.startsAtLocal && (
                    <button
                      type="button"
                      onClick={() => setComposer((p) => ({ ...p, startsAtLocal: "" }))}
                      className="text-slate-400 hover:text-white"
                    >
                      Sofort
                    </button>
                  )}
                </div>
              </div>
              <input
                type="datetime-local"
                value={composer.startsAtLocal}
                onChange={(e) => setComposer((p) => ({ ...p, startsAtLocal: e.target.value }))}
                className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 text-xs font-mono text-white"
              />
            </div>
          </div>

          {/* Acknowledgment & Custom Metadata for Rumpfdaten */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-800">
            <div className="flex flex-col gap-2 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={composer.requiresAck}
                  onChange={(e) => setComposer((p) => ({ ...p, requiresAck: e.target.checked }))}
                  className="rounded border-slate-700 bg-slate-950 text-sky-500"
                />
                <span className="text-slate-200">Bestätigung / Quittierung erforderlich</span>
              </label>
              {composer.requiresAck && (
                <label className="flex items-center gap-2">
                  <span className="text-slate-400 whitespace-nowrap">Auto-Quittierung (Sek.):</span>
                  <input
                    type="number"
                    min={5}
                    value={composer.ackTimeoutSeconds}
                    onChange={(e) =>
                      setComposer((p) => ({ ...p, ackTimeoutSeconds: e.target.value }))
                    }
                    placeholder="optional"
                    className="w-28 bg-slate-950 border border-slate-800 rounded-md px-2 py-1 text-xs font-mono tabular-nums text-white"
                  />
                </label>
              )}
            </div>

            <label className="flex flex-col gap-1 text-xs">
              <span className="text-slate-400">Rumpfdaten-Metadaten (optionales JSON)</span>
              <input
                type="text"
                value={composer.metadataText}
                onChange={(e) => setComposer((p) => ({ ...p, metadataText: e.target.value }))}
                placeholder='{"room": "Flur", "severityCode": 2}'
                className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
              />
            </label>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setComposerOpen(false)}
              className="px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-white transition-colors"
            >
              Abbrechen
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-sky-500 text-slate-950 hover:bg-sky-400 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              {submitting
                ? "Sende …"
                : composer.editingId
                  ? "Änderungen speichern"
                  : "Per REST senden"}
            </button>
          </div>
        </form>
      )}

      {/* Search & Maintenance Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Nach Titel, Nachricht, Quelle oder ID filtern …"
            className="w-full bg-slate-900 border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
          />
        </div>
        <div className="flex items-center gap-2">
          {stats.expired > 0 && (
            <button
              type="button"
              onClick={onClearExpired}
              className="px-2.5 py-1.5 text-xs text-slate-300 hover:text-white border border-slate-800 rounded-lg hover:border-slate-700 transition-colors whitespace-nowrap"
            >
              Abgelaufene leeren ({stats.expired})
            </button>
          )}
          <button
            type="button"
            onClick={onReseed}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-slate-300 hover:text-white border border-slate-800 rounded-lg hover:border-slate-700 transition-colors whitespace-nowrap"
          >
            <RotateCcw className="w-3 h-3" />
            Demo-Daten
          </button>
        </div>
      </div>

      {/* Announcements Table / List */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 divide-y divide-slate-800/80 overflow-hidden">
        {loading ? (
          <div className="p-6 text-xs text-slate-400">Lade Ankündigungen …</div>
        ) : filteredAnnouncements.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm text-slate-300">Keine Ankündigungen für diesen Filter.</p>
            <p className="text-xs text-slate-500 mt-1">
              Legen Sie eine neue Meldung per REST an oder laden Sie die Beispiel-Datensätze.
            </p>
            <button
              type="button"
              onClick={openNewComposer}
              className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-sky-500 text-slate-950 hover:bg-sky-400 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              Erste Ankündigung senden
            </button>
          </div>
        ) : (
          filteredAnnouncements.map((item) => {
            const priorityTone =
              item.priority === "critical"
                ? "text-red-400"
                : item.priority === "warning"
                  ? "text-amber-400"
                  : "text-sky-400";
            const statusTone =
              item.status === "active"
                ? "text-emerald-400"
                : item.status === "scheduled"
                  ? "text-sky-400"
                  : item.status === "acknowledged"
                    ? "text-slate-300"
                    : "text-slate-500";
            return (
              <div
                key={item.id}
                className="px-4 py-3.5 hover:bg-slate-800/40 transition-colors flex items-start justify-between gap-4"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                    <span className="font-semibold text-white">
                      {item.title || "Ohne Titel"}
                    </span>
                    <span className={`text-xs font-medium ${priorityTone}`}>
                      {priorityLabelDe(item.priority)}
                    </span>
                    <span aria-hidden="true" className="text-slate-600">
                      ·
                    </span>
                    <span className={`text-xs ${statusTone}`}>{statusLabelDe(item.status)}</span>
                  </div>

                  <p className="text-xs text-slate-300 mt-1 leading-relaxed break-words">
                    {item.message}
                  </p>

                  <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400 font-mono tabular-nums">
                    <span>{item.id}</span>
                    {item.source && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-sans">{item.source}</span>
                      </>
                    )}
                    {item.status === "scheduled" && item.startsInSeconds > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 text-sky-300">
                          <Clock className="w-3 h-3" />
                          Start in {formatDurationCompact(item.startsInSeconds)}
                        </span>
                      </>
                    )}
                    {item.remainingSeconds !== null && item.status !== "expired" && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Ablauf in {formatDurationCompact(item.remainingSeconds)}</span>
                      </>
                    )}
                    {item.requiresAck && !item.acknowledged && item.status === "active" && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-sans text-amber-300">
                          Quittierung offen
                          {item.ackRemainingSeconds !== null
                            ? ` (Auto in ${formatDurationCompact(item.ackRemainingSeconds)})`
                            : ""}
                        </span>
                      </>
                    )}
                    {item.acknowledged && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-sans text-emerald-400">
                          Quittiert ({item.acknowledgedBy || "REST"})
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {!item.acknowledged && item.status !== "expired" && (
                    <button
                      type="button"
                      onClick={() => onAcknowledge(item.id)}
                      title="Per REST quittieren"
                      className="p-1.5 rounded-md text-slate-400 hover:text-emerald-400 hover:bg-slate-800 transition-colors"
                    >
                      <Check className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openEditComposer(item)}
                    title="Bearbeiten (PATCH)"
                    className="p-1.5 rounded-md text-slate-400 hover:text-sky-300 hover:bg-slate-800 transition-colors"
                  >
                    <Edit3 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDelete(item.id)}
                    title="Löschen (DELETE)"
                    className="p-1.5 rounded-md text-slate-400 hover:text-red-400 hover:bg-slate-800 transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
