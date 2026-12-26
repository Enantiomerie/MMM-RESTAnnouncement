# AGENTS.md — MMM-Announcements

Guidance for coding agents working on this **MagicMirror²** module repository.

## Project Overview

`MMM-Announcements` is a self-hosted MagicMirror² (`>= 2.38.0`, Node.js `>= 22.22.2`) module for displaying scheduled and instant multimedia announcements controlled over a local **OpenAPI 3.1 REST API** (`/api/v1` on dedicated port `8791`).

The repository root **is** the MagicMirror² module directory (installed directly via `git clone` / `git pull` into `~/MagicMirror/modules/MMM-Announcements`). Do **not** add demo apps, frontend bundlers, build artifacts, or runtime state under version control.

## Repository Structure

```text
MMM-Announcements.js      # Browser frontend module (Module.register, Nunjucks data, Layer-3 fullscreen overlay)
MMM-Announcements.njk     # Nunjucks template for the compact 1-line CSS Grid overview (idle state)
MMM-Announcements.css     # Module styles (overview grid + Layer-3 overlay + SVG progress ring)
node_helper.js            # MagicMirror² CommonJS backend helper (dedicated HTTP :8791 server, scheduler, GC)
openapi.yaml              # Authoritative OpenAPI 3.1 contract for /api/v1
config.js.template        # Copy-paste MagicMirror² config/config.js snippet
lib/
  announcementStore.js    # Atomic JSON persistence, scheduler, collision handling, Variant A safety timeout
  cron.js                 # Timezone-aware 5-field cron parser & next-occurrence generator
  idempotency.js          # In-memory Idempotency-Key replay & 409 conflict store for POST routes
  logger.js               # Structured log wrapper (respects ANNOUNCEMENT_LOG_LEVEL)
  mediaParser.js          # Pure-Node magic-byte sniffing + MP3/MP4 duration parsing (<= 10s)
  mediaStore.js           # Content-addressed SHA-256 blob storage, 507 storage cap, boot/monthly GC
  restRouter.js           # Express /api/v1 router, offline Swagger UI (/api/v1/docs), RFC 9457 errors
  validation.js           # Payload validation, forbidden combination checks, fail-closed Bearer auth
translations/
  de.json                 # German UI strings
  en.json                 # English UI strings
tests/
  mmmAnnouncements.test.mjs # Node built-in test runner suite (node --test)
```

## Non-Negotiable Architecture & Security Invariants

1. **CommonJS Backend:** `package.json` uses `"type": "commonjs"` so MagicMirror² can `require("./node_helper.js")` directly. Only `.mjs` files (`eslint.config.mjs`, `tests/*.test.mjs`) use ESM.
2. **Fail-Closed Authentication:** All protected `/api/v1/*` routes verify `Authorization: Bearer <token>` against `process.env.ANNOUNCEMENT_API_TOKEN` using `crypto.timingSafeEqual`. If the env var is unset or empty, every protected request MUST fail closed with `401` (`application/problem+json`). Never put tokens in `config.js` or commit `.env` files.
3. **No `/stop` Endpoint:** Do **not** add a REST endpoint to stop active playback early. Preemption happens exclusively via `POST /api/v1/announcements/:id/play`.
4. **Offline-First Swagger UI:** `/api/v1/docs` serves assets locally from `swagger-ui-dist`. Never load JS/CSS from external CDNs. Keep `openapi.yaml` in sync with `lib/restRouter.js`.
5. **Strict Media Pipeline:**
   - Detect file types solely via magic bytes (`png`, `jpg`, `gif`, `webp`, `mp3`, `mp4`); reject unknown types with `415`.
   - Enforce `<= 10.0s` max duration for **both** MP3 and MP4 in pure Node (`lib/mediaParser.js`); reject longer files with `413`.
   - Block forbidden media combinations with `400`: **`mp3 + mp4`** and **`image + mp4`**. Allowed: Text, Image, Text+Image, MP3, Text+MP3, Image+MP3, Text+Image+MP3, MP4, Text+MP4.
   - Store blobs content-addressed by SHA-256 in `data/blobs/` with path confinement. Enforce `storageCapBytes` (default 500 MB) strictly with `507` and **never** silently evict existing blobs.
6. **GitOps Ownership & Atomic Persistence:**
   - Git owns code and `package-lock.json`; the running module owns `data/` (`announcements.json`, `schedule.json`, `blobs/`), which is `.gitignore`d.
   - All JSON writes must go through the serialized write queue using `.tmp` + `fs.promises.rename`.
7. **Scheduling & Variant A Playback:**
   - Single-slot model: if the display slot is busy, due scheduled announcements are marked `skipped` and logged as `warn`. Same-minute collisions resolve deterministically by oldest `createdAt`.
   - **Variant A:** `durationSec` is the **minimum** display duration; playback finishes only when all `repeatCount` cycles (separated by `repeatGapTime` in milliseconds, default `500`) have completed **and** `durationSec` has elapsed, guarded by a server-side safety timeout.
   - Repeat cycles reuse the existing `<audio>` / `<video>` DOM element with **zero DOM rebuild** and update only the SVG circular progress ring and `1/N` repeat counter.
8. **Display Rules (MagicMirror² DOM):**
   - Active playback renders strictly in a **Layer-3 fullscreen overlay** (`#mmm-ann-overlay`, dark scrim `rgba(0,0,0,0.88)` + optional `overlayBlur`) with **no background layer**.
   - Idle state renders the compact **1-line CSS Grid overview** (`MMM-Announcements.njk`) without using `innerHTML` on user-controlled text (`textContent` / Nunjucks auto-escaping only).

## Commands & Verification

Run these before committing or opening a pull request:

```bash
npm test    # Run Node.js test suite (tests/mmmAnnouncements.test.mjs)
npm run lint # Run ESLint across all .js and .mjs files
npm run build # Syntax-check entrypoints + execute test suite
```

For production Raspberry Pi installs:

```bash
npm ci --omit=dev
```
