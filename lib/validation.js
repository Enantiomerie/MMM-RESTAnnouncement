"use strict";

const crypto = require("node:crypto");
const { parseCronExpression } = require("./cron");

const MAX_TITLE_LENGTH = 120;
const MAX_TEXT_LENGTH = 1000;
const MAX_DURATION_SEC = 3600;
const DEFAULT_DURATION_SEC = 15;
const MIN_REPEAT_COUNT = 1;
const MAX_REPEAT_COUNT = 10;
const DEFAULT_REPEAT_COUNT = 1;
const MAX_REPEAT_GAP_TIME_MS = 10000;
const DEFAULT_REPEAT_GAP_TIME_MS = 500; // Pause zwischen Wiederholungen in Millisekunden (ms)

function createProblemError(status, title, detail) {
  const err = new Error(detail);
  err.status = status;
  err.title = title;
  err.detail = detail;
  return err;
}

function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function sanitizeOptionalString(value, fieldName, maxLength) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw createProblemError(400, "Bad Request", `${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maxLength) {
    throw createProblemError(
      400,
      "Bad Request",
      `${fieldName} must not exceed ${maxLength} characters.`
    );
  }
  return trimmed;
}

function parseIsoTimestamp(value, fieldName) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") {
    throw createProblemError(400, "Bad Request", `${fieldName} must be an ISO-8601 string.`);
  }
  const ts = Date.parse(value);
  if (Number.isNaN(ts)) {
    throw createProblemError(400, "Bad Request", `${fieldName} is not a valid ISO-8601 timestamp.`);
  }
  return new Date(ts).toISOString();
}

function parseDurationSec(value, defaultValue = DEFAULT_DURATION_SEC) {
  if (value === undefined || value === null || value === "") return defaultValue;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 1 || num > MAX_DURATION_SEC) {
    throw createProblemError(
      400,
      "Bad Request",
      `durationSec must be between 1 and ${MAX_DURATION_SEC} seconds.`
    );
  }
  return Math.round(num);
}

function parseRepeatCount(value, defaultValue = DEFAULT_REPEAT_COUNT) {
  if (value === undefined || value === null || value === "") return defaultValue;
  const num = Number(value);
  if (!Number.isInteger(num) || num < MIN_REPEAT_COUNT || num > MAX_REPEAT_COUNT) {
    throw createProblemError(
      400,
      "Bad Request",
      `repeatCount must be an integer between ${MIN_REPEAT_COUNT} and ${MAX_REPEAT_COUNT}.`
    );
  }
  return num;
}

function parseRepeatGapTime(value, defaultValue = DEFAULT_REPEAT_GAP_TIME_MS) {
  if (value === undefined || value === null || value === "") return defaultValue;
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0 || num > MAX_REPEAT_GAP_TIME_MS) {
    throw createProblemError(
      400,
      "Bad Request",
      `repeatGapTime (ms) must be an integer between 0 and ${MAX_REPEAT_GAP_TIME_MS}.`
    );
  }
  return num;
}

function parseOptionalCron(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") {
    throw createProblemError(400, "Bad Request", "cron must be a 5-field cron expression string.");
  }
  try {
    return parseCronExpression(value).raw;
  } catch (err) {
    throw createProblemError(400, "Bad Request", `Invalid cron expression: ${err.message}`);
  }
}

function validateCreateAnnouncement(payload) {
  if (!isPlainObject(payload)) {
    throw createProblemError(400, "Bad Request", "Request body must be a JSON object.");
  }

  const title = sanitizeOptionalString(payload.title, "title", MAX_TITLE_LENGTH);
  const text = sanitizeOptionalString(payload.text, "text", MAX_TEXT_LENGTH);
  const scheduledAt = parseIsoTimestamp(payload.scheduledAt, "scheduledAt");
  const cron = parseOptionalCron(payload.cron);

  if (scheduledAt && cron) {
    throw createProblemError(
      400,
      "Bad Request",
      "Provide either scheduledAt (single occurrence) or cron (series), not both."
    );
  }

  const durationSec = parseDurationSec(payload.durationSec, DEFAULT_DURATION_SEC);
  const repeatCount = parseRepeatCount(payload.repeatCount, DEFAULT_REPEAT_COUNT);
  const repeatGapTime = parseRepeatGapTime(payload.repeatGapTime, DEFAULT_REPEAT_GAP_TIME_MS);
  const enabled = payload.enabled === undefined ? true : Boolean(payload.enabled);

  return {
    title,
    text,
    scheduledAt,
    cron,
    durationSec,
    repeatCount,
    repeatGapTime, // Pause zwischen Wiederholungen in Millisekunden (ms)
    enabled
  };
}

function validatePatchAnnouncement(payload, existing) {
  if (!isPlainObject(payload)) {
    throw createProblemError(400, "Bad Request", "Request body must be a JSON object.");
  }

  const patch = {};

  if (Object.prototype.hasOwnProperty.call(payload, "title")) {
    patch.title = sanitizeOptionalString(payload.title, "title", MAX_TITLE_LENGTH);
  }
  if (Object.prototype.hasOwnProperty.call(payload, "text")) {
    patch.text = sanitizeOptionalString(payload.text, "text", MAX_TEXT_LENGTH);
  }
  if (Object.prototype.hasOwnProperty.call(payload, "scheduledAt")) {
    patch.scheduledAt = parseIsoTimestamp(payload.scheduledAt, "scheduledAt");
    if (patch.scheduledAt) {
      patch.cron = null;
    }
  }
  if (Object.prototype.hasOwnProperty.call(payload, "cron")) {
    patch.cron = parseOptionalCron(payload.cron);
    if (patch.cron) {
      patch.scheduledAt = null;
    }
  }

  const nextScheduledAt =
    Object.prototype.hasOwnProperty.call(patch, "scheduledAt")
      ? patch.scheduledAt
      : existing.scheduledAt;
  const nextCron =
    Object.prototype.hasOwnProperty.call(patch, "cron") ? patch.cron : existing.cron;

  if (nextScheduledAt && nextCron) {
    throw createProblemError(
      400,
      "Bad Request",
      "Provide either scheduledAt (single occurrence) or cron (series), not both."
    );
  }

  if (Object.prototype.hasOwnProperty.call(payload, "durationSec")) {
    patch.durationSec = parseDurationSec(payload.durationSec, existing.durationSec);
  }
  if (Object.prototype.hasOwnProperty.call(payload, "repeatCount")) {
    patch.repeatCount = parseRepeatCount(payload.repeatCount, existing.repeatCount);
  }
  if (Object.prototype.hasOwnProperty.call(payload, "repeatGapTime")) {
    patch.repeatGapTime = parseRepeatGapTime(payload.repeatGapTime, existing.repeatGapTime);
  }
  if (Object.prototype.hasOwnProperty.call(payload, "enabled")) {
    patch.enabled = Boolean(payload.enabled);
  }

  return patch;
}

/**
 * Enforces strict media combination rules:
 * - No MP3 + MP4 (audio + video forbidden)
 * - No Image + MP4 (image + video forbidden)
 * - Allowed: Image + MP3, Text + Image + MP3, Text + MP3, Text + MP4, MP3 only, MP4 only, Image only
 */
function validateMediaAttachmentCombination(existingMediaList, incomingMedia) {
  const hasImage = existingMediaList.some((m) => m.kind === "image");
  const hasAudio = existingMediaList.some((m) => m.kind === "audio");
  const hasVideo = existingMediaList.some((m) => m.kind === "video");

  if (incomingMedia.kind === "video") {
    if (hasAudio) {
      throw createProblemError(
        400,
        "Bad Request",
        "An announcement cannot combine audio (mp3) and video (mp4)."
      );
    }
    if (hasImage) {
      throw createProblemError(
        400,
        "Bad Request",
        "An announcement cannot combine an image and a video (mp4)."
      );
    }
    if (hasVideo) {
      throw createProblemError(
        409,
        "Conflict",
        "Announcement already has a video attached. Remove it before uploading another."
      );
    }
  }

  if (incomingMedia.kind === "audio") {
    if (hasVideo) {
      throw createProblemError(
        400,
        "Bad Request",
        "An announcement cannot combine audio (mp3) and video (mp4)."
      );
    }
    if (hasAudio) {
      throw createProblemError(
        409,
        "Conflict",
        "Announcement already has an mp3 audio file attached. Remove it first to replace."
      );
    }
  }

  if (incomingMedia.kind === "image") {
    if (hasVideo) {
      throw createProblemError(
        400,
        "Bad Request",
        "An announcement cannot combine an image and a video (mp4)."
      );
    }
    if (hasImage) {
      throw createProblemError(
        409,
        "Conflict",
        "Announcement already has an image attached. Remove it first to replace."
      );
    }
  }
}

function extractBearerToken(req) {
  const authHeader = req.get ? req.get("authorization") : req.headers?.authorization;
  if (typeof authHeader !== "string") return "";
  if (!authHeader.startsWith("Bearer ") && !authHeader.startsWith("bearer ")) {
    return "";
  }
  return authHeader.slice(7).trim();
}

function timingSafeCompareStrings(providedToken, expectedToken) {
  const providedBuf = Buffer.from(providedToken, "utf8");
  const expectedBuf = Buffer.from(expectedToken, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    crypto.timingSafeEqual(expectedBuf, expectedBuf);
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

function normalizeApiTokens(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  const unique = [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
  }
  return unique;
}

/**
 * Fail-closed Bearer token comparison using crypto.timingSafeEqual.
 * Accepts a list (array) of valid API tokens and iterates every entry without
 * short-circuiting to avoid timing leaks. Returns false when the list is empty.
 */
function verifyBearerTokenFailClosed(providedToken, expectedTokens) {
  const expectedList = normalizeApiTokens(expectedTokens);
  if (expectedList.length === 0) {
    return false;
  }
  if (typeof providedToken !== "string" || providedToken.length === 0) {
    return false;
  }
  let matched = false;
  for (const expected of expectedList) {
    if (timingSafeCompareStrings(providedToken, expected)) {
      matched = true;
    }
  }
  return matched;
}

module.exports = {
  DEFAULT_DURATION_SEC,
  DEFAULT_REPEAT_COUNT,
  DEFAULT_REPEAT_GAP_TIME_MS,
  createProblemError,
  validateCreateAnnouncement,
  validatePatchAnnouncement,
  validateMediaAttachmentCombination,
  extractBearerToken,
  normalizeApiTokens,
  verifyBearerTokenFailClosed
};
