"use strict";

const WEEKDAY_MAP = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
};

function parseCronField(expr, min, max, isDayOfWeek = false) {
  const allowed = new Set();
  const parts = String(expr).split(",");

  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) {
      throw new Error(`Empty cron segment in '${expr}'.`);
    }

    const [rangePart, stepPart] = part.split("/");
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step '${stepPart}' in '${expr}'.`);
    }

    let start = min;
    let end = max;

    if (rangePart !== "*") {
      if (rangePart.includes("-")) {
        const [rawStart, rawEnd] = rangePart.split("-");
        start = Number(rawStart);
        end = Number(rawEnd);
      } else {
        start = Number(rangePart);
        end = stepPart === undefined ? start : max;
      }
    }

    if (!Number.isInteger(start) || !Number.isInteger(end)) {
      throw new Error(`Non-integer cron range '${part}'.`);
    }

    const maxAllowed = isDayOfWeek ? 7 : max;
    if (start < min || end > maxAllowed || start > end) {
      throw new Error(`Cron value out of range [${min}..${maxAllowed}] in '${part}'.`);
    }

    for (let v = start; v <= end; v += step) {
      allowed.add(isDayOfWeek && v === 7 ? 0 : v);
    }
  }

  return allowed;
}

function parseCronExpression(cronExpr) {
  if (typeof cronExpr !== "string") {
    throw new Error("Cron expression must be a string.");
  }
  const fields = cronExpr.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error("Cron expression must have exactly 5 fields (min hour dom month dow).");
  }

  return {
    raw: cronExpr.trim(),
    minutes: parseCronField(fields[0], 0, 59, false),
    hours: parseCronField(fields[1], 0, 23, false),
    daysOfMonth: parseCronField(fields[2], 1, 31, false),
    months: parseCronField(fields[3], 1, 12, false),
    daysOfWeek: parseCronField(fields[4], 0, 6, true),
    domWildcard: fields[2] === "*",
    dowWildcard: fields[4] === "*"
  };
}

function getZonedDateParts(timestampMs, timeZone) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    weekday: "short",
    hour12: false
  });

  const parts = formatter.formatToParts(new Date(timestampMs));
  const map = {};
  for (const p of parts) {
    if (p.type !== "literal") {
      map[p.type] = p.value;
    }
  }

  const rawHour = Number(map.hour);
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: Number(map.minute),
    dayOfWeek: WEEKDAY_MAP[map.weekday] ?? 0
  };
}

function matchesCronAt(parsedCron, timestampMs, timeZone) {
  const parts = getZonedDateParts(timestampMs, timeZone);

  if (!parsedCron.minutes.has(parts.minute)) return false;
  if (!parsedCron.hours.has(parts.hour)) return false;
  if (!parsedCron.months.has(parts.month)) return false;

  const domMatch = parsedCron.daysOfMonth.has(parts.day);
  const dowMatch = parsedCron.daysOfWeek.has(parts.dayOfWeek);

  if (parsedCron.domWildcard && parsedCron.dowWildcard) return true;
  if (parsedCron.domWildcard) return dowMatch;
  if (parsedCron.dowWildcard) return domMatch;
  // Standard Vixie cron semantics: when both DOM and DOW are restricted, either matches
  return domMatch || dowMatch;
}

function listCronOccurrences(cronExpr, fromMs, toMs, timeZone, maxResults = 200) {
  const parsed = typeof cronExpr === "string" ? parseCronExpression(cronExpr) : cronExpr;
  const results = [];

  // Align to the next full minute >= fromMs
  const startMinuteMs = Math.ceil(fromMs / 60000) * 60000;
  for (let cursor = startMinuteMs; cursor <= toMs && results.length < maxResults; cursor += 60000) {
    if (matchesCronAt(parsed, cursor, timeZone)) {
      results.push(cursor);
    }
  }

  return results;
}

function validateTimeZone(timeZone) {
  const tz = typeof timeZone === "string" && timeZone.trim() ? timeZone.trim() : "Europe/Berlin";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    return "Europe/Berlin";
  }
}

module.exports = {
  parseCronExpression,
  matchesCronAt,
  listCronOccurrences,
  getZonedDateParts,
  validateTimeZone
};
