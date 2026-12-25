import { useMemo, useState } from "react";
import { Check, Copy, ExternalLink, KeyRound, Play, RefreshCw } from "lucide-react";
import type { Announcement } from "../types/announcements";

interface RestConsoleViewProps {
  announcements: Announcement[];
  bearerToken: string;
  onChangeBearerToken: (next: string) => void;
}

interface EndpointSpec {
  id: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  summary: string;
  needsId?: boolean;
  supportsIdempotency?: boolean;
  defaultQuery?: string;
  defaultBody?: string;
}

const ENDPOINTS: EndpointSpec[] = [
  { id: "health", method: "GET", path: "/health", summary: "Health & Speicherverbrauch (öffentlich)" },
  { id: "list", method: "GET", path: "/announcements", summary: "Alle Announcements abrufen" },
  {
    id: "create",
    method: "POST",
    path: "/announcements",
    summary: "Neues Announcement anlegen (inkl. Idempotency-Key)",
    supportsIdempotency: true,
    defaultBody: JSON.stringify(
      {
        title: "Schwimmbeutel einpacken",
        text: "Heute Schwimmunterricht – Handtuch nicht vergessen!",
        scheduledAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        durationSec: 12,
        repeatCount: 3,
        repeatGapTime: 500,
        enabled: true
      },
      null,
      2
    )
  },
  { id: "getOne", method: "GET", path: "/announcements/:id", summary: "Einzelnes Announcement abrufen", needsId: true },
  {
    id: "patch",
    method: "PATCH",
    path: "/announcements/:id",
    summary: "Announcement aktualisieren (z. B. enabled: false)",
    needsId: true,
    defaultBody: JSON.stringify({ enabled: false }, null, 2)
  },
  {
    id: "play",
    method: "POST",
    path: "/announcements/:id/play",
    summary: "Sofort abspielen (höchste Priorität, Preemption)",
    needsId: true,
    supportsIdempotency: true,
    defaultBody: "{}"
  },
  { id: "mediaList", method: "GET", path: "/announcements/:id/media", summary: "Angehängte Medien auflisten", needsId: true },
  { id: "delete", method: "DELETE", path: "/announcements/:id", summary: "Announcement löschen", needsId: true },
  { id: "schedule", method: "GET", path: "/schedule", summary: "Zeitplan & Historie abrufen", defaultQuery: "hours=24" },
  { id: "config", method: "GET", path: "/config", summary: "Laufzeit-Konfiguration & Medien-Limits" },
  { id: "export", method: "GET", path: "/export", summary: "Kompletten JSON-Snapshot exportieren" }
];

function methodColor(method: EndpointSpec["method"]): string {
  if (method === "GET") return "text-sky-400";
  if (method === "POST") return "text-emerald-400";
  if (method === "PATCH") return "text-amber-400";
  return "text-red-400";
}

