# MMM-RESTAnnouncements

[![MagicMirror²](https://img.shields.io/badge/MagicMirror%C2%B2-%E2%89%A5%202.38.0-blue.svg)](https://magicmirror.builders/)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2022.22.2-green.svg)](https://nodejs.org/)
[![OpenAPI](https://img.shields.io/badge/OpenAPI-3.1-6BA539.svg)](openapi.yaml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A self-hosted **[MagicMirror²](https://magicmirror.builders/)** module for displaying scheduled and on-demand multimedia announcements (**text, images, MP3 audio ≤ 10 s, MP4 video ≤ 10 s**) controlled via a versioned **OpenAPI 3.1 REST API** (`/api/v1`).

Designed for home-network automations such as **n8n**, Home Assistant, or Node-RED.

---

## Features

- **Two Display Modes (`fullscreen` & `line`):**
  - **`fullscreen` (Timed or Persistent):** Displays timed multimedia announcements on top of all MagicMirror² modules (Layer-3 dark scrim `rgba(0, 0, 0, 0.88)` + optional backdrop blur, zero background clutter) **or** persistent Text / Text+MP3 announcements (`persistent: true` or `expiresAt` set) that keep covering the entire screen until expiry or deletion.
  - **`line` (Persistent Stacked Banner — Single Config Block):** Replaces `MMM-MailMessage` without extra `config.js` blocks. Dynamically mounts stacked text rows directly into MagicMirror²'s existing `top_bar`, `middle_center`, or `bottom_bar` regions (`position: "top" | "center" | "bottom"`), consumes **zero space** when empty, supports an optional `sender`, optional ISO `expiresAt` rendered at **1/4 font size** (`0.25em`) after the message separated by a space, and is automatically hidden from the 1-line overview to prevent duplicate display.
- **Compact Circular Progress Ring & Repeat Counter:** Always-visible SVG progress ring on timed fullscreen announcements showing elapsed/total clip time and a live iteration counter (`1/3 → 2/3 → 3/3`) when `repeatCount > 1`.
- **Flicker-Free Multi-Repeat Playback (Variant A) & Persistent MP3 Arrival Chimes:** Timed repeat cycles (`1–10×`) reuse the same `<audio>` / `<video>` element with zero DOM rebuild. Persistent `line` and persistent `fullscreen` announcements allow Text or Text+MP3 only, playing the MP3 **1–3×** as an arrival chime without hiding the message afterwards.
- **Compact 1-Line CSS Grid Overview:** When idle, renders a space-saving single-line list of upcoming, playing, completed, skipped, and optionally disabled timed announcements with FontAwesome status and media icons (persistent announcements are automatically excluded).
- **Single Scheduled Events & Optional Cron Series:** Supports one-off ISO-8601 `scheduledAt` announcements (ideal for daily n8n rule generation) as well as 5-field `cron` expressions evaluated in the configured MagicMirror² timezone.
- **Strict Pure-Node Media Pipeline:** Validates files strictly by **magic bytes** (`png`, `jpg`, `gif`, `webp`, `mp3`, `mp4`), enforces a **≤ 10 second** duration ceiling on both MP3 and MP4 (`413`), blocks forbidden combinations (`mp3 + mp4`, `image + mp4`, and any image/video on persistent announcements, `400`), deduplicates blobs by **SHA-256**, enforces a hard storage cap (`507`, zero silent eviction), and runs boot + monthly garbage collection.
- **Production-Ready REST API (`/api/v1`):** Dedicated HTTP port (`8791`), Fail-Closed Bearer authentication configured via `config.apiTokens` (list of tokens verified via `crypto.timingSafeEqual`), `Idempotency-Key` support on all `POST` endpoints, RFC 9457 `application/problem+json` error responses, and offline **Swagger UI** at `/api/v1/docs` (bundled locally via `swagger-ui-dist`, zero CDN).

---

## Supported Media Combinations

| Combination | Status | Fullscreen Behavior |
| :--- | :---: | :--- |
| **Text only** | Allowed | Centered title & body text + circular progress ring (`durationSec`) |
| **Image only** | Allowed | Fullscreen scaled image + circular progress ring |
| **Text + Image** | Allowed | Compact header text above scaled image + circular progress ring |
| **MP3 only** (≤ 10 s) | Allowed | Audio hero icon + circular progress ring + repeat counter (`1/N`) |
| **Text + MP3** (≤ 10 s) | Allowed | Centered text + audio playback + circular progress ring |
| **Image + MP3** (≤ 10 s) | Allowed | Fullscreen image + audio playback + circular progress ring |
| **Text + Image + MP3** (≤ 10 s) | Allowed | Compact text + scaled image + audio playback + circular progress ring |
| **MP4 only** (≤ 10 s) | Allowed | Fullscreen video playback + circular progress ring + repeat counter (`1/N`) |
| **Text + MP4** (≤ 10 s) | Allowed | Compact header text above video playback + circular progress ring |
| **MP3 + MP4** | **Blocked (`400`)** | Rejected on media upload |
| **Image + MP4** | **Blocked (`400`)** | Rejected on media upload |
| **Persistent (`line` or persistent `fullscreen`)** | **Text / Text+MP3 only** | Stays visible until `expiresAt` or `DELETE` (survives restarts); MP3 plays 1–3× as arrival chime; images and MP4 rejected with `400` |

---

## Prerequisites

- **MagicMirror²** `>= 2.38.0`
- **Node.js** `>= 22.22.2`
- **Chromium Autoplay Policy** enabled on the Raspberry Pi so audio/video announcements can play without a user gesture:
  ```bash
  --autoplay-policy=no-user-gesture-required
  ```
  (Set via your Chromium kiosk launch flags or Electron `app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required")`.)

---

## Installation

Clone this repository into your `MagicMirror/modules/MMM-RESTAnnouncements` directory (the folder name **must** be `MMM-RESTAnnouncements` to match MagicMirror² module registration) and install production dependencies:

```bash
cd ~/MagicMirror/modules
git clone https://github.com/Enantiomerie/MMM-RESTAnnouncement.git MMM-RESTAnnouncements
cd MMM-RESTAnnouncements
npm ci --omit=dev
```

### API Token Setup (Fail-Closed)

`MMM-RESTAnnouncements` enforces **fail-closed** Bearer authentication (`HTTP 401`) on all protected `/api/v1/*` routes whenever `config.apiTokens` is empty. Define one or more long random tokens as a list in `config.apiTokens` inside `~/MagicMirror/config/config.js` — for example, separate tokens for **n8n**, **Home Assistant**, and a local CLI script, or two overlapping tokens during key rotation:

```js
apiTokens: [
  "n8n-9f8e7d6c5b4a3210fedcba9876543210",
  "ha-1a2b3c4d5e6f708192a3b4c5d6e7f809",
  "cli-0f1e2d3c4b5a69788796a5b4c3d2e1f0"
]
```

> **Security Note:** Never commit plaintext tokens to Git. Keep `config/config.js` readable only by your MagicMirror² user (`chmod 600 ~/MagicMirror/config/config.js`).

> **GitOps & Data Ownership:** Your repository owns code and `package-lock.json`. The module owns `data/` (`announcements.json`, `schedule.json`, `blobs/`), which is excluded via `.gitignore` and never overwritten on updates.

---

## Updating

```bash
cd ~/MagicMirror/modules/MMM-RESTAnnouncements
git pull
npm ci --omit=dev
```

Then restart MagicMirror².

---

## Configuration

Add the following entry to the `modules` array in `~/MagicMirror/config/config.js` (a copy is also provided in [`config.js.template`](config.js.template)):

```js
{
  module: "MMM-RESTAnnouncements",
  position: "top_left",
  header: "Announcements", // Optional: defaults to translated header; set "" to hide
  config: {
    apiPort: 8791,
    apiHost: "0.0.0.0",
    apiTokens: [
      "n8n-9f8e7d6c5b4a3210fedcba9876543210",
      "ha-1a2b3c4d5e6f708192a3b4c5d6e7f809",
      "cli-0f1e2d3c4b5a69788796a5b4c3d2e1f0"
    ],
    timeZone: "Europe/Berlin",
    logLevel: "info",
    storageCapBytes: 500 * 1024 * 1024,

    // Compact 1-line CSS Grid overview while idle
    showOverview: true,
    overviewLimit: 6,
    overviewHorizonHours: 24,
    showCompleted: true,
    showSkipped: true,
    showDisabled: false,

    // Persistent "line" & persistent "fullscreen" announcements (single config block)
    showExpiry: false,

    // Fullscreen overlay (Layer 3 only)
    overlayBlur: true,
    monochromeOverview: false,
    animationSpeed: 250
  }
},
```

### Configuration Options

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `apiPort` | `number` | `8791` | Dedicated HTTP port for the `/api/v1` REST server (separate from MagicMirror² `:8080`). Keep restricted to your LAN. |
| `apiHost` | `string` | `"0.0.0.0"` | Bind address for the REST server (use `"127.0.0.1"` if placing behind a local reverse proxy). |
| `apiTokens` | `string[]` | `[]` | List of allowed Bearer tokens for `/api/v1/*` (e.g. separate keys per client or rotation). Fail-closed (`HTTP 401`) when empty; never exposed in templates, DOM, `/api/v1/config`, or logs. |
| `timeZone` | `string` | `"Europe/Berlin"` | IANA timezone used for `cron` evaluation and overview time formatting. |
| `logLevel` | `string` | `"info"` | Log verbosity for `node_helper` (`"error"`, `"warn"`, `"info"`, or `"debug"`). |
| `storageCapBytes` | `number` | `524288000` (500 MB) | Hard disk quota for `data/blobs/`. Uploads exceeding the cap return `HTTP 507` with zero silent eviction. |
| `showOverview` | `boolean` | `true` | Shows or hides the compact 1-line CSS Grid list of timed announcements when idle (persistent announcements are automatically excluded). |
| `overviewLimit` | `number` | `6` | Maximum number of rows rendered in the overview list. |
| `overviewHorizonHours` | `number` | `24` | Lookahead/lookback window (in hours) for upcoming and recent announcements in the overview. |
| `showCompleted` | `boolean` | `true` | Includes recently `played` announcements (dimmed, checkmark icon) in the overview. |
| `showSkipped` | `boolean` | `true` | Includes `skipped` announcements (minute collision or busy slot) in the overview. |
| `showDisabled` | `boolean` | `false` | Includes paused announcements (`enabled: false`, eye-slash icon) in the overview. |
| `showExpiry` | `boolean` | `false` | Default visibility of the ISO `expiresAt` string (at 1/4 font size after the message, separated by a space) on persistent `line` and persistent `fullscreen` announcements. Overridable per announcement via `showExpiry`. |
| `lineRegionSelectors` | `object` | `{ top: ".region.top.bar > .container", center: ".region.middle.center > .container", bottom: ".region.bottom.bar > .container" }` | Target MagicMirror² DOM containers used when dynamically mounting `displayMode: "line"` slots (zero space when empty). |
| `overlayBlur` | `boolean` | `true` | Applies a subtle CSS backdrop blur behind the Layer-3 dark scrim (`rgba(0,0,0,0.88)`). |
| `monochromeOverview` | `boolean` | `false` | Renders overview status icons strictly in monochrome white/grey for classic mirror styling. |
| `animationSpeed` | `number` | `250` | DOM update transition speed (in milliseconds) for the overview region. |

---

## REST API Reference (`/api/v1`)

The REST server listens on `http://<mirror-host>:8791/api/v1`. Full interactive documentation (offline Swagger UI, no external CDN) is available at:

- **Swagger UI:** `http://<mirror-host>:8791/api/v1/docs` (also redirected from `/docs`)
- **OpenAPI 3.1 Spec:** `http://<mirror-host>:8791/api/v1/openapi.yaml`

All protected endpoints require `Authorization: Bearer <token>` matching one of the entries in `config.apiTokens`. Error responses conform to **RFC 9457** (`application/problem+json`). All `POST` endpoints support the `Idempotency-Key` header to make retries from n8n safe.

| Method | Path | Auth | Description |
| :--- | :--- | :---: | :--- |
| `GET` | `/api/v1/health` | Public | Health check, active timezone, announcement count, and storage usage |
| `GET` | `/api/v1/docs` | Public | Offline Swagger UI served locally from `swagger-ui-dist` |
| `GET` | `/api/v1/openapi.yaml` | Public | OpenAPI 3.1 YAML specification |
| `GET` | `/api/v1/announcements` | Bearer | List all stored announcements |
| `POST` | `/api/v1/announcements` | Bearer | Create a single (`scheduledAt`), recurring (`cron`), or instant-only announcement |
| `GET` | `/api/v1/announcements/:id` | Bearer | Fetch a single announcement including attached media metadata |
| `PATCH` | `/api/v1/announcements/:id` | Bearer | Update `title`, `text`, schedule, `durationSec`, `repeatCount`, `repeatGapTime`, or `enabled` |
| `DELETE` | `/api/v1/announcements/:id` | Bearer | Delete an announcement |
| `GET` | `/api/v1/announcements/:id/media` | Bearer | List media attached to an announcement |
| `POST` | `/api/v1/announcements/:id/media` | Bearer | Upload image, MP3 (≤ 10 s), or MP4 (≤ 10 s) as `multipart/form-data` (`file`) or raw binary |
| `GET` | `/api/v1/announcements/:id/media/:sha256` | Public\* | Stream raw media bytes with HTTP `Range` (`206`) support for `<audio>` / `<video>` |
| `DELETE` | `/api/v1/announcements/:id/media/:sha256` | Bearer | Detach media from an announcement |
| `POST` | `/api/v1/announcements/:id/play` | Bearer | Trigger immediate fullscreen playback (preempts any active announcement) |
| `GET` | `/api/v1/schedule?hours=24` | Bearer | Preview upcoming occurrences and recent `played`/`skipped` history |
| `GET` | `/api/v1/config` | Bearer | Read active runtime limits, timezone, and storage usage |
| `GET` | `/api/v1/export` | Bearer | Export full JSON snapshot of announcements and schedule history |

\* Raw media streaming requires both the exact announcement UUID and the SHA-256 content hash of a blob attached to that announcement, enabling native Chromium `<img>`, `<audio>`, and `<video>` elements to stream media without custom headers.

> **Design Note — No `/stop` Endpoint:** Because MP3 and MP4 clips are capped at 10 seconds and announcements are short by design, there is intentionally no REST endpoint to abort an active announcement early. Calling `POST /api/v1/announcements/:id/play` preempts an active announcement if an urgent replacement is required.

---

## Example Workflow (`curl` / n8n)

### 1. Create a Scheduled Announcement

```bash
curl -X POST http://magicmirror.local:8791/api/v1/announcements \
  -H "Authorization: Bearer <YOUR_API_TOKEN>" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: n8n-bananas-2026-12-25" \
  -d '{
    "title": "Buy Bananas",
    "text": "Pick up fresh bananas on your way home.",
    "scheduledAt": "2026-12-25T17:30:00+01:00",
    "durationSec": 12,
    "repeatCount": 2,
    "repeatGapTime": 500,
    "enabled": true
  }'
```

### 2. Attach an Image and/or MP3 Chime (≤ 10 s)

```bash
curl -X POST "http://magicmirror.local:8791/api/v1/announcements/${ANNOUNCEMENT_ID}/media" \
  -H "Authorization: Bearer <YOUR_API_TOKEN>" \
  -F "file=@./bananas.jpg"

curl -X POST "http://magicmirror.local:8791/api/v1/announcements/${ANNOUNCEMENT_ID}/media" \
  -H "Authorization: Bearer <YOUR_API_TOKEN>" \
  -F "file=@./chime.mp3"
```

### 3. Trigger Immediate Playback (Optional)

```bash
curl -X POST "http://magicmirror.local:8791/api/v1/announcements/${ANNOUNCEMENT_ID}/play" \
  -H "Authorization: Bearer <YOUR_API_TOKEN>"
```

### 4. Create a Persistent Line Announcement (MMM-MailMessage Replacement)

```bash
curl -X POST http://magicmirror.local:8791/api/v1/announcements \
  -H "Authorization: Bearer <YOUR_API_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "displayMode": "line",
    "position": "bottom",
    "sender": "Mama",
    "text": "Bitte den gelben Sack vor 20 Uhr rausstellen.",
    "expiresAt": "2026-12-27T20:00:00+01:00",
    "showExpiry": true,
    "repeatCount": 2
  }'
```

### 5. Create a Persistent Fullscreen Notice (Full-Screen Overlay Until Expiry)

```bash
curl -X POST http://magicmirror.local:8791/api/v1/announcements \
  -H "Authorization: Bearer <YOUR_API_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "displayMode": "fullscreen",
    "persistent": true,
    "sender": "Haustechnik",
    "title": "Wasser abgestellt",
    "text": "Kaltwasser heute bis 16:00 Uhr abgestellt.",
    "expiresAt": "2026-12-27T16:00:00+01:00",
    "showExpiry": true,
    "repeatCount": 3
  }'
```

---

## Scheduling & Playback Semantics

- **Single-Slot Model:** Only one announcement can occupy the fullscreen Layer-3 slot at a time. If a scheduled announcement becomes due while the slot is busy, it is dropped (`status: "skipped"`) and logged at `warn` level.
- **Deterministic Same-Minute Collisions:** If multiple announcements fall in the same minute, the announcement with the oldest `createdAt` timestamp wins; the remaining candidates are marked `skipped`.
- **Boot Recovery:** Single-occurrence announcements missed while MagicMirror² was offline are marked `skipped` on startup (never played late).
- **Variant A Timing:** `durationSec` defines the **minimum** display duration. If `repeatCount` cycles of an attached MP3/MP4 plus `repeatGapTime` (in milliseconds) take longer than `durationSec`, the overlay stays visible until the final cycle completes.

---

## Development & Testing

Run the built-in Node.js test suite (magic-byte sniffing, MP3/MP4 ≤ 10 s enforcement, forbidden combinations, SHA-256 deduplication, `507` storage cap, GC, scheduler collisions, Variant A timeout, fail-closed `apiTokens` list auth, naming & socket notification parity, and `Idempotency-Key`):

```bash
npm test
```

Run ESLint:

```bash
npm run lint
```

---

## License

This project is licensed under the MIT License — see [LICENSE](LICENSE) for details.
