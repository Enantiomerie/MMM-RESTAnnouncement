"use strict";

const express = require("express");
const fs = require("node:fs");
const { IdempotencyStore } = require("./idempotency");
const {
  extractBearerToken,
  normalizeApiTokens,
  verifyBearerTokenFailClosed,
  createProblemError
} = require("./validation");

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB hard single-request ceiling

function sendProblem(res, status, title, detail) {
  return res
    .status(status)
    .type("application/problem+json")
    .json({
      type: "about:blank",
      title,
      status,
      detail
    });
}

/**
 * Lightweight zero-dependency multipart/form-data file extractor so both
 * Swagger UI / n8n multipart uploads AND raw binary uploads work seamlessly.
 */
function extractMultipartFile(rawBuffer, contentTypeHeader) {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentTypeHeader || "");
  if (!boundaryMatch) {
    throw createProblemError(400, "Bad Request", "Missing multipart boundary.");
  }
  const boundary = boundaryMatch[1] || boundaryMatch[2];
  const delimiter = Buffer.from(`--${boundary}`);
  const headerSep = Buffer.from("\r\n\r\n");

  let cursor = rawBuffer.indexOf(delimiter);
  while (cursor !== -1) {
    const partStart = cursor + delimiter.length;
    if (rawBuffer.subarray(partStart, partStart + 2).toString("ascii") === "--") {
      break;
    }
    const nextBoundary = rawBuffer.indexOf(delimiter, partStart);
    if (nextBoundary === -1) break;

    const partSlice = rawBuffer.subarray(partStart + 2, nextBoundary - 2); // strip leading/trailing CRLF
    const sepIndex = partSlice.indexOf(headerSep);
    if (sepIndex !== -1) {
      const headersText = partSlice.subarray(0, sepIndex).toString("utf8");
      const filenameMatch = /filename="([^"]*)"/i.exec(headersText);
      const isFilePart = Boolean(filenameMatch) || /name="(?:file|media)"/i.test(headersText);
      if (isFilePart) {
        return {
          buffer: Buffer.from(partSlice.subarray(sepIndex + 4)),
          originalName: filenameMatch ? filenameMatch[1] : null
        };
      }
    }
    cursor = nextBoundary;
  }

  throw createProblemError(
    400,
    "Bad Request",
    "No file field found in multipart/form-data payload (expected field 'file' or raw binary body)."
  );
}

function resolveSwaggerUiDistPath() {
  try {
    const swaggerUiDist = require("swagger-ui-dist");
    return typeof swaggerUiDist.getAbsolutePath === "function"
      ? swaggerUiDist.getAbsolutePath()
      : swaggerUiDist.absolutePath();
  } catch {
    return null;
  }
}

