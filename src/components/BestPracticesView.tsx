import { CheckCircle2 } from "lucide-react";

interface PracticeRule {
  category: string;
  rule: string;
  restriction: string;
  implementation: string;
}

const RULES: PracticeRule[] = [
  {
    category: "node_helper.js",
    rule: "Singleton-Architektur respektieren",
    restriction:
      "MagicMirror² instanziiert pro Modultyp genau einen node_helper. this.config steht dort nicht automatisch zur Verfügung.",
    implementation:
      "Das Frontend sendet relevante Parameter beim start() via MMM_REST_ANNOUNCEMENTS_INIT; der Helper initialisiert Store und Router idempotent genau einmal."
  },
  {
    category: "this.expressApp",
    rule: "Striktes Routen-Namespacing",
    restriction:
      "Keine Root- oder generischen Pfade (/, /api, /data), da diese MagicMirror²-Kernrouten oder andere Module überschreiben.",
    implementation:
      "Alle Endpunkte liegen gekapselt unter /MMM-RESTAnnouncements/api/v1/* (konfigurierbar und gegen Pfad-Ausbrüche validiert)."
  },
  {
    category: "this.expressApp",
    rule: "Keine globale Middleware-Verschmutzung",
    restriction:
      "Body-Parser oder Auth-Middleware dürfen niemals global auf this.expressApp registriert werden.",
    implementation:
      "express.json({ limit: '32kb' }) und die optionale API-Key-Prüfung hängen ausschließlich an einem isolierten express.Router()."
  },
  {
    category: "Sicherheit",
    rule: "Keine unsicheren DOM-Sinks & kein Shell-Zugriff",
    restriction:
      "MagicMirror²-Instanzen werden häufig im Heimnetz oder per Reverse-Proxy betrieben; REST-Payloads sind als nicht vertrauenswürdig zu behandeln.",
    implementation:
      "Nunjucks-Autoescaping ohne | safe, strikte Feld-/Längen- und FontAwesome-Validierung, timing-sicherer API-Key-Vergleich (crypto.timingSafeEqual) und Pfad-Begrenzung für persistenceFile."
  },
  {
    category: "Lifecycle & CPU",
    rule: "suspend() und resume() sauber implementieren",
    restriction:
      "Verdeckte Module dürfen auf Raspberry-Pi-Geräten keine unnötigen Intervalle oder DOM-Updates weiterlaufen lassen.",
    implementation:
      "suspend() beendet Rotations- und Countdown-Timer sofort; resume() reaktiviert sie und fordert per Socket den aktuellen Stand an."
  },
  {
    category: "Darstellung & CSS",
    rule: "Nunjucks-Template & gescopetes CSS",
    restriction:
      "Ungefilterte CSS-Selektoren verändern andere Module; prozedurales getDom() vermischt Layout und Logik.",
    implementation:
      "getTemplate() + getTemplateData() mit normiertem Rumpfdaten-View-Model, getStyles() via this.file() und strikt gekapselten .MMM-RESTAnnouncements .mmm-ra-* Selektoren."
  },
  {
    category: "Persistenz",
    rule: "Ausfallsichere lokale Speicherung",
    restriction:
      "Direktes Überschreiben von JSON-Dateien kann bei Stromausfall auf der SD-Karte zu korrupten Dateien führen.",
    implementation:
      "Serialisierte Schreibwarteschlange schreibt zuerst in eine temporäre Datei und tauscht sie atomar per fs.promises.rename aus."
  },
  {
    category: "check-modules Linter",
    rule: "Offizielle 3rd-Party-Review-Richtlinien",
    restriction:
      "Fehlende Lizenz, falsche Schreibweisen (MagicMirror2 / <sub>2</sub>) oder veraltete Pakete (request, grunt, fs.F_OK) scheitern in der Prüfpipeline.",
    implementation:
      "Durchgängiges Branding MagicMirror², requiresVersion: '2.25.0', MIT-LICENSE, DE/EN-Übersetzungen, moderne Node-20+-APIs ohne Drittanbieter-Laufzeitabhängigkeiten."
  }
];

