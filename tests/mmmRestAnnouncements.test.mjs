import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const express = require("express");
const {
  inspectAndValidateMedia,
  sniffMediaMagicBytes,
  parseMp3DurationSec,
  parseMp4DurationSec
} = require("../lib/mediaParser");
const { MediaStore } = require("../lib/mediaStore");
const { AnnouncementService, computeEffectiveSafetyTimeoutSec } = require("../lib/announcementStore");
const { IdempotencyStore } = require("../lib/idempotency");
const { createLogger } = require("../lib/logger");
const { createApiV1Router } = require("../lib/restRouter");
const {
  verifyBearerTokenFailClosed,
  normalizeApiTokens
} = require("../lib/validation");

function buildMinimalPng() {
  return Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
  ]);
}

/**
 * Builds a minimal valid ISO BMFF MP4 buffer with ftyp + moov/mvhd v0 for exact durationSec.
 */
function buildSyntheticMp4(durationSec, timescale = 1000) {
  const ftyp = Buffer.alloc(16);
  ftyp.writeUInt32BE(16, 0);
  ftyp.write("ftyp", 4, "ascii");
  ftyp.write("isom", 8, "ascii");

  const mvhdSize = 28;
  const mvhd = Buffer.alloc(mvhdSize);
  mvhd.writeUInt32BE(mvhdSize, 0);
  mvhd.write("mvhd", 4, "ascii");
  mvhd[8] = 0; // version 0
  mvhd.writeUInt32BE(timescale, 8 + 12);
  mvhd.writeUInt32BE(Math.round(durationSec * timescale), 8 + 16);

  const moovSize = 8 + mvhdSize;
  const moov = Buffer.alloc(moovSize);
  moov.writeUInt32BE(moovSize, 0);
  moov.write("moov", 4, "ascii");
  mvhd.copy(moov, 8);

  return Buffer.concat([ftyp, moov]);
}

/**
 * Builds a minimal valid MPEG-1 Layer III CBR 128 kbps 44.1 kHz MP3 buffer of N frames (~26.122 ms each).
 */
function buildSyntheticMp3(frameCount) {
  // Header: 0xFF 0xFB (MPEG1 Layer3, no CRC), 0x90 (128kbps, 44100Hz, no padding), 0x00 (stereo)
  // Frame length = floor(144000 * 128 / 44100) = 417 bytes
  const frameLen = 417;
  const buf = Buffer.alloc(frameCount * frameLen);
  for (let i = 0; i < frameCount; i += 1) {
    const off = i * frameLen;
    buf[off] = 0xff;
    buf[off + 1] = 0xfb;
    buf[off + 2] = 0x90;
    buf[off + 3] = 0x00;
  }
  return buf;
}

function httpRequest(port, reqPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: reqPath,
        method: "GET",
        headers
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8")
          });
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

test("sniffs magic bytes and enforces <= 10s duration for both MP3 and MP4", () => {
  const png = buildMinimalPng();
  assert.equal(sniffMediaMagicBytes(png).ext, "png");

  const validMp4 = buildSyntheticMp4(8.5);
  assert.equal(parseMp4DurationSec(validMp4), 8.5);
  assert.equal(inspectAndValidateMedia(validMp4).kind, "video");

  const tooLongMp4 = buildSyntheticMp4(12.2);
  assert.throws(() => inspectAndValidateMedia(tooLongMp4), (err) => err.status === 413);

  // 100 frames * (1152/44100) ≈ 2.612s
  const validMp3 = buildSyntheticMp3(100);
  const mp3Sec = parseMp3DurationSec(validMp3);
  assert.ok(mp3Sec > 2.5 && mp3Sec < 2.7);
  assert.equal(inspectAndValidateMedia(validMp3).kind, "audio");

  // 420 frames * (1152/44100) ≈ 10.971s -> rejected with 413
  const tooLongMp3 = buildSyntheticMp3(420);
  assert.throws(() => inspectAndValidateMedia(tooLongMp3), (err) => err.status === 413);

  // Spoofed plain text rejected with 415
  assert.throws(
    () => inspectAndValidateMedia(Buffer.from("not a real media file at all")),
    (err) => err.status === 415
  );
});