function createApiV1Router({
  service,
  mediaStore,
  getTokens,
  getPublicConfig,
  openApiPath,
  logger,
  idempotencyStore = new IdempotencyStore()
}) {
  const router = express.Router();
  const swaggerAssetDir = resolveSwaggerUiDistPath();

  const resolveExpectedTokens = () =>
    typeof getTokens === "function" ? normalizeApiTokens(getTokens()) : [];

  // --- Public Endpoints (non-sensitive docs, health, and raw media stream) ---

  router.get("/health", async (_req, res) => {
    const usedBytes = mediaStore ? await mediaStore.getUsageBytes() : 0;
    const tokenConfigured = resolveExpectedTokens().length > 0;
    return res.json({
      ok: true,
      module: "MMM-RESTAnnouncements",
      apiVersion: "v1",
      authConfigured: tokenConfigured,
      timeZone: service.timeZone,
      announcementCount: service.listAnnouncements().length,
      activePersistentCount: service.listActivePersistentAnnouncements().length,
      storage: {
        usedBytes,
        storageCapBytes: mediaStore ? mediaStore.storageCapBytes : 0
      },
      timestamp: new Date().toISOString()
    });
  });

  router.get("/openapi.yaml", (_req, res) => {
    try {
      const specText = fs.readFileSync(openApiPath, "utf8");
      return res.status(200).type("application/yaml; charset=utf-8").send(specText);
    } catch {
      return sendProblem(res, 500, "Internal Server Error", "OpenAPI specification is unavailable.");
    }
  });

  // Offline local Swagger UI assets served directly from swagger-ui-dist (zero CDN)
  if (swaggerAssetDir) {
    router.use("/docs/assets", express.static(swaggerAssetDir, { index: false }));
  }

  router.get("/docs", (req, res) => {
    const baseUrl = req.baseUrl || "/api/v1";
    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>MMM-RESTAnnouncements API Docs (/api/v1)</title>
  <link rel="stylesheet" href="${baseUrl}/docs/assets/swagger-ui.css" />
  <style>
    body { margin: 0; background: #0f172a; }
    .swagger-ui .topbar { display: none; }
  </style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="${baseUrl}/docs/assets/swagger-ui-bundle.js"></script>
  <script src="${baseUrl}/docs/assets/swagger-ui-standalone-preset.js"></script>
  <script>
    window.onload = function () {
      window.ui = SwaggerUIBundle({
        url: "${baseUrl}/openapi.yaml",
        dom_id: "#swagger-ui",
        deepLinking: true,
        persistAuthorization: false,
        presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
        layout: "BaseLayout"
      });
    };
  </script>
</body>
</html>`;
    return res.status(200).type("text/html; charset=utf-8").send(html);
  });

  // Unauthenticated raw media stream (Chromium <img>/<audio>/<video> cannot send Authorization headers)
  // Strictly verifies the sha256 blob is attached to the named announcement.
  router.get("/announcements/:id/media/:sha256", async (req, res) => {
    try {
      const announcement = service.getAnnouncement(req.params.id);
      if (!announcement) {
        return sendProblem(res, 404, "Not Found", `Announcement '${req.params.id}' was not found.`);
      }
      const mediaEntry = (announcement.media || []).find((m) => m.sha256 === req.params.sha256);
      if (!mediaEntry) {
        return sendProblem(
          res,
          404,
          "Not Found",
          `Media '${req.params.sha256}' is not attached to announcement '${req.params.id}'.`
        );
      }

      const blob = await mediaStore.readBlob(mediaEntry.sha256);
      if (!blob) {
        return sendProblem(res, 404, "Not Found", "Media blob not found on disk.");
      }

      // Support HTTP Range requests for smooth HTML5 <video>/<audio> seeking & repeatCount looping
      const total = blob.length;
      const rangeHeader = req.headers.range;
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.setHeader("X-Content-Type-Options", "nosniff");

      if (typeof rangeHeader === "string" && rangeHeader.startsWith("bytes=")) {
        const [startStr, endStr] = rangeHeader.replace(/^bytes=/, "").split("-");
        const start = startStr ? parseInt(startStr, 10) : 0;
        const end = endStr ? parseInt(endStr, 10) : total - 1;
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || end >= total) {
          return res.status(416).set("Content-Range", `bytes */${total}`).end();
        }
        const chunk = blob.subarray(start, end + 1);
        res.status(206);
        res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
        res.setHeader("Content-Length", String(chunk.length));
        res.setHeader("Content-Type", mediaEntry.mimeType);
        return res.send(chunk);
      }

      res.setHeader("Content-Type", mediaEntry.mimeType);
      res.setHeader("Content-Length", String(total));
      return res.send(blob);
    } catch (err) {
      return handleError(err, res, logger);
    }
  });

  // --- Fail-Closed Bearer Authentication Middleware for all protected routes ---
  router.use((req, res, next) => {
    const expectedTokens = resolveExpectedTokens();
    if (expectedTokens.length === 0) {
      return sendProblem(
        res,
        401,
        "Unauthorized",
        "API token is not configured on the server (fail-closed)."
      );
    }
    const provided = extractBearerToken(req);
    if (!verifyBearerTokenFailClosed(provided, expectedTokens)) {
      return sendProblem(
        res,
        401,
        "Unauthorized",
        "Missing or invalid 'Authorization: Bearer <token>' header."
      );
    }
    return next();
  });

  // Route-scoped JSON parser (for JSON routes only; media upload uses raw buffer parser)
  const jsonParser = express.json({ limit: "64kb", strict: true });

  const jsonErrorHandler = (err, _req, res, next) => {
    if (err && err.type === "entity.parse.failed") {
      return sendProblem(res, 400, "Bad Request", "Request body contains invalid JSON.");
    }
    if (err && err.type === "entity.too.large") {
      return sendProblem(res, 413, "Payload Too Large", "Request body exceeds maximum allowed size.");
    }
    return next(err);
  };

  function checkIdempotency(req, res, fingerprintPayload) {
    const rawKey = req.get("idempotency-key");
    if (!rawKey || !rawKey.trim()) return { active: false };
    const key = rawKey.trim();
    if (key.length > 128) {
      throw createProblemError(400, "Bad Request", "Idempotency-Key must not exceed 128 characters.");
    }
    const fingerprint = idempotencyStore.computeFingerprint(
      req.method,
      req.originalUrl,
      fingerprintPayload
    );
    const result = idempotencyStore.lookup(key, fingerprint);
    if (result.hit) {
      if (result.conflict) {
        sendProblem(
          res,
          409,
          "Conflict",
          "Idempotency-Key was already used with a different request payload."
        );
        return { active: true, handled: true };
      }
      res.setHeader("Idempotency-Replayed", "true");
      res.status(result.status).type(result.contentType).send(result.body);
      return { active: true, handled: true };
    }
    return { active: true, handled: false, key, fingerprint };
  }

  // --- Announcements CRUD ---

  router.get("/announcements", (_req, res) => {
    const announcements = service.listAnnouncements();
    return res.json({ count: announcements.length, announcements });
  });

  router.post("/announcements", jsonParser, jsonErrorHandler, async (req, res) => {
    try {
      const idem = checkIdempotency(req, res, req.body);
      if (idem.handled) return;

      const announcement = await service.createAnnouncement(req.body);
      const responseBody = { announcement };
      if (idem.active) {
        idempotencyStore.save(idem.key, idem.fingerprint, 201, JSON.stringify(responseBody));
      }
      return res.status(201).json(responseBody);
    } catch (err) {
      return handleError(err, res, logger);
    }
  });

  router.get("/announcements/:id", (req, res) => {
    const announcement = service.getAnnouncement(req.params.id);
    if (!announcement) {
      return sendProblem(res, 404, "Not Found", `Announcement '${req.params.id}' was not found.`);
    }
    return res.json({ announcement });
  });

  router.patch("/announcements/:id", jsonParser, jsonErrorHandler, async (req, res) => {
    try {
      const announcement = await service.updateAnnouncement(req.params.id, req.body);
      if (!announcement) {
        return sendProblem(res, 404, "Not Found", `Announcement '${req.params.id}' was not found.`);
      }
      return res.json({ announcement });
    } catch (err) {
      return handleError(err, res, logger);
    }
  });

  router.delete("/announcements/:id", async (req, res) => {
    try {
      const deleted = await service.deleteAnnouncement(req.params.id);
      if (!deleted) {
        return sendProblem(res, 404, "Not Found", `Announcement '${req.params.id}' was not found.`);
      }
      return res.json({ deleted: true, id: req.params.id });
    } catch (err) {
      return handleError(err, res, logger);
    }
  });

  // --- Media Attachment Routes ---

  router.get("/announcements/:id/media", (req, res) => {
    const announcement = service.getAnnouncement(req.params.id);
    if (!announcement) {
      return sendProblem(res, 404, "Not Found", `Announcement '${req.params.id}' was not found.`);
    }
    return res.json({
      announcementId: announcement.id,
      media: announcement.media || []
    });
  });

  router.post(
    "/announcements/:id/media",
    express.raw({ type: "*/*", limit: MAX_UPLOAD_BYTES }),
    jsonErrorHandler,
    async (req, res) => {
      try {
        const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const idem = checkIdempotency(req, res, rawBody);
        if (idem.handled) return;

        let fileBuffer = rawBody;
        let originalName = req.get("x-filename") || null;
        const contentType = req.get("content-type") || "";

        if (contentType.toLowerCase().includes("multipart/form-data")) {
          const extracted = extractMultipartFile(rawBody, contentType);
          fileBuffer = extracted.buffer;
          originalName = extracted.originalName || originalName;
        }

        const attached = await service.attachMedia(req.params.id, fileBuffer, originalName);
        if (!attached) {
          return sendProblem(
            res,
            404,
            "Not Found",
            `Announcement '${req.params.id}' was not found.`
          );
        }

        const responseBody = {
          announcementId: attached.announcement.id,
          media: attached.media,
          deduplicated: attached.deduplicated,
          announcement: attached.announcement
        };
        if (idem.active) {
          idempotencyStore.save(idem.key, idem.fingerprint, 201, JSON.stringify(responseBody));
        }
        return res.status(201).json(responseBody);
      } catch (err) {
        return handleError(err, res, logger);
      }
    }
  );

  router.delete("/announcements/:id/media/:sha256", async (req, res) => {
    try {
      const updated = await service.detachMedia(req.params.id, req.params.sha256);
      if (updated === null) {
        return sendProblem(res, 404, "Not Found", `Announcement '${req.params.id}' was not found.`);
      }
      if (updated === false) {
        return sendProblem(
          res,
          404,
          "Not Found",
          `Media '${req.params.sha256}' is not attached to announcement '${req.params.id}'.`
        );
      }
      return res.json({ deleted: true, announcement: updated });
    } catch (err) {
      return handleError(err, res, logger);
    }
  });

  // --- Instant Play (Preemption) — no /stop endpoint by design ---

  router.post("/announcements/:id/play", jsonParser, jsonErrorHandler, async (req, res) => {
    try {
      const idem = checkIdempotency(req, res, { id: req.params.id });
      if (idem.handled) return;

      const result = await service.playNow(req.params.id);
      if (!result) {
        return sendProblem(res, 404, "Not Found", `Announcement '${req.params.id}' was not found.`);
      }
      const responseBody = {
        playing: true,
        persistent: Boolean(result.playback.persistent),
        displayMode: result.announcement.displayMode || "fullscreen",
        chiming: Boolean(result.playback.chiming),
        playbackId: result.playback.playbackId,
        startedAt: result.playback.startedAt,
        safetyEndsAt: result.playback.safetyEndsAt,
        announcement: result.announcement
      };
      if (idem.active) {
        idempotencyStore.save(idem.key, idem.fingerprint, 202, JSON.stringify(responseBody));
      }
      return res.status(202).json(responseBody);
    } catch (err) {
      return handleError(err, res, logger);
    }
  });

  // --- Schedule, Config & Export ---

  router.get("/schedule", (req, res) => {
    const hours = req.query.hours ? Number(req.query.hours) : 24;
    return res.json(service.getSchedule(hours));
  });

  router.get("/config", async (_req, res) => {
    const usedBytes = mediaStore ? await mediaStore.getUsageBytes() : 0;
    const base = typeof getPublicConfig === "function" ? getPublicConfig() : {};
    return res.json({
      ...base,
      timeZone: service.timeZone,
      storageCapBytes: mediaStore ? mediaStore.storageCapBytes : 0,
      storageUsedBytes: usedBytes,
      maxMediaDurationSec: 10,
      maxPersistentRepeatCount: 3,
      displayModes: ["fullscreen", "line"],
      linePositions: ["top", "center", "bottom"],
      allowedExtensions: ["png", "jpg", "gif", "webp", "mp3", "mp4"],
      persistentAllowedMedia: ["mp3"],
      forbiddenCombinations: ["mp3+mp4", "image+mp4"]
    });
  });

  router.get("/export", async (_req, res) => {
    try {
      const snapshot = await service.exportSnapshot();
      return res.json(snapshot);
    } catch (err) {
      return handleError(err, res, logger);
    }
  });

  return router;
}

function handleError(err, res, logger) {
  if (err && typeof err.status === "number" && err.status >= 400 && err.status < 600) {
    return sendProblem(res, err.status, err.title || "Error", err.detail || err.message);
  }
  if (logger) {
    logger.error("unexpected_api_error", { reason: err ? err.message : "unknown" });
  }
  return sendProblem(
    res,
    500,
    "Internal Server Error",
    "An unexpected error occurred while processing the request."
  );
}

module.exports = {
  createApiV1Router,
  sendProblem
};
