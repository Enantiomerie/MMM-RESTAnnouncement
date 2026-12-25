"use strict";

const express = require("express");
const { extractApiKey, verifyApiKey } = require("./validation");

function createAnnouncementsRouter({ store, getApiKey, logger, onMutate }) {
  const router = express.Router();

  // Route-scoped JSON parser with strict size limit — never pollutes MagicMirror²'s global expressApp
  router.use(express.json({ limit: "32kb", strict: true }));

  // Handle malformed JSON payloads gracefully
  router.use((err, _req, res, next) => {
    if (err && err.type === "entity.parse.failed") {
      return res.status(400).json({
        error: "INVALID_JSON",
        message: "Request body contains invalid JSON."
      });
    }
    if (err && err.type === "entity.too.large") {
      return res.status(413).json({
        error: "PAYLOAD_TOO_LARGE",
        message: "Request payload exceeds the 32 KB limit."
      });
    }
    return next(err);
  });

  // Public minimal health endpoint (no sensitive announcement payload exposed)
  router.get("/health", (_req, res) => {
    const apiKeyConfigured = Boolean(typeof getApiKey === "function" && getApiKey());
    return res.json({
      ok: true,
      module: "MMM-RESTAnnouncements",
      authRequired: apiKeyConfigured,
      stats: store.getStats(),
      timestamp: new Date().toISOString()
    });
  });

  // Optional timing-safe API key authentication middleware
  router.use((req, res, next) => {
    const expectedKey = typeof getApiKey === "function" ? getApiKey() : "";
    if (!expectedKey) {
      return next();
    }
    const providedKey = extractApiKey(req);
    if (!verifyApiKey(providedKey, expectedKey)) {
      return res.status(401).json({
        error: "UNAUTHORIZED",
        message: "Valid API key required via 'Authorization: Bearer <key>' or 'X-API-Key' header."
      });
    }
    return next();
  });

  const notifyChange = (eventType, detail) => {
    if (typeof onMutate === "function") {
      try {
        onMutate(eventType, detail);
      } catch (err) {
        if (logger && typeof logger.error === "function") {
          logger.error(`[MMM-RESTAnnouncements] onMutate callback failed: ${err.message}`);
        }
      }
    }
  };

  router.get("/announcements", (req, res) => {
    const announcements = store.list({
      status: req.query.status,
      priority: req.query.priority,
      includeExpired: req.query.includeExpired,
      includeScheduled: req.query.includeScheduled,
      includeAcknowledged: req.query.includeAcknowledged
    });

    return res.json({
      count: announcements.length,
      stats: store.getStats(),
      announcements
    });
  });

  router.get("/announcements/:id", (req, res) => {
    const announcement = store.getById(req.params.id);
    if (!announcement) {
      return res.status(404).json({
        error: "NOT_FOUND",
        message: `Announcement '${req.params.id}' was not found.`
      });
    }
    return res.json({ announcement });
  });

  router.post("/announcements", async (req, res) => {
    try {
      const announcement = await store.create(req.body);
      notifyChange("created", announcement);
      return res.status(201).json({ announcement });
    } catch (err) {
      return handleRouteError(err, res, logger);
    }
  });

  router.patch("/announcements/:id", async (req, res) => {
    try {
      const announcement = await store.update(req.params.id, req.body);
      if (!announcement) {
        return res.status(404).json({
          error: "NOT_FOUND",
          message: `Announcement '${req.params.id}' was not found.`
        });
      }
      notifyChange("updated", announcement);
      return res.json({ announcement });
    } catch (err) {
      return handleRouteError(err, res, logger);
    }
  });

  router.post("/announcements/:id/acknowledge", async (req, res) => {
    try {
      const announcement = await store.acknowledge(req.params.id, req.body);
      if (!announcement) {
        return res.status(404).json({
          error: "NOT_FOUND",
          message: `Announcement '${req.params.id}' was not found.`
        });
      }
      notifyChange("acknowledged", announcement);
      return res.json({ announcement });
    } catch (err) {
      return handleRouteError(err, res, logger);
    }
  });

  router.delete("/announcements/:id", async (req, res) => {
    try {
      const removed = await store.remove(req.params.id);
      if (!removed) {
        return res.status(404).json({
          error: "NOT_FOUND",
          message: `Announcement '${req.params.id}' was not found.`
        });
      }
      notifyChange("deleted", { id: req.params.id });
      return res.json({ deleted: true, id: req.params.id });
    } catch (err) {
      return handleRouteError(err, res, logger);
    }
  });

  router.post("/announcements/clear", async (req, res) => {
    try {
      const filters = req.body && typeof req.body === "object" ? req.body : {};
      const removedCount = await store.clear({
        status: filters.status,
        priority: filters.priority
      });
      notifyChange("cleared", { removedCount });
      return res.json({ cleared: true, removedCount });
    } catch (err) {
      return handleRouteError(err, res, logger);
    }
  });

  return router;
}

function handleRouteError(err, res, logger) {
  if (err && err.code === "VALIDATION_ERROR") {
    return res.status(err.statusCode || 400).json({
      error: "VALIDATION_ERROR",
      message: err.message
    });
  }
  if (logger && typeof logger.error === "function") {
    logger.error(`[MMM-RESTAnnouncements] Unexpected REST error: ${err.message}`);
  }
  return res.status(500).json({
    error: "INTERNAL_ERROR",
    message: "An unexpected error occurred while processing the request."
  });
}

module.exports = {
  createAnnouncementsRouter
};
