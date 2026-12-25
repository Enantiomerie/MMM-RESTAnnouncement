import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

const { createLogger } = require("./MMM-Announcements/lib/logger.js");
const { MediaStore, DEFAULT_STORAGE_CAP_BYTES } = require("./MMM-Announcements/lib/mediaStore.js");
const { AnnouncementService } = require("./MMM-Announcements/lib/announcementStore.js");
const { createApiV1Router } = require("./MMM-Announcements/lib/restRouter.js");
const { extractBearerToken, verifyBearerTokenFailClosed } = require("./MMM-Announcements/lib/validation.js");

const MODULE_DIR = path.resolve(__dirname, "MMM-Announcements");
const WORKBENCH_DATA_DIR = path.resolve(MODULE_DIR, "data");

// Pure-Node CRC32 & ZIP builder for zero-dependency MMM-Announcements.zip export
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries: Array<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const uncompressed = entry.content;
    const compressed = zlib.deflateRawSync(uncompressed);
    const checksum = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDirBuf.length, 12);
  endRecord.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDirBuf, endRecord]);
}

function collectModuleFiles(
  dirPath: string,
  relativeBase = ""
): Array<{ relativePath: string; fullPath: string }> {
  const results: Array<{ relativePath: string; fullPath: string }> = [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "data") {
      continue;
    }
    const fullPath = path.resolve(dirPath, entry.name);
    if (!fullPath.startsWith(MODULE_DIR + path.sep)) {
      continue;
    }
    const relPath = relativeBase ? `${relativeBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectModuleFiles(fullPath, relPath));
    } else if (entry.isFile()) {
      results.push({ relativePath: relPath, fullPath });
    }
  }

  return results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

function readDemoAsset(relPath: string): Buffer | null {
  const fullPath = path.resolve(__dirname, relPath);
  if (!fullPath.startsWith(__dirname + path.sep)) return null;
  if (!fs.existsSync(fullPath)) return null;
  return fs.readFileSync(fullPath);
}

async function seedDemoAnnouncements(service: InstanceType<typeof AnnouncementService>) {
  if (service.listAnnouncements().length > 0) return;

  const bananasImg = readDemoAsset("src/assets/images/bananas_shopping_1798234973365.jpg");
  const umbrellaImg = readDemoAsset("src/assets/images/rain_reminder_icon_1798234973718.jpg");
  const gongMp3 = readDemoAsset("demo-assets/gong_chime.mp3");
  const alertMp3 = readDemoAsset("demo-assets/short_alert.mp3");
  const pulseMp4 = readDemoAsset("demo-assets/pulse_clip.mp4");
  const motionMp4 = readDemoAsset("demo-assets/motion_clip.mp4");

  const now = Date.now();
  const inMin = (m: number) => new Date(now + m * 60 * 1000).toISOString();

  // 1. Text only
  await service.createAnnouncement({
    title: "Mülltonne rausstellen",
    text: "Morgen früh um 07:00 Uhr wird die Biotonne abgeholt – bitte heute Abend an die Straße stellen.",
    scheduledAt: inMin(20),
    durationSec: 10,
    repeatCount: 1,
    repeatGapTime: 500,
    enabled: true
  });

  // 2. Text + Image (Bananen kaufen mit selbst erzeugtem Bild)
  const bananasTextImg = await service.createAnnouncement({
    title: "Bananen kaufen",
    text: "Auf dem Heimweg noch frische Bananen für das Frühstück morgen mitbringen!",
    scheduledAt: inMin(35),
    durationSec: 10,
    repeatCount: 1,
    repeatGapTime: 500,
    enabled: true
  });
  if (bananasImg) {
    await service.attachMedia(bananasTextImg.id, bananasImg, "bananen.jpg");
  }

  // 3. Image only (kein Titel, kein Text — reines Vollbild-Motiv)
  const imageOnly = await service.createAnnouncement({
    title: null,
    text: null,
    scheduledAt: inMin(50),
    durationSec: 8,
    repeatCount: 1,
    repeatGapTime: 500,
    enabled: true
  });
  if (umbrellaImg) {
    await service.attachMedia(imageOnly.id, umbrellaImg, "regenschirm.jpg");
  }

  // 4. MP3 only (kein Titel, kein Text — Audio-Hero + 2× Gong)
  const mp3Only = await service.createAnnouncement({
    title: null,
    text: null,
    scheduledAt: inMin(65),
    durationSec: 6,
    repeatCount: 2,
    repeatGapTime: 500,
    enabled: true
  });
  if (gongMp3) {
    await service.attachMedia(mp3Only.id, gongMp3, "gong_chime.mp3");
  }

  // 5. Text + MP3 (3× Wiederholung mit 500 ms Pause, Variante A)
  const textMp3 = await service.createAnnouncement({
    title: "Schwimmbeutel einpacken",
    text: "Heute ist Schwimmunterricht – Handtuch, Badehose und Schwimmbrille nicht vergessen!",
    scheduledAt: inMin(80),
    durationSec: 8,
    repeatCount: 3,
    repeatGapTime: 500,
    enabled: true
  });
  if (alertMp3) {
    await service.attachMedia(textMp3.id, alertMp3, "short_alert.mp3");
  }

  // 6. Image + MP3 (kein Text — Vollbild-Bild + 2× Gong, SHA-256 dedupliziert)
  const imageMp3 = await service.createAnnouncement({
    title: null,
    text: null,
    scheduledAt: inMin(100),
    durationSec: 7,
    repeatCount: 2,
    repeatGapTime: 500,
    enabled: true
  });
  if (umbrellaImg) {
    await service.attachMedia(imageMp3.id, umbrellaImg, "regenschirm.jpg");
  }
  if (gongMp3) {
    await service.attachMedia(imageMp3.id, gongMp3, "gong_chime.mp3");
  }

  // 7. Text + Image + MP3 (Bananen kaufen mit Bild + 2× akustischer Erinnerung)
  const textImageMp3 = await service.createAnnouncement({
    title: "Bananen kaufen – Supermarkt schließt bald",
    text: "Letzte Erinnerung: Frische Bananen besorgen! Kombination aus Text, Bild und 2× MP3.",
    scheduledAt: inMin(120),
    durationSec: 9,
    repeatCount: 2,
    repeatGapTime: 500,
    enabled: true
  });
  if (bananasImg) {
    await service.attachMedia(textImageMp3.id, bananasImg, "bananen.jpg");
  }
  if (alertMp3) {
    await service.attachMedia(textImageMp3.id, alertMp3, "short_alert.mp3");
  }

  // 8. MP4 only (kein Text — Vollbild-Video ≤ 10 s, 2× Wiederholung)
  const mp4Only = await service.createAnnouncement({
    title: null,
    text: null,
    scheduledAt: inMin(150),
    durationSec: 8,
    repeatCount: 2,
    repeatGapTime: 500,
    enabled: true
  });
  if (pulseMp4) {
    await service.attachMedia(mp4Only.id, pulseMp4, "pulse_clip.mp4");
  }

  // 9. Text + MP4 (Kopfzeile + Video ≤ 10 s)
  const textMp4 = await service.createAnnouncement({
    title: "Schulbus in 10 Minuten",
    text: "Jacke anziehen und Schuhe bereitstellen – Abfahrt pünktlich um 07:40 Uhr.",
    scheduledAt: inMin(180),
    durationSec: 7,
    repeatCount: 1,
    repeatGapTime: 500,
    enabled: true
  });
  if (motionMp4) {
    await service.attachMedia(textMp4.id, motionMp4, "motion_clip.mp4");
  }

  // 10. Pausierte Cron-Serie (disabled — sichtbar sobald 'Pausierte (disabled)' aktiv ist)
  await service.createAnnouncement({
    title: "Ferien-Pause (Beispiel Serie)",
    text: "Wöchentlicher Musikschul-Hinweis (während der Ferien über enabled: false pausiert).",
    cron: "15 7 * * 3",
    durationSec: 10,
    repeatCount: 1,
    repeatGapTime: 500,
    enabled: false
  });
}

async function startServer() {
  const app = express();
  app.disable("x-powered-by");

  const logger = createLogger(console);
  const mediaStore = new MediaStore({
    dataDir: WORKBENCH_DATA_DIR,
    storageCapBytes: DEFAULT_STORAGE_CAP_BYTES,
    logger
  });

  const sseClients = new Set<express.Response>();
  let latestPlaybackEvent: Record<string, unknown> | null = null;

  const service = new AnnouncementService({
    dataDir: WORKBENCH_DATA_DIR,
    timeZone: "Europe/Berlin",
    mediaStore,
    logger,
    onPlaybackStart: (playback: Record<string, unknown>) => {
      latestPlaybackEvent = {
        playbackId: playback.playbackId,
        trigger: playback.trigger,
        startedAt: playback.startedAt,
        safetyEndsAt: playback.safetyEndsAt,
        announcement: playback.announcement
      };
      broadcastSse("playback_started", latestPlaybackEvent);
    },
    onStateChange: (reason: string) => {
      if (reason === "playback_finished") {
        latestPlaybackEvent = null;
      }
      broadcastSse(reason, null);
    }
  });

  const broadcastSse = (reason: string, playEvent: Record<string, unknown> | null) => {
    if (sseClients.size === 0) return;
    const payload = JSON.stringify({
      reason,
      timestamp: new Date().toISOString(),
      schedule: service.getSchedule(48),
      announcements: service.listAnnouncements(),
      playEvent
    });
    for (const client of sseClients) {
      client.write(`data: ${payload}\n\n`);
    }
  };

  await service.init();
  await seedDemoAnnouncements(service);

  // Fail-closed Bearer token resolution:
  // 1) ANNOUNCEMENT_API_TOKEN env var is always authoritative.
  // 2) If unset in preview sandbox, operator claims a one-time session token via /api/workbench/bootstrap-token.
  let claimedPreviewToken = "";
  const resolveToken = () => {
    const envToken = process.env.ANNOUNCEMENT_API_TOKEN?.trim();
    if (envToken) return envToken;
    return claimedPreviewToken;
  };

  const apiV1Router = createApiV1Router({
    service,
    mediaStore,
    getToken: resolveToken,
    getPublicConfig: () => ({
      apiPort: 8791,
      timeZone: service.timeZone
    }),
    openApiPath: path.resolve(MODULE_DIR, "openapi.yaml"),
    logger
  });

  app.use("/api/v1", apiV1Router);
  app.get("/docs", (_req, res) => res.redirect(302, "/api/v1/docs"));

  // Minute scheduler tick
  const schedulerTimer = setInterval(() => {
    service.evaluateDueMinute().catch((err: Error) => {
      logger.error("scheduler_tick_error", { reason: err.message });
    });
  }, 1000);
  schedulerTimer.unref();

  // Workbench auth status & one-time preview bootstrap (locks itself once claimed or when env var is set)
  app.get("/api/workbench/auth-status", (_req, res) => {
    const managedByEnv = Boolean(process.env.ANNOUNCEMENT_API_TOKEN?.trim());
    const tokenConfigured = Boolean(resolveToken());
    return res.json({
      managedByEnv,
      tokenConfigured,
      canBootstrap: !managedByEnv && !claimedPreviewToken
    });
  });

  app.post("/api/workbench/bootstrap-token", express.json({ limit: "4kb" }), (req, res) => {
    if (process.env.ANNOUNCEMENT_API_TOKEN?.trim()) {
      return res.status(409).json({
        error: "Token is enforced via ANNOUNCEMENT_API_TOKEN environment variable."
      });
    }
    if (claimedPreviewToken) {
      return res.status(409).json({
        error: "Session token has already been claimed."
      });
    }
    const candidate = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    if (candidate.length < 8 || candidate.length > 128) {
      return res.status(400).json({
        error: "Token must be between 8 and 128 characters."
      });
    }
    claimedPreviewToken = candidate;
    return res.status(201).json({
      tokenConfigured: true,
      managedByEnv: false,
      canBootstrap: false
    });
  });

  // Workbench SSE stream for Mirror Simulator
  app.get("/api/workbench/stream", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();

    sseClients.add(res);
    res.write(
      `data: ${JSON.stringify({
        reason: "connected",
        timestamp: new Date().toISOString(),
        schedule: service.getSchedule(48),
        announcements: service.listAnnouncements(),
        playEvent: latestPlaybackEvent
      })}\n\n`
    );

    const keepAlive = setInterval(() => {
      res.write(": ping\n\n");
    }, 25000);

    req.on("close", () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  // Simulator callback mirroring socketNotification MMM_ANNOUNCEMENTS_PLAYBACK_FINISHED
  app.post("/api/workbench/playback-finished", express.json({ limit: "4kb" }), async (req, res) => {
    const token = resolveToken();
    if (!verifyBearerTokenFailClosed(extractBearerToken(req), token)) {
      return res.status(401).json({ error: "Valid Bearer token required." });
    }
    const playbackId = typeof req.body?.playbackId === "string" ? req.body.playbackId : null;
    await service.finishPlayback(playbackId, "completed");
    return res.json({ ok: true });
  });

  app.post("/api/workbench/seed", async (req, res) => {
    const token = resolveToken();
    if (!verifyBearerTokenFailClosed(extractBearerToken(req), token)) {
      return res.status(401).json({ error: "Valid Bearer token required." });
    }
    for (const ann of service.listAnnouncements()) {
      await service.deleteAnnouncement(ann.id);
    }
    await seedDemoAnnouncements(service);
    return res.json({ ok: true, count: service.listAnnouncements().length });
  });

  app.get("/api/workbench/files", (_req, res) => {
    try {
      const files = collectModuleFiles(MODULE_DIR).map((entry) => {
        const content = fs.readFileSync(entry.fullPath, "utf8");
        const stat = fs.statSync(entry.fullPath);
        return {
          path: entry.relativePath,
          size: stat.size,
          lines: content.split("\n").length,
          content
        };
      });
      return res.json({
        moduleName: "MMM-Announcements",
        fileCount: files.length,
        files
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to read module files.";
      return res.status(500).json({ error: message });
    }
  });

  app.get("/api/workbench/download", (_req, res) => {
    try {
      const entries = collectModuleFiles(MODULE_DIR).map((entry) => ({
        name: `MMM-Announcements/${entry.relativePath}`,
        content: fs.readFileSync(entry.fullPath)
      }));
      const zipBuffer = buildZipBuffer(entries);
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", 'attachment; filename="MMM-Announcements.zip"');
      res.setHeader("Content-Length", String(zipBuffer.length));
      return res.send(zipBuffer);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to build module archive.";
      return res.status(500).json({ error: message });
    }
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  const port = 3000;
  app.listen(port, "0.0.0.0", () => {
    console.log(`MMM-Announcements Workbench listening on http://0.0.0.0:${port}`);
    console.log(`Live /api/v1 router + offline Swagger UI at http://0.0.0.0:${port}/api/v1/docs`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
