import { useMemo, useState } from "react";
import { Check, Copy, KeyRound, Play, ShieldCheck, ShieldOff } from "lucide-react";
import type { Announcement, SecurityState } from "../types/announcements";

interface RestConsoleViewProps {
  announcements: Announcement[];
  security: SecurityState;
  clientApiKey: string;
  onChangeClientApiKey: (key: string) => void;
  onUpdateServerTestKey: (nextKey: string) => Promise<{ ok: boolean; message?: string }>;
}

interface EndpointSpec {
  id: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  summary: string;
  needsId?: boolean;
  defaultQuery?: string;
  defaultBody?: string;
}

const ENDPOINTS: EndpointSpec[] = [
  {
    id: "health",
    method: "GET",
    path: "/health",
    summary: "Status & Zähler des Moduls abfragen (öffentlich)"
  },
  {
    id: "list",
    method: "GET",
    path: "/announcements",
    summary: "Ankündigungen abrufen (optional gefiltert)",
    defaultQuery: "includeScheduled=true&includeAcknowledged=true"
  },
  {
    id: "create",
    method: "POST",
    path: "/announcements",
    summary: "Neue Ankündigung anlegen",
    defaultBody: JSON.stringify(
      {
        title: "Unwetterwarnung",
        message: "Ab 18:00 Uhr werden starke Sturmböen erwartet. Dachfenster schließen.",
        priority: "warning",
        source: "DWD Webhook",
        icon: "fa-solid fa-triangle-exclamation",
        ttl: 3600,
        requiresAck: true,
        ackTimeout: 600,
        metadata: { region: "Süd", level: 2 }
      },
      null,
      2
    )
  },
  {
    id: "getOne",
    method: "GET",
    path: "/announcements/:id",
    summary: "Einzelne Ankündigung per ID laden",
    needsId: true
  },
  {
    id: "patch",
    method: "PATCH",
    path: "/announcements/:id",
    summary: "Bestehende Ankündigung aktualisieren",
    needsId: true,
    defaultBody: JSON.stringify(
      {
        priority: "critical",
        ttl: 1800
      },
      null,
      2
    )
  },
  {
    id: "ack",
    method: "POST",
    path: "/announcements/:id/acknowledge",
    summary: "Ankündigung quittieren",
    needsId: true,
    defaultBody: JSON.stringify({ acknowledgedBy: "Home Assistant" }, null, 2)
  },
  {
    id: "delete",
    method: "DELETE",
    path: "/announcements/:id",
    summary: "Einzelne Ankündigung dauerhaft löschen",
    needsId: true
  },
  {
    id: "clear",
    method: "POST",
    path: "/announcements/clear",
    summary: "Gefilterte oder alle Ankündigungen bereinigen",
    defaultBody: JSON.stringify({ status: "expired" }, null, 2)
  }
];

function methodColorClass(method: EndpointSpec["method"]): string {
  switch (method) {
    case "GET":
      return "text-sky-400";
    case "POST":
      return "text-emerald-400";
    case "PATCH":
      return "text-amber-400";
    case "DELETE":
      return "text-red-400";
  }
}

