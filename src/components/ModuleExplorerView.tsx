import { useEffect, useMemo, useState } from "react";
import { Check, Copy, Download, FileCode, FolderOpen } from "lucide-react";
import type { MirrorDisplayConfig, ModuleFileEntry } from "../types/announcements";

interface ModuleExplorerViewProps {
  config: MirrorDisplayConfig;
}

export function ModuleExplorerView({ config }: ModuleExplorerViewProps) {
  const [files, setFiles] = useState<ModuleFileEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState("MMM-Announcements.js");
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

  const generatedConfig = useMemo(() => {
    return `{
  module: "MMM-Announcements",
  position: "top_left",
  config: {
    apiPort: 8791,
    apiHost: "0.0.0.0",
    timeZone: "${config.timeZone}",
    storageCapBytes: 500 * 1024 * 1024,
    showOverview: ${config.showOverview},
    overviewLimit: ${config.overviewLimit},
    overviewHorizonHours: 24,
    showCompleted: ${config.showCompleted},
    showSkipped: ${config.showSkipped},
    showDisabled: ${config.showDisabled},
    overlayBlur: ${config.overlayBlur},
    monochromeOverview: ${config.monochromeOverview}
  }
},`;
  }, [config]);

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1800);
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-7 rounded-xl border border-slate-800 bg-slate-900/70 p-5 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-white">
                MagicMirror² config.js Snippet (synchron mit Simulator)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Token gehört nicht hierher, sondern als <span className="font-mono">ANNOUNCEMENT_API_TOKEN</span> in <span className="font-mono">/home/pi/magicmirror.env</span>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => copyText("config", generatedConfig)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-sky-300 border border-slate-700 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              {copiedKey === "config" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedKey === "config" ? "Kopiert" : "Kopieren"}
            </button>
          </div>
          <pre className="flex-1 overflow-auto rounded-lg bg-[#0B1120] border border-slate-800 p-3.5 text-xs font-mono text-slate-200 leading-relaxed">
            {generatedConfig}
          </pre>
        </div>

        <div className="lg:col-span-5 rounded-xl border border-slate-800 bg-slate-900/70 p-5 flex flex-col justify-between gap-4">
          <div className="space-y-2.5 text-xs text-slate-300 leading-relaxed">
            <h3 className="text-sm font-semibold text-white">Raspberry Pi &amp; GitOps Deployment</h3>
            <p>
              Das Paket in <span className="font-mono text-sky-300">MMM-Announcements/</span> ist direkt bereit für <span className="font-mono">~/MagicMirror/modules/MMM-Announcements</span>:
            </p>
            <ol className="list-decimal list-inside space-y-1.5">
              <li>
                <span className="font-mono text-slate-100">npm ci --omit=dev</span> installiert nur <span className="font-mono">swagger-ui-dist</span> (kein Dev-Ballast auf dem Pi).
              </li>
              <li>
                <span className="font-mono text-slate-100">data/</span> liegt in <span className="font-mono">.gitignore</span> und gehört exklusiv dem laufenden Modul.
              </li>
              <li>
                <span className="font-mono text-slate-100">npm test</span> führt die eingebaute <span className="font-mono">node --test</span>-Suite lokal oder in Gitea CI aus.
              </li>
            </ol>
          </div>
          <div className="pt-3 border-t border-slate-800 flex items-center justify-between">
            <span className="text-xs text-slate-400 tabular-nums">{files.length} Modul-Dateien</span>
            <a
              href="/api/workbench/download"
              download="MMM-Announcements.zip"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-sky-500 text-slate-950 hover:bg-sky-400 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              MMM-Announcements.zip
            </a>
          </div>
        </div>
      </div>

      {error ? (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-xs text-red-200">
          {error}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-4 rounded-xl border border-slate-800 bg-slate-900/50 divide-y divide-slate-800/80 overflow-hidden">
            <div className="px-4 py-3 text-xs font-semibold text-slate-200 bg-slate-900/90 flex items-center gap-2">
              <FolderOpen className="w-4 h-4 text-sky-400" />
              <span>MMM-Announcements/</span>
            </div>
            {loading ? (
              <div className="p-4 text-xs text-slate-400">Lade Projektdateien …</div>
            ) : (
              files.map((file) => (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => setSelectedPath(file.path)}
                  className={`w-full text-left px-4 py-2.5 transition-colors flex items-center justify-between gap-2 ${
                    file.path === activeFile?.path
                      ? "bg-slate-800/80 text-white"
                      : "text-slate-300 hover:bg-slate-800/30"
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
              ))
            )}
          </div>

          <div className="lg:col-span-8 rounded-xl border border-slate-800 bg-[#0B1120] overflow-hidden">
            {activeFile ? (
              <>
                <div className="px-4 py-3 border-b border-slate-800 bg-slate-900/80 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-2 text-xs min-w-0">
                    <span className="font-mono font-medium text-white truncate">
                      MMM-Announcements/{activeFile.path}
                    </span>
                    <span className="text-slate-600">·</span>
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
