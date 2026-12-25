"use strict";

const crypto = require("node:crypto");
const path = require("node:path");

const PRIORITIES = Object.freeze(["info", "warning", "critical"]);

const PRIORITY_WEIGHT = Object.freeze({
  critical: 3,
  warning: 2,
  info: 1
});

const DEFAULT_ICONS = Object.freeze({
  info: "fa-solid fa-circle-info",
  warning: "fa-solid fa-triangle-exclamation",
  critical: "fa-solid fa-circle-exclamation"
});

const MAX_TITLE_LENGTH = 120;
const MAX_MESSAGE_LENGTH = 1000;
const MAX_SOURCE_LENGTH = 80;
const MAX_ACK_BY_LENGTH = 80;
const MAX_TTL_SECONDS = 31536000; // 1 year
const MAX_METADATA_KEYS = 20;
const MAX_METADATA_BYTES = 4096;

const SAFE_ICON_PATTERN = /^(?:fa(?:s|r|b|-solid|-regular|-brands)?\s+)?fa-[a-z0-9-]+(?:\s+fa-[a-z0-9-]+)*$/i;
const SAFE_ROUTE_PREFIX_PATTERN = /^\/[A-Za-z0-9/_-]+$/;

function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function parseIsoTimestamp(value, fieldName) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  if (typeof value !== "string") {
    throw createValidationError(`${fieldName} must be an ISO-8601 date string.`);
  }
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) {
    throw createValidationError(`${fieldName} is not a valid ISO-8601 timestamp.`);
  }
  return new Date(timestamp).toISOString();
}

function parsePositiveSeconds(value, fieldName) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0 || num > MAX_TTL_SECONDS) {
    throw createValidationError(
      `${fieldName} must be a positive number of seconds (max ${MAX_TTL_SECONDS}).`
    );
  }
  return Math.round(num);
}

