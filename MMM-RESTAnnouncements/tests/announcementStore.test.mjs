import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { AnnouncementStore } = require("../lib/announcementStore");
const { resolveSafePersistencePath, verifyApiKey } = require("../lib/validation");

test("creates, sorts by priority, persists atomically, and reloads announcements", async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "mmm-ra-test-"));
  let currentNow = Date.parse("2026-12-24T12:00:00.000Z");

  const store = new AnnouncementStore({
    baseDir: tmpDir,
    persistenceFile: "data/announcements.json",
    nowProvider: () => currentNow
  });
  await store.init();

  const infoItem = await store.create({
    title: "Hinweis",
    message: "Mülltonne rausstellen",
    priority: "info",
    ttl: 600
  });
  currentNow += 1000;
  const criticalItem = await store.create({
    title: "Wassermelder",
    message: "Feuchtigkeit im Keller erkannt",
    priority: "critical",
    requiresAck: true,
    ackTimeout: 120
  });
  currentNow += 1000;
  const warningItem = await store.create({
    title: "Wartung",
    message: "Router startet um 22:00 neu",
    priority: "warning"
  });

  const activeList = store.list({ status: "active" });
  assert.equal(activeList.length, 3);
  assert.equal(activeList[0].id, criticalItem.id);
  assert.equal(activeList[1].id, warningItem.id);
  assert.equal(activeList[2].id, infoItem.id);

  // Reload from disk in a brand-new instance
  const reloaded = new AnnouncementStore({
    baseDir: tmpDir,
    persistenceFile: "data/announcements.json",
    nowProvider: () => currentNow
  });
  await reloaded.init();
  assert.equal(reloaded.list({ status: "active" }).length, 3);

  await fs.promises.rm(tmpDir, { recursive: true, force: true });
});

test("handles scheduled startsAt, TTL expiration, and ackTimeout auto-acknowledgment", async () => {
  let currentNow = Date.parse("2026-12-24T12:00:00.000Z");
  const store = new AnnouncementStore({
    persistenceEnabled: false,
    nowProvider: () => currentNow
  });
  await store.init();

  const scheduled = await store.create({
    message: "Geplante Besprechung beginnt gleich",
    priority: "info",
    startsAt: "2026-12-24T12:05:00.000Z",
    ttl: 120
  });

  const autoAck = await store.create({
    message: "Bitte Paket an der Tür abholen",
    priority: "warning",
    requiresAck: true,
    ackTimeout: 60
  });

  assert.equal(store.getById(scheduled.id).status, "scheduled");
  assert.equal(store.getById(autoAck.id).status, "active");

  // Advance 61s -> autoAck should auto-acknowledge
  currentNow += 61 * 1000;
  assert.equal(store.sweep(), true);
  assert.equal(store.getById(autoAck.id).status, "acknowledged");
  assert.equal(store.getById(autoAck.id).acknowledgedBy, "auto-timer");

  // Advance to 12:05:01 -> scheduled becomes active
  currentNow = Date.parse("2026-12-24T12:05:01.000Z");
  assert.equal(store.sweep(), true);
  assert.equal(store.getById(scheduled.id).status, "active");

  // Advance past 12:07:00 -> scheduled expires
  currentNow = Date.parse("2026-12-24T12:07:05.000Z");
  assert.equal(store.sweep(), true);
  assert.equal(store.getById(scheduled.id).status, "expired");
});

test("enforces path confinement and timing-safe API key validation", () => {
  const baseDir = "/opt/magicmirror/modules/MMM-RESTAnnouncements";
  assert.throws(() => resolveSafePersistencePath(baseDir, "../../etc/passwd.json"));
  assert.throws(() => resolveSafePersistencePath(baseDir, "data/store.txt"));

  const safe = resolveSafePersistencePath(baseDir, "data/announcements.json");
  assert.ok(safe.startsWith(baseDir + path.sep));

  assert.equal(verifyApiKey("", ""), true);
  assert.equal(verifyApiKey("wrong", "secret-token-123"), false);
  assert.equal(verifyApiKey("secret-token-123", "secret-token-123"), true);
});
