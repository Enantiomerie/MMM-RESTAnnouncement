"use strict";

const MAX_MEDIA_DURATION_SEC = 10.0;

// MPEG Bitrate tables (kbps) for Layer III
const BITRATE_MPEG1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const BITRATE_MPEG2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];

const SAMPLE_RATE_TABLE = {
  3: [44100, 48000, 32000], // MPEG 1
  2: [22050, 24000, 16000], // MPEG 2
  0: [11025, 12050, 8000]   // MPEG 2.5
};

function createMediaError(status, title, detail) {
  const err = new Error(detail);
  err.status = status;
  err.title = title;
  err.detail = detail;
  return err;
}

/**
 * Sniffs media type strictly from file magic bytes (never trusts Content-Type).
 * Whitelist: png, jpg, gif, webp, mp3, mp4.
 */
function sniffMediaMagicBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return null;
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: "png", mimeType: "image/png", kind: "image" };
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: "jpg", mimeType: "image/jpeg", kind: "image" };
  }

  // GIF87a / GIF89a
  const gifSig = buffer.subarray(0, 6).toString("ascii");
  if (gifSig === "GIF87a" || gifSig === "GIF89a") {
    return { ext: "gif", mimeType: "image/gif", kind: "image" };
  }

  // WEBP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { ext: "webp", mimeType: "image/webp", kind: "image" };
  }

  // MP4: ISO Base Media box "ftyp" at offset 4
  if (buffer.subarray(4, 8).toString("ascii") === "ftyp") {
    return { ext: "mp4", mimeType: "video/mp4", kind: "video" };
  }

  // MP3: ID3v2 header OR MPEG audio frame sync (11 set bits: 0xFF 0xE0..0xFF, valid version & Layer III)
  if (buffer.subarray(0, 3).toString("ascii") === "ID3") {
    return { ext: "mp3", mimeType: "audio/mpeg", kind: "audio" };
  }

  if (isValidMp3FrameHeader(buffer, 0)) {
    return { ext: "mp3", mimeType: "audio/mpeg", kind: "audio" };
  }

  return null;
}

function parseMp3FrameHeader(buffer, offset) {
  if (offset + 4 > buffer.length) return null;
  const b0 = buffer[offset];
  const b1 = buffer[offset + 1];
  const b2 = buffer[offset + 2];

  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return null;

  const versionBits = (b1 >> 3) & 0x03;
  const layerBits = (b1 >> 1) & 0x03;
  const bitrateIdx = (b2 >> 4) & 0x0f;
  const sampleRateIdx = (b2 >> 2) & 0x03;
  const padding = (b2 >> 1) & 0x01;

  // versionBits === 1 is reserved; layerBits === 1 is Layer III (MP3)
  if (versionBits === 1 || layerBits !== 1) return null;
  if (bitrateIdx === 0 || bitrateIdx === 15 || sampleRateIdx === 3) return null;

  const bitrateKbps =
    versionBits === 3 ? BITRATE_MPEG1_L3[bitrateIdx] : BITRATE_MPEG2_L3[bitrateIdx];
  const sampleRate = SAMPLE_RATE_TABLE[versionBits]?.[sampleRateIdx];
  if (!bitrateKbps || !sampleRate) return null;

  const samplesPerFrame = versionBits === 3 ? 1152 : 576;
  const coeff = versionBits === 3 ? 144000 : 72000;
  const frameLength = Math.floor((coeff * bitrateKbps) / sampleRate) + padding;
  if (frameLength < 4) return null;

  return {
    versionBits,
    bitrateKbps,
    sampleRate,
    samplesPerFrame,
    frameLength,
    durationSec: samplesPerFrame / sampleRate
  };
}

function isValidMp3FrameHeader(buffer, offset) {
  const first = parseMp3FrameHeader(buffer, offset);
  if (!first) return false;
  // If file is longer than 1 frame, verify next sync or allow single-frame minimal clip
  if (offset + first.frameLength + 4 <= buffer.length) {
    return Boolean(parseMp3FrameHeader(buffer, offset + first.frameLength));
  }
  return true;
}

