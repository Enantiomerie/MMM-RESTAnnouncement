import { useRef, useState } from "react";
import {
  Calendar,
  Film,
  Image as ImageIcon,
  Play,
  Plus,
  Power,
  Repeat,
  RotateCcw,
  Trash2,
  Upload,
  Volume2,
  X
} from "lucide-react";
import type { Announcement, ScheduleSnapshot } from "../types/announcements";
import { formatClockTime, statusLabelDe } from "../types/announcements";

interface AnnouncementWorkbenchProps {
  announcements: Announcement[];
  schedule: ScheduleSnapshot | null;
  loading: boolean;
  error: string | null;
  tokenReady: boolean;
  onCreate: (payload: Record<string, unknown>) => Promise<boolean>;
  onToggleEnabled: (ann: Announcement) => Promise<void>;
  onPlayNow: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onUploadMedia: (id: string, file: File) => Promise<void>;
  onDetachMedia: (id: string, sha256: string) => Promise<void>;
  onReseed: () => Promise<void>;
}

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function getConstellationLabel(ann: Announcement): string {
  const hasText = Boolean(ann.title || ann.text);
  const hasImage = ann.media.some((m) => m.kind === "image");
  const hasAudio = ann.media.some((m) => m.kind === "audio");
  const hasVideo = ann.media.some((m) => m.kind === "video");

  const parts: string[] = [];
  if (hasText) parts.push("Text");
  if (hasImage) parts.push("Bild");
  if (hasAudio) parts.push("MP3");
  if (hasVideo) parts.push("MP4");

  if (parts.length === 0) return "Leer";
  if (parts.length === 1) return `Nur ${parts[0]}`;
  return parts.join(" + ");
}

