import { CheckCircle2 } from "lucide-react";

const SPEC_MATRIX = [
  {
    area: "API-Standard",
    decision: "/api/v1 + OpenAPI 3.1 + RFC 9457 + Offline Swagger UI (/api/v1/docs)",
    detail:
      "Langlebiges Pfad-Präfix /api/v1 (Redirect von /docs), openapi.yaml als Source of Truth im Modul-Root, lokale swagger-ui-dist Assets ohne CDN, Problem Details bei Fehlern, kein /stop-Endpunkt."
  },
  {
    area: "Sicherheit",
    decision: "Fail-Closed Bearer Auth (ANNOUNCEMENT_API_TOKEN) + timingSafeEqual",
    detail:
      "Eigener Port 8791 (getrennt von :8080), Header-only Bearer Token, verweigert alle geschützten Routen wenn Token fehlt, niemals Bodies oder Auth-Header in pm2-Logs."
  },
  {
    area: "Idempotenz",
    decision: "Idempotency-Key auf allen POST-Routen",
    detail:
      "Verhindert doppelte Durchsagen bei n8n-Retries; identischer Key + gleicher Body liefert gecachte Antwort (Idempotency-Replayed: true), anderer Body liefert HTTP 409."
  },
  {
    area: "Medien-Pipeline",
    decision: "Magic Bytes + MP3 & MP4 ≤ 10 s + Verbotene Kombinationen",
    detail:
      "Erkennt png/jpg/gif/webp/mp3/mp4 rein an Magic Bytes (415 sonst). Reiner Node-Parser prüft MP4 mvhd und MP3 MPEG-Frames auf ≤ 10 s (413 sonst). Blockiert mp3+mp4 sowie image+mp4 (400)."
  },
  {
    area: "Speicher & Persistenz",
    decision: "SHA-256 Blobs + Harter 500-MB-Cap (507) + Atomare JSON-Queue",
    detail:
      "Identische Re-Uploads kosten 0 Bytes; bei Cap-Erreichen HTTP 507 ohne Eviction; Boot- und Monats-GC; atomares .tmp + rename für announcements.json & schedule.json."
  },
  {
    area: "Zeitplanung & Playback",
    decision: "Einzeltermine (scheduledAt) & Cron + Variante A + repeatCount",
    detail:
      "Auswertung in MagicMirror²-Zeitzone; Single-Slot (Drop + warn-Log bei Konflikt, ältestes createdAt gewinnt); Instant-Play mit Preemption; repeatCount + repeatGapTime (500 ms) ohne DOM-Neuaufbau."
  },
  {
    area: "Visualisierung",
    decision: "1-Zeilen-CSS-Grid im Ruhezustand + Vollbild-Overlay (nur Ebene 3)",
    detail:
      "Kein Background-Layer; Ebene 3 mit rgba(0,0,0,0.88) + optionalem Blur, platzsparendem SVG-Kreisring für Zeit & 1/3-Zähler, sauber für alle erlaubten Medienkombinationen."
  },
  {
    area: "Tests & Ops",
    decision: "node --test Suite + MagicMirror² ≥ 2.38.0 + Gitea GitOps",
    detail:
      "Automatisierte Node-22-Tests ohne Zusatz-Frameworks, data/ in .gitignore, config.js.template im Repo, pm2-Logging inkl. 15-Min-Heartbeat und ANNOUNCEMENT_LOG_LEVEL=debug."
  }
];

export function BestPracticesView() {
  return (
    <div className="flex flex-col gap-6">
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
        <h2 className="text-base font-semibold text-white">
          MMM-Announcements — Architektur &amp; Anforderungs-Abgleich
        </h2>
        <p className="text-xs text-slate-400 mt-1 max-w-3xl leading-relaxed">
          Zusammenführung Ihrer <span className="font-mono text-slate-200">REQUIREMENTS.md</span>,
          der ergänzten Design-Entscheidungen (<span className="font-mono">/api/v1</span>, MP3 ≤ 10 s,
          kein Bild+Video/MP3+Video, Kreisring-Fortschritt, <span className="font-mono">repeatCount</span> +{" "}
          <span className="font-mono">repeatGapTime</span>) und der MagicMirror²-Best-Practices.
        </p>
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900/50 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-900/90 text-slate-400">
                <th className="py-3 px-4 font-medium whitespace-nowrap">Bereich</th>
                <th className="py-3 px-4 font-medium">Festlegung</th>
                <th className="py-3 px-4 font-medium">Technische Umsetzung</th>
                <th className="py-3 px-4 font-medium text-right whitespace-nowrap">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {SPEC_MATRIX.map((row) => (
                <tr key={row.area} className="hover:bg-slate-800/30 transition-colors align-top">
                  <td className="py-3.5 px-4 font-mono text-sky-300 whitespace-nowrap">
                    {row.area}
                  </td>
                  <td className="py-3.5 px-4 font-semibold text-white">{row.decision}</td>
                  <td className="py-3.5 px-4 text-slate-300 leading-relaxed">{row.detail}</td>
                  <td className="py-3.5 px-4 text-right whitespace-nowrap">
                    <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Umgesetzt
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