test("blocks forbidden media combinations (mp3+mp4 and image+mp4) while allowing image+mp3", async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "mmm-restann-combo-"));
  const mediaStore = new MediaStore({ dataDir: tmpDir });
  const service = new AnnouncementService({ dataDir: tmpDir, mediaStore });
  await service.init();

  const annA = await service.createAnnouncement({
    title: "Bild + MP3 erlaubt",
    text: "Schwimmbeutel einpacken",
    repeatCount: 3,
    repeatGapTime: 500
  });
  await service.attachMedia(annA.id, buildMinimalPng(), "swim.png");
  await service.attachMedia(annA.id, buildSyntheticMp3(80), "bell.mp3");
  assert.equal(service.getAnnouncement(annA.id).media.length, 2);

  // Adding MP4 to an announcement that already has image/mp3 must fail with 400
  await assert.rejects(
    () => service.attachMedia(annA.id, buildSyntheticMp4(4), "clip.mp4"),
    (err) => err.status === 400
  );

  // Image + MP4 must also fail with 400
  const annB = await service.createAnnouncement({ title: "Nur Video" });
  await service.attachMedia(annB.id, buildSyntheticMp4(5), "clip.mp4");
  await assert.rejects(
    () => service.attachMedia(annB.id, buildMinimalPng(), "thumb.png"),
    (err) => err.status === 400
  );
  await assert.rejects(
    () => service.attachMedia(annB.id, buildSyntheticMp3(50), "sound.mp3"),
    (err) => err.status === 400
  );

  await fs.promises.rm(tmpDir, { recursive: true, force: true });
});

test("deduplicates SHA-256 blobs, enforces hard storage cap (507) without eviction, and runs GC", async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "mmm-restann-cap-"));
  const mp3A = buildSyntheticMp3(20); // 8340 bytes
  const mediaStore = new MediaStore({
    dataDir: tmpDir,
    storageCapBytes: mp3A.length + 100
  });
  await mediaStore.init();

  const first = await mediaStore.storeBuffer(mp3A, "a.mp3");
  assert.equal(first.deduplicated, false);

  // Re-uploading identical bytes succeeds with 0 extra space
  const dup = await mediaStore.storeBuffer(mp3A, "a-copy.mp3");
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.sha256, first.sha256);

  // Different blob exceeding cap throws 507 and preserves first blob
  const mp3B = buildSyntheticMp3(21);
  await assert.rejects(() => mediaStore.storeBuffer(mp3B, "b.mp3"), (err) => err.status === 507);
  assert.ok(await mediaStore.readBlob(first.sha256));

  // GC removes unreferenced blob
  const gcRes = await mediaStore.garbageCollect(new Set());
  assert.equal(gcRes.removedCount, 1);
  assert.equal(await mediaStore.readBlob(first.sha256), null);

  await fs.promises.rm(tmpDir, { recursive: true, force: true });
});

test("enforces deterministic same-minute collision, slot-busy drop, Variant A safety timeout, fail-closed auth, and Idempotency-Key", async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "mmm-restann-sched-"));
  let currentNow = Date.parse("2026-12-25T07:14:00.000Z");

  const mediaStore = new MediaStore({ dataDir: tmpDir });
  const playedIds = [];
  const service = new AnnouncementService({
    dataDir: tmpDir,
    timeZone: "UTC",
    mediaStore,
    nowProvider: () => currentNow,
    onPlaybackStart: (pb) => playedIds.push(pb.announcementId)
  });
  await service.init();

  const older = await service.createAnnouncement({
    title: "Älterer Termin",
    scheduledAt: "2026-12-25T07:15:00.000Z",
    durationSec: 10,
    repeatCount: 3,
    repeatGapTime: 500
  });
  currentNow += 2000;
  const newer = await service.createAnnouncement({
    title: "Jüngerer Termin",
    scheduledAt: "2026-12-25T07:15:00.000Z",
    durationSec: 10
  });

  // Trigger minute 07:15 -> older wins deterministically, newer is skipped
  currentNow = Date.parse("2026-12-25T07:15:05.000Z");
  await service.evaluateDueMinute(currentNow);
  assert.deepEqual(playedIds, [older.id]);
  assert.equal(service.getAnnouncement(older.id).lastStatus, "playing");
  assert.equal(service.getAnnouncement(newer.id).lastStatus, "skipped");

  // Variant A safety timeout accounts for repeatCount * clip + gaps + 5s buffer
  const timeoutSec = computeEffectiveSafetyTimeoutSec({
    durationSec: 8,
    repeatCount: 3,
    repeatGapTime: 500,
    media: [{ kind: "audio", durationSec: 6 }]
  });
  assert.equal(timeoutSec, 24); // ceil(3*6 + 2*0.5) + 5 = 19 + 5 = 24

  // Fail-closed Bearer token verification (strictly list-only)
  assert.equal(verifyBearerTokenFailClosed("", []), false);
  assert.equal(verifyBearerTokenFailClosed("abc", []), false);
  assert.equal(verifyBearerTokenFailClosed("prod-secret", "prod-secret"), false);
  assert.equal(verifyBearerTokenFailClosed("wrong", ["prod-secret"]), false);
  assert.equal(verifyBearerTokenFailClosed("prod-secret", ["prod-secret"]), true);

  // Idempotency store replay & 409 payload conflict
  const idem = new IdempotencyStore();
  const fp1 = idem.computeFingerprint("POST", "/api/v1/announcements", { title: "A" });
  const fp2 = idem.computeFingerprint("POST", "/api/v1/announcements", { title: "B" });
  idem.save("key-1", fp1, 201, JSON.stringify({ ok: true }));
  assert.equal(idem.lookup("key-1", fp1).hit, true);
  assert.equal(idem.lookup("key-1", fp1).conflict, false);
  assert.equal(idem.lookup("key-1", fp2).conflict, true);

  service.stop();
  await fs.promises.rm(tmpDir, { recursive: true, force: true });
});

