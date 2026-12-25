import { useCallback, useEffect, useState } from "react";
import {
  BookCheck,
  Download,
  FolderCode,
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
  AnnouncementStats,
  MirrorConfig,
  SecurityState,
  WorkbenchView
} from "./types/announcements";
import { DEFAULT_MIRROR_CONFIG } from "./types/announcements";

const INITIAL_STATS: AnnouncementStats = {
  total: 0,
  active: 0,
  scheduled: 0,
  acknowledged: 0,
  expired: 0,
  criticalActive: 0
};

const NAV_ITEMS: Array<{
  id: WorkbenchView;
  label: string;
  breadcrumb: string;
  icon: typeof Monitor;
}> = [
  {
    id: "simulator",
    label: "Live-Simulator",
    breadcrumb: "Live-Simulator & Steuerung",
    icon: Monitor
  },
  {
    id: "rest",
    label: "REST-Konsole",
    breadcrumb: "REST-API & Endpunkt-Tester",
    icon: Terminal
  },
  {
    id: "files",
    label: "Modul-Dateien",
    breadcrumb: "Projektdateien & config.js",
    icon: FolderCode
  },
  {
    id: "practices",
    label: "Best Practices",
    breadcrumb: "MagicMirror² Richtlinien",
    icon: BookCheck
  }
];