export function RestConsoleView({
  announcements,
  security,
  clientApiKey,
  onChangeClientApiKey,
  onUpdateServerTestKey
}: RestConsoleViewProps) {
  const [selectedId, setSelectedId] = useState<string>("create");
  const [targetAnnouncementId, setTargetAnnouncementId] = useState<string>(
    announcements[0]?.id || ""
  );
  const [queryText, setQueryText] = useState<string>("");
  const [bodyText, setBodyText] = useState<string>(ENDPOINTS[2].defaultBody || "");
  const [authHeaderMode, setAuthHeaderMode] = useState<"bearer" | "x-api-key" | "none">("bearer");
  const [sending, setSending] = useState(false);
  const [responseState, setResponseState] = useState<{
    status: number;
    durationMs: number;
    body: string;
  } | null>(null);
  const [copiedCurl, setCopiedCurl] = useState(false);

  const [newTestKeyInput, setNewTestKeyInput] = useState("");
  const [securityMessage, setSecurityMessage] = useState<string | null>(null);

  const activeEndpoint = ENDPOINTS.find((ep) => ep.id === selectedId) || ENDPOINTS[0];

  const handleSelectEndpoint = (ep: EndpointSpec) => {
    setSelectedId(ep.id);
    setQueryText(ep.defaultQuery || "");
    setBodyText(ep.defaultBody || "");
    if (ep.needsId && !targetAnnouncementId && announcements[0]) {
      setTargetAnnouncementId(announcements[0].id);
    }
    setResponseState(null);
  };

  const resolvedPath = useMemo(() => {
    const idVal = targetAnnouncementId.trim() || announcements[0]?.id || "ann_example";
    const base = activeEndpoint.path.replace(":id", encodeURIComponent(idVal));
    const q = queryText.trim();
    return `${security.routePrefix}${base}${q ? `?${q}` : ""}`;
  }, [activeEndpoint.path, targetAnnouncementId, announcements, queryText, security.routePrefix]);

  const curlSnippet = useMemo(() => {
    const origin =
      typeof window !== "undefined" ? window.location.origin : "http://localhost:8080";
    const parts = [`curl -X ${activeEndpoint.method} "${origin}${resolvedPath}"`];
    if (activeEndpoint.method === "POST" || activeEndpoint.method === "PATCH") {
      parts.push('  -H "Content-Type: application/json"');
    }
    if (authHeaderMode === "bearer" && (clientApiKey || security.authRequired)) {
      parts.push(`  -H "Authorization: Bearer ${clientApiKey ? "<API_KEY>" : "YOUR_API_KEY"}"`);
    } else if (authHeaderMode === "x-api-key" && (clientApiKey || security.authRequired)) {
      parts.push(`  -H "X-API-Key: ${clientApiKey ? "<API_KEY>" : "YOUR_API_KEY"}"`);
    }
    if (
      (activeEndpoint.method === "POST" || activeEndpoint.method === "PATCH") &&
      bodyText.trim()
    ) {
      const compact = bodyText.replace(/'/g, "'\\''");
      parts.push(`  -d '${compact}'`);
    }
    return parts.join(" \\\n");
  }, [activeEndpoint.method, resolvedPath, authHeaderMode, clientApiKey, security.authRequired, bodyText]);

  const handleSendRequest = async () => {
    setSending(true);
    const started = performance.now();
    try {
      const headers: Record<string, string> = {};
      if (activeEndpoint.method === "POST" || activeEndpoint.method === "PATCH") {
        headers["Content-Type"] = "application/json";
      }
      if (authHeaderMode === "bearer" && clientApiKey.trim()) {
        headers.Authorization = `Bearer ${clientApiKey.trim()}`;
      } else if (authHeaderMode === "x-api-key" && clientApiKey.trim()) {
        headers["X-API-Key"] = clientApiKey.trim();
      }

      const init: RequestInit = {
        method: activeEndpoint.method,
        headers
      };
      if (activeEndpoint.method === "POST" || activeEndpoint.method === "PATCH") {
        init.body = bodyText;
      }

      const res = await fetch(resolvedPath, init);
      const elapsed = Math.round(performance.now() - started);
      const rawText = await res.text();
      let formatted = rawText;
      try {
        formatted = JSON.stringify(JSON.parse(rawText), null, 2);
      } catch {
        // Keep plain text
      }
      setResponseState({
        status: res.status,
        durationMs: elapsed,
        body: formatted
      });
    } catch (err) {
      setResponseState({
        status: 0,
        durationMs: Math.round(performance.now() - started),
        body: err instanceof Error ? err.message : "Netzwerkfehler"
      });
    } finally {
      setSending(false);
    }
  };

  const handleCopyCurl = async () => {
    try {
      await navigator.clipboard.writeText(curlSnippet);
      setCopiedCurl(true);
      window.setTimeout(() => setCopiedCurl(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted frames
    }
  };

  const handleApplyServerKey = async () => {
    setSecurityMessage(null);
    const trimmed = newTestKeyInput.trim();
    const res = await onUpdateServerTestKey(trimmed);
    if (res.ok) {
      onChangeClientApiKey(trimmed);
      setNewTestKeyInput("");
      setSecurityMessage(
        trimmed
          ? "Optionaler API-Key-Schutz aktiviert. Unauthentifizierte Anfragen liefern jetzt HTTP 401."
          : "API-Key-Schutz deaktiviert (offener lokaler Modus)."
      );
    } else {
      setSecurityMessage(res.message || "Aktualisierung fehlgeschlagen.");
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Optional API-Key Security Test Panel */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start gap-3">
          {security.authRequired ? (
            <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <ShieldOff className="w-5 h-5 text-slate-400 shrink-0 mt-0.5" />
          )}
          <div>
            <h3 className="text-sm font-semibold text-white">
              Optionaler API-Key-Schutz:{" "}
              <span className={security.authRequired ? "text-emerald-400" : "text-slate-400"}>
                {security.authRequired ? "Aktiv" : "Deaktiviert (lokaler Modus)"}
              </span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {security.managedByEnv
                ? "Wird serverseitig über MMM_REST_ANNOUNCEMENTS_API_KEY erzwungen."
                : "Zum Testen von HTTP 401 / Bearer-Auth können Sie hier einen temporären Test-Key im Arbeitsspeicher des Servers setzen."}
            </p>
            {securityMessage && <p className="text-xs text-sky-300 mt-1.5">{securityMessage}</p>}
          </div>
        </div>

        {!security.managedByEnv && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              type="password"
              value={newTestKeyInput}
              onChange={(e) => setNewTestKeyInput(e.target.value)}
              placeholder={security.authRequired ? "Neuer Key (leer = aus)" : "Test-API-Key setzen"}
              className="w-52 bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
            />
            <button
              type="button"
              onClick={handleApplyServerKey}
              className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-slate-800 text-white hover:bg-slate-700 border border-slate-700 transition-colors whitespace-nowrap"
            >
              {newTestKeyInput.trim() ? "Schutz aktivieren" : "Schutz deaktivieren"}
            </button>
          </div>
        )}
      </div>

      {/* Main Split: Endpoint Index + Live Tester */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Endpoint Directory */}
        <div className="lg:col-span-4 rounded-xl border border-slate-800 bg-slate-900/50 divide-y divide-slate-800/80 overflow-hidden">
          <div className="px-4 py-3 text-xs font-semibold text-slate-300 bg-slate-900/90">
            Endpunkte ({security.routePrefix})
          </div>
          {ENDPOINTS.map((ep) => {
            const active = ep.id === activeEndpoint.id;
            return (
              <button
                key={ep.id}
                type="button"
                onClick={() => handleSelectEndpoint(ep)}
                className={`w-full text-left px-4 py-3 transition-colors flex flex-col gap-1 ${
                  active ? "bg-slate-800/80" : "hover:bg-slate-800/30"
                }`}
              >
                <div className="flex items-center gap-2 font-mono text-xs">
                  <span className={`font-semibold w-14 shrink-0 ${methodColorClass(ep.method)}`}>
                    {ep.method}
                  </span>
                  <span className="text-slate-100 truncate">{ep.path}</span>
                </div>
                <span className="text-xs text-slate-400">{ep.summary}</span>
              </button>
            );
          })}
        </div>

        {/* Right: Request Builder & Live Response */}
        <div className="lg:col-span-8 flex flex-col gap-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 font-mono text-sm min-w-0">
                <span className={`font-semibold shrink-0 ${methodColorClass(activeEndpoint.method)}`}>
                  {activeEndpoint.method}
                </span>
                <span className="text-white truncate">{resolvedPath}</span>
              </div>

              <button
                type="button"
                disabled={sending}
                onClick={handleSendRequest}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-sky-500 text-slate-950 hover:bg-sky-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5" />
                {sending ? "Sende …" : "Anfrage senden"}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              {activeEndpoint.needsId && (
                <label className="flex flex-col gap-1">
                  <span className="text-slate-400">Pfad-Parameter :id</span>
                  <select
                    value={targetAnnouncementId}
                    onChange={(e) => setTargetAnnouncementId(e.target.value)}
                    className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 font-mono text-xs text-white"
                  >
                    {announcements.length === 0 && <option value="">Keine ID vorhanden</option>}
                    {announcements.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.id} — {(a.title || a.message).slice(0, 32)}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {activeEndpoint.id === "list" && (
                <label className="flex flex-col gap-1 sm:col-span-2">
                  <span className="text-slate-400">Query-Parameter</span>
                  <input
                    type="text"
                    value={queryText}
                    onChange={(e) => setQueryText(e.target.value)}
                    placeholder="status=active&priority=critical"
                    className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 font-mono text-xs text-white"
                  />
                </label>
              )}

              <label className="flex flex-col gap-1">
                <span className="text-slate-400">Auth-Header für diesen Aufruf</span>
                <select
                  value={authHeaderMode}
                  onChange={(e) =>
                    setAuthHeaderMode(e.target.value as "bearer" | "x-api-key" | "none")
                  }
                  className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white"
                >
                  <option value="bearer">Authorization: Bearer</option>
                  <option value="x-api-key">X-API-Key Header</option>
                  <option value="none">Kein Header (401 testen)</option>
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-slate-400 inline-flex items-center gap-1">
                  <KeyRound className="w-3 h-3" /> Client-API-Key (nur im Speicher)
                </span>
                <input
                  type="password"
                  value={clientApiKey}
                  onChange={(e) => onChangeClientApiKey(e.target.value)}
                  placeholder="Optionaler Schlüssel"
                  className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 font-mono text-xs text-white placeholder:text-slate-600"
                />
              </label>
            </div>

            {(activeEndpoint.method === "POST" || activeEndpoint.method === "PATCH") && (
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="text-slate-400">JSON Request Body</span>
                <textarea
                  rows={8}
                  value={bodyText}
                  onChange={(e) => setBodyText(e.target.value)}
                  spellCheck={false}
                  className="bg-[#0B1120] border border-slate-800 rounded-lg p-3 font-mono text-xs text-slate-100 leading-relaxed focus:outline-none focus:border-sky-500"
                />
              </label>
            )}
          </div>

          {/* Live Response Panel */}
          <div className="rounded-xl border border-slate-800 bg-[#0B1120] p-5 flex flex-col gap-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-200">Server-Antwort</span>
              {responseState ? (
                <div className="flex items-center gap-2 font-mono tabular-nums">
                  <span
                    className={
                      responseState.status >= 200 && responseState.status < 300
                        ? "text-emerald-400"
                        : "text-red-400"
                    }
                  >
                    HTTP {responseState.status}
                  </span>
                  <span aria-hidden="true" className="text-slate-600">
                    ·
                  </span>
                  <span className="text-slate-400">{responseState.durationMs} ms</span>
                </div>
              ) : (
                <span className="text-slate-500">Noch keine Anfrage ausgeführt</span>
              )}
            </div>

            <pre className="min-h-[120px] max-h-[300px] overflow-auto text-xs font-mono text-slate-200 leading-relaxed">
              {responseState
                ? responseState.body
                : 'Klicken Sie auf „Anfrage senden", um den echten Modul-Endpunkt live auszuführen.'}
            </pre>
          </div>

          {/* Copyable curl Command */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-300">cURL-Beispiel</span>
              <button
                type="button"
                onClick={handleCopyCurl}
                className="inline-flex items-center gap-1.5 text-xs text-sky-400 hover:text-sky-300 whitespace-nowrap"
              >
                {copiedCurl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedCurl ? "Kopiert" : "Kopieren"}
              </button>
            </div>
            <pre className="overflow-x-auto text-xs font-mono text-slate-300 leading-relaxed">
              {curlSnippet}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
