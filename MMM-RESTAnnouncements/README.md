# MMM-RESTAnnouncements

Ein **MagicMirror²**-Modul zur Anzeige und Lebenszyklus-Verwaltung wichtiger Nachrichten über eine namespaced REST-Schnittstelle.

## Funktionen

- **Prioritäten & Icons**: `info`, `warning` und `critical` mit priorisierter Sortierung und validierten FontAwesome-Icons.
- **Zeitsteuerung**: Automatischer Ablauf via `ttl` (Sekunden) oder `expiresAt` (ISO-8601) sowie geplante Startzeiten über `startsAt`.
- **Rotation & Begrenzung**: Konfigurierbare Anzahl gleichzeitig sichtbarer Einträge (`maxVisible`) mit automatischer Seitenrotation (`rotateInterval`).
- **Quittierung**: Optionale Bestätigung (`requiresAck`) per REST-Endpunkt oder automatischem Timer (`ackTimeout`).
- **Zugriffsschutz & Persistenz**: Optionaler API-Key (`Authorization: Bearer` oder `X-API-Key`, timing-sicher geprüft) sowie atomare lokale JSON-Persistenz über Neustarts hinweg.
- **Rumpfdaten-freundliches Template**: Saubere Trennung über Nunjucks (`getTemplate()` / `getTemplateData()`) und CSS Custom Properties, damit bestehende Rumpfdaten-Layouts nahtlos eingebunden werden können.

## Installation

```bash
cd ~/MagicMirror/modules
git clone https://github.com/<your-org>/MMM-RESTAnnouncements.git
cd MMM-RESTAnnouncements
npm install
```

*(Für den Produktivbetrieb benötigt das Modul keine zusätzlichen Laufzeit-Abhängigkeiten außerhalb des MagicMirror²-Kerns.)*

## Konfiguration (`config/config.js`)

```javascript
{
  module: "MMM-RESTAnnouncements",
  position: "top_bar",
  config: {
    routePrefix: "/MMM-RESTAnnouncements/api/v1",
    apiKey: "", // Optional oder via Umgebungsvariable MMM_REST_ANNOUNCEMENTS_API_KEY
    persistenceEnabled: true,
    persistenceFile: "data/announcements.json",
    maxVisible: 3,
    rotateInterval: 10000,
    hideAcknowledged: true,
    showIcons: true,
    showSource: true,
    showCountdown: true,
    templatePath: "MMM-RESTAnnouncements.njk"
  }
}
```

## REST-Schnittstelle

Standard-Basis-URL: `http://<MAGICMIRROR_IP>:8080/MMM-RESTAnnouncements/api/v1`

| Methode | Pfad | Beschreibung |
| :--- | :--- | :--- |
| `GET` | `/health` | Status & Zähler (aktiv, geplant, quittiert, abgelaufen) |
| `GET` | `/announcements` | Liste mit optionalen Filtern (`status`, `priority`, `includeExpired`, `includeScheduled`, `includeAcknowledged`) |
| `GET` | `/announcements/:id` | Einzelne Ankündigung abrufen |
| `POST` | `/announcements` | Neue Ankündigung anlegen |
| `PATCH` | `/announcements/:id` | Bestehende Ankündigung aktualisieren |
| `POST` | `/announcements/:id/acknowledge` | Ankündigung quittieren |
| `DELETE` | `/announcements/:id` | Einzelne Ankündigung löschen |
| `POST` | `/announcements/clear` | Gefilterte oder alle Ankündigungen bereinigen |

### Beispiel (`curl`)

```bash
curl -X POST "http://localhost:8080/MMM-RESTAnnouncements/api/v1/announcements" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -d '{
    "title": "Heizungswartung",
    "message": "Heute zwischen 14:00 und 15:30 Uhr kein Warmwasser.",
    "priority": "warning",
    "source": "Home Assistant",
    "ttl": 3600,
    "requiresAck": true,
    "metadata": { "category": "building" }
  }'
```

## Eigene Rumpfdaten einbinden

Passen Sie `MMM-RESTAnnouncements.njk` an oder hinterlegen Sie Ihren eigenen Dateipfad in `config.templatePath`. Alle freien Zusatzdaten aus dem REST-Feld `metadata` stehen direkt unter `item.metadata` im Template bereit.

## MagicMirror² Best Practices & Restriktionen

- **Singleton `node_helper.js`**: Konfiguration wird per Socket-Notification übergeben, nie direkt aus `this.config` gelesen.
- **Isoliertes Express-Routing**: Strikter Modul-Namespace und lokal gebundener JSON-Body-Parser (`32kb` Limit), keine globale Middleware-Verschmutzung auf `this.expressApp`.
- **Lifecycle-Schutz**: `suspend()` stoppt Rotations- und Countdown-Timer; `resume()` reaktiviert Timer und synchronisiert den Zustand.
- **Sicherheit**: Nunjucks-Autoescaping ohne `| safe`, Pfad-Begrenzung für `persistenceFile` innerhalb des Modulverzeichnisses, timing-sichere API-Key-Prüfung.
- **`check-modules`-Konformität**: Korrekte Schreibweise `MagicMirror²`, `requiresVersion`, MIT-Lizenz, Übersetzungen (`de`/`en`), keine veralteten Node-APIs.

## Tests ausführen

```bash
npm test
```

## Lizenz

MIT – siehe [LICENSE](LICENSE).