export default function App() {
  const [activeView, setActiveView] = useState<WorkbenchView>("simulator");
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [stats, setStats] = useState<AnnouncementStats>(INITIAL_STATS);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState<string | null>(null);
  const [mirrorConfig, setMirrorConfig] = useState<MirrorConfig>(DEFAULT_MIRROR_CONFIG);
  const [security, setSecurity] = useState<SecurityState>({
    authRequired: false,
    managedByEnv: false,
    routePrefix: "/MMM-RESTAnnouncements/api/v1"
  });
  const [clientApiKey, setClientApiKey] = useState("");

  const buildAuthHeaders = useCallback(
    (includeJson = false): Record<string, string> => {
      const headers: Record<string, string> = {};
      if (includeJson) {
        headers["Content-Type"] = "application/json";
      }
      if (clientApiKey.trim()) {
        headers.Authorization = `Bearer ${clientApiKey.trim()}`;
      }
      return headers;
    },
    [clientApiKey]
  );

  // Fetch initial security configuration
  useEffect(() => {
    fetch("/api/workbench/security")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) {
          setSecurity(data);
        }
      })
      .catch(() => {
        // Keep default security state
      });
  }, []);

  // Subscribe to real-time server events from the live AnnouncementStore
  useEffect(() => {
    const source = new EventSource("/api/workbench/stream");

    source.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data);
        if (Array.isArray(parsed.announcements)) {
          setAnnouncements(parsed.announcements);
        }
        if (parsed.stats) {
          setStats(parsed.stats);
        }
        setLoading(false);
        setApiError(null);
      } catch {
        // Ignore malformed frame
      }
    };

    source.onerror = () => {
      setLoading(false);
    };

    return () => {
      source.close();
    };
  }, []);

  const handleApiErrorResponse = async (res: Response) => {
    try {
      const body = await res.json();
      setApiError(body.message || `Anfrage fehlgeschlagen (HTTP ${res.status})`);
    } catch {
      setApiError(`Anfrage fehlgeschlagen (HTTP ${res.status})`);
    }
  };

  const handleCreate = async (payload: Record<string, unknown>): Promise<boolean> => {
    setApiError(null);
    const res = await fetch(`${security.routePrefix}/announcements`, {
      method: "POST",
      headers: buildAuthHeaders(true),
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      await handleApiErrorResponse(res);
      return false;
    }
    return true;
  };

  const handleUpdate = async (id: string, payload: Record<string, unknown>): Promise<boolean> => {
    setApiError(null);
    const res = await fetch(`${security.routePrefix}/announcements/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: buildAuthHeaders(true),
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      await handleApiErrorResponse(res);
      return false;
    }
    return true;
  };

  const handleAcknowledge = async (id: string): Promise<void> => {
    setApiError(null);
    const res = await fetch(
      `${security.routePrefix}/announcements/${encodeURIComponent(id)}/acknowledge`,
      {
        method: "POST",
        headers: buildAuthHeaders(true),
        body: JSON.stringify({ acknowledgedBy: "Workbench" })
      }
    );
    if (!res.ok) {
      await handleApiErrorResponse(res);
    }
  };

  const handleDelete = async (id: string): Promise<void> => {
    setApiError(null);
    const res = await fetch(`${security.routePrefix}/announcements/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: buildAuthHeaders(false)
    });
    if (!res.ok) {
      await handleApiErrorResponse(res);
    }
  };

  const handleClearExpired = async (): Promise<void> => {
    setApiError(null);
    const res = await fetch(`${security.routePrefix}/announcements/clear`, {
      method: "POST",
      headers: buildAuthHeaders(true),
      body: JSON.stringify({ status: "expired" })
    });
    if (!res.ok) {
      await handleApiErrorResponse(res);
    }
  };

  const handleReseed = async (): Promise<void> => {
    setApiError(null);
    const res = await fetch("/api/workbench/seed", {
      method: "POST",
      headers: buildAuthHeaders(false)
    });
    if (!res.ok) {
      await handleApiErrorResponse(res);
    }
  };

  const handleUpdateServerTestKey = async (
    nextKey: string
  ): Promise<{ ok: boolean; message?: string }> => {
    const res = await fetch("/api/workbench/security", {
      method: "POST",
      headers: buildAuthHeaders(true),
      body: JSON.stringify({ apiKey: nextKey })
    });
    if (!res.ok) {
      try {
        const body = await res.json();
        return { ok: false, message: body.message || `HTTP ${res.status}` };
      } catch {
        return { ok: false, message: `HTTP ${res.status}` };
      }
    }
    const updated = (await res.json()) as SecurityState;
    setSecurity(updated);
    return { ok: true };
  };

  const activeNav = NAV_ITEMS.find((item) => item.id === activeView) || NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-[#0F172A] text-slate-100 flex flex-col lg:flex-row">
      {/* Left Sidebar Navigation (256px) */}
      <aside className="w-full lg:w-64 shrink-0 border-b lg:border-b-0 lg:border-r border-slate-800 bg-[#0B1120] flex flex-col justify-between">
        <div>
          <div className="h-14 px-5 flex items-center border-b border-slate-800">
            <span className="font-semibold text-sm tracking-tight text-white whitespace-nowrap truncate">
              MMM-RESTAnnouncements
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
            <span>MagicMirror² Modul</span>
          </div>
          <div className="font-mono text-[11px] text-slate-500 truncate">
            {security.routePrefix}
          </div>
          <div className="text-[11px] text-slate-500">
            API-Key: {security.authRequired ? "Aktiv" : "Optional (aus)"} · JSON-Persistenz
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb on left, 1 Primary Action on right */}
        <header className="h-14 px-6 border-b border-slate-800 bg-[#0F172A]/95 flex items-center justify-between gap-8 shrink-0">
          <div className="flex items-center gap-2 text-xs min-w-0">
            <span className="text-slate-400 whitespace-nowrap shrink-0">MagicMirror²</span>
            <span aria-hidden="true" className="text-slate-600">
              /
            </span>
            <span className="text-white font-medium truncate">{activeNav.breadcrumb}</span>
          </div>

          <a
            href="/api/workbench/download"
            download="MMM-RESTAnnouncements.zip"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-sky-500 text-slate-950 hover:bg-sky-400 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Modul als ZIP
          </a>
        </header>

        {/* Active View Canvas */}
        <main className="flex-1 p-6 max-w-[1440px] w-full mx-auto">
          {activeView === "simulator" && (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
              <div className="xl:col-span-5">
                <MirrorSimulator
                  announcements={announcements}
                  stats={stats}
                  config={mirrorConfig}
                  onChangeConfig={(patch) =>
                    setMirrorConfig((prev) => ({ ...prev, ...patch }))
                  }
                  onAcknowledge={handleAcknowledge}
                />
              </div>
              <div className="xl:col-span-7">
                <AnnouncementWorkbench
                  announcements={announcements}
                  stats={stats}
                  loading={loading}
                  error={apiError}
                  onCreate={handleCreate}
                  onUpdate={handleUpdate}
                  onAcknowledge={handleAcknowledge}
                  onDelete={handleDelete}
                  onClearExpired={handleClearExpired}
                  onReseed={handleReseed}
                />
              </div>
            </div>
          )}

          {activeView === "rest" && (
            <RestConsoleView
              announcements={announcements}
              security={security}
              clientApiKey={clientApiKey}
              onChangeClientApiKey={setClientApiKey}
              onUpdateServerTestKey={handleUpdateServerTestKey}
            />
          )}

          {activeView === "files" && (
            <ModuleExplorerView config={mirrorConfig} authRequired={security.authRequired} />
          )}

          {activeView === "practices" && <BestPracticesView />}
        </main>
      </div>
    </div>
  );
}