test("enforces naming consistency across manifests, frontend, CSS, template, config, and /health", async () => {
  const metadata = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "metadata.json"), "utf8"));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
  const moduleJs = fs.readFileSync(path.join(ROOT_DIR, "MMM-RESTAnnouncements.js"), "utf8");
  const moduleCss = fs.readFileSync(path.join(ROOT_DIR, "MMM-RESTAnnouncements.css"), "utf8");
  const moduleNjk = fs.readFileSync(path.join(ROOT_DIR, "MMM-RESTAnnouncements.njk"), "utf8");
  const configTemplate = fs.readFileSync(path.join(ROOT_DIR, "config.js.template"), "utf8");

  assert.equal(metadata.name, "MMM-RESTAnnouncements");
  assert.equal(Object.prototype.hasOwnProperty.call(metadata, "requestFramePermissions"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(metadata, "majorCapabilities"), false);

  assert.equal(pkg.name, "mmm-restannouncements");
  assert.equal(pkg.main, "MMM-RESTAnnouncements.js");

  const legacyClassPrefix = ["mmm", "ann", ""].join("-");
  const legacyCssScope = `.${["MMM", "Announcements"].join("-")}`;

  assert.match(moduleJs, /Module\.register\("MMM-RESTAnnouncements"/);
  assert.match(moduleJs, /this\.file\("MMM-RESTAnnouncements\.css"\)/);
  assert.match(moduleJs, /return "MMM-RESTAnnouncements\.njk";/);
  assert.match(moduleJs, /getHeader\(\)\s*\{/);
  assert.match(moduleJs, /apiTokens:\s*\[\]/);
  assert.match(moduleJs, /logLevel:\s*"info"/);
  assert.match(moduleJs, /delete safeConfig\.apiTokens;/);
  assert.equal(/\bapiToken\s*:/.test(moduleJs), false, "Singular apiToken option must not exist");
  assert.ok(!moduleJs.includes(legacyClassPrefix), "Legacy CSS class prefix must not remain in JS");

  const deTranslations = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "translations/de.json"), "utf8"));
  const enTranslations = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "translations/en.json"), "utf8"));
  assert.ok(typeof deTranslations.HEADER === "string" && deTranslations.HEADER.length > 0);
  assert.ok(typeof enTranslations.HEADER === "string" && enTranslations.HEADER.length > 0);

  const scopedSelectors = moduleCss.match(/\.MMM-RESTAnnouncements\b/g) || [];
  assert.ok(scopedSelectors.length >= 13, "Expected scoped .MMM-RESTAnnouncements CSS selectors");
  assert.ok(!moduleCss.includes(legacyCssScope), "Legacy module CSS scope selector found");
  assert.ok(!moduleCss.includes(legacyClassPrefix), "Legacy CSS class prefix found in CSS");

  assert.ok(moduleNjk.includes("mmm-restann-overview"));
  assert.ok(!moduleNjk.includes(legacyClassPrefix), "Legacy CSS class prefix found in NJK");

  assert.match(configTemplate, /module:\s*"MMM-RESTAnnouncements"/);
  assert.match(configTemplate, /apiTokens:\s*\[/);
  assert.equal(/\bapiToken\s*:/.test(configTemplate), false, "Singular apiToken option must not exist in template");
  assert.match(configTemplate, /animationSpeed:\s*250/);

  // Ensure module runtime files contain zero process.env usage
  const runtimeFiles = [
    "MMM-RESTAnnouncements.js",
    "node_helper.js",
    ...fs.readdirSync(path.join(ROOT_DIR, "lib")).map((f) => path.join("lib", f))
  ];
  for (const rel of runtimeFiles) {
    const src = fs.readFileSync(path.join(ROOT_DIR, rel), "utf8");
    assert.equal(src.includes("process.env"), false, `Unexpected process.env usage in ${rel}`);
  }

  // Verify live GET /api/v1/health and GET /api/v1/docs responses from restRouter
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "mmm-restann-health-"));
  const mediaStore = new MediaStore({ dataDir: tmpDir });
  const service = new AnnouncementService({ dataDir: tmpDir, mediaStore });
  await service.init();

  const app = express();
  app.use(
    "/api/v1",
    createApiV1Router({
      service,
      mediaStore,
      getTokens: () => [],
      getPublicConfig: () => ({ apiPort: 8791, timeZone: "Europe/Berlin" }),
      openApiPath: path.join(ROOT_DIR, "openapi.yaml")
    })
  );

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });

  try {
    const { port } = server.address();
    const healthRes = await httpRequest(port, "/api/v1/health");
    assert.equal(healthRes.status, 200);
    const healthBody = JSON.parse(healthRes.body);
    assert.equal(healthBody.module, "MMM-RESTAnnouncements");

    const docsRes = await httpRequest(port, "/api/v1/docs");
    assert.equal(docsRes.status, 200);
    assert.ok(docsRes.body.includes("<title>MMM-RESTAnnouncements API Docs (/api/v1)</title>"));
  } finally {
    server.close();
    service.stop();
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});

