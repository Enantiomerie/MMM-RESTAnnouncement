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

const { AnnouncementStore } = require("./MMM-RESTAnnouncements/lib/announcementStore.js");
const { createAnnouncementsRouter } = require("./MMM-RESTAnnouncements/lib/restRouter.js");
const { extractApiKey, verifyApiKey } = require("./MMM-RESTAnnouncements/lib/validation.js");

const MODULE_DIR = path.resolve(__dirname, "MMM-RESTAnnouncements");
const WORKBENCH_PERSISTENCE_REL = "data/workbench-announcements.json";
const ROUTE_PREFIX = "/MMM-RESTAnnouncements/api/v1";

// Pure-Node CRC32 & ZIP archive generator for clean zero-dependency module export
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
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDirBuf.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, endRecord]);
}

function collectModuleFiles(dirPath: string, relativeBase = ""): Array<{ relativePath: string; fullPath: string }> {
  const results: Array<{ relativePath: string; fullPath: string }> = [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "data" || entry.name.startsWith(".")) {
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

async function seedInitialAnnouncements(store: InstanceType<typeof AnnouncementStore>) {
  if (store.list({ includeExpired: true, includeScheduled: true, includeAcknowledged: true }).length > 0) {
    return;
  }

  await store.create({
    title: "Wartungsfenster Heizung",
    message: "Zwischen 14:00 und 15:30 Uhr steht vorübergehend kein Warmwasser zur Verfügung.",
    priority: "warning",
    source: "Home Assistant",
    icon: "fa-solid fa-wrench",
    ttl: 5400,
    requiresAck: true,
    metadata: { category: "building", floor: "all" }
  });

  await store.create({
    title: "Wassermelder Waschküche",
    message: "Sensor meldet Feuchtigkeit neben der Waschmaschine – bitte sofort prüfen.",
    priority: "critical",
    source: "Zigbee Sensor",
    icon: "fa-solid fa-droplet",
    requiresAck: true,
    ackTimeout: 900,
    metadata: { sensorId: "leak_basement_01" }
  });

  await store.create({
    title: "Paket im Hausflur",
    message: "DHL-Sendung wurde beim Nachbarn im 2. OG abgegeben.",
    priority: "info",
    source: "Node-RED",
    icon: "fa-solid fa-box",
    ttl: 10800,
    metadata: { carrier: "DHL" }
  });

  await store.create({
    title: "Müllabfuhr Erinnerung",
    message: "Gelbe Tonne heute Abend bis 20:00 Uhr an die Straße stellen.",
    priority: "info",
    source: "Kalender-Trigger",
    icon: "fa-solid fa-calendar-check",
    startsAt: new Date(Date.now() + 3 * 60 * 1000).toISOString(),
    ttl: 7200,
    metadata: { wasteType: "packaging" }
  });
}

async function startServer() {
  const app = express();
  app.disable("x-powered-by");

  const store = new AnnouncementStore({
    baseDir: MODULE_DIR,
    persistenceEnabled: true,
    persistenceFile: WORKBENCH_PERSISTENCE_REL,
    maxStored: 200
  });
  await store.init();
  await seedInitialAnnouncements(store);

  let runtimeTestApiKey = "";
  const resolveApiKey = () => {
    const envKey = process.env.MMM_REST_ANNOUNCEMENTS_API_KEY?.trim();
    if (envKey) {
      return envKey;
    }
    return runtimeTestApiKey;
  };

  const sseClients = new Set<express.Response>();
  const broadcastSse = (reason: string) => {
    const payload = JSON.stringify({
      reason,
      timestamp: new Date().toISOString(),
      stats: store.getStats(),
      announcements: store.list({
        includeExpired: true,
        includeScheduled: true,
        includeAcknowledged: true
      })
    });
    for (const client of sseClients) {
      client.write(`data: ${payload}\n\n`);
    }
  };

  // Mount the exact production MagicMirror² REST router
  const restRouter = createAnnouncementsRouter({
    store,
    getApiKey: resolveApiKey,
    logger: console,
    onMutate: (eventType: string) => {
      broadcastSse(eventType);
    }
  });
  app.use(ROUTE_PREFIX, restRouter);

  // Lifecycle sweep every second (scheduled activation, TTL expiry, ackTimeout)
  const sweepInterval = setInterval(() => {
    if (store.sweep()) {
      broadcastSse("lifecycle");
    }
  }, 1000);
  sweepInterval.unref();

  // Workbench SSE stream for live MagicMirror² simulator sync
  app.get("/api/workbench/stream", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();

    sseClients.add(res);
    const initialPayload = JSON.stringify({
      reason: "connected",
      timestamp: new Date().toISOString(),
      stats: store.getStats(),
      announcements: store.list({
        includeExpired: true,
        includeScheduled: true,
        includeAcknowledged: true
      })
    });
    res.write(`data: ${initialPayload}\n\n`);

    const keepAlive = setInterval(() => {
      res.write(": ping\n\n");
    }, 25000);

    req.on("close", () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  // Workbench runtime API-key test toggle (in-memory only; env var always takes precedence)
  app.get("/api/workbench/security", (_req, res) => {
    const managedByEnv = Boolean(process.env.MMM_REST_ANNOUNCEMENTS_API_KEY?.trim());
    return res.json({
      authRequired: Boolean(resolveApiKey()),
      managedByEnv,
      routePrefix: ROUTE_PREFIX
    });
  });

  app.post("/api/workbench/security", express.json({ limit: "4kb" }), (req, res) => {
    if (process.env.MMM_REST_ANNOUNCEMENTS_API_KEY?.trim()) {
      return res.status(409).json({
        error: "MANAGED_BY_ENV",
        message: "API key is enforced via MMM_REST_ANNOUNCEMENTS_API_KEY environment variable."
      });
    }
    if (runtimeTestApiKey && !verifyApiKey(extractApiKey(req), runtimeTestApiKey)) {
      return res.status(401).json({
        error: "UNAUTHORIZED",
        message: "Current active test API key is required to update or disable API key protection."
      });
    }
    const rawKey = typeof req.body?.apiKey === "string" ? req.body.apiKey.trim() : "";
    if (rawKey.length > 128) {
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: "API key must not exceed 128 characters."
      });
    }
    runtimeTestApiKey = rawKey;
    return res.json({
      authRequired: Boolean(runtimeTestApiKey),
      managedByEnv: false,
      routePrefix: ROUTE_PREFIX
    });
  });

  // Reset demo announcements for quick testing
  app.post("/api/workbench/seed", async (req, res) => {
    const activeKey = resolveApiKey();
    if (activeKey && !verifyApiKey(extractApiKey(req), activeKey)) {
      return res.status(401).json({
        error: "UNAUTHORIZED",
        message: "Valid API key required."
      });
    }
    await store.clear({});
    await seedInitialAnnouncements(store);
    broadcastSse("seeded");
    return res.json({
      ok: true,
      stats: store.getStats(),
      announcements: store.list({
        includeExpired: true,
        includeScheduled: true,
        includeAcknowledged: true
      })
    });
  });

  // Read-only module source file explorer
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
        moduleName: "MMM-RESTAnnouncements",
        fileCount: files.length,
        files
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to read module files.";
      return res.status(500).json({ error: "READ_ERROR", message });
    }
  });

  // Download complete drop-in MagicMirror² module as a standard ZIP archive
  app.get("/api/workbench/download", (_req, res) => {
    try {
      const entries = collectModuleFiles(MODULE_DIR).map((entry) => ({
        name: `MMM-RESTAnnouncements/${entry.relativePath}`,
        content: fs.readFileSync(entry.fullPath)
      }));
      const zipBuffer = buildZipBuffer(entries);
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", 'attachment; filename="MMM-RESTAnnouncements.zip"');
      res.setHeader("Content-Length", String(zipBuffer.length));
      return res.send(zipBuffer);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to build module archive.";
      return res.status(500).json({ error: "ARCHIVE_ERROR", message });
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

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, "0.0.0.0", () => {
    console.log(`MMM-RESTAnnouncements Workbench listening on http://0.0.0.0:${port}`);
    console.log(`Live module REST API mounted at ${ROUTE_PREFIX}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