function sanitizeOptionalString(value, fieldName, maxLength) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw createValidationError(`${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > maxLength) {
    throw createValidationError(`${fieldName} must not exceed ${maxLength} characters.`);
  }
  return trimmed;
}

function sanitizeIcon(value, priority) {
  if (value === null || value === undefined || value === "") {
    return DEFAULT_ICONS[priority] || DEFAULT_ICONS.info;
  }
  if (typeof value !== "string") {
    throw createValidationError("icon must be a FontAwesome class string.");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return DEFAULT_ICONS[priority] || DEFAULT_ICONS.info;
  }
  if (trimmed.length > 64 || !SAFE_ICON_PATTERN.test(trimmed)) {
    throw createValidationError(
      "icon must be a valid FontAwesome class name (e.g. 'fa-solid fa-bell')."
    );
  }
  return trimmed;
}

function sanitizeMetadata(value) {
  if (value === null || value === undefined) {
    return {};
  }
  if (!isPlainObject(value)) {
    throw createValidationError("metadata must be a plain JSON object.");
  }
  const keys = Object.keys(value);
  if (keys.length > MAX_METADATA_KEYS) {
    throw createValidationError(`metadata cannot contain more than ${MAX_METADATA_KEYS} keys.`);
  }
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized, "utf8") > MAX_METADATA_BYTES) {
    throw createValidationError(`metadata payload exceeds ${MAX_METADATA_BYTES} bytes.`);
  }
  return JSON.parse(serialized);
}

function createValidationError(message) {
  const err = new Error(message);
  err.code = "VALIDATION_ERROR";
  err.statusCode = 400;
  return err;
}

function validateCreatePayload(payload, nowMs = Date.now()) {
  if (!isPlainObject(payload)) {
    throw createValidationError("Request body must be a JSON object.");
  }

  if (typeof payload.message !== "string" || payload.message.trim().length === 0) {
    throw createValidationError("message is required and must be a non-empty string.");
  }
  const message = payload.message.trim();
  if (message.length > MAX_MESSAGE_LENGTH) {
    throw createValidationError(`message must not exceed ${MAX_MESSAGE_LENGTH} characters.`);
  }

  const title = sanitizeOptionalString(payload.title, "title", MAX_TITLE_LENGTH);
  const source = sanitizeOptionalString(payload.source, "source", MAX_SOURCE_LENGTH);

  const rawPriority = payload.priority === undefined ? "info" : payload.priority;
  if (typeof rawPriority !== "string" || !PRIORITIES.includes(rawPriority)) {
    throw createValidationError(`priority must be one of: ${PRIORITIES.join(", ")}.`);
  }
  const priority = rawPriority;
  const icon = sanitizeIcon(payload.icon, priority);

  const startsAt = parseIsoTimestamp(payload.startsAt, "startsAt");
  const ttl = parsePositiveSeconds(payload.ttl, "ttl");
  let expiresAt = parseIsoTimestamp(payload.expiresAt, "expiresAt");

  if (ttl !== null && expiresAt !== null) {
    throw createValidationError("Provide either ttl or expiresAt, not both.");
  }

  const startBaseMs = startsAt ? Date.parse(startsAt) : nowMs;
  if (ttl !== null) {
    expiresAt = new Date(startBaseMs + ttl * 1000).toISOString();
  }

  if (expiresAt !== null && startsAt !== null && Date.parse(expiresAt) <= Date.parse(startsAt)) {
    throw createValidationError("expiresAt must be later than startsAt.");
  }

  const requiresAck = Boolean(payload.requiresAck);
  const ackTimeout = parsePositiveSeconds(payload.ackTimeout, "ackTimeout");
  if (ackTimeout !== null && !requiresAck) {
    throw createValidationError("ackTimeout requires requiresAck to be true.");
  }

  const metadata = sanitizeMetadata(payload.metadata);

  return {
    title,
    message,
    source,
    priority,
    icon,
    startsAt,
    ttl,
    expiresAt,
    requiresAck,
    ackTimeout,
    metadata
  };
}

function validatePatchPayload(payload, existing, nowMs = Date.now()) {
  if (!isPlainObject(payload)) {
    throw createValidationError("Request body must be a JSON object.");
  }

  const patch = {};

  if (Object.prototype.hasOwnProperty.call(payload, "message")) {
    if (typeof payload.message !== "string" || payload.message.trim().length === 0) {
      throw createValidationError("message must be a non-empty string.");
    }
    const trimmed = payload.message.trim();
    if (trimmed.length > MAX_MESSAGE_LENGTH) {
      throw createValidationError(`message must not exceed ${MAX_MESSAGE_LENGTH} characters.`);
    }
    patch.message = trimmed;
  }

  if (Object.prototype.hasOwnProperty.call(payload, "title")) {
    patch.title = sanitizeOptionalString(payload.title, "title", MAX_TITLE_LENGTH);
  }

  if (Object.prototype.hasOwnProperty.call(payload, "source")) {
    patch.source = sanitizeOptionalString(payload.source, "source", MAX_SOURCE_LENGTH);
  }

  let effectivePriority = existing.priority;
  if (Object.prototype.hasOwnProperty.call(payload, "priority")) {
    if (typeof payload.priority !== "string" || !PRIORITIES.includes(payload.priority)) {
      throw createValidationError(`priority must be one of: ${PRIORITIES.join(", ")}.`);
    }
    patch.priority = payload.priority;
    effectivePriority = payload.priority;
  }

  if (Object.prototype.hasOwnProperty.call(payload, "icon")) {
    patch.icon = sanitizeIcon(payload.icon, effectivePriority);
  } else if (patch.priority && existing.icon === DEFAULT_ICONS[existing.priority]) {
    patch.icon = DEFAULT_ICONS[effectivePriority];
  }

  let effectiveStartsAt = existing.startsAt;
  if (Object.prototype.hasOwnProperty.call(payload, "startsAt")) {
    patch.startsAt = parseIsoTimestamp(payload.startsAt, "startsAt");
    effectiveStartsAt = patch.startsAt;
  }

  const hasTtl = Object.prototype.hasOwnProperty.call(payload, "ttl");
  const hasExpiresAt = Object.prototype.hasOwnProperty.call(payload, "expiresAt");
  if (hasTtl && hasExpiresAt && payload.ttl !== null && payload.expiresAt !== null) {
    throw createValidationError("Provide either ttl or expiresAt, not both.");
  }

  let effectiveExpiresAt = existing.expiresAt;
  if (hasTtl) {
    const ttl = parsePositiveSeconds(payload.ttl, "ttl");
    patch.ttl = ttl;
    if (ttl === null) {
      patch.expiresAt = null;
    } else {
      const baseMs = effectiveStartsAt ? Math.max(Date.parse(effectiveStartsAt), nowMs) : nowMs;
      patch.expiresAt = new Date(baseMs + ttl * 1000).toISOString();
    }
    effectiveExpiresAt = patch.expiresAt;
  } else if (hasExpiresAt) {
    patch.expiresAt = parseIsoTimestamp(payload.expiresAt, "expiresAt");
    patch.ttl = null;
    effectiveExpiresAt = patch.expiresAt;
  }

  if (
    effectiveExpiresAt !== null &&
    effectiveStartsAt !== null &&
    Date.parse(effectiveExpiresAt) <= Date.parse(effectiveStartsAt)
  ) {
    throw createValidationError("expiresAt must be later than startsAt.");
  }

  let effectiveRequiresAck = existing.requiresAck;
  if (Object.prototype.hasOwnProperty.call(payload, "requiresAck")) {
    patch.requiresAck = Boolean(payload.requiresAck);
    effectiveRequiresAck = patch.requiresAck;
    if (!effectiveRequiresAck) {
      patch.ackTimeout = null;
    }
  }

  if (Object.prototype.hasOwnProperty.call(payload, "ackTimeout")) {
    const ackTimeout = parsePositiveSeconds(payload.ackTimeout, "ackTimeout");
    if (ackTimeout !== null && !effectiveRequiresAck) {
      throw createValidationError("ackTimeout requires requiresAck to be true.");
    }
    patch.ackTimeout = ackTimeout;
  }

  if (Object.prototype.hasOwnProperty.call(payload, "metadata")) {
    patch.metadata = sanitizeMetadata(payload.metadata);
  }

  return patch;
}

function validateAckPayload(payload) {
  if (payload === undefined || payload === null) {
    return { acknowledgedBy: null };
  }
  if (!isPlainObject(payload)) {
    throw createValidationError("Acknowledge body must be a JSON object.");
  }
  return {
    acknowledgedBy: sanitizeOptionalString(
      payload.acknowledgedBy,
      "acknowledgedBy",
      MAX_ACK_BY_LENGTH
    )
  };
}

function sanitizeRoutePrefix(prefix) {
  const fallback = "/MMM-RESTAnnouncements/api/v1";
  if (typeof prefix !== "string" || prefix.trim().length === 0) {
    return fallback;
  }
  const normalized = prefix.trim().replace(/\/+$/, "");
  if (!SAFE_ROUTE_PREFIX_PATTERN.test(normalized) || normalized.includes("..")) {
    return fallback;
  }
  return normalized;
}

function resolveSafePersistencePath(baseDir, configuredPath) {
  const resolvedBase = path.resolve(baseDir);
  const target =
    typeof configuredPath === "string" && configuredPath.trim().length > 0
      ? configuredPath.trim()
      : "data/announcements.json";

  const candidate = path.isAbsolute(target)
    ? path.resolve(target)
    : path.resolve(resolvedBase, target);

  if (candidate !== resolvedBase && !candidate.startsWith(resolvedBase + path.sep)) {
    throw createValidationError(
      "persistenceFile must stay inside the module directory for security reasons."
    );
  }

  if (!candidate.toLowerCase().endsWith(".json")) {
    throw createValidationError("persistenceFile must be a .json file.");
  }

  return candidate;
}

function extractApiKey(req) {
  const authHeader = req.get ? req.get("authorization") : req.headers?.authorization;
  if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim();
  }
  const headerKey = req.get ? req.get("x-api-key") : req.headers?.["x-api-key"];
  if (typeof headerKey === "string" && headerKey.trim().length > 0) {
    return headerKey.trim();
  }
  return "";
}

function verifyApiKey(providedKey, expectedKey) {
  if (typeof expectedKey !== "string" || expectedKey.length === 0) {
    return true;
  }
  if (typeof providedKey !== "string" || providedKey.length === 0) {
    return false;
  }
  const providedBuf = Buffer.from(providedKey, "utf8");
  const expectedBuf = Buffer.from(expectedKey, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    // Perform dummy comparison to keep timing consistent
    crypto.timingSafeEqual(expectedBuf, expectedBuf);
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

module.exports = {
  PRIORITIES,
  PRIORITY_WEIGHT,
  DEFAULT_ICONS,
  MAX_TITLE_LENGTH,
  MAX_MESSAGE_LENGTH,
  createValidationError,
  validateCreatePayload,
  validatePatchPayload,
  validateAckPayload,
  sanitizeRoutePrefix,
  resolveSafePersistencePath,
  extractApiKey,
  verifyApiKey
};
