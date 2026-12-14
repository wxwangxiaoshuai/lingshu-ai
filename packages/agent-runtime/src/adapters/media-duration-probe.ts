import { normalizeMimeType } from '@lingshu/shared';

/** 解析 WAV (RIFF/WAVE) 时长（秒） */
function probeWavDuration(buf: Buffer): number | null {
  if (buf.length < 44) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;

  let offset = 12;
  let byteRate = 0;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (chunkId === 'fmt ' && offset + 20 <= buf.length) {
      byteRate = buf.readUInt32LE(offset + 16);
    } else if (chunkId === 'data') {
      dataSize = chunkSize;
    }
    if (byteRate > 0 && dataSize > 0) {
      return dataSize / byteRate;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  return null;
}

/** 解析 MP4 / M4A / MOV (ISO BMFF) moov -> mvhd 时长（秒） */
function probeIsoBmffDuration(buf: Buffer): number | null {
  const findBox = (start: number, end: number, targetType: string): { dataStart: number; boxEnd: number } | null => {
    let pos = start;
    while (pos + 8 <= end) {
      let size = buf.readUInt32BE(pos);
      const type = buf.toString('ascii', pos + 4, pos + 8);
      let headerSize = 8;
      if (size === 1 && pos + 16 <= end) {
        const hi = buf.readUInt32BE(pos + 8);
        const lo = buf.readUInt32BE(pos + 12);
        size = hi * 0x1_0000_0000 + lo;
        headerSize = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < headerSize || pos + size > end) break;
      if (type === targetType) {
        return { dataStart: pos + headerSize, boxEnd: pos + size };
      }
      pos += size;
    }
    return null;
  };

  const moov = findBox(0, buf.length, 'moov');
  if (!moov) return null;
  const mvhd = findBox(moov.dataStart, moov.boxEnd, 'mvhd');
  if (!mvhd || mvhd.dataStart + 20 > mvhd.boxEnd) return null;

  const version = buf[mvhd.dataStart];
  if (version === 0 && mvhd.dataStart + 20 <= mvhd.boxEnd) {
    const timescale = buf.readUInt32BE(mvhd.dataStart + 12);
    const duration = buf.readUInt32BE(mvhd.dataStart + 16);
    return timescale > 0 ? duration / timescale : null;
  }
  if (version === 1 && mvhd.dataStart + 32 <= mvhd.boxEnd) {
    const timescale = buf.readUInt32BE(mvhd.dataStart + 20);
    const durHi = buf.readUInt32BE(mvhd.dataStart + 24);
    const durLo = buf.readUInt32BE(mvhd.dataStart + 28);
    const duration = durHi * 0x1_0000_0000 + durLo;
    return timescale > 0 ? duration / timescale : null;
  }
  return null;
}

const MPEG1_LAYER3_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MPEG2_LAYER3_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];

/** 估算 MP3 时长（跳过 ID3v2 后解析首帧比特率） */
function probeMp3Duration(buf: Buffer): number | null {
  let offset = 0;
  if (buf.length >= 10 && buf.toString('ascii', 0, 3) === 'ID3') {
    const tagSize =
      ((buf[6]! & 0x7f) << 21) |
      ((buf[7]! & 0x7f) << 14) |
      ((buf[8]! & 0x7f) << 7) |
      (buf[9]! & 0x7f);
    offset = 10 + tagSize;
  }
  const searchEnd = Math.min(buf.length - 4, offset + 4096);
  for (let i = offset; i <= searchEnd; i += 1) {
    if (buf[i] === 0xff && (buf[i + 1]! & 0xe0) === 0xe0) {
      const versionBits = (buf[i + 1]! >> 3) & 0x03;
      const layerBits = (buf[i + 1]! >> 1) & 0x03;
      const bitrateIdx = (buf[i + 2]! >> 4) & 0x0f;
      if (layerBits === 1 && bitrateIdx > 0 && bitrateIdx < 15) {
        const kbps = versionBits === 3 ? MPEG1_LAYER3_BITRATES[bitrateIdx]! : MPEG2_LAYER3_BITRATES[bitrateIdx]!;
        if (kbps > 0) {
          const audioBytes = Math.max(0, buf.length - i);
          return (audioBytes * 8) / (kbps * 1000);
        }
      }
    }
  }
  return null;
}