export function AnnouncementWorkbench({
  announcements,
  schedule,
  loading,
  error,
  tokenReady,
  onCreate,
  onToggleEnabled,
  onPlayNow,
  onDelete,
  onUploadMedia,
  onDetachMedia,
  onReseed
}: AnnouncementWorkbenchProps) {
  const [composerOpen, setComposerOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [triggerMode, setTriggerMode] = useState<"single" | "series" | "manual">("single");
  const [scheduledAtLocal, setScheduledAtLocal] = useState(() =>
    toLocalDateTimeInput(new Date(Date.now() + 10 * 60 * 1000))
  );
  const [cronExpr, setCronExpr] = useState("15 7 * * 1-5");
  const [durationSec, setDurationSec] = useState("12");
  const [repeatCount, setRepeatCount] = useState("1");
  const [repeatGapTime, setRepeatGapTime] = useState("500");
  const [submitting, setSubmitting] = useState(false);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadTargetIdRef = useRef<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload: Record<string, unknown> = {
      title: title.trim() || null,
      text: text.trim() || null,
      durationSec: Number(durationSec) || 15,
      repeatCount: Number(repeatCount) || 1,
      repeatGapTime: Number(repeatGapTime) || 0,
      enabled: true
    };
    if (triggerMode === "single" && scheduledAtLocal) {
      payload.scheduledAt = new Date(scheduledAtLocal).toISOString();
    } else if (triggerMode === "series" && cronExpr.trim()) {
      payload.cron = cronExpr.trim();
    }

    setSubmitting(true);
    try {
      const ok = await onCreate(payload);
      if (ok) {
        setTitle("");
        setText("");
        setRepeatCount("1");
        setRepeatGapTime("500");
        setComposerOpen(false);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const triggerMediaPicker = (announcementId: string) => {
    uploadTargetIdRef.current = announcementId;
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
      fileInputRef.current.click();
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetId = uploadTargetIdRef.current;
    if (!file || !targetId) return;
    setUploadingId(targetId);
    try {
      await onUploadMedia(targetId, file);
    } finally {
      setUploadingId(null);
    }
  };

  const upcomingCount = schedule?.upcoming.filter((u) => u.status === "scheduled").length || 0;
  const playedCount = schedule?.recentHistory.filter((h) => h.status === "played").length || 0;
  const skippedCount = schedule?.recentHistory.filter((h) => h.status === "skipped").length || 0;
  const disabledCount = announcements.filter((a) => !a.enabled).length;

  return (
    <div className="flex flex-col gap-4">
      <input
        ref={fileInputRef}
        type="file"
        accept=".png,.jpg,.jpeg,.gif,.webp,.mp3,.mp4"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* Flat Stats Strip */}
      <div className="grid grid-cols-4 divide-x divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/70">
        {[
          { label: "Anstehend (48h)", value: upcomingCount, tone: "text-white" },
          { label: "Abgespielt", value: playedCount, tone: "text-emerald-400" },
          { label: "Übersprungen", value: skippedCount, tone: "text-amber-400" },
          { label: "Pausiert", value: disabledCount, tone: "text-slate-400" }
        ].map((stat) => (
          <div key={stat.label} className="px-3.5 py-3">
            <div className="text-[11px] text-slate-400">{stat.label}</div>
            <div className={`text-lg font-semibold font-mono tabular-nums mt-0.5 ${stat.tone}`}>
              {stat.value}
            </div>
          </div>
        ))}
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-white">Announcements (/api/v1)</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Erlaubte Medien: Bild, MP3 (≤ 10 s), MP4 (≤ 10 s), Bild+MP3. Verboten: MP3+MP4 &amp; Bild+MP4.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!tokenReady}
            onClick={onReseed}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs text-slate-300 hover:text-white border border-slate-800 rounded-lg hover:border-slate-700 disabled:opacity-40 transition-colors whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Demo-Daten
          </button>
          <button
            type="button"
            disabled={!tokenReady}
            onClick={() => setComposerOpen((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-sky-500 text-slate-950 hover:bg-sky-400 disabled:opacity-40 transition-colors whitespace-nowrap"
          >
            {composerOpen ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            {composerOpen ? "Schließen" : "Neues Announcement"}
          </button>
        </div>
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
            <h3 className="text-sm font-semibold text-white">Announcement anlegen (POST /api/v1/announcements)</h3>
            <span className="text-[11px] font-mono text-slate-400">Medien direkt danach anhängbar</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">Titel (optional)</span>
              <input
                type="text"
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="z. B. Schwimmbeutel einpacken"
                className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-slate-400">Auslöse-Art</span>
              <select
                value={triggerMode}
                onChange={(e) => setTriggerMode(e.target.value as "single" | "series" | "manual")}
                className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-white"
              >
                <option value="single">Einzeltermin (scheduledAt — n8n Tagesregel)</option>
                <option value="manual">Nur Sofort-Wiedergabe (POST /play)</option>
                <option value="series">Serie (5-Feld-Cron)</option>
              </select>
            </label>
          </div>

          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-400">Anzeigetext (optional bei reinem Bild/MP3/MP4)</span>
            <textarea
              rows={2}
              maxLength={1000}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Wichtige Durchsage für das Vollbild-Overlay …"
              className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
            {triggerMode === "single" && (
              <label className="flex flex-col gap-1 sm:col-span-2">
                <span className="text-slate-400">Zeitpunkt (scheduledAt)</span>
                <input
                  type="datetime-local"
                  value={scheduledAtLocal}
                  onChange={(e) => setScheduledAtLocal(e.target.value)}
                  className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 font-mono text-xs text-white"
                />
              </label>
            )}

            {triggerMode === "series" && (
              <label className="flex flex-col gap-1 sm:col-span-2">
                <span className="text-slate-400">Cron (MM²-Zeitzone)</span>
                <input
                  type="text"
                  value={cronExpr}
                  onChange={(e) => setCronExpr(e.target.value)}
                  placeholder="15 7 * * 1-5"
                  className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 font-mono text-xs text-white"
                />
              </label>
            )}

            <label className="flex flex-col gap-1">
              <span className="text-slate-400">Mindestdauer (s)</span>
              <input
                type="number"
                min={1}
                max={3600}
                value={durationSec}
                onChange={(e) => setDurationSec(e.target.value)}
                className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 font-mono tabular-nums text-xs text-white"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-slate-400">Wiederholungen</span>
              <input
                type="number"
                min={1}
                max={10}
                value={repeatCount}
                onChange={(e) => setRepeatCount(e.target.value)}
                className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 font-mono tabular-nums text-xs text-white"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-slate-400">repeatGapTime (ms)</span>
              <input
                type="number"
                min={0}
                max={10000}
                step={100}
                value={repeatGapTime}
                onChange={(e) => setRepeatGapTime(e.target.value)}
                className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 font-mono tabular-nums text-xs text-white"
              />
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setComposerOpen(false)}
              className="px-3.5 py-2 text-xs text-slate-300 hover:text-white"
            >
              Abbrechen
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-sky-500 text-slate-950 hover:bg-sky-400 disabled:opacity-50"
            >
              {submitting ? "Speichere …" : "Announcement erstellen"}
            </button>
          </div>
        </form>
      )}

      {/* Announcement List */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 divide-y divide-slate-800/80 overflow-hidden">
        {loading ? (
          <div className="p-6 text-xs text-slate-400">Lade Announcements …</div>
        ) : announcements.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm text-slate-300">Noch keine Announcements gespeichert.</p>
            <p className="text-xs text-slate-500 mt-1">
              Legen Sie ein Einzel-Announcement an oder testen Sie einen Datei-Upload (PNG/MP3/MP4 ≤ 10 s).
            </p>
          </div>
        ) : (
          announcements.map((ann) => {
            const thumbImage = ann.media.find((m) => m.kind === "image") || null;
            const constellation = getConstellationLabel(ann);
            return (
            <div
              key={ann.id}
              className={`px-4 py-3.5 hover:bg-slate-800/35 transition-colors flex flex-col gap-2.5 ${
                ann.enabled ? "" : "opacity-65"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  {thumbImage && (
                    <img
                      src={`/api/v1/announcements/${encodeURIComponent(ann.id)}/media/${encodeURIComponent(thumbImage.sha256)}`}
                      alt={ann.title || thumbImage.originalName || "Vorschau"}
                      referrerPolicy="no-referrer"
                      className="w-12 h-9 rounded object-cover border border-slate-700/80 shrink-0 mt-0.5 bg-slate-950"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      {ann.cron ? (
                        <Repeat className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      ) : (
                        <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      )}
                      <span className="font-semibold text-white">
                        {ann.title || ann.media[0]?.originalName || constellation}
                      </span>
                      <span aria-hidden="true" className="text-slate-600">
                        ·
                      </span>
                      <span className="text-xs font-mono text-sky-300">{constellation}</span>
                      <span aria-hidden="true" className="text-slate-600">
                        ·
                      </span>
                      <span
                        className={`text-xs ${
                          ann.lastStatus === "playing"
                            ? "text-sky-400"
                            : ann.lastStatus === "skipped"
                              ? "text-amber-400"
                              : ann.lastStatus === "played"
                                ? "text-emerald-400"
                                : "text-slate-400"
                        }`}
                      >
                        {statusLabelDe(ann.lastStatus)}
                      </span>
                    </div>

                    {ann.text && (
                      <p className="text-xs text-slate-300 mt-1 leading-relaxed break-words">
                        {ann.text}
                      </p>
                    )}

                    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono tabular-nums text-slate-400">
                      <span>
                        {ann.cron
                          ? `Cron: ${ann.cron}`
                          : ann.scheduledAt
                            ? `Termin: ${formatClockTime(ann.scheduledAt)}`
                            : "Sofort / Manuell"}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>Mindestdauer {ann.durationSec}s</span>
                      {ann.repeatCount > 1 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-sky-300">
                            {ann.repeatCount}× ({ann.repeatGapTime} ms Pause)
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="text-slate-500">{ann.id.slice(0, 8)}</span>
                    </div>
                  </div>
                </div>

                {/* Actions (Instant Play, Upload Media, Toggle Enabled, Delete — NO /stop!) */}
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={!tokenReady}
                    onClick={() => onPlayNow(ann.id)}
                    title="Sofort abspielen (POST /play — Preemption)"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-medium bg-sky-500/15 text-sky-300 hover:bg-sky-500/25 disabled:opacity-40 transition-colors whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Play
                  </button>
                  <button
                    type="button"
                    disabled={!tokenReady || uploadingId === ann.id}
                    onClick={() => triggerMediaPicker(ann.id)}
                    title="Bild, MP3 (<=10s) oder MP4 (<=10s) anhängen"
                    className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-40 transition-colors"
                  >
                    <Upload className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={!tokenReady}
                    onClick={() => onToggleEnabled(ann)}
                    title={ann.enabled ? "Pausieren (enabled: false)" : "Aktivieren (enabled: true)"}
                    className={`p-1.5 rounded-md hover:bg-slate-800 disabled:opacity-40 transition-colors ${
                      ann.enabled ? "text-emerald-400" : "text-slate-500"
                    }`}
                  >
                    <Power className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={!tokenReady}
                    onClick={() => onDelete(ann.id)}
                    title="Löschen"
                    className="p-1.5 rounded-md text-slate-400 hover:text-red-400 hover:bg-slate-800 disabled:opacity-40 transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Attached Media Strip */}
              {ann.media.length > 0 && (
                <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-800/70 text-[11px] text-slate-300 font-mono tabular-nums">
                  {ann.media.map((m) => (
                    <div key={m.sha256} className="inline-flex items-center gap-1.5">
                      {m.kind === "image" && <ImageIcon className="w-3.5 h-3.5 text-sky-400" />}
                      {m.kind === "audio" && <Volume2 className="w-3.5 h-3.5 text-emerald-400" />}
                      {m.kind === "video" && <Film className="w-3.5 h-3.5 text-amber-400" />}
                      <span>
                        {m.originalName || `${m.sha256.slice(0, 8)}.${m.ext}`}
                        {m.durationSec !== null ? ` (${m.durationSec}s)` : ""}
                      </span>
                      <button
                        type="button"
                        disabled={!tokenReady}
                        onClick={() => onDetachMedia(ann.id, m.sha256)}
                        title="Medium entfernen"
                        className="text-slate-500 hover:text-red-400 ml-0.5"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            );
          })
        )}
      </div>
    </div>
  );
}
