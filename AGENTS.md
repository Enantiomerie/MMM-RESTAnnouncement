# AGENTS.md — MMM-RESTAnnouncements

Guidance for coding agents working on this **MagicMirror²** module repository.

## Project Overview

`MMM-RESTAnnouncements` is a self-hosted MagicMirror² (`>= 2.38.0`, Node.js `>= 22.22.2`) module for displaying scheduled and instant multimedia announcements controlled over a local **OpenAPI 3.1 REST API** (`/api/v1` on dedicated port `8791`).

The repository root **is** the MagicMirror² module directory (installed directly via `git clone` / `git pull` into `~/MagicMirror/modules/MMM-RESTAnnouncements`). Do **not** add demo apps, frontend bundlers, build artifacts, or runtime state under version control.

## Repository Structure

```text
MMM-RESTAnnouncements.js        # Browser frontend module (Module.register, Nunjucks data, Layer-3 fullscreen overlay)
MMM-RESTAnnouncements.njk       # Nunjucks template for the compact 1-line CSS Grid overview (idle state)
MMM-RESTAnnouncements.css       # Module styles (.MMM-RESTAnnouncements + .mmm-restann-* + Layer-3 overlay)
node_helper.js                  # MagicMirror² CommonJS backend helper (dedicated HTTP :8791 server, scheduler, GC)
openapi.yaml                    # Authoritative OpenAPI 3.1 contract for /api/v1
config.js.template              # Copy-paste MagicMirror² config/config.js snippet
lib/
  announcementStore.js          # Atomic JSON persistence, scheduler, collision handling, Variant A safety timeout
  cron.js                       # Timezone-aware 5-field cron parser & next-occurrence generator
  idempotency.js                # In-memory Idempotency-Key replay & 409 conflict store for POST routes
  logger.js                     # Structured log wrapper ([MMM-RESTAnnouncements], redacts *token*/*auth*/*body*)
  mediaParser.js                # Pure-Node magic-byte sniffing + MP3/MP4 duration parsing (<= 10s)
  mediaStore.js                 # Content-addressed SHA-256 blob storage, 507 storage cap, boot/monthly GC
  restRouter.js                 # Express /api/v1 router, offline Swagger UI (/api/v1/docs), RFC 9457 errors
  validation.js                 # Payload validation, forbidden combos, fail-closed Bearer auth (apiTokens list)
translations/
  de.json                       # German UI strings
  en.json                       # English UI strings
tests/
  mmmRestAnnouncements.test.mjs # Node built-in test runner suite (node --test)
```

## Non-Negotiable Architecture & Security Invariants

1. **Naming Consistency:** Module directory, `Module.register("MMM-RESTAnnouncements")`, `MMM-RESTAnnouncements.{js,css,njk}`, `.MMM-RESTAnnouncements` CSS scope, `.mmm-restann-*` / `#mmm-restann-overlay` DOM classes, `MMM_RESTANNOUNCEMENTS_*` socket notifications, `package.json` (`"name": "mmm-restannouncements"`, `"main": "MMM-RESTAnnouncements.js"`), and `GET /api/v1/health` (`module: "MMM-RESTAnnouncements"`) MUST remain in exact lockstep.
2. **CommonJS Backend:** `package.json` uses `"type": "commonjs"` so MagicMirror² can `require("./node_helper.js")` directly. Only `.mjs` files (`eslint.config.mjs`, `tests/*.test.mjs`) use ESM.
3. **Fail-Closed Authentication (`config.apiTokens` List Only, Zero Env Vars):** All protected `/api/v1/*` routes verify `Authorization: Bearer <token>` using constant-time `crypto.timingSafeEqual` across all entries in `config.apiTokens` (`string[]`, normalized via `normalizeApiTokens`, without short-circuiting). Do **not** read environment variables (`process.env`) or add a singular token option — configuration lives strictly in MagicMirror² `config` (`apiTokens`, `logLevel`, etc.). If `config.apiTokens` is empty, every protected request MUST fail closed with `401` (`application/problem+json`). Never expose `apiTokens` in `getTemplateData()`, `getPublicConfig()`, DOM attributes, or logs, and never commit plaintext tokens to Git.
4. **No `/stop` Endpoint:** Do **not** add a REST endpoint to stop active playback early. Preemption happens exclusively via `POST /api/v1/announcements/:id/play`.
5. **Offline-First Swagger UI:** `/api/v1/docs` serves assets locally from `swagger-ui-dist`. Never load JS/CSS from external CDNs. Keep `openapi.yaml` in sync with `lib/restRouter.js`.
6. **Strict Media Pipeline:**
   - Detect file types solely via magic bytes (`png`, `jpg`, `gif`, `webp`, `mp3`, `mp4`); reject unknown types with `415`.
   - Enforce `<= 10.0s` max duration for **both** MP3 and MP4 in pure Node (`lib/mediaParser.js`); reject longer files with `413`.
   - Block forbidden media combinations with `400`: **`mp3 + mp4`** and **`image + mp4`** on timed fullscreen announcements; and **any image or video (`mp4`)** on persistent announcements (`displayMode: "line"` or persistent `displayMode: "fullscreen"`, which support Text or Text+MP3 only with `repeatCount` capped at `1..3` as arrival chime).
   - Store blobs content-addressed by SHA-256 in `data/blobs/` with path confinement. Enforce `storageCapBytes` (default 500 MB) strictly with `507` and **never** silently evict existing blobs.