test("enforces socket notification parity between MMM-RESTAnnouncements.js and node_helper.js", () => {
  const moduleJs = fs.readFileSync(path.join(ROOT_DIR, "MMM-RESTAnnouncements.js"), "utf8");
  const helperJs = fs.readFileSync(path.join(ROOT_DIR, "node_helper.js"), "utf8");

  const extractNotifications = (src) =>
    Array.from(new Set(src.match(/MMM_RESTANNOUNCEMENTS_[A-Z_]+/g) || [])).sort();

  const expected = [
    "MMM_RESTANNOUNCEMENTS_CHIME",
    "MMM_RESTANNOUNCEMENTS_ERROR",
    "MMM_RESTANNOUNCEMENTS_INIT",
    "MMM_RESTANNOUNCEMENTS_PLAY",
    "MMM_RESTANNOUNCEMENTS_PLAYBACK_FINISHED",
    "MMM_RESTANNOUNCEMENTS_REFRESH",
    "MMM_RESTANNOUNCEMENTS_STATE"
  ];

  const legacySocketPrefix = new RegExp(`${["MMM", "ANNOUNCEMENTS"].join("_")}_`, "i");
  assert.deepEqual(extractNotifications(moduleJs), expected);
  assert.deepEqual(extractNotifications(helperJs), expected);
  assert.equal(legacySocketPrefix.test(moduleJs), false);
  assert.equal(legacySocketPrefix.test(helperJs), false);
});

