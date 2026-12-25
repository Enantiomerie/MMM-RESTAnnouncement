# MMM-Announcements — Requirements

Agreed requirements for the module as built in v1. This is a record of decisions, not a design proposal.
Status legend: **decided** (in v1) · **out of scope** (explicitly dropped) · **open** (undecided).

## 1. Context and goal

A self-hosted MagicMirror² on a Raspberry Pi. n8n (running on a Synology NAS, in Docker) pushes
announcements to the mirror: text, images, audio, short video. The mirror plays them on a schedule
or immediately. The current use case is school-day announcements (holiday-aware alarms, "swimming
today → bring the bag"); the design must not depend on that use case.

The module replaces `MMM-AlarmClock`'s config-only model for this use case: `MMM-AlarmClock` has
fixed weekday/time rules and no runtime notification input, so holiday-dependent behaviour is not
possible with it.

## 2. Scope decisions

| Topic | Decision | Status |
| :--- | :--- | :--- |
| Screens | One mirror. No mirror ID, no fleet, no per-mirror targeting | decided |
| Controllers | Exactly one API client (n8n), one static bearer token | decided |
| Scale | ≤ 5 mirrors if ever; no commercial/advertiser features | decided (out of scope) |
| Database | None. Two JSON files + content-addressed blobs in the module's `data/` | decided |
| Storage location | `modules/MMM-Announcements/data/` on the Pi | decided |
| `data/` in git | Never — `.gitignore`d | decided |
| Module name | `MMM-Announcements` (module dir), `MMM-Announcements.js` at module root | decided |
| Third-party modules | None required (`MMM-Remote-Control` rejected as overkill) | decided |

## 3. API

| Topic | Decision |
| :--- | :--- |
| Prefix | `/apiv1` |
| Transport | Module opens **its own HTTP port** (default `8791`), not the MagicMirror web app's `8080` |
| Auth | `Authorization: Bearer ${ANNOUNCEMENT_API_TOKEN}`, header only, `timingSafeEqual`, fail closed if unset |
| Docs | Machine spec at `/apiv1/openapi.yaml`; human docs at `/apiv1/docs` (Swagger UI, assets served locally from `swagger-ui-dist` — no CDN) |
| Errors | `{ "error": "<message>" }` with the correct HTTP status |
| Statuses | 400 invalid, 401 auth, 404 missing, 413 body/video too large, 415 unsupported media, 507 storage cap |
| Ids | Server-generated UUID, persisted |
| Naming | "announcement", never "item" |
| Routes | `GET /health`, `GET/POST /announcements`, `PATCH/DELETE /announcements/:id`, `POST/GET /announcements/:id/media`, `GET /announcements/:id/media/:sha256`, `POST /announcements/:id/play`, `GET /schedule?hours=`, `GET /config`, `GET /export` |
| Idempotency | `Idempotency-Key` accepted on POST routes |
| OpenAPI | Required (spec is the source of truth, `openapi.yaml` at repo root) |

### Media

| Topic | Decision |
| :--- | :--- |
| Whitelist | Hardcoded: `mp3`, `png`, `jpg`, `gif`, `webp`, `mp4` |
| Type detection | Sniffed from magic bytes, not the `Content-Type` header |
| Video limit | ≤ 10 seconds, enforced at upload (413 otherwise) |
| Storage | Content-addressed by `sha256`; identical re-upload costs no extra space |
| Storage cap | `storageCapBytes` in config, default 500 MB, raisable. Hard wall: at cap, uploads are refused — nothing is evicted |
| GC | Unreferenced blobs removed on boot and monthly. The schedule is never wiped |

### Background

Per announcement, independent of the announcement duration:

- `"default"` — mirror's own background shows through
- `"keep"` — leave whatever background is currently set
- `{ "type": "image" }` — a specific image as background

## 4. Scheduling

| Topic | Decision |
| :--- | :--- |
| Trigger syntax | Standard cron expressions |
| Timezone | The mirror's configured timezone (from `config.js`), never the Pi's system clock |
| Resolution | Minute (cron resolution is sufficient) |
| `durationSec` | How long the media plays |
| Slot busy | A due occurrence while something is playing is **dropped and logged**. No queue; announcements never play late |
| Same-minute collision | Deterministic winner (oldest `createdAt`), the rest are dropped and logged |
| Persistence | The schedule is filled at runtime and persisted in `data/schedule.json`; it is not config |
| Startup | Resume from the persisted schedule: still-due entries play, missed entries are skipped |
| Default state | Nothing on screen when no announcement is due |
| Bloat safeguard | No queue means a bloated schedule cannot pile up; occurrences beyond available time are simply dropped |
| Instant play | Highest priority: cuts off whatever is on screen, including its background |

## 5. Playback / rendering

| Topic | Decision |
| :--- | :--- |
| Combined content | Text, image, audio, video may be combined in one announcement |
| Audio | Uses the Raspberry Pi's speaker (hardware already verified with `MMM-AlarmClock`) |
| Video | ≤ 10 s; MagicMirror's Chromium is the decoder |
| Background | Applied per announcement (`default` / `keep` / image); instant play overrides it |
| Preemption | Instant play clears pending hide timers and replaces current content and background |
| Direction | No outbound mirror→n8n webhook for announcements; n8n is the client |

## 6. Logging

Event-based, readable in `pm2 logs`:

| Level | Contents |
| :--- | :--- |
| `info` | Announcement lifecycle (created/updated/deleted), playback start, boot resume summary, 15-minute "next due" heartbeat |
| `warn` | Dropped occurrences (slot busy or same-minute collision), storage near cap, rejected media |
| `error` | Failed writes, failed playback, unreadable state |
| `debug` | Scheduler decision trace — off by default (`ANNOUNCEMENT_LOG_LEVEL=debug` raises it) |

Rules: never log request bodies or the `Authorization` header; log the announcement id and the decision
so a missing playback is explainable from the log alone.

## 7. Deployment / GitOps

| Topic | Decision |
| :--- | :--- |
| Pipeline | Gitea Actions with a **native (host-mode) `act_runner`** on the RasPi; the Pi pulls, no inbound port |
| Runner | Registered once against Gitea; label must match the workflow's `runs-on:` exactly |
| Checkout strategy | `git pull`/`git reset` in the live directory (`~/MagicMirror`), not a temp checkout |
| Workflows | `deploy` on push to `main`: pull in place → `npm ci --omit=dev` → restart; `reset` on manual button only: `git reset --hard origin/main`, `git clean -fd` (no `-x`), reinstall, restart |
| `npm ci` | Run on every deploy |
| Ownership rule | The pipeline owns code + `package-lock.json` + defaults; the module owns `data/`. Neither writes the other |
| Pi → repo | The Pi never pushes to the repo it reads from; runner account is read-only |
| Secrets | Manual `scp` from the operator's machine, documented in the README (not automated); `config.js` is written by hand on the Pi, `config.js.template` is in the repo |
| Env file | `/home/pi/magicmirror.env` referenced via `EnvironmentFile=` in the systemd unit |
| Privilege | `sudo systemctl restart` restricted to the single unit via one NOPASSWD sudoers line |
| Gitea LAN access | Out of scope — no concrete failure identified; internet reach over the reverse proxy suffices |

## 8. Out of scope (explicit)

- Advertiser/commercial features: fleet identity, playback evidence, approval workflow, audit log, metrics
- Per-advertiser tokens, token registry, mTLS
- n8n-driven alarm scheduling (scheduling stays in the module / config, not in n8n)
- LAN or host networking for n8n; the mirror is not reachable from n8n's Docker networks directly
- Synology USB speaker as audio device (DSM/container audio not relied on)
- Tailscale/tailnet between n8n and the mirror
- Monitor/brightness control (`MMM-Remote-Control` is not installed)
- `MMM-AlarmClock` patching or forking

## 9. Open / not yet decided

- Swagger UI asset sourcing: local `swagger-ui-dist` (current implementation) vs. vendored files
- Test strategy: no automated tests in v1; validation is a manual checklist
- Whether `Idempotency-Key` is honoured end-to-end (declared in the spec; verify in implementation)

## 10. Constraints and risks carried into the design

- `ipWhitelist` and `address` in MagicMirror's `config.js` are the real gatekeepers for `:8080`; the
  API port `8791` is separate and must never be reachable from the internet.
- The raw media stream route is unauthenticated (browser `<img>/<audio>/<video>` cannot set headers);
  it only serves blobs already attached to the named announcement, from the service port.
- Video duration is parsed from the MP4 `mvhd` box only; non-MP4 containers are rejected.
- MagicMirror² ≥ 2.38.0 (client-config redaction) and Node.js ≥ 22.22.2 are required.
- The Pi's browser must be allowed to autoplay audio for the announcement to be heard.