const ECOSYSTEM_COMPARISON = [
  {
    module: "MMM-RESTAnnouncements (dieses Projekt)",
    focus: "Dedizierte REST-CRUD-API mit Prioritäten, Planung (startsAt), TTL, Rotation, Quittierung (ackTimeout), atomarer JSON-Persistenz & Rumpfdaten-Template."
  },
  {
    module: "MMM-Remote-Control + alert",
    focus: "Einmalige flüchtige Popups per HTTP-POST – keine Persistenz über Neustarts, keine CRUD-Verwaltung, keine geplante Startzeit oder Quittierung."
  },
  {
    module: "MMM-MessageCenter",
    focus: "Breite Multi-Protokoll-Inbox für MQTT, Home Assistant und interne Notifications statt fokussiertem REST-Ankündigungs-Lifecycle."
  },
  {
    module: "MMM-WebHookAlerts",
    focus: "Vollbild-Webhook-Benachrichtigungen per Mustache-Template ohne persistente Verwaltung, Prioritäts-Rotation oder Zeitplanung."
  },
  {
    module: "MMM-Rest",
    focus: "Pull-Client zum Abrufen externer REST-Endpunkte – bietet keine eigene REST-Schnittstelle zum Einspielen von Nachrichten."
  }
];

export function BestPracticesView() {
  return (
    <div className="flex flex-col gap-6">
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
        <h2 className="text-base font-semibold text-white">
          MagicMirror² Best Practices, Restriktionen &amp; Prüfstatus
        </h2>
        <p className="text-xs text-slate-400 mt-1 max-w-3xl leading-relaxed">
          Zusammenfassung der offiziellen MagicMirror²-Entwicklungsrichtlinien sowie der
          automatisierten <span className="font-mono text-slate-200">check-modules</span>
          -Validierungsregeln – inklusive konkreter Umsetzung in{" "}
          <span className="font-mono text-sky-300">MMM-RESTAnnouncements</span>.
        </p>
      </div>

      {/* Compliance Matrix Table */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-900/90 text-slate-400">
                <th className="py-3 px-4 font-medium whitespace-nowrap">Bereich</th>
                <th className="py-3 px-4 font-medium">Anforderung &amp; Restriktion</th>
                <th className="py-3 px-4 font-medium">Umsetzung in MMM-RESTAnnouncements</th>
                <th className="py-3 px-4 font-medium whitespace-nowrap text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {RULES.map((item) => (
                <tr key={item.rule} className="hover:bg-slate-800/30 transition-colors align-top">
                  <td className="py-3.5 px-4 font-mono text-sky-300 whitespace-nowrap">
                    {item.category}
                  </td>
                  <td className="py-3.5 px-4">
                    <div className="font-semibold text-white">{item.rule}</div>
                    <p className="text-slate-400 mt-1 leading-relaxed">{item.restriction}</p>
                  </td>
                  <td className="py-3.5 px-4 text-slate-200 leading-relaxed">
                    {item.implementation}
                  </td>
                  <td className="py-3.5 px-4 text-right whitespace-nowrap">
                    <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Erfüllt
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Ecosystem Uniqueness Verification */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 flex flex-col gap-4">
        <div>
          <h3 className="text-sm font-semibold text-white">
            Ökosystem-Prüfung: Abgrenzung zu bestehenden MagicMirror²-Modulen
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Unter dem Namen <span className="font-mono text-slate-200">MMM-RESTAnnouncements</span>{" "}
            existiert bislang kein öffentliches Modul auf GitHub oder{" "}
            <span className="font-mono text-slate-200">modules.magicmirror.builders</span>.
          </p>
        </div>

        <div className="divide-y divide-slate-800/80 border-t border-slate-800">
          {ECOSYSTEM_COMPARISON.map((row) => (
            <div
              key={row.module}
              className="py-3 grid grid-cols-1 md:grid-cols-12 gap-2 text-xs items-baseline"
            >
              <div className="md:col-span-4 font-mono font-medium text-white">{row.module}</div>
              <div className="md:col-span-8 text-slate-300 leading-relaxed">{row.focus}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