test("enforces list-only config.apiTokens auth (3 tokens), fail-closed 401, logger level, and log redaction", async () => {
  // Strictly array-only normalization, trimming, and deduplication
  assert.deepEqual(normalizeApiTokens("bare-string-ignored"), []);
  assert.deepEqual(normalizeApiTokens(null), []);
  assert.deepEqual(normalizeApiTokens(undefined), []);
  assert.deepEqual(normalizeApiTokens(["", "   ", 42]), []);
  assert.deepEqual(
    normalizeApiTokens(["  n8n-key ", "", "ha-key", "n8n-key", "  cli-key  "]),
    ["n8n-key", "ha-key", "cli-key"]
  );

  // Constant-time list verification
  const threeTokens = ["n8n-key", "ha-key", "cli-key"];
  assert.equal(verifyBearerTokenFailClosed("n8n-key", threeTokens), true);
  assert.equal(verifyBearerTokenFailClosed("ha-key", threeTokens), true);
  assert.equal(verifyBearerTokenFailClosed("cli-key", threeTokens), true);
  assert.equal(verifyBearerTokenFailClosed("wrong-key", threeTokens), false);
  assert.equal(verifyBearerTokenFailClosed("n8n-key", ["", "   "]), false);
  assert.equal(verifyBearerTokenFailClosed("n8n-key", "n8n-key"), false);

  // Logger prefix, dynamic setLevel, & secret redaction (including apiTokens)
  const loggedLines = [];
  const logger = createLogger({
    info: (line) => loggedLines.push(line),
    warn: (line) => loggedLines.push(line),
    error: (line) => loggedLines.push(line),
    debug: (line) => loggedLines.push(line)
  });
  logger.debug("suppressed_at_info", { apiPort: 8791 });
  assert.equal(loggedLines.length, 0);
  logger.setLevel("debug");
  logger.debug("visible_at_debug", { apiPort: 8791 });
  assert.equal(loggedLines.length, 1);

  logger.info("config_loaded", {
    apiPort: 8791,
    apiTokens: ["list-secret-1", "list-secret-2", "list-secret-3"],
    token: "another-secret",
    authorization: "Bearer hidden",
    body: "raw-body"
  });
  assert.equal(loggedLines.length, 2);
  assert.ok(loggedLines[1].startsWith("[MMM-RESTAnnouncements] [INFO] config_loaded"));
  assert.ok(loggedLines[1].includes("apiPort=8791"));
  assert.equal(loggedLines[1].includes("list-secret-1"), false);
  assert.equal(loggedLines[1].includes("list-secret-2"), false);
  assert.equal(loggedLines[1].includes("list-secret-3"), false);
  assert.equal(loggedLines[1].includes("another-secret"), false);
  assert.equal(loggedLines[1].includes("Bearer hidden"), false);
  assert.equal(loggedLines[1].includes("raw-body"), false);

  // Live router HTTP verification of fail-closed 401 and 3-token list
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "mmm-restann-auth-"));
  const mediaStore = new MediaStore({ dataDir: tmpDir });
  const service = new AnnouncementService({ dataDir: tmpDir, mediaStore });
  await service.init();

  let activeApiTokens = [];

  const app = express();
  app.use(
    "/api/v1",
    createApiV1Router({
      service,
      mediaStore,
      getTokens: () => normalizeApiTokens(activeApiTokens),
      getPublicConfig: () => ({ apiPort: 8791, timeZone: "Europe/Berlin" }),
      openApiPath: path.join(ROOT_DIR, "openapi.yaml")
    })
  );

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });

  try {
    const { port } = server.address();

    // 1) Empty list -> fail closed with 401
    const unauthEmpty = await httpRequest(port, "/api/v1/announcements", {
      Authorization: "Bearer anything"
    });
    assert.equal(unauthEmpty.status, 401);
    assert.match(unauthEmpty.headers["content-type"] || "", /application\/problem\+json/);

    // 2) Non-array value -> fail closed with 401
    activeApiTokens = "not-a-list";
    assert.equal(
      (await httpRequest(port, "/api/v1/announcements", { Authorization: "Bearer not-a-list" })).status,
      401
    );

    // 3) List with 3 tokens -> all 3 succeed, unknown token gets 401
    activeApiTokens = ["  cfg-n8n-token  ", "cfg-ha-token", "cfg-cli-token"];
    assert.equal(
      (await httpRequest(port, "/api/v1/announcements", { Authorization: "Bearer cfg-n8n-token" })).status,
      200
    );
    assert.equal(
      (await httpRequest(port, "/api/v1/announcements", { Authorization: "Bearer cfg-ha-token" })).status,
      200
    );
    assert.equal(
      (await httpRequest(port, "/api/v1/announcements", { Authorization: "Bearer cfg-cli-token" })).status,
      200
    );
    assert.equal(
      (await httpRequest(port, "/api/v1/announcements", { Authorization: "Bearer invalid-token" })).status,
      401
    );

    // 4) /api/v1/config must never leak any token
    const cfgEndpoint = await httpRequest(port, "/api/v1/config", {
      Authorization: "Bearer cfg-ha-token"
    });
    assert.equal(cfgEndpoint.status, 200);
    assert.equal(cfgEndpoint.body.includes("cfg-n8n-token"), false);
    assert.equal(cfgEndpoint.body.includes("cfg-ha-token"), false);
    assert.equal(cfgEndpoint.body.includes("cfg-cli-token"), false);
  } finally {
    server.close();
    service.stop();
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});