/** 解析 OGG (Opus / Vorbis) 时长（扫描末页 OggS granulePosition） */
function probeOggDuration(buf: Buffer): number | null {
  if (buf.length < 36 || buf.toString('ascii', 0, 4) !== 'OggS') return null;
  let sampleRate = 48_000;
  const vorbisIdx = buf.indexOf('vorbis', 0, 'ascii');
  if (vorbisIdx > 0 && vorbisIdx + 15 <= buf.length) {
    sampleRate = buf.readUInt32LE(vorbisIdx + 11);
  }
  if (sampleRate <= 0) return null;

  const scanStart = Math.max(0, buf.length - 65_536);
  for (let i = buf.length - 14; i >= scanStart; i -= 1) {
    if (buf[i] === 0x4f && buf[i + 1] === 0x67 && buf[i + 2] === 0x67 && buf[i + 3] === 0x53) {
      const lo = buf.readUInt32LE(i + 6);
      const hi = buf.readInt32LE(i + 10);
      if (hi < 0) continue;
      const granule = hi * 0x1_0000_0000 + lo;
      if (granule > 0) return granule / sampleRate;
    }
  }
  return null;
}

/** 解析 WebM / Matroska (EBML) Info 中的 TimecodeScale 与 Duration */
function probeWebmDuration(buf: Buffer): number | null {
  if (buf.length < 32 || buf[0] !== 0x1a || buf[1] !== 0x45 || buf[2] !== 0xdf || buf[3] !== 0xa3) {
    return null;
  }
  const limit = Math.min(buf.length, 65_536);
  let timecodeScaleNs = 1_000_000;
  for (let i = 0; i < limit - 6; i += 1) {
    if (buf[i] === 0x2a && buf[i + 1] === 0xd7 && buf[i + 2] === 0xb1) {
      const lenByte = buf[i + 3]!;
      const len = lenByte & 0x7f;
      if (len >= 1 && len <= 4 && i + 4 + len <= limit) {
        let val = 0;
        for (let j = 0; j < len; j += 1) val = val * 256 + buf[i + 4 + j]!;
        if (val > 0) timecodeScaleNs = val;
      }
    }
    if (buf[i] === 0x44 && buf[i + 1] === 0x89) {
      const lenByte = buf[i + 2]!;
      const len = lenByte & 0x7f;
      if (len === 4 && i + 7 <= limit) {
        const dur = buf.readFloatBE(i + 3);
        if (Number.isFinite(dur) && dur > 0) return (dur * timecodeScaleNs) / 1e9;
      } else if (len === 8 && i + 11 <= limit) {
        const dur = buf.readDoubleBE(i + 3);
        if (Number.isFinite(dur) && dur > 0) return (dur * timecodeScaleNs) / 1e9;
      }
    }
  }
  return null;
}

/**
 * 纯 TypeScript 轻量媒体容器头时长探测（WAV / MP4 / M4A / MOV / MP3 / OGG / WebM）。
 * 解析失败时返回 null（绝不抛异常），交由下游 ASR 返回 durationMs 二次兜底。
 */
export function probeMediaDurationSeconds(buffer: Buffer, mimeType: string): number | null {
  try {
    const mime = normalizeMimeType(mimeType);
    if (mime === 'audio/wav' || mime === 'audio/x-wav') return probeWavDuration(buffer);
    if (mime === 'audio/mp4' || mime === 'audio/x-m4a' || mime === 'video/mp4' || mime === 'video/quicktime') {
      return probeIsoBmffDuration(buffer);
    }
    if (mime === 'audio/mpeg' || mime === 'audio/mp3') return probeMp3Duration(buffer);
    if (mime === 'audio/ogg') return probeOggDuration(buffer);
    if (mime === 'audio/webm' || mime === 'video/webm') return probeWebmDuration(buffer);
    return (
      probeWavDuration(buffer) ??
      probeIsoBmffDuration(buffer) ??
      probeWebmDuration(buffer) ??
      probeOggDuration(buffer) ??
      probeMp3Duration(buffer)
    );
  } catch {
    return null;
  }
}
