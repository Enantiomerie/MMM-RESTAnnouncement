"use strict";

function createLogger(sink = console, initialLevel = "info") {
  let currentLevel = String(initialLevel || "info").toLowerCase();

  const isDebugEnabled = () => currentLevel === "debug";

  const formatLine = (level, event, details = {}) => {
    const safePairs = [];
    for (const [key, value] of Object.entries(details)) {
      if (value === undefined || value === null) continue;
      // Never log authorization headers, API tokens, or raw request bodies
      const lower = key.toLowerCase();
      if (lower.includes("auth") || lower.includes("token") || lower.includes("body")) {
        continue;
      }
      safePairs.push(`${key}=${typeof value === "string" ? value : JSON.stringify(value)}`);
    }
    const suffix = safePairs.length > 0 ? ` ${safePairs.join(" ")}` : "";
    return `[MMM-RESTAnnouncements] [${level.toUpperCase()}] ${event}${suffix}`;
  };

  return {
    setLevel(level) {
      currentLevel = String(level || "info").toLowerCase();
    },
    info(event, details) {
      const fn = typeof sink.info === "function" ? sink.info.bind(sink) : console.log;
      fn(formatLine("info", event, details));
    },
    warn(event, details) {
      const fn = typeof sink.warn === "function" ? sink.warn.bind(sink) : console.warn;
      fn(formatLine("warn", event, details));
    },
    error(event, details) {
      const fn = typeof sink.error === "function" ? sink.error.bind(sink) : console.error;
      fn(formatLine("error", event, details));
    },
    debug(event, details) {
      if (!isDebugEnabled()) return;
      const fn = typeof sink.debug === "function" ? sink.debug.bind(sink) : console.log;
      fn(formatLine("debug", event, details));
    }
  };
}

module.exports = {
  createLogger
};
