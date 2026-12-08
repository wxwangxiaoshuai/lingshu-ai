import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import type { FileId, TenantContext } from '@lingshu/shared';
import { KB_CONSTANTS, KB_FILE_SCENES } from '@lingshu/shared';
import type { FileService } from '@lingshu/core-domains/file';

const MIN_IMAGE_BYTES = 5 * 1024;
const MIN_IMAGE_SIDE_PX = 64;
const MAX_ASPECT_RATIO = 15;
const REPEATED_LOGO_PAGE_THRESHOLD = 3;

export interface RawExtractedImage {
  readonly imageId: string;
  readonly buffer: Buffer;
  readonly mimeType: string;
  readonly pageNo?: number;
  readonly caption?: string;
  readonly width?: number;
  readonly height?: number;
}

export interface AnchoredImageResult {
  readonly sha256: string;
  readonly storageFileId: FileId;
  readonly pageNo?: number;
  readonly caption?: string;
  readonly vlmDescription: string;
}

/** 过滤装饰噪声图：字节 < 5KB、宽高 < 64px 或极端细长分隔条（>15:1）直接跳过 */
export function isDecorativeNoiseImage(meta: {
  readonly byteLength: number;
  readonly width?: number;
  readonly height?: number;
}): boolean {
  if (meta.byteLength < MIN_IMAGE_BYTES) return true;
  if (meta.width !== undefined && meta.height !== undefined) {
    if (meta.width < MIN_IMAGE_SIDE_PX || meta.height < MIN_IMAGE_SIDE_PX) return true;
    const ratio = Math.max(meta.width / meta.height, meta.height / meta.width);
    if (ratio > MAX_ASPECT_RATIO) return true;
  }
  return false;
}

/** 尝试从 PNG/JPEG 文件头轻量读取宽高（无外部依赖） */
export function sniffImageDimensions(buf: Buffer): { width?: number; height?: number } {
  // PNG: 8 字节签名 + IHDR 宽高位于 offset 16..24
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // JPEG: 扫描 SOF0/SOF2 段
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) break;
      const marker = buf[i + 1]!;
      if (marker === 0xc0 || marker === 0xc2) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) break;
      i += 2 + len;
    }
  }
  return {};
}

