import { useEffect, useMemo, useState } from "react";
import { Check, Copy, Download, FileCode, FolderOpen } from "lucide-react";
import type { MirrorConfig, ModuleFileEntry } from "../types/announcements";

interface ModuleExplorerViewProps {
  config: MirrorConfig;
  authRequired: boolean;
}

export function ModuleExplorerView({ config, authRequired }: ModuleExplorerViewProps) {
  const [files, setFiles] = useState<ModuleFileEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>("MMM-RESTAnnouncements.js");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetch("/api/workbench/files")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (!active) return;
        const list = Array.isArray(data.files) ? (data.files as ModuleFileEntry[]) : [];
        setFiles(list);
        if (list.length > 0 && !list.some((f) => f.path === selectedPath)) {
          setSelectedPath(list[0].path);
        }
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Dateien konnten nicht geladen werden.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const activeFile = files.find((f) => f.path === selectedPath) || files[0] || null;

  const generatedConfigSnippet = useMemo(() => {
    return `{
  module: "MMM-RESTAnnouncements",
  position: "${config.position}",
  config: {
    routePrefix: "${config.routePrefix}",
    apiKey: "${authRequired ? "YOUR_SECRET_API_KEY" : ""}",
    persistenceEnabled: ${config.persistenceEnabled},
    persistenceFile: "${config.persistenceFile}",
    maxVisible: ${config.maxVisible},
    rotateInterval: ${config.rotateInterval},
    hideAcknowledged: ${config.hideAcknowledged},
    showIcons: ${config.showIcons},
    showSource: ${config.showSource},
    showCountdown: ${config.showCountdown},
    showHeader: ${config.showHeader},
    hideWhenEmpty: ${config.hideWhenEmpty},
    templatePath: "MMM-RESTAnnouncements.njk"
  }
},`;
  }, [config, authRequired]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Ignore clipboard restriction
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Live config.js Generator & Rumpfdaten Integration Hint */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-7 rounded-xl border border-slate-800 bg-slate-900/70 p-5 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-white">
                MagicMirror² config/config.js (synchron mit Simulator)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Übernimmt direkt Region, maxVisible, rotateInterval und Anzeigeoptionen.
              </p>
            </div>
            <button
              type="button"
              onClick={() => copyText("config", generatedConfigSnippet)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-sky-300 border border-slate-700 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              {copiedKey === "config" ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              {copiedKey === "config" ? "Kopiert" : "Snippet kopieren"}
            </button>
          </div>
          <pre className="flex-1 overflow-auto rounded-lg bg-[#0B1120] border border-slate-800 p-3.5 text-xs font-mono text-slate-200 leading-relaxed">
            {generatedConfigSnippet}
          </pre>
        </div>

        <div className="lg:col-span-5 rounded-xl border border-slate-800 bg-slate-900/70 p-5 flex flex-col justify-between gap-4">
          <div className="flex flex-col gap-3">
            <h3 className="text-sm font-semibold text-white">
              Einbindung Ihrer bestehenden Rumpfdaten
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Das Modul trennt Logik und Darstellung strikt über{" "}
              <span className="font-mono text-sky-300">getTemplate()</span> und{" "}
              <span className="font-mono text-sky-300">getTemplateData()</span>. Ihr bestehendes
              Layout lässt sich ohne Änderungen am Node-Helper einklinken:
            </p>
            <ol className="text-xs text-slate-300 space-y-2 list-decimal list-inside leading-relaxed">
              <li>
                Eigenes Template unter{" "}
                <span className="font-mono text-slate-100">config.templatePath</span> eintragen
                oder <span className="font-mono text-slate-100">MMM-RESTAnnouncements.njk</span>{" "}
                anpassen.
              </li>
              <li>
                Eigene Nutzdaten per REST im Feld{" "}
                <span className="font-mono text-slate-100">metadata</span> mitsenden und im
                Template über <span className="font-mono text-slate-100">item.metadata.*</span>{" "}
                rendern.
              </li>
              <li>
                Farben & Abstände über CSS Custom Properties (
                <span className="font-mono text-slate-100">--mmm-ra-*</span>) in{" "}
                <span className="font-mono text-slate-100">custom.css</span> überschreiben.
              </li>
            </ol>
          </div>

          <div className="pt-3 border-t border-slate-800 flex items-center justify-between gap-3">
            <span className="text-xs text-slate-400 tabular-nums">
              {files.length} Modul-Dateien bereit für ~/MagicMirror/modules/
            </span>
            <a
              href="/api/workbench/download"
              download="MMM-RESTAnnouncements.zip"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-sky-500 text-slate-950 hover:bg-sky-400 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              ZIP laden
            </a>
          </div>
        </div>
      </div>

      {/* File Browser & Code Viewer */}
      {error ? (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-xs text-red-200">
          {error}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-4 rounded-xl border border-slate-800 bg-slate-900/50 divide-y divide-slate-800/80 overflow-hidden">
            <div className="px-4 py-3 text-xs font-semibold text-slate-200 bg-slate-900/90 flex items-center gap-2">
              <FolderOpen className="w-4 h-4 text-sky-400" />
              <span>MMM-RESTAnnouncements/</span>
            </div>
            {loading ? (
              <div className="p-4 text-xs text-slate-400">Lade Projektstruktur …</div>
            ) : (
              files.map((file) => {
                const isSelected = file.path === activeFile?.path;
                return (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => setSelectedPath(file.path)}
                    className={`w-full text-left px-4 py-2.5 transition-colors flex items-center justify-between gap-2 ${
                      isSelected ? "bg-slate-800/80 text-white" : "text-slate-300 hover:bg-slate-800/30"
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0 font-mono text-xs">
                      <FileCode className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      <span className="truncate">{file.path}</span>
                    </span>
                    <span className="text-[11px] font-mono text-slate-500 tabular-nums shrink-0">
                      {file.lines} Z.
                    </span>
                  </button>
                );
              })
            )}
          </div>

          <div className="lg:col-span-8 rounded-xl border border-slate-800 bg-[#0B1120] overflow-hidden">
            {activeFile ? (
              <>
                <div className="px-4 py-3 border-b border-slate-800 bg-slate-900/80 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-2 text-xs min-w-0">
                    <span className="font-mono font-medium text-white truncate">
                      MMM-RESTAnnouncements/{activeFile.path}
                    </span>
                    <span aria-hidden="true" className="text-slate-600">
                      ·
                    </span>
                    <span className="font-mono text-slate-400 tabular-nums shrink-0">
                      {activeFile.lines} Zeilen · {(activeFile.size / 1024).toFixed(1)} KB
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText(activeFile.path, activeFile.content)}
                    className="inline-flex items-center gap-1.5 text-xs text-sky-400 hover:text-sky-300 whitespace-nowrap shrink-0"
                  >
                    {copiedKey === activeFile.path ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedKey === activeFile.path ? "Kopiert" : "Datei kopieren"}
                  </button>
                </div>
                <pre className="p-4 max-h-[580px] overflow-auto text-xs font-mono text-slate-200 leading-relaxed">
                  {activeFile.content}
                </pre>
              </>
            ) : (
              <div className="p-6 text-xs text-slate-400">Keine Datei ausgewählt.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
