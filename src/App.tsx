import { useCallback, useEffect, useState } from "react";
import {
  BookCheck,
  Download,
  FolderCode,
  KeyRound,
  Monitor,
  ShieldCheck,
  Terminal
} from "lucide-react";
import { AnnouncementWorkbench } from "./components/AnnouncementWorkbench";
import { BestPracticesView } from "./components/BestPracticesView";
import { MirrorSimulator } from "./components/MirrorSimulator";
import { ModuleExplorerView } from "./components/ModuleExplorerView";
import { RestConsoleView } from "./components/RestConsoleView";
import type {
  Announcement,
  AuthStatusState,
  MirrorDisplayConfig,
  PlayEventPayload,
  ScheduleSnapshot,
  WorkbenchView
} from "./types/announcements";
import { DEFAULT_DISPLAY_CONFIG } from "./types/announcements";

const NAV_ITEMS: Array<{
  id: WorkbenchView;
  label: string;
  breadcrumb: string;
  icon: typeof Monitor;
}> = [
  { id: "simulator", label: "Live-Simulator", breadcrumb: "Spiegel-Simulator & Steuerung", icon: Monitor },
  { id: "rest", label: "API & Swagger", breadcrumb: "/api/v1 Konsole & OpenAPI 3.1", icon: Terminal },
  { id: "files", label: "Modul-Dateien", breadcrumb: "MMM-Announcements/ & config.js", icon: FolderCode },
  { id: "architecture", label: "Architektur", breadcrumb: "Anforderungen & Standards", icon: BookCheck }
];

