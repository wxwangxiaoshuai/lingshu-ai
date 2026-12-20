import type { ScreenshotCompressor } from './types.js';

export const DEFAULT_MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;

export interface NativeImageLike {
  toJPEG(quality: number): Buffer;
  resize(opts: { width: number }): NativeImageLike;
  getSize(): { width: number; height: number };
}

/**
 * 构造基于 Electron nativeImage 的 PNG -> JPEG 阶梯压缩器（无 Display CI 可直接注入纯函数替身）
 */
export function createLadderScreenshotCompressor(
  decode: (buf: Buffer) => NativeImageLike,
): ScreenshotCompressor {
  return async (pngBuffer, maxBytes) => {
    if (pngBuffer.byteLength <= maxBytes) {
      return { buffer: pngBuffer, mimeType: 'image/png' };
    }
    let img = decode(pngBuffer);
    for (const quality of [85, 70, 55]) {
      const jpeg = img.toJPEG(quality);
      if (jpeg.byteLength <= maxBytes) {
        return { buffer: jpeg, mimeType: 'image/jpeg' };
      }
    }
    let width = img.getSize().width;
    for (let step = 0; step < 4 && width > 320; step++) {
      width = Math.max(320, Math.round(width * 0.75));
      img = img.resize({ width });
      const jpeg = img.toJPEG(60);
      if (jpeg.byteLength <= maxBytes) {
        return { buffer: jpeg, mimeType: 'image/jpeg' };
      }
    }
    throw new Error('EVIDENCE_SCREENSHOT_TOO_LARGE');
  };
}