export function RestConsoleView({
  announcements,
  bearerToken,
  onChangeBearerToken
}: RestConsoleViewProps) {
  const [selectedId, setSelectedId] = useState("create");
  const [targetId, setTargetId] = useState(announcements[0]?.id || "");
  const [queryText, setQueryText] = useState("");
  const [bodyText, setBodyText] = useState(ENDPOINTS[2].defaultBody || "");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [omitAuthHeader, setOmitAuthHeader] = useState(false);
  const [sending, setSending] = useState(false);
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [responseState, setResponseState] = useState<{
    status: number;
    durationMs: number;
    replayed: boolean;
    body: string;
  } | null>(null);

  const active = ENDPOINTS.find((e) => e.id === selectedId) || ENDPOINTS[0];

  const handleSelect = (ep: EndpointSpec) => {
    setSelectedId(ep.id);
    setQueryText(ep.defaultQuery || "");
    setBodyText(ep.defaultBody || "");
    if (ep.needsId && !targetId && announcements[0]) {
      setTargetId(announcements[0].id);
    }
    setResponseState(null);
  };

  const resolvedUrl = useMemo(() => {
    const idVal = targetId.trim() || announcements[0]?.id || "00000000-0000-0000-0000-000000000000";
    const base = `/api/v1${active.path.replace(":id", encodeURIComponent(idVal))}`;
    return queryText.trim() ? `${base}?${queryText.trim()}` : base;
  }, [active.path, targetId, announcements, queryText]);

  const curlCommand = useMemo(() => {
    const origin = typeof window !== "undefined" ? window.location.origin : "http://pi-lan:8791";
    const lines = [`curl -X ${active.method} "${origin}${resolvedUrl}"`];
    if (!omitAuthHeader && active.id !== "health") {
      lines.push('  -H "Authorization: Bearer $ANNOUNCEMENT_API_TOKEN"');
    }
    if (active.supportsIdempotency && idempotencyKey.trim()) {
      lines.push(`  -H "Idempotency-Key: ${idempotencyKey.trim()}"`);
    }
    if (active.method === "POST" || active.method === "PATCH") {
      lines.push('  -H "Content-Type: application/json"');
      if (bodyText.trim()) {
        lines.push(`  -d '${bodyText.replace(/'/g, "'\\''")}'`);
      }
    }
    return lines.join(" \\\n");
  }, [active, resolvedUrl, omitAuthHeader, idempotencyKey, bodyText]);

  const handleSend = async () => {
    setSending(true);
    const started = performance.now();
    try {
      const headers: Record<string, string> = {};
      if (!omitAuthHeader && bearerToken.trim()) {
        headers.Authorization = `Bearer ${bearerToken.trim()}`;
      }
      if (active.supportsIdempotency && idempotencyKey.trim()) {
        headers["Idempotency-Key"] = idempotencyKey.trim();
      }
      if (active.method === "POST" || active.method === "PATCH") {
        headers["Content-Type"] = "application/json";
      }

      const init: RequestInit = { method: active.method, headers };
      if (active.method === "POST" || active.method === "PATCH") {
        init.body = bodyText;
      }

      const res = await fetch(resolvedUrl, init);
      const elapsed = Math.round(performance.now() - started);
      const raw = await res.text();
      let formatted = raw;
      try {
        formatted = JSON.stringify(JSON.parse(raw), null, 2);
      } catch {
        // leave plain text
      }

      setResponseState({
        status: res.status,
        durationMs: elapsed,
        replayed: res.headers.get("Idempotency-Replayed") === "true",
        body: formatted
      });
    } catch (err) {
      setResponseState({
        status: 0,
        durationMs: Math.round(performance.now() - started),
        replayed: false,
        body: err instanceof Error ? err.message : "Netzwerkfehler"
      });
    } finally {
      setSending(false);
    }
  };

  const generateKey = () => {
    const rnd =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `idem-${Date.now()}`;
    setIdempotencyKey(rnd);
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Offline Swagger UI & OpenAPI 3.1 Bar */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-white">
            OpenAPI 3.1 &amp; Offline Swagger UI (/api/v1/docs)
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Lokale Auslieferung über <span className="font-mono text-slate-200">swagger-ui-dist</span> ohne externes CDN · RFC-9457-Fehlerformat · Fail-Closed Bearer Auth.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <a
            href="/api/v1/openapi.yaml"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 border border-slate-700 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            openapi.yaml
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <a
            href="/api/v1/docs"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-sky-500 text-slate-950 hover:bg-sky-400 transition-colors whitespace-nowrap"
          >
            Swagger UI öffnen
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Endpoint List */}
        <div className="lg:col-span-4 rounded-xl border border-slate-800 bg-slate-900/50 divide-y divide-slate-800/80 overflow-hidden">
          <div className="px-4 py-3 text-xs font-semibold text-slate-300 bg-slate-900/90">
            Endpunkte (/api/v1)
          </div>
          {ENDPOINTS.map((ep) => (
            <button
              key={ep.id}
              type="button"
              onClick={() => handleSelect(ep)}
              className={`w-full text-left px-4 py-2.5 transition-colors flex flex-col gap-0.5 ${
                ep.id === active.id ? "bg-slate-800/80" : "hover:bg-slate-800/30"
              }`}
            >
              <div className="flex items-center gap-2 font-mono text-xs">
                <span className={`font-semibold w-14 shrink-0 ${methodColor(ep.method)}`}>
                  {ep.method}
                </span>
                <span className="text-slate-100 truncate">{ep.path}</span>
              </div>
              <span className="text-[11px] text-slate-400">{ep.summary}</span>
            </button>
          ))}
        </div>

        {/* Right: Request Builder & Response */}
        <div className="lg:col-span-8 flex flex-col gap-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 font-mono text-sm min-w-0">
                <span className={`font-semibold shrink-0 ${methodColor(active.method)}`}>
                  {active.method}
                </span>
                <span className="text-white truncate">{resolvedUrl}</span>
              </div>
              <button
                type="button"
                disabled={sending}
                onClick={handleSend}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-sky-500 text-slate-950 hover:bg-sky-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5" />
                {sending ? "Sende …" : "Anfrage senden"}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              {active.needsId && (
                <label className="flex flex-col gap-1">
                  <span className="text-slate-400">Pfad-Parameter :id (UUID)</span>
                  <select
                    value={targetId}
                    onChange={(e) => setTargetId(e.target.value)}
                    className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 font-mono text-xs text-white"
                  >
                    {announcements.length === 0 && <option value="">Keine ID</option>}
                    {announcements.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.id.slice(0, 8)} — {(a.title || a.text || "Announcement").slice(0, 30)}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {active.id === "schedule" && (
                <label className="flex flex-col gap-1">
                  <span className="text-slate-400">Query-Parameter</span>
                  <input
                    type="text"
                    value={queryText}
                    onChange={(e) => setQueryText(e.target.value)}
                    className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 font-mono text-xs text-white"
                  />
                </label>
              )}

              <label className="flex flex-col gap-1">
                <span className="text-slate-400 inline-flex items-center gap-1">
                  <KeyRound className="w-3 h-3" /> Bearer Token (nur im RAM)
                </span>
                <input
                  type="password"
                  value={bearerToken}
                  onChange={(e) => onChangeBearerToken(e.target.value)}
                  className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 font-mono text-xs text-white"
                />
              </label>

              {active.supportsIdempotency && (
                <div className="flex flex-col gap-1">
                  <span className="text-slate-400">Idempotency-Key (optional, n8n Retries)</span>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={idempotencyKey}
                      onChange={(e) => setIdempotencyKey(e.target.value)}
                      placeholder="UUID für Deduplizierung"
                      className="flex-1 min-w-0 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2 font-mono text-xs text-white"
                    />
                    <button
                      type="button"
                      onClick={generateKey}
                      title="Neue UUID erzeugen"
                      className="px-2.5 py-2 rounded-lg border border-slate-800 bg-slate-950 text-slate-300 hover:text-white"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

              <label className="inline-flex items-center gap-2 self-end pb-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={omitAuthHeader}
                  onChange={(e) => setOmitAuthHeader(e.target.checked)}
                  className="rounded border-slate-700 bg-slate-950 text-sky-500"
                />
                <span className="text-slate-300">Ohne Auth-Header senden (401 testen)</span>
              </label>
            </div>

            {(active.method === "POST" || active.method === "PATCH") && (
              <label className="flex flex-col gap-1 text-xs">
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

          <div className="rounded-xl border border-slate-800 bg-[#0B1120] p-5 flex flex-col gap-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-200">Antwort</span>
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
                  {responseState.replayed && (
                    <>
                      <span className="text-slate-600">·</span>
                      <span className="text-sky-400">Idempotency-Replayed</span>
                    </>
                  )}
                  <span className="text-slate-600">·</span>
                  <span className="text-slate-400">{responseState.durationMs} ms</span>
                </div>
              ) : (
                <span className="text-slate-500">Bereit</span>
              )}
            </div>
            <pre className="min-h-[120px] max-h-[300px] overflow-auto text-xs font-mono text-slate-200 leading-relaxed">
              {responseState
                ? responseState.body
                : 'Klicken Sie auf „Anfrage senden", um den echten /api/v1-Endpunkt auszuführen.'}
            </pre>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-300">cURL-Beispiel</span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(curlCommand).catch(() => undefined);
                  setCopiedCurl(true);
                  window.setTimeout(() => setCopiedCurl(false), 1800);
                }}
                className="inline-flex items-center gap-1.5 text-xs text-sky-400 hover:text-sky-300"
              >
                {copiedCurl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedCurl ? "Kopiert" : "Kopieren"}
              </button>
            </div>
            <pre className="overflow-x-auto text-xs font-mono text-slate-300 leading-relaxed">
              {curlCommand}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