export default function App() {
  const [activeView, setActiveView] = useState<WorkbenchView>("simulator");
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [schedule, setSchedule] = useState<ScheduleSnapshot | null>(null);
  const [playEvent, setPlayEvent] = useState<PlayEventPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState<string | null>(null);
  const [displayConfig, setDisplayConfig] = useState<MirrorDisplayConfig>(DEFAULT_DISPLAY_CONFIG);

  // Fail-closed Bearer token held strictly in React state memory (never localStorage)
  const [authStatus, setAuthStatus] = useState<AuthStatusState>({
    managedByEnv: false,
    tokenConfigured: false,
    canBootstrap: false
  });
  const [bearerToken, setBearerToken] = useState("");
  const [bootstrapInput, setBootstrapInput] = useState("");
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/workbench/auth-status")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) setAuthStatus(data);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const es = new EventSource("/api/workbench/stream");
    es.onmessage = (evt) => {
      try {
        const parsed = JSON.parse(evt.data);
        if (Array.isArray(parsed.announcements)) setAnnouncements(parsed.announcements);
        if (parsed.schedule) setSchedule(parsed.schedule);
        if (parsed.reason === "playback_started" && parsed.playEvent) {
          setPlayEvent(parsed.playEvent);
        } else if (parsed.reason === "connected" && parsed.playEvent) {
          setPlayEvent(parsed.playEvent);
        } else if (parsed.reason === "playback_finished") {
          setPlayEvent(null);
        }
        setLoading(false);
      } catch {
        // ignore malformed frame
      }
    };
    es.onerror = () => setLoading(false);
    return () => es.close();
  }, []);

  const authHeaders = useCallback(
    (includeJson = false): Record<string, string> => {
      const headers: Record<string, string> = {};
      if (includeJson) headers["Content-Type"] = "application/json";
      if (bearerToken.trim()) headers.Authorization = `Bearer ${bearerToken.trim()}`;
      return headers;
    },
    [bearerToken]
  );

  const parseError = async (res: Response) => {
    try {
      const body = await res.json();
      setApiError(body.detail || body.error || `HTTP ${res.status}`);
    } catch {
      setApiError(`HTTP ${res.status}`);
    }
  };

  const handleClaimBootstrapToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setBootstrapError(null);
    const trimmed = bootstrapInput.trim();
    if (trimmed.length < 8) {
      setBootstrapError("Bitte mindestens 8 Zeichen als Sitzungs-Token wählen.");
      return;
    }
    const res = await fetch("/api/workbench/bootstrap-token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: trimmed })
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      setBootstrapError(body.error || `HTTP ${res.status}`);
      return;
    }
    const nextStatus = (await res.json()) as AuthStatusState;
    setAuthStatus(nextStatus);
    setBearerToken(trimmed);
    setBootstrapInput("");
  };

  const handleCreate = async (payload: Record<string, unknown>): Promise<boolean> => {
    setApiError(null);
    const res = await fetch("/api/v1/announcements", {
      method: "POST",
      headers: authHeaders(true),
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      await parseError(res);
      return false;
    }
    return true;
  };

  const handleToggleEnabled = async (ann: Announcement) => {
    setApiError(null);
    const res = await fetch(`/api/v1/announcements/${encodeURIComponent(ann.id)}`, {
      method: "PATCH",
      headers: authHeaders(true),
      body: JSON.stringify({ enabled: !ann.enabled })
    });
    if (!res.ok) await parseError(res);
  };

  const handlePlayNow = async (id: string) => {
    setApiError(null);
    const res = await fetch(`/api/v1/announcements/${encodeURIComponent(id)}/play`, {
      method: "POST",
      headers: authHeaders(true),
      body: "{}"
    });
    if (!res.ok) await parseError(res);
  };

  const handleDelete = async (id: string) => {
    setApiError(null);
    const res = await fetch(`/api/v1/announcements/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: authHeaders(false)
    });
    if (!res.ok) await parseError(res);
  };

  const handleUploadMedia = async (id: string, file: File) => {
    setApiError(null);
    const formData = new FormData();
    formData.append("file", file);
    const headers: Record<string, string> = {};
    if (bearerToken.trim()) headers.Authorization = `Bearer ${bearerToken.trim()}`;
    const res = await fetch(`/api/v1/announcements/${encodeURIComponent(id)}/media`, {
      method: "POST",
      headers,
      body: formData
    });
    if (!res.ok) await parseError(res);
  };

  const handleDetachMedia = async (id: string, sha256: string) => {
    setApiError(null);
    const res = await fetch(
      `/api/v1/announcements/${encodeURIComponent(id)}/media/${encodeURIComponent(sha256)}`,
      { method: "DELETE", headers: authHeaders(false) }
    );
    if (!res.ok) await parseError(res);
  };

  const handlePlaybackFinished = useCallback(
    (playbackId: string) => {
      setPlayEvent(null);
      if (!bearerToken.trim()) return;
      fetch("/api/workbench/playback-finished", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${bearerToken.trim()}`
        },
        body: JSON.stringify({ playbackId })
      }).catch(() => undefined);
    },
    [bearerToken]
  );

  const handleReseed = async () => {
    setApiError(null);
    const res = await fetch("/api/workbench/seed", {
      method: "POST",
      headers: authHeaders(false)
    });
    if (!res.ok) await parseError(res);
  };

  const tokenReady = Boolean(bearerToken.trim());
  const activeNav = NAV_ITEMS.find((n) => n.id === activeView) || NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-[#0F172A] text-slate-100 flex flex-col lg:flex-row">
      {/* Left Sidebar (256px) */}
      <aside className="w-full lg:w-64 shrink-0 border-b lg:border-b-0 lg:border-r border-slate-800 bg-[#0B1120] flex flex-col justify-between">
        <div>
          <div className="h-14 px-5 flex items-center border-b border-slate-800">
            <span className="font-semibold text-sm tracking-tight text-white whitespace-nowrap truncate">
              MMM-Announcements
            </span>
          </div>

          <nav className="p-3 flex lg:flex-col gap-1 overflow-x-auto" aria-label="Arbeitsbereiche">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = item.id === activeView;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveView(item.id)}
                  className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? "bg-slate-800/90 text-white"
                      : "text-slate-400 hover:text-slate-100 hover:bg-slate-900"
                  }`}
                >
                  <Icon className={`w-4 h-4 shrink-0 ${isActive ? "text-sky-400" : "text-slate-500"}`} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="hidden lg:block p-4 border-t border-slate-800/80 text-xs text-slate-400 space-y-1.5">
          <div className="flex items-center gap-1.5 text-slate-300 font-medium">
            <ShieldCheck className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span>MagicMirror² ≥ 2.38.0</span>
          </div>
          <div className="font-mono text-[11px] text-slate-500">/api/v1 · Port 8791</div>
          <div className="text-[11px] text-slate-500">
            Fail-Closed Bearer · MP3/MP4 ≤ 10 s
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 px-6 border-b border-slate-800 bg-[#0F172A]/95 flex items-center justify-between gap-8 shrink-0">
          <div className="flex items-center gap-2 text-xs min-w-0">
            <span className="text-slate-400 whitespace-nowrap shrink-0">MagicMirror²</span>
            <span aria-hidden="true" className="text-slate-600">/</span>
            <span className="text-white font-medium truncate">{activeNav.breadcrumb}</span>
          </div>

          <a
            href="/api/workbench/download"
            download="MMM-Announcements.zip"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-sky-500 text-slate-950 hover:bg-sky-400 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Modul als ZIP
          </a>
        </header>

        <main className="flex-1 p-6 max-w-[1440px] w-full mx-auto flex flex-col gap-5">
          {/* Fail-Closed Bearer Token Setup / Unlock Banner (only when client has no token in memory) */}
          {!tokenReady && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/[0.06] p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
              <div className="flex items-start gap-3">
                <KeyRound className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="text-xs">
                  <div className="font-semibold text-white">
                    {authStatus.canBootstrap
                      ? "Fail-Closed Schutz aktiv: Einmaliges Vorschau-Token festlegen"
                      : "Bearer Token für geschützte /api/v1-Anfragen eingeben"}
                  </div>
                  <p className="text-slate-300 mt-0.5">
                    {authStatus.canBootstrap
                      ? "ANNOUNCEMENT_API_TOKEN ist in dieser Vorschau noch leer. Vergeben Sie ein Sitzungs-Token (min. 8 Zeichen), um Play, Upload und CRUD direkt zu testen."
                      : "Der Server prüft Authorization: Bearer strikt Fail-Closed. Geben Sie das aktive Token ein (wird nur im Arbeitsspeicher gehalten)."}
                  </p>
                  {bootstrapError && <p className="text-red-300 mt-1">{bootstrapError}</p>}
                </div>
              </div>

              {authStatus.canBootstrap ? (
                <form onSubmit={handleClaimBootstrapToken} className="flex items-center gap-2 shrink-0">
                  <input
                    type="password"
                    value={bootstrapInput}
                    onChange={(e) => setBootstrapInput(e.target.value)}
                    placeholder="Neues Sitzungs-Token (≥ 8 Z.)"
                    className="w-56 bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
                  />
                  <button
                    type="submit"
                    className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-sky-500 text-slate-950 hover:bg-sky-400 transition-colors whitespace-nowrap"
                  >
                    Token aktivieren
                  </button>
                </form>
              ) : (
                <div className="flex items-center gap-2 shrink-0">
                  <input
                    type="password"
                    value={bootstrapInput}
                    onChange={(e) => setBootstrapInput(e.target.value)}
                    placeholder="ANNOUNCEMENT_API_TOKEN"
                    className="w-56 bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-mono text-white placeholder:text-slate-500"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (bootstrapInput.trim()) {
                        setBearerToken(bootstrapInput.trim());
                        setBootstrapInput("");
                      }
                    }}
                    className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-sky-500 text-slate-950 hover:bg-sky-400 transition-colors whitespace-nowrap"
                  >
                    Entsperren
                  </button>
                </div>
              )}
            </div>
          )}

          {activeView === "simulator" && (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
              <div className="xl:col-span-5">
                <MirrorSimulator
                  schedule={schedule}
                  playEvent={playEvent}
                  config={displayConfig}
                  onChangeConfig={(patch) => setDisplayConfig((prev) => ({ ...prev, ...patch }))}
                  onPlaybackFinished={handlePlaybackFinished}
                />
              </div>
              <div className="xl:col-span-7">
                <AnnouncementWorkbench
                  announcements={announcements}
                  schedule={schedule}
                  loading={loading}
                  error={apiError}
                  tokenReady={tokenReady}
                  onCreate={handleCreate}
                  onToggleEnabled={handleToggleEnabled}
                  onPlayNow={handlePlayNow}
                  onDelete={handleDelete}
                  onUploadMedia={handleUploadMedia}
                  onDetachMedia={handleDetachMedia}
                  onReseed={handleReseed}
                />
              </div>
            </div>
          )}

          {activeView === "rest" && (
            <RestConsoleView
              announcements={announcements}
              bearerToken={bearerToken}
              onChangeBearerToken={setBearerToken}
            />
          )}

          {activeView === "files" && <ModuleExplorerView config={displayConfig} />}

          {activeView === "architecture" && <BestPracticesView />}
        </main>
      </div>
    </div>
  );
}