test("supports persistent line and persistent fullscreen modes (Text & Text+MP3 max 3x, stacking, expiry, chimes, restart persistence)", async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "mmm-restann-persist-"));
  let currentNow = Date.parse("2026-12-27T10:00:00.000Z");

  const mediaStore = new MediaStore({ dataDir: tmpDir });
  const chimedIds = [];
  const playedIds = [];
  const service = new AnnouncementService({
    dataDir: tmpDir,
    timeZone: "UTC",
    mediaStore,
    nowProvider: () => currentNow,
    onPlaybackStart: (pb) => playedIds.push(pb.announcementId),
    onPersistentChime: (chime) => chimedIds.push(chime.announcement.id)
  });
  await service.init();

  // 1) Validation checks for line & persistent fullscreen
  await assert.rejects(
    () => service.createAnnouncement({ displayMode: "invalid", text: "Hi" }),
    (err) => err.status === 400
  );
  await assert.rejects(
    () => service.createAnnouncement({ displayMode: "line", persistent: false, text: "Hi" }),
    (err) => err.status === 400
  );
  await assert.rejects(
    () => service.createAnnouncement({ displayMode: "line", position: "left", text: "Hi" }),
    (err) => err.status === 400
  );
  await assert.rejects(
    () => service.createAnnouncement({ displayMode: "fullscreen", position: "top", text: "Hi" }),
    (err) => err.status === 400
  );
  await assert.rejects(
    () => service.createAnnouncement({ displayMode: "line", text: "Too many chimes", repeatCount: 4 }),
    (err) => err.status === 400
  );
  await assert.rejects(
    () =>
      service.createAnnouncement({
        displayMode: "fullscreen",
        persistent: true,
        text: "Too many chimes fullscreen",
        repeatCount: 4
      }),
    (err) => err.status === 400
  );
  await assert.rejects(
    () => service.createAnnouncement({ displayMode: "line" }),
    (err) => err.status === 400
  );

  // 2) Create two stacked "line" announcements at bottom + one at top
  const lineA = await service.createAnnouncement({
    displayMode: "line",
    position: "bottom",
    sender: "Mama",
    text: "Gelben Sack rausstellen",
    expiresAt: "2026-12-27T11:00:00.000Z",
    showExpiry: true,
    repeatCount: 2
  });
  assert.equal(lineA.persistent, true);
  assert.equal(lineA.persistentActive, true);
  assert.equal(lineA.position, "bottom");
  assert.equal(lineA.sender, "Mama");
  assert.equal(lineA.showExpiry, true);

  currentNow += 1000;
  const lineB = await service.createAnnouncement({
    displayMode: "line",
    position: "bottom",
    text: "Paket liegt beim Nachbarn"
  });
  assert.equal(lineB.persistentActive, true);
  assert.equal(lineB.expiresAt, null);

  // Attach MP3 allowed on line, Image & MP4 rejected with 400
  await service.attachMedia(lineA.id, buildSyntheticMp3(60), "chime.mp3");
  await assert.rejects(
    () => service.attachMedia(lineA.id, buildMinimalPng(), "pic.png"),
    (err) => err.status === 400
  );
  await assert.rejects(
    () => service.attachMedia(lineB.id, buildSyntheticMp4(4), "vid.mp4"),
    (err) => err.status === 400
  );

  // 3) Create persistent "fullscreen" announcement (triggered automatically via expiresAt)
  const fsPersist = await service.createAnnouncement({
    displayMode: "fullscreen",
    sender: "Haustechnik",
    title: "Wasser abgestellt",
    text: "Kaltwasser bis 12 Uhr abgestellt.",
    expiresAt: "2026-12-27T12:00:00.000Z",
    showExpiry: true,
    repeatCount: 3
  });
  assert.equal(fsPersist.displayMode, "fullscreen");
  assert.equal(fsPersist.persistent, true);
  assert.equal(fsPersist.persistentActive, true);
  assert.equal(fsPersist.position, null);

  // Persistent fullscreen also allows MP3 and rejects Image/MP4
  await service.attachMedia(fsPersist.id, buildSyntheticMp3(60), "ding.mp3");
  await assert.rejects(
    () => service.attachMedia(fsPersist.id, buildMinimalPng(), "pic.png"),
    (err) => err.status === 400
  );

  // Active persistent snapshot stacks both bottom lines, leaves top/center empty, and includes fullscreen
  const snap1 = service.getActivePersistentSnapshot(currentNow);
  assert.deepEqual(
    snap1.line.bottom.map((a) => a.id),
    [lineA.id, lineB.id]
  );
  assert.equal(snap1.line.top.length, 0);
  assert.equal(snap1.line.center.length, 0);
  assert.deepEqual(
    snap1.fullscreen.map((a) => a.id),
    [fsPersist.id]
  );

  // 4) Triggering /play on persistent line & fullscreen fires chimes without occupying timed playback slot
  const playLineRes = await service.playNow(lineA.id);
  assert.equal(playLineRes.playback.persistent, true);
  assert.equal(playLineRes.playback.chiming, true);
  assert.equal(service.activePlayback, null);
  assert.deepEqual(chimedIds, [lineA.id]);

  // Scheduled persistent line + timed fullscreen in same minute -> neither blocks the other
  const schedLine = await service.createAnnouncement({
    displayMode: "line",
    position: "top",
    text: "Geplante Zeile",
    scheduledAt: "2026-12-27T10:05:00.000Z",
    expiresAt: "2026-12-27T10:30:00.000Z",
    repeatCount: 1
  });
  await service.attachMedia(schedLine.id, buildSyntheticMp3(50), "bell.mp3");

  const timedAlarm = await service.createAnnouncement({
    displayMode: "fullscreen",
    title: "Timed Alarm",
    scheduledAt: "2026-12-27T10:05:00.000Z",
    durationSec: 10
  });

  currentNow = Date.parse("2026-12-27T10:05:02.000Z");
  await service.evaluateDueMinute(currentNow);
  assert.deepEqual(playedIds, [timedAlarm.id]);
  assert.deepEqual(chimedIds, [lineA.id, schedLine.id]);
  assert.equal(service.getActivePersistentSnapshot(currentNow).line.top.length, 1);

  // 5) Expiration sweep removes expired persistent announcements cleanly
  currentNow = Date.parse("2026-12-27T11:00:01.000Z");
  const expiredCount = await service.evaluatePersistentExpirations(currentNow);
  assert.equal(expiredCount, 2); // schedLine (10:30) and lineA (11:00)
  const snapAfterExp = service.getActivePersistentSnapshot(currentNow);
  assert.equal(snapAfterExp.line.top.length, 0);
  assert.deepEqual(
    snapAfterExp.line.bottom.map((a) => a.id),
    [lineB.id]
  );
  assert.equal(snapAfterExp.fullscreen.length, 1);

  // Cannot /play an already expired persistent announcement
  await assert.rejects(() => service.playNow(lineA.id), (err) => err.status === 400);

  // 6) Restart persistence: reload service from disk -> lineB and fsPersist remain active
  service.stop();
  const reloadedService = new AnnouncementService({
    dataDir: tmpDir,
    timeZone: "UTC",
    mediaStore: new MediaStore({ dataDir: tmpDir }),
    nowProvider: () => currentNow
  });
  await reloadedService.init();
  const snapReloaded = reloadedService.getActivePersistentSnapshot(currentNow);
  assert.deepEqual(
    snapReloaded.line.bottom.map((a) => a.id),
    [lineB.id]
  );
  assert.deepEqual(
    snapReloaded.fullscreen.map((a) => a.id),
    [fsPersist.id]
  );
  reloadedService.stop();

  // 7) Verify frontend CSS/JS invariants for 1/4 font-size ISO expiry, Option B region selectors, and overview exclusion
  const moduleJs = fs.readFileSync(path.join(ROOT_DIR, "MMM-RESTAnnouncements.js"), "utf8");
  const moduleCss = fs.readFileSync(path.join(ROOT_DIR, "MMM-RESTAnnouncements.css"), "utf8");
  assert.match(moduleJs, /\.region\.top\.bar > \.container/);
  assert.match(moduleJs, /\.region\.middle\.center > \.container/);
  assert.match(moduleJs, /\.region\.bottom\.bar > \.container/);
  assert.match(moduleJs, /if \(entry\.persistent \|\| entry\.displayMode === "line"\) continue;/);
  assert.match(moduleCss, /\.mmm-restann-expiry\s*\{[^}]*font-size:\s*0\.25em;/s);

  await fs.promises.rm(tmpDir, { recursive: true, force: true });
});
