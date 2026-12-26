import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  inspectAndValidateMedia,
  sniffMediaMagicBytes,
  parseMp3DurationSec,
  parseMp4DurationSec
} = require("../lib/mediaParser");
const { MediaStore } = require("../lib/mediaStore");
const { AnnouncementService, computeEffectiveSafetyTimeoutSec } = require("../lib/announcementStore");
const { IdempotencyStore } = require("../lib/idempotency");
const { verifyBearerTokenFailClosed } = require("../lib/validation");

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
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "mmm-ann-combo-"));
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
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "mmm-ann-cap-"));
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
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "mmm-ann-sched-"));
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

  // Fail-closed Bearer token verification
  assert.equal(verifyBearerTokenFailClosed("", ""), false);
  assert.equal(verifyBearerTokenFailClosed("abc", ""), false);
  assert.equal(verifyBearerTokenFailClosed("wrong", "prod-secret"), false);
  assert.equal(verifyBearerTokenFailClosed("prod-secret", "prod-secret"), true);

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