/**
 * Computes exact MP3 duration in seconds in pure Node.js (CBR + VBR via Xing/Info/VBRI or frame scan).
 */
function parseMp3DurationSec(buffer) {
  let offset = 0;

  // Skip optional ID3v2 header
  if (buffer.length >= 10 && buffer.subarray(0, 3).toString("ascii") === "ID3") {
    const syncSafeSize =
      ((buffer[6] & 0x7f) << 21) |
      ((buffer[7] & 0x7f) << 14) |
      ((buffer[8] & 0x7f) << 7) |
      (buffer[9] & 0x7f);
    const hasFooter = (buffer[5] & 0x10) !== 0;
    offset = 10 + syncSafeSize + (hasFooter ? 10 : 0);
  }

  // Locate first valid MPEG Layer III frame sync
  let firstFrameOffset = -1;
  const searchLimit = Math.min(buffer.length - 4, offset + 16384);
  for (let i = offset; i <= searchLimit; i += 1) {
    if (parseMp3FrameHeader(buffer, i)) {
      firstFrameOffset = i;
      break;
    }
  }

  if (firstFrameOffset < 0) {
    throw createMediaError(
      415,
      "Unsupported Media Type",
      "MP3 payload does not contain valid MPEG Layer III audio frames."
    );
  }

  const firstFrame = parseMp3FrameHeader(buffer, firstFrameOffset);
  const b3 = buffer[firstFrameOffset + 3];
  const channelMode = (b3 >> 6) & 0x03; // 3 = mono
  const isMono = channelMode === 3;
  const sideInfoSize = firstFrame.versionBits === 3 ? (isMono ? 17 : 32) : isMono ? 9 : 17;

  // Check Xing / Info VBR header inside first frame
  const xingOffset = firstFrameOffset + 4 + sideInfoSize;
  if (xingOffset + 12 <= buffer.length) {
    const tag = buffer.subarray(xingOffset, xingOffset + 4).toString("ascii");
    if (tag === "Xing" || tag === "Info") {
      const flags = buffer.readUInt32BE(xingOffset + 4);
      if ((flags & 0x01) !== 0) {
        const totalFrames = buffer.readUInt32BE(xingOffset + 8);
        if (totalFrames > 0) {
          return Number(((totalFrames * firstFrame.samplesPerFrame) / firstFrame.sampleRate).toFixed(3));
        }
      }
    }
  }

  // Check VBRI header (at offset +36 from frame start)
  const vbriOffset = firstFrameOffset + 36;
  if (vbriOffset + 18 <= buffer.length) {
    const tag = buffer.subarray(vbriOffset, vbriOffset + 4).toString("ascii");
    if (tag === "VBRI") {
      const totalFrames = buffer.readUInt32BE(vbriOffset + 14);
      if (totalFrames > 0) {
        return Number(((totalFrames * firstFrame.samplesPerFrame) / firstFrame.sampleRate).toFixed(3));
      }
    }
  }

  // Fallback: walk all MPEG frames for exact CBR/VBR duration
  let cursor = firstFrameOffset;
  let totalDurationSec = 0;
  let frameCount = 0;

  // Exclude trailing ID3v1 tag (128 bytes starting with "TAG")
  let endLimit = buffer.length;
  if (buffer.length >= 128 && buffer.subarray(buffer.length - 128, buffer.length - 125).toString("ascii") === "TAG") {
    endLimit -= 128;
  }

  while (cursor + 4 <= endLimit) {
    const frame = parseMp3FrameHeader(buffer, cursor);
    if (!frame) {
      cursor += 1;
      continue;
    }
    totalDurationSec += frame.durationSec;
    frameCount += 1;
    cursor += frame.frameLength;
  }

  if (frameCount === 0) {
    throw createMediaError(
      415,
      "Unsupported Media Type",
      "Unable to decode MP3 audio frame duration."
    );
  }

  return Number(totalDurationSec.toFixed(3));
}

/**
 * Parses MP4 duration strictly from the moov -> mvhd box (supports version 0 and version 1).
 */