export function sha256Hex(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** 拦截私网/回环/元数据地址，防止 OCR 返回恶意内嵌图 URL 引发 SSRF */
export function isPrivateOrLoopbackHost(rawHostname: string): boolean {
  const host = rawHostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  const ipVer = isIP(host);
  if (ipVer === 4) {
    const parts = host.split('.').map(Number);
    const [a = 0, b = 0] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (ipVer === 6) {
    if (host === '::1' || host === '::' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
      return true;
    }
    if (host.startsWith('::ffff:')) {
      return isPrivateOrLoopbackHost(host.slice('::ffff:'.length));
    }
  }
  return false;
}

/** 受控拉取 OCR 返回的 URL 形式内嵌图（仅 http/https、防内网 SSRF、限体积 <= 20MB 与超时） */
export async function fetchExtractedImageFromUrl(
  urlStr: string,
  options?: { maxBytes?: number; timeoutMs?: number },
): Promise<{ buffer: Buffer; mimeType: string }> {
  const maxBytes = options?.maxBytes ?? KB_CONSTANTS.MAX_IMAGE_BYTES;
  const timeoutMs = options?.timeoutMs ?? 15_000;
  const parsed = new URL(urlStr);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`不支持的内嵌图协议: ${parsed.protocol}`);
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error(`拒绝访问内网或回环地址: ${parsed.hostname}`);
  }
  const res = await fetch(parsed.toString(), {
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`拉取 OCR 内嵌图失败（HTTP ${res.status}）`);
  }
  const contentLen = Number(res.headers.get('content-length') ?? '0');
  if (Number.isFinite(contentLen) && contentLen > maxBytes) {
    throw new Error(`OCR 内嵌图体积超出上限（${contentLen} > ${maxBytes}）`);
  }
  const arr = await res.arrayBuffer();
  if (arr.byteLength > maxBytes) {
    throw new Error(`OCR 内嵌图实际体积超出上限（${arr.byteLength} > ${maxBytes}）`);
  }
  const rawType = (res.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
  const mimeType = rawType && rawType.startsWith('image/') ? rawType : 'image/png';
  return { buffer: Buffer.from(arr), mimeType };
}

/** 同文档内按图片 SHA-256 统计出现页数：横跨 >=3 页的重复图视为页眉/页脚 Logo 跳过 */
export function detectRepeatedLogoHashes(
  images: readonly { readonly sha256: string; readonly pageNo?: number }[],
): ReadonlySet<string> {
  const pagesByHash = new Map<string, Set<number>>();
  for (const img of images) {
    if (img.pageNo === undefined) continue;
    const set = pagesByHash.get(img.sha256) ?? new Set<number>();
    set.add(img.pageNo);
    pagesByHash.set(img.sha256, set);
  }
  const logos = new Set<string>();
  for (const [hash, pages] of pagesByHash) {
    if (pages.size >= REPEATED_LOGO_PAGE_THRESHOLD) logos.add(hash);
  }
  return logos;
}

/**
 * 内嵌图去噪、去重、受控转存 COS（kb/extracted_asset SERVER_ONLY）与并发受控 VLM 描述生成
 */
export async function bridgeExtractedImages(params: {
  readonly ctx: TenantContext;
  readonly documentId: string;
  readonly images: readonly RawExtractedImage[];
  readonly fileService: FileService;
  readonly maxConcurrency: number;
  readonly describeImage: (input: {
    readonly storageFileId: FileId;
    readonly buffer: Buffer;
    readonly mimeType: string;
    readonly caption?: string;
  }) => Promise<string>;
}): Promise<AnchoredImageResult[]> {
  if (params.images.length === 0) return [];

  // 1) 去噪并计算 SHA-256
  const candidates = params.images
    .map((img) => {
      const dims = img.width && img.height ? { width: img.width, height: img.height } : sniffImageDimensions(img.buffer);
      if (isDecorativeNoiseImage({ byteLength: img.buffer.byteLength, width: dims.width, height: dims.height })) {
        return null;
      }
      return { ...img, sha256: sha256Hex(img.buffer) };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  if (candidates.length === 0) return [];

  // 2) 过滤横跨 >=3 页的页眉/页脚重复 Logo
  const repeatedLogos = detectRepeatedLogoHashes(candidates);
  const filtered = candidates.filter((c) => !repeatedLogos.has(c.sha256));
  if (filtered.length === 0) return [];

  // 3) 按 SHA-256 去重：同一文档内相同图片仅转存 COS 并调 1 次 VLM
  const uniqueMap = new Map<string, (typeof filtered)[number]>();
  for (const item of filtered) {
    if (!uniqueMap.has(item.sha256)) uniqueMap.set(item.sha256, item);
  }

  const cache = new Map<string, { storageFileId: FileId; vlmDescription: string }>();
  const uniqueItems = [...uniqueMap.values()];
  const concurrency = Math.max(1, Math.min(3, params.maxConcurrency));

  let cursor = 0;
  const worker = async () => {
    while (cursor < uniqueItems.length) {
      const idx = cursor++;
      const item = uniqueItems[idx]!;
      const ingested = await params.fileService.ingestServerStream(params.ctx, {
        bizDomain: KB_FILE_SCENES.EXTRACTED_ASSET.bizDomain,
        bizScene: KB_FILE_SCENES.EXTRACTED_ASSET.bizScene,
        fileName: `${item.imageId}.${item.mimeType.includes('png') ? 'png' : 'jpg'}`,
        mimeType: item.mimeType,
        stream: Readable.from(item.buffer),
        contentLength: item.buffer.byteLength,
        idempotencyKey: `kb_asset:${params.documentId}:${item.sha256.slice(0, 24)}`,
      });
      const vlmDescription = await params.describeImage({
        storageFileId: ingested.fileId,
        buffer: item.buffer,
        mimeType: item.mimeType,
        caption: item.caption,
      });
      cache.set(item.sha256, { storageFileId: ingested.fileId, vlmDescription });
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, uniqueItems.length) }, () => worker()));

  return filtered.map((item) => {
    const resolved = cache.get(item.sha256)!;
    return {
      sha256: item.sha256,
      storageFileId: resolved.storageFileId,
      pageNo: item.pageNo,
      caption: item.caption,
      vlmDescription: resolved.vlmDescription,
    };
  });
}