7. **GitOps Ownership & Atomic Persistence:**
   - Git owns code and `package-lock.json`; the running module owns `data/` (`announcements.json`, `schedule.json`, `blobs/`), which is `.gitignore`d.
   - All JSON writes must go through the serialized write queue using `.tmp` + `fs.promises.rename`.
8. **Scheduling & Variant A Playback:**
   - Single-slot model: if the display slot is busy, due scheduled announcements are marked `skipped` and logged as `warn`. Same-minute collisions resolve deterministically by oldest `createdAt`.
   - **Variant A:** `durationSec` is the **minimum** display duration; playback finishes only when all `repeatCount` cycles (separated by `repeatGapTime` in milliseconds, default `500`) have completed **and** `durationSec` has elapsed, guarded by a server-side safety timeout.
   - Repeat cycles reuse the existing `<audio>` / `<video>` DOM element with **zero DOM rebuild** and update only the SVG circular progress ring and `1/N` repeat counter.
9. **Display Rules (MagicMirror² DOM — Single Config Block):**
   - Timed `fullscreen` playback renders strictly in a **Layer-3 fullscreen overlay** (`#mmm-restann-overlay`, `z-index: 1000`, dark scrim `rgba(0,0,0,0.88)` + optional `overlayBlur`) with **no background layer**.
   - Persistent `fullscreen` announcements (`displayMode: "fullscreen"` + `persistent: true` or `expiresAt`) render in `#mmm-restann-persistent-fullscreen` (`z-index: 950`, beneath timed Layer-3 so alarms still play cleanly on top) until `expiresAt` or `DELETE`.
   - Persistent `line` announcements (`displayMode: "line"`, `position: "top" | "center" | "bottom"`) mount dynamically into MagicMirror²'s existing `.region.top.bar > .container`, `.region.middle.center > .container`, and `.region.bottom.bar > .container` using a **single `config.js` block**, stack vertically, consume **0 px** (removed from DOM) when empty, support optional `sender` and configurable ISO `expiresAt` at `0.25em` (1/4 font size) separated by a space, and play MP3 chimes (1–3×) via `MMM_RESTANNOUNCEMENTS_CHIME`.
   - Idle state renders the compact **1-line CSS Grid overview** (`MMM-RESTAnnouncements.njk`) excluding persistent announcements to prevent duplicate display, without using `innerHTML` on user-controlled text (`textContent` / Nunjucks auto-escaping only).

## Commands & Verification

Run these before committing or opening a pull request:

```bash
npm test      # Run Node.js test suite (tests/mmmRestAnnouncements.test.mjs)
npm run lint  # Run ESLint across all .js and .mjs files
npm run build # Syntax-check entrypoints + execute test suite
```

For production Raspberry Pi installs:

```bash
npm ci --omit=dev
```