function parseMp4DurationSec(buffer) {
  const mvhd = findBox(buffer, 0, buffer.length, ["moov", "mvhd"]);
  if (!mvhd) {
    throw createMediaError(
      415,
      "Unsupported Media Type",
      "MP4 container is missing a readable moov/mvhd header box."
    );
  }

  const version = buffer[mvhd.dataStart];
  if (version === 0) {
    if (mvhd.dataStart + 20 > mvhd.end) {
      throw createMediaError(415, "Unsupported Media Type", "Corrupt MP4 mvhd v0 box.");
    }
    const timescale = buffer.readUInt32BE(mvhd.dataStart + 12);
    const duration = buffer.readUInt32BE(mvhd.dataStart + 16);
    if (timescale === 0) {
      throw createMediaError(415, "Unsupported Media Type", "Invalid MP4 timescale (0).");
    }
    return Number((duration / timescale).toFixed(3));
  }

  if (version === 1) {
    if (mvhd.dataStart + 32 > mvhd.end) {
      throw createMediaError(415, "Unsupported Media Type", "Corrupt MP4 mvhd v1 box.");
    }
    const timescale = buffer.readUInt32BE(mvhd.dataStart + 20);
    const duration = Number(buffer.readBigUInt64BE(mvhd.dataStart + 24));
    if (timescale === 0) {
      throw createMediaError(415, "Unsupported Media Type", "Invalid MP4 timescale (0).");
    }
    return Number((duration / timescale).toFixed(3));
  }

  throw createMediaError(415, "Unsupported Media Type", `Unsupported MP4 mvhd version (${version}).`);
}

function findBox(buffer, start, end, pathNames) {
  const [targetName, ...rest] = pathNames;
  let offset = start;

  while (offset + 8 <= end) {
    let boxSize = buffer.readUInt32BE(offset);
    const boxType = buffer.subarray(offset + 4, offset + 8).toString("ascii");
    let headerSize = 8;

    if (boxSize === 1) {
      if (offset + 16 > end) break;
      boxSize = Number(buffer.readBigUInt64BE(offset + 8));
      headerSize = 16;
    } else if (boxSize === 0) {
      boxSize = end - offset;
    }

    if (boxSize < headerSize || offset + boxSize > end) {
      break;
    }

    const boxDataStart = offset + headerSize;
    const boxEnd = offset + boxSize;

    if (boxType === targetName) {
      if (rest.length === 0) {
        return { dataStart: boxDataStart, end: boxEnd };
      }
      const nested = findBox(buffer, boxDataStart, boxEnd, rest);
      if (nested) return nested;
    }

    offset = boxEnd;
  }

  return null;
}

function inspectAndValidateMedia(buffer) {
  const detected = sniffMediaMagicBytes(buffer);
  if (!detected) {
    throw createMediaError(
      415,
      "Unsupported Media Type",
      "Unsupported file format. Allowed formats (by magic bytes): png, jpg, gif, webp, mp3, mp4."
    );
  }

  let durationSec = null;
  if (detected.ext === "mp4") {
    durationSec = parseMp4DurationSec(buffer);
    if (durationSec > MAX_MEDIA_DURATION_SEC) {
      throw createMediaError(
        413,
        "Payload Too Large",
        `MP4 video duration (${durationSec}s) exceeds the ${MAX_MEDIA_DURATION_SEC}s maximum.`
      );
    }
  } else if (detected.ext === "mp3") {
    durationSec = parseMp3DurationSec(buffer);
    if (durationSec > MAX_MEDIA_DURATION_SEC) {
      throw createMediaError(
        413,
        "Payload Too Large",
        `MP3 audio duration (${durationSec}s) exceeds the ${MAX_MEDIA_DURATION_SEC}s maximum.`
      );
    }
  }

  return {
    ...detected,
    sizeBytes: buffer.length,
    durationSec
  };
}

module.exports = {
  MAX_MEDIA_DURATION_SEC,
  sniffMediaMagicBytes,
  parseMp3DurationSec,
  parseMp4DurationSec,
  inspectAndValidateMedia
};
