# 921 桌面端本机大文件预处理 — 代码设计附录（CODE_DESIGN）

> 关联主文：[TECH_DESIGN.md](TECH_DESIGN.md) | 状态：设计示意（尚未写入生产源码，未执行编译与运行验证）

本文档展开核心模块的 TypeScript 契约、关键算法与高风险分支（并发、取消回收、流式上传、防篡改校验），供架构与实现前评审；外围 React 样板与 IPC 转发样板按常规模式省略。

---

## 零、共享契约（`packages/shared/src/desktop.ts`）

> 变更类型：修改现有文件，向 `packages/shared/src/index.ts` 重导出；直接复用 `packages/shared/src/assets.ts` 中的 `assetMediaLimits`。

```ts
// [拟新增 — packages/shared/src/desktop.ts]
export const DESKTOP_PREPROCESS_STAGES = [
  'IDLE',
  'DOWNLOADING_BIN',
  'PROBING',
  'COMPRESSING',
  'WAITING_DECISION',
  'UPLOADING',
] as const;
export const DesktopPreprocessStageSchema = z.enum(DESKTOP_PREPROCESS_STAGES);
export type DesktopPreprocessStage = z.infer<typeof DesktopPreprocessStageSchema>;

export const OVERLENGTH_VIDEO_DECISIONS = ['TRIM_HEAD', 'SKIP'] as const;
export const OverlengthVideoDecisionSchema = z.enum(OVERLENGTH_VIDEO_DECISIONS);
export type OverlengthVideoDecision = z.infer<typeof OverlengthVideoDecisionSchema>;

export const DESKTOP_PREPROCESS_BIN_STATUSES = [
  'NOT_INSTALLED',
  'DOWNLOADING',
  'READY',
  'ERROR',
] as const;
export const DesktopPreprocessBinStatusSchema = z.enum(DESKTOP_PREPROCESS_BIN_STATUSES);
export type DesktopPreprocessBinStatus = z.infer<typeof DesktopPreprocessBinStatusSchema>;

export const PreprocessPreferencesSchema = z
  .object({
    compressVideo: z.boolean().default(true),
    compressImage: z.boolean().default(false),
  })
  .strict();
export type PreprocessPreferences = z.infer<typeof PreprocessPreferencesSchema>;
```

**审查要点**：枚举严格对齐 PRD 第 8 节，且全部为本地/桌面状态或偏好，不侵入云端资产模型。

---

## 一、纯领域策略层（`preprocess-policy.ts`）

> 变更类型：新增文件 `apps/desktop-agent/src/preprocess/preprocess-policy.ts`（零 I/O，100% 单元测试）。

```ts
// [拟新增 — apps/desktop-agent/src/preprocess/preprocess-policy.ts]
import path from 'node:path';
import { assetMediaLimits, type AssetMediaType, type PreprocessPreferences } from '@lingshu/shared';

export const PREPROCESS_PROFILE_VERSION = 1;
export const VIDEO_COMPRESS_SIZE_THRESHOLD_BYTES = 30 * 1024 * 1024; // 30 MiB
export const VIDEO_PROBE_MIN_SIZE_BYTES = 10 * 1024 * 1024; // 10 MiB 以上视频需探测时长防超长
export const VIDEO_MAX_LONG_EDGE = 1920;
export const IMAGE_COMPRESS_SIZE_THRESHOLD_BYTES = 5 * 1024 * 1024; // 5 MiB
export const IMAGE_MAX_LONG_EDGE = 2560;
export const TRIM_SAFETY_MARGIN_SEC = 0.5;

export type CandidatePreprocessRoute =
  | { readonly kind: 'DIRECT_UPLOAD' }
  | { readonly kind: 'PENDING_IMAGE_DECISION'; readonly isHeic: boolean; readonly isOversize: boolean }
  | { readonly kind: 'COMPRESS_IMAGE' }
  | { readonly kind: 'PROBE_VIDEO'; readonly allowCompress: boolean };

/** 空间满最前置拦截（BR-05）：配额已满直接拦截，零 CPU 空转 */
export function isAssetQuotaFull(quota?: { readonly usedBytes: number; readonly quotaBytes: number }): boolean {
  return Boolean(quota && quota.quotaBytes > 0 && quota.usedBytes >= quota.quotaBytes);
}

/** 复用 shared 真源解析当前套餐媒体上限 */
export function resolvePlanMediaLimits(mediaType: AssetMediaType, planCode?: string) {
  const isTrial = !planCode || planCode === 'TRIAL';
  return assetMediaLimits(mediaType, isTrial);
}

export function classifyMimeToMediaType(mimeType: string): AssetMediaType {
  if (mimeType.startsWith('video/')) return 'VIDEO';
  if (mimeType.startsWith('audio/')) return 'AUDIO';
  return 'IMAGE';
}

/**
 * 预处理路由判定（不含 ffprobe 探测后的时长/分辨率分支）：
 * - 音频始终直传；
 * - 图片开关关闭时：超 20 MB 或 HEIC/HEIF 进入待确认队列，其余原图直传（严禁静默压损）；
 * - 图片开关开启时：> 5 MB 或 HEIC/HEIF 进入压缩（2 MB 普通 JPG 直接上传，不触发组件下载）；
 * - 视频：当本地 FFmpeg 已就绪（binReady=true）时对所有视频执行轻量 ffprobe，确保关闭压缩时中等体积超长视频也能被提前拦截（F-07）；
 *   组件未安装时，开启压缩仅 >10 MB 或 .mov 触发下载，关闭压缩仅超体积上限时触发，兼顾 AC-02 零打扰。
 */
export function routeCandidateBeforeProbe(input: {
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly prefs: PreprocessPreferences;
  readonly planCode?: string;
  readonly binReady: boolean;
}): CandidatePreprocessRoute {
  const mediaType = classifyMimeToMediaType(input.mimeType);
  if (mediaType === 'AUDIO') return { kind: 'DIRECT_UPLOAD' };

  const limits = resolvePlanMediaLimits(mediaType, input.planCode);

  if (mediaType === 'IMAGE') {
    const isHeic = input.mimeType === 'image/heic' || input.mimeType === 'image/heif';
    const isOversize = input.sizeBytes > limits.bytes;
    if (!input.prefs.compressImage) {
      return isOversize || isHeic
        ? { kind: 'PENDING_IMAGE_DECISION', isHeic, isOversize }
        : { kind: 'DIRECT_UPLOAD' };
    }
    if (isHeic || isOversize || input.sizeBytes > IMAGE_COMPRESS_SIZE_THRESHOLD_BYTES) {
      return { kind: 'COMPRESS_IMAGE' };
    }
    return { kind: 'DIRECT_UPLOAD' };
  }

  // VIDEO
  const isMov = input.mimeType === 'video/quicktime';
  const exceedsSize = input.sizeBytes > limits.bytes;
  if (input.binReady) {
    return { kind: 'PROBE_VIDEO', allowCompress: input.prefs.compressVideo };
  }
  if (input.prefs.compressVideo) {
    if (input.sizeBytes > VIDEO_COMPRESS_SIZE_THRESHOLD_BYTES || isMov || input.sizeBytes > VIDEO_PROBE_MIN_SIZE_BYTES) {
      return { kind: 'PROBE_VIDEO', allowCompress: true };
    }
    return { kind: 'DIRECT_UPLOAD' };
  }
  // 关闭视频压缩且组件未就绪：仅超大视频触发探测以区分超长/超限友好提示
  if (exceedsSize) {
    return { kind: 'PROBE_VIDEO', allowCompress: false };
  }
  return { kind: 'DIRECT_UPLOAD' };
}

export type VideoAfterProbeDecision =
  | { readonly kind: 'PROBE_INVALID' }
  | { readonly kind: 'PENDING_OVERLENGTH'; readonly maxDurationSec: number; readonly maxMinutes: number }
  | { readonly kind: 'COMPRESS_VIDEO' }
  | { readonly kind: 'REJECT_OVERSIZE_COMPRESS_DISABLED'; readonly reasonZh: string }
  | { readonly kind: 'DIRECT_UPLOAD' };

/**
 * 视频 ffprobe 探测后决策纯函数（补齐 FR-04 与关闭压缩超限分支，F-07）：
 * 1. 探测时长无效（<=0）→ 按探测失败走 FR-05 降级；
 * 2. 超出套餐时长且未授权截取 → 无论是否开启视频压缩，一律挂起待确认队列（FR-04）；
 * 3. 已授权截取 或 开启压缩且触发任意瘦身条件（>30MB / >1080p / 非 MP4 H.264）→ 压缩；
 * 4. 关闭压缩但体积超过套餐上限 → 明确拒绝并提示开启视频压缩，严禁静默压损。
 */
export function decideAfterVideoProbe(input: {
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly probe: { readonly durationSec: number; readonly width: number; readonly height: number; readonly codecName: string };
  readonly allowCompress: boolean;
  readonly trimSeconds: number | null;
  readonly planCode?: string;
}): VideoAfterProbeDecision {
  const limits = resolvePlanMediaLimits('VIDEO', input.planCode);
  const maxDurationSec = Math.floor(limits.durationMs / 1000);
  const maxMinutes = Math.max(1, Math.round(maxDurationSec / 60));

  if (!Number.isFinite(input.probe.durationSec) || input.probe.durationSec <= 0) {
    return { kind: 'PROBE_INVALID' };
  }
  if (input.probe.durationSec > maxDurationSec && input.trimSeconds === null) {
    return { kind: 'PENDING_OVERLENGTH', maxDurationSec, maxMinutes };
  }
  if (input.trimSeconds !== null) {
    return { kind: 'COMPRESS_VIDEO' };
  }
  const longEdge = Math.max(input.probe.width, input.probe.height);
  const needsCompress =
    input.sizeBytes > VIDEO_COMPRESS_SIZE_THRESHOLD_BYTES ||
    longEdge > VIDEO_MAX_LONG_EDGE ||
    input.mimeType !== 'video/mp4' ||
    input.probe.codecName !== 'h264';

  if (input.allowCompress) {
    return needsCompress ? { kind: 'COMPRESS_VIDEO' } : { kind: 'DIRECT_UPLOAD' };
  }
  if (input.sizeBytes > limits.bytes) {
    const maxMb = Math.round(limits.bytes / (1024 * 1024));
    return {
      kind: 'REJECT_OVERSIZE_COMPRESS_DISABLED',
      reasonZh: `视频超过当前套餐 ${maxMb} MB 上限，且已关闭大视频自动压缩，请开启压缩后再同步`,
    };
  }
  return { kind: 'DIRECT_UPLOAD' };
}

export interface VideoBitratePlan {
  readonly videoBitrateKbps: number;
  readonly maxrateKbps: number;
  readonly bufsizeKbps: number;
  readonly audioBitrateKbps: number;
}

/**
 * 动态目标码率规划（FR-02 / FR-04）：
 * attempt=1 预留 12% 容器与波动裕度；若极端复杂画面首压仍超上限，attempt=2 静默降档至 0.68 裕度重压 1 次。
 */
export function computeVideoBitratePlan(input: {
  readonly durationSec: number;
  readonly maxBytes: number;
  readonly attempt: 1 | 2;
}): VideoBitratePlan {
  const audioBitrateKbps = 128;
  const safetyFactor = input.attempt === 1 ? 0.88 : 0.68;
  const safeDuration = Math.max(1, input.durationSec);
  const totalKbps = Math.floor((input.maxBytes * safetyFactor * 8) / safeDuration / 1000);
  const videoBitrateKbps = Math.max(400, Math.min(6000, totalKbps - audioBitrateKbps));
  return {
    videoBitrateKbps,
    maxrateKbps: Math.round(videoBitrateKbps * 1.2),
    bufsizeKbps: Math.round(videoBitrateKbps * 2),
    audioBitrateKbps,
  };
}

/** 容器改写后同步更新上报给 precheck 的文件名后缀与 MIME（BR-06） */
export function rewriteProcessedFileMeta(
  originalFileName: string,
  target: 'VIDEO_MP4' | 'IMAGE_JPEG' | 'IMAGE_PNG',
): { readonly fileName: string; readonly mimeType: string } {
  const ext = path.extname(originalFileName);
  const stem = ext ? originalFileName.slice(0, -ext.length) : originalFileName;
  if (target === 'VIDEO_MP4') return { fileName: `${stem}.mp4`, mimeType: 'video/mp4' };
  if (target === 'IMAGE_PNG') return { fileName: `${stem}.png`, mimeType: 'image/png' };
  return { fileName: `${stem}.jpg`, mimeType: 'image/jpeg' };
}

/** 防重复转码缓存键（BR-04） */
export function buildPreprocessCacheKey(
  sourceSha256: string,
  trimSeconds: number | null,
  profileVersion = PREPROCESS_PROFILE_VERSION,
): string {
  const trimBucket = trimSeconds === null ? 0 : Math.round(trimSeconds * 10);
  return `${sourceSha256}:v${profileVersion}:t${trimBucket}`;
}

/** 计算超长截取安全时长（BR-05：预留 0.5s 裕度防帧对齐向上取整越界） */
export function computeSafeTrimSeconds(maxDurationMs: number): number {
  return Math.max(1, maxDurationMs / 1000 - TRIM_SAFETY_MARGIN_SEC);
}
```

**审查要点**：
- 确认 `VIDEO_PROBE_MIN_SIZE_BYTES = 10 MiB` 边界：≤ 10 MiB 的普通短视频若压缩开关关闭时不触发首次 FFmpeg 下载，但若 ≤ 10 MiB 的极低码率 6 分钟视频存在，会在云端 `probeAsset` 被拦截；开启视频压缩时若要 100% 探测所有视频时长，需注意 AC-02 要求“投递 2 MB 普通 JPG 不触发下载，投递 80 MB 视频才触发下载”。两者无冲突。

---

## 二、按需签名组件管理器（`binary-manager.ts`）

> 变更类型：新增文件 `apps/desktop-agent/src/preprocess/binary-manager.ts`。

```ts
// [拟新增 — apps/desktop-agent/src/preprocess/binary-manager.ts]
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { DesktopPreprocessBinStatus } from '@lingshu/shared';

export interface ResolvedBinaryPaths {
  readonly ffmpegPath: string;
  readonly ffprobePath: string;
}

export interface BinaryPlatformManifest {
  readonly archiveName: string;
  readonly archiveSha256: string;
  readonly ffmpegSha256: string;
  readonly ffprobeSha256: string;
}

export interface BinaryManagerDeps {
  readonly userDataDir: string;
  readonly manifestBaseUrl?: string;
  readonly manifestMap?: Readonly<Record<string, BinaryPlatformManifest>>;
  /** 解压平铺归档至 destDir；实现须校验归档条目不含 `..`/绝对路径/符号链接穿越（F-09） */
  readonly extractArchive: (archivePath: string, destDir: string) => Promise<void>;
  readonly onStatusChanged: (state: {
    readonly status: DesktopPreprocessBinStatus;
    readonly percent?: number;
    readonly errorZh?: string;
  }) => void;
}

const DEFAULT_BASE_URL =
  process.env.DESKTOP_FFMPEG_MANIFEST_BASE_URL ?? 'https://cdn.cyjhub.com/desktop-bin/ffmpeg-lgpl-7.1';
const DOWNLOAD_TIMEOUT_MS = 60_000;
const MAX_ATTEMPTS = 3;

export class PreprocessBinaryManager {
  private readonly binRoot: string;
  private inflight: Promise<ResolvedBinaryPaths> | null = null;
  private abortController: AbortController | null = null;
  private status: DesktopPreprocessBinStatus = 'NOT_INSTALLED';
  /** 进程内缓存已通过 SHA-256 完整性校验的二进制路径，避免重复哈希且不维护易失 .verified.json（F-04） */
  private verifiedPaths: ResolvedBinaryPaths | null = null;

  constructor(private readonly deps: BinaryManagerDeps) {
    this.binRoot = path.join(deps.userDataDir, 'bin', 'ffmpeg-lgpl-7.1');
  }

  getStatus(): DesktopPreprocessBinStatus {
    return this.status;
  }

  isReady(): boolean {
    return this.status === 'READY' && this.verifiedPaths !== null;
  }

  /** 取消在途组件下载（用户点击取消同步/暂停/退出时调用） */
  abortDownload(): void {
    this.abortController?.abort();
  }

  /** 单飞获取可用二进制路径：已安装校验通过直接返回，未安装按需下载并强校验 SHA-256 */
  async ensureReady(externalSignal?: AbortSignal): Promise<ResolvedBinaryPaths> {
    const existing = await this.verifyInstalled();
    if (existing) {
      this.setStatus('READY');
      return existing;
    }
    if (this.inflight) return this.inflight;

    this.abortController = new AbortController();
    const onExternalAbort = () => this.abortController?.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    this.inflight = this.downloadAndInstall(this.abortController.signal).finally(() => {
      externalSignal?.removeEventListener('abort', onExternalAbort);
      this.inflight = null;
      this.abortController = null;
    });
    return this.inflight;
  }

  private async downloadAndInstall(signal: AbortSignal): Promise<ResolvedBinaryPaths> {
    const platformKey = `${process.platform}-${process.arch}`;
    const manifest = this.getManifest(platformKey);
    if (!manifest) {
      this.setStatus('ERROR', undefined, `当前系统架构（${platformKey}）暂不支持本机压缩组件`);
      throw new Error('UNSUPPORTED_PLATFORM');
    }

    const baseUrl = (this.deps.manifestBaseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    const downloadUrl = `${baseUrl}/${manifest.archiveName}`;
    await fsp.mkdir(path.dirname(this.binRoot), { recursive: true });

    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (signal.aborted) throw new Error('DOWNLOAD_ABORTED');
      const tmpArchive = path.join(path.dirname(this.binRoot), `.dl-${Date.now()}-${attempt}.tmp`);
      const tmpExtractDir = path.join(path.dirname(this.binRoot), `.ext-${Date.now()}-${attempt}`);
      try {
        this.setStatus('DOWNLOADING', 0);
        const timeoutSignal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
        const combinedSignal = AbortSignal.any([signal, timeoutSignal]);
        const res = await fetch(downloadUrl, { signal: combinedSignal });
        if (!res.ok || !res.body) throw new Error(`HTTP_${res.status}`);

        const totalBytes = Number(res.headers.get('content-length') ?? '0');
        let receivedBytes = 0;
        const hash = crypto.createHash('sha256');
        const out = fs.createWriteStream(tmpArchive);

        // 边流式落盘边算 SHA-256，禁止全量缓存在内存
        const reader = res.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            hash.update(value);
            receivedBytes += value.byteLength;
            if (!out.write(value)) {
              await new Promise<void>((r) => out.once('drain', r));
            }
            if (totalBytes > 0) {
              this.setStatus('DOWNLOADING', Math.min(99, Math.floor((receivedBytes / totalBytes) * 100)));
            }
          }
        } finally {
          out.end();
          await new Promise<void>((r, j) => {
            out.once('finish', r);
            out.once('error', j);
          });
        }

        const actualSha256 = hash.digest('hex');
        if (actualSha256 !== manifest.archiveSha256) {
          await fsp.rm(tmpArchive, { force: true });
          throw new Error('BINARY_CHECKSUM_MISMATCH');
        }

        await fsp.mkdir(tmpExtractDir, { recursive: true });
        await this.deps.extractArchive(tmpArchive, tmpExtractDir);
        await fsp.rm(tmpArchive, { force: true });

        const ext = process.platform === 'win32' ? '.exe' : '';
        const ffmpegTmp = path.join(tmpExtractDir, `ffmpeg${ext}`);
        const ffprobeTmp = path.join(tmpExtractDir, `ffprobe${ext}`);
        const [ffHash, fpHash] = await Promise.all([
          this.computeFileHash(ffmpegTmp),
          this.computeFileHash(ffprobeTmp),
        ]);
        if (ffHash !== manifest.ffmpegSha256 || fpHash !== manifest.ffprobeSha256) {
          throw new Error('BINARY_CHECKSUM_MISMATCH');
        }
        if (process.platform !== 'win32') {
          await fsp.chmod(ffmpegTmp, 0o755);
          await fsp.chmod(ffprobeTmp, 0o755);
        }

        await fsp.rm(this.binRoot, { recursive: true, force: true });
        await fsp.rename(tmpExtractDir, this.binRoot);
        const resolved: ResolvedBinaryPaths = {
          ffmpegPath: path.join(this.binRoot, `ffmpeg${ext}`),
          ffprobePath: path.join(this.binRoot, `ffprobe${ext}`),
        };
        this.verifiedPaths = resolved;
        this.setStatus('READY', 100);
        return resolved;
      } catch (err) {
        lastError = err;
        await fsp.rm(tmpArchive, { force: true }).catch(() => undefined);
        await fsp.rm(tmpExtractDir, { recursive: true, force: true }).catch(() => undefined);
        if (signal.aborted || (err instanceof Error && err.message === 'BINARY_CHECKSUM_MISMATCH')) {
          break; // 校验不通过或人为取消不无意义重试
        }
        if (attempt < MAX_ATTEMPTS) {
          await new Promise((r) => setTimeout(r, 1000 * attempt));
        }
      }
    }

    const msg =
      lastError instanceof Error && lastError.message === 'BINARY_CHECKSUM_MISMATCH'
        ? '压缩组件安全校验未通过，已自动清理，请重试'
        : '压缩组件下载失败，请检查网络后重试';
    this.setStatus('ERROR', undefined, msg);
    throw lastError;
  }

  /**
   * 进程首次启动校验：直接计算已落盘 ffmpeg/ffprobe 的 SHA-256 并比对内置受控清单（F-04）。
   * 若被杀软截断、磁盘损坏或篡改，立即清理 binRoot 并返回 null 触发重新下载，严禁执行未验签二进制。
   */
  private async verifyInstalled(): Promise<ResolvedBinaryPaths | null> {
    if (this.verifiedPaths) {
      const [ffOk, fpOk] = await Promise.all([
        fsp.access(this.verifiedPaths.ffmpegPath, fs.constants.X_OK).then(() => true).catch(() => false),
        fsp.access(this.verifiedPaths.ffprobePath, fs.constants.X_OK).then(() => true).catch(() => false),
      ]);
      if (ffOk && fpOk) return this.verifiedPaths;
      this.verifiedPaths = null;
    }

    const platformKey = `${process.platform}-${process.arch}`;
    const manifest = this.getManifest(platformKey);
    if (!manifest) return null;

    const ext = process.platform === 'win32' ? '.exe' : '';
    const ffmpegPath = path.join(this.binRoot, `ffmpeg${ext}`);
    const ffprobePath = path.join(this.binRoot, `ffprobe${ext}`);
    const [ffOk, fpOk] = await Promise.all([
      fsp.access(ffmpegPath, fs.constants.X_OK).then(() => true).catch(() => false),
      fsp.access(ffprobePath, fs.constants.X_OK).then(() => true).catch(() => false),
    ]);
    if (!ffOk || !fpOk) return null;

    const [ffHash, fpHash] = await Promise.all([
      this.computeFileHash(ffmpegPath).catch(() => ''),
      this.computeFileHash(ffprobePath).catch(() => ''),
    ]);
    if (ffHash !== manifest.ffmpegSha256 || fpHash !== manifest.ffprobeSha256) {
      await fsp.rm(this.binRoot, { recursive: true, force: true }).catch(() => undefined);
      this.verifiedPaths = null;
      return null;
    }
    this.verifiedPaths = { ffmpegPath, ffprobePath };
    return this.verifiedPaths;
  }

  private async computeFileHash(filePath: string): Promise<string> {
    const hash = crypto.createHash('sha256');
    await pipeline(fs.createReadStream(filePath), hash);
    return hash.digest('hex');
  }

  private getManifest(platformKey: string): BinaryPlatformManifest | undefined {
    return this.deps.manifestMap?.[platformKey];
  }

  private setStatus(status: DesktopPreprocessBinStatus, percent?: number, errorZh?: string) {
    this.status = status;
    this.deps.onStatusChanged({ status, percent, errorZh });
  }
}
```

**审查要点**：
- 校验失败（`BINARY_CHECKSUM_MISMATCH`）立即删除临时归档与解压目录，不执行任何未验签二进制（BR-02）。
- `extractArchive` 通过工厂注入（macOS 使用系统 `tar -xzf`，Windows 使用系统 `tar -xf`——Windows 10 1803+ 内置 `bsdtar` 支持 `.zip`/`.tar.gz`，零额外 npm 依赖；单测可直接注入 mock 解压器）。

---

## 三、受控媒体执行器（`media-processor.ts`）

> 变更类型：新增文件 `apps/desktop-agent/src/preprocess/media-processor.ts`。

```ts
// [拟新增 — apps/desktop-agent/src/preprocess/media-processor.ts]
import { spawn, type ChildProcess } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ResolvedBinaryPaths } from './binary-manager.js';
import {
  computeVideoBitratePlan,
  IMAGE_MAX_LONG_EDGE,
  rewriteProcessedFileMeta,
  VIDEO_MAX_LONG_EDGE,
} from './preprocess-policy.js';

export interface MediaProbeInfo {
  readonly durationSec: number;
  readonly width: number;
  readonly height: number;
  readonly codecName: string;
  readonly hasAlpha: boolean;
}

export interface VideoCompressResult {
  readonly usedOriginal: boolean;
  readonly outputPath: string;
  readonly outputFileName: string;
  readonly outputMimeType: string;
  readonly outputSizeBytes: number;
  readonly outputDurationSec: number;
}

export class DiskSpaceInsufficientError extends Error {
  constructor(public readonly requiredBytes: number) {
    super('DISK_SPACE_INSUFFICIENT');
  }
}

export class DesktopMediaProcessor {
  private readonly tmpDir: string;
  private readonly activeChildren = new Set<ChildProcess>();
  private serialChain: Promise<unknown> = Promise.resolve();
  private cachedVideoEncoder: string | null = null;

  constructor(userDataDir: string) {
    this.tmpDir = path.join(userDataDir, 'preprocess-tmp');
  }

  /** 立即中止所有在途子进程（SIGTERM → 超时 2s 强杀 SIGKILL，遵守 BR-01） */
  abortAll(): void {
    for (const child of this.activeChildren) {
      try {
        child.kill('SIGTERM');
        const timer = setTimeout(() => {
          if (!child.killed) {
            try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
          }
        }, 2_000);
        timer.unref();
      } catch {
        // 忽略已退出进程
      }
    }
  }

  /** 轻量 ffprobe 探测时长/分辨率/编码/透明通道（format.duration 缺失时回退 vStream.duration，F-05） */
  async probeMedia(bin: ResolvedBinaryPaths, filePath: string, signal?: AbortSignal): Promise<MediaProbeInfo> {
    const args = ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath];
    const stdout = await this.execCollect(bin.ffprobePath, args, signal, 15_000);
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        pix_fmt?: string;
        duration?: string;
      }>;
    };
    const vStream = parsed.streams?.find((s) => s.codec_type === 'video');
    const pixFmt = vStream?.pix_fmt ?? '';
    const formatDur = Number(parsed.format?.duration);
    const streamDur = Number(vStream?.duration);
    const durationSec =
      Number.isFinite(formatDur) && formatDur > 0
        ? formatDur
        : Number.isFinite(streamDur) && streamDur > 0
          ? streamDur
          : 0;
    return {
      durationSec,
      width: vStream?.width ?? 0,
      height: vStream?.height ?? 0,
      codecName: vStream?.codec_name ?? '',
      hasAlpha: /rgba|bgra|argb|abgr|yuva|pal8/i.test(pixFmt),
    };
  }

  /** 单并发低优先级视频压缩（支持超长截取 + 硬件编码优先 + 最多 1 次静默降档重压） */
  compressVideo(
    bin: ResolvedBinaryPaths,
    opts: {
      readonly sourcePath: string;
      readonly sourceFileName: string;
      readonly sourceMimeType: string;
      readonly sourceSizeBytes: number;
      readonly probe: MediaProbeInfo;
      readonly maxBytes: number;
      readonly maxDurationSec: number;
      readonly trimSeconds: number | null;
      readonly onProgress: (percent: number) => void;
      readonly signal?: AbortSignal;
    },
  ): Promise<VideoCompressResult> {
    return this.runExclusive(async () => {
      await this.assertDiskSpace(opts.sourceSizeBytes);
      await fsp.mkdir(this.tmpDir, { recursive: true });

      const targetDurationSec = opts.trimSeconds ?? opts.probe.durationSec;
      const rewritten = rewriteProcessedFileMeta(opts.sourceFileName, 'VIDEO_MP4');

      for (const attempt of [1, 2] as const) {
        const plan = computeVideoBitratePlan({
          durationSec: targetDurationSec,
          maxBytes: opts.maxBytes,
          attempt,
        });
        const outPath = path.join(this.tmpDir, `v-${Date.now()}-${attempt}.mp4`);
        try {
          await this.runFfmpegWithEncoderFallback(bin.ffmpegPath, {
            sourcePath: opts.sourcePath,
            outPath,
            trimSeconds: opts.trimSeconds,
            targetDurationSec,
            plan,
            onProgress: opts.onProgress,
            signal: opts.signal,
          });
          const st = await fsp.stat(outPath);
          const outProbe = await this.probeMedia(bin, outPath, opts.signal);
          if (outProbe.durationSec > opts.maxDurationSec + 0.25) {
            await fsp.rm(outPath, { force: true });
            throw new Error('OUTPUT_STILL_OVERLENGTH');
          }
          if (st.size <= opts.maxBytes) {
            // 若未截取且压缩后体积不减反增且原件本身为合规 MP4 H.264，放弃产物改传原件（FR-02）
            const originalEligible =
              opts.trimSeconds === null &&
              opts.sourceSizeBytes <= opts.maxBytes &&
              opts.sourceMimeType === 'video/mp4' &&
              opts.probe.codecName === 'h264';
            if (originalEligible && st.size >= opts.sourceSizeBytes) {
              await fsp.rm(outPath, { force: true });
              return {
                usedOriginal: true,
                outputPath: opts.sourcePath,
                outputFileName: opts.sourceFileName,
                outputMimeType: opts.sourceMimeType,
                outputSizeBytes: opts.sourceSizeBytes,
                outputDurationSec: opts.probe.durationSec,
              };
            }
            return {
              usedOriginal: false,
              outputPath: outPath,
              outputFileName: rewritten.fileName,
              outputMimeType: rewritten.mimeType,
              outputSizeBytes: st.size,
              outputDurationSec: outProbe.durationSec,
            };
          }
          // attempt 1 超限则删产物并进入 attempt 2 静默降档重压
          await fsp.rm(outPath, { force: true });
        } catch (err) {
          await fsp.rm(outPath, { force: true }).catch(() => undefined);
          throw err;
        }
      }
      throw new Error('OUTPUT_EXCEEDS_MAX_BYTES');
    });
  }

  /** 单并发图片/HEIC 压缩：保留透明通道 PNG，其余转为高质量 ≤ 2560px JPEG */
  compressImage(
    bin: ResolvedBinaryPaths,
    opts: {
      readonly sourcePath: string;
      readonly sourceFileName: string;
      readonly sourceSizeBytes: number;
      readonly maxBytes: number;
      readonly signal?: AbortSignal;
    },
  ): Promise<{
    readonly outputPath: string;
    readonly outputFileName: string;
    readonly outputMimeType: string;
    readonly outputSizeBytes: number;
  }> {
    return this.runExclusive(async () => {
      await this.assertDiskSpace(opts.sourceSizeBytes);
      await fsp.mkdir(this.tmpDir, { recursive: true });
      const probe = await this.probeMedia(bin, opts.sourcePath, opts.signal);
      const keepPng = opts.sourceFileName.toLowerCase().endsWith('.png') && probe.hasAlpha;
      const rewritten = rewriteProcessedFileMeta(opts.sourceFileName, keepPng ? 'IMAGE_PNG' : 'IMAGE_JPEG');
      const scaleFilter = `scale='if(gt(iw,ih),min(${IMAGE_MAX_LONG_EDGE},iw),-2)':'if(gt(iw,ih),-2,min(${IMAGE_MAX_LONG_EDGE},ih))'`;

      for (const q of keepPng ? [0] : [3, 6]) {
        const outPath = path.join(this.tmpDir, `i-${Date.now()}-${q}.${keepPng ? 'png' : 'jpg'}`);
        const args = [
          '-y', '-threads', '2', '-i', opts.sourcePath,
          '-vf', scaleFilter, '-frames:v', '1',
          ...(keepPng ? [] : ['-q:v', String(q)]),
          outPath,
        ];
        try {
          await this.execCollect(bin.ffmpegPath, args, opts.signal, 30_000);
          const st = await fsp.stat(outPath);
          if (st.size <= opts.maxBytes) {
            return {
              outputPath: outPath,
              outputFileName: rewritten.fileName,
              outputMimeType: rewritten.mimeType,
              outputSizeBytes: st.size,
            };
          }
          await fsp.rm(outPath, { force: true });
        } catch (err) {
          await fsp.rm(outPath, { force: true }).catch(() => undefined);
          throw err;
        }
      }
      throw new Error('OUTPUT_EXCEEDS_MAX_BYTES');
    });
  }

  private async assertDiskSpace(sourceSizeBytes: number): Promise<void> {
    const requiredBytes = sourceSizeBytes * 2;
    await fsp.mkdir(this.tmpDir, { recursive: true });
    const stat = await fsp.statfs(this.tmpDir);
    const available = Number(stat.bavail) * Number(stat.bsize);
    if (available < requiredBytes) {
      throw new DiskSpaceInsufficientError(requiredBytes);
    }
  }

  private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.serialChain.then(fn, fn);
    this.serialChain = next.catch(() => undefined);
    return next;
  }

  private getEncoderCandidates(): string[] {
    const base =
      process.platform === 'darwin'
        ? ['h264_videotoolbox', 'libopenh264']
        : ['h264_mf', 'h264_qsv', 'h264_nvenc', 'libopenh264'];
    return this.cachedVideoEncoder ? [this.cachedVideoEncoder, ...base.filter((e) => e !== this.cachedVideoEncoder)] : base;
  }

  private async runFfmpegWithEncoderFallback(
    ffmpegPath: string,
    opts: {
      sourcePath: string;
      outPath: string;
      trimSeconds: number | null;
      targetDurationSec: number;
      plan: ReturnType<typeof computeVideoBitratePlan>;
      onProgress: (percent: number) => void;
      signal?: AbortSignal;
    },
  ): Promise<void> {
    const scaleFilter = `scale='if(gt(iw,ih),min(${VIDEO_MAX_LONG_EDGE},iw),-2)':'if(gt(iw,ih),-2,min(${VIDEO_MAX_LONG_EDGE},ih))'`;
    let lastErr: unknown;
    for (const encoder of this.getEncoderCandidates()) {
      const args = [
        '-y',
        '-threads', '2',
        '-i', opts.sourcePath,
        // F-05：-t 放在 -i 之后作为精确输出截断（兼容 VFR/edit-list .mov）；显式 -map 过滤 iPhone tmcd/mebx 附加轨
        ...(opts.trimSeconds !== null ? ['-t', String(opts.trimSeconds)] : []),
        '-map', '0:v:0',
        '-map', '0:a:0?',
        '-vf', scaleFilter,
        '-c:v', encoder,
        '-b:v', `${opts.plan.videoBitrateKbps}k`,
        '-maxrate', `${opts.plan.maxrateKbps}k`,
        '-bufsize', `${opts.plan.bufsizeKbps}k`,
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-b:a', `${opts.plan.audioBitrateKbps}k`,
        '-movflags', '+faststart',
        '-progress', 'pipe:1',
        '-nostats',
        opts.outPath,
      ];
      try {
        await this.execProgress(ffmpegPath, args, opts.targetDurationSec, opts.onProgress, opts.signal);
        this.cachedVideoEncoder = encoder;
        return;
      } catch (err) {
        lastErr = err;
        if (opts.signal?.aborted) throw err;
        await fsp.rm(opts.outPath, { force: true }).catch(() => undefined);
      }
    }
    throw lastErr;
  }

  private execCollect(cmd: string, args: string[], signal?: AbortSignal, timeoutMs = 30_000): Promise<string> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('ABORTED'));
      const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      this.trackChild(child);
      let stdout = '';
      let stderrTail = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => { stdout += chunk; });
      // F-01：持续消费 stderr 并限制尾部 4 KB，杜绝 OS 64 KB 管道缓冲满导致的子进程死锁
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        stderrTail = (stderrTail + chunk).slice(-4096);
      });
      const timer = setTimeout(() => { this.killChildGracefully(child); }, timeoutMs);
      const onAbort = () => { this.killChildGracefully(child); };
      signal?.addEventListener('abort', onAbort, { once: true });
      child.once('error', (err) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(err); });
      child.once('close', (code) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (code === 0) resolve(stdout);
        else reject(new Error(`EXIT_${code}:${stderrTail.slice(-200)}`));
      });
    });
  }

  private execProgress(
    cmd: string,
    args: string[],
    targetDurationSec: number,
    onProgress: (percent: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('ABORTED'));
      const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      this.trackChild(child);
      if (child.pid) {
        try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* 忽略权限限制 */ }
      }
      const totalUs = Math.max(1, targetDurationSec) * 1_000_000;
      const timeoutMs = Math.max(120_000, Math.ceil(targetDurationSec) * 2_000);
      let timedOut = false;
      let stderrTail = '';

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        // F-01：同一 chunk 可能含多条 progress 帧，取最后一条 out_time_us
        let lastUs: number | null = null;
        for (const m of chunk.matchAll(/out_time_us=(\d+)/g)) {
          lastUs = Number(m[1]);
        }
        if (lastUs !== null) {
          onProgress(Math.min(99, Math.floor((lastUs / totalUs) * 100)));
        }
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        stderrTail = (stderrTail + chunk).slice(-4096);
      });

      const timer = setTimeout(() => {
        timedOut = true;
        this.killChildGracefully(child);
      }, timeoutMs);
      const onAbort = () => { this.abortAll(); };
      signal?.addEventListener('abort', onAbort, { once: true });
      child.once('error', (err) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (code === 0) resolve();
        else if (timedOut) reject(new Error('FFMPEG_TIMEOUT'));
        else reject(new Error(`FFMPEG_EXIT_${code}:${stderrTail.slice(-200)}`));
      });
    });
  }

  private killChildGracefully(child: ChildProcess) {
    try {
      child.kill('SIGTERM');
      const killTimer = setTimeout(() => {
        if (!child.killed) {
          try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
        }
      }, 2_000);
      killTimer.unref();
    } catch {
      // 忽略已退出进程
    }
  }

  private trackChild(child: ChildProcess) {
    this.activeChildren.add(child);
    child.once('close', () => this.activeChildren.delete(child));
    child.once('error', () => this.activeChildren.delete(child));
  }
}
```

---

## 四、同步引擎集成与流式上传（`sync-engine.ts`）

> 变更类型：修改现有文件 `apps/desktop-agent/src/sync/sync-engine.ts`。

```ts
// [局部变更示意 — apps/desktop-agent/src/sync/sync-engine.ts]
import fs from 'node:fs';
import { Readable } from 'node:stream';

// 1. 取消信号与子进程/下载联动回收
cancelCurrent(): void {
  this.cancelled = true;
  this.runAbortController?.abort();
  this.deps.binaryManager?.abortDownload();
  this.deps.mediaProcessor?.abortAll();
}

// 2. 流式 PUT 替代 fsp.readFile（解决 922 大文件全量读内存 OOM，满足 NFR-01 RSS <= 64 MB）
private async uploadWithRetry(
  url: string,
  headers: Record<string, string>,
  filePath: string,
  mimeType: string,
  sizeBytes: number,
  signal?: AbortSignal,
): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (signal?.aborted) return false;
    const nodeStream = fs.createReadStream(filePath);
    try {
      const webBody = Readable.toWeb(nodeStream) as unknown as BodyInit;
      const res = await fetch(url, {
        method: 'PUT',
        headers: {
          'Content-Type': mimeType,
          'Content-Length': String(sizeBytes),
          ...headers,
        },
        body: webBody,
        // Node 24 fetch 传 ReadableStream 必须显式指定 duplex: 'half'
        duplex: 'half',
        signal,
      } as RequestInit);
      if (res.ok) return true;
    } catch {
      // 指数退避重试，每次循环新建 ReadStream
    } finally {
      nodeStream.destroy();
    }
    if (attempt < 2 && !signal?.aborted) {
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  return false;
}

// 3. 轻量内存串行排队（F-03）：解决待确认弹窗确认与 running 互斥、天然支持跨目录「全部截取」
private readonly pendingRuns: FolderSyncInput[] = [];

enqueueFolderSync(input: FolderSyncInput): void {
  if (this.running) {
    // 非定向普通全量扫描按 folderId 合并去重；定向 targetedFiles 批次全部保留顺延执行
    if (!input.targetedFiles && this.pendingRuns.some((r) => !r.targetedFiles && r.folderId === input.folderId)) {
      return;
    }
    this.pendingRuns.push(input);
    return;
  }
  void this.drainSyncQueue(input);
}

private async drainSyncQueue(first: FolderSyncInput): Promise<void> {
  let next: FolderSyncInput | undefined = first;
  while (next) {
    await this.runFolderSync(next);
    next = this.pendingRuns.shift();
  }
}

// 4. 零写入缓存核验（F-02）：复用 preview-dedup 批量核验本地缓存命中的 processedSha256，杜绝 precheck 泄漏 PENDING 配额
private async verifyCachedEntries(
  authHeader: string,
  folderId: string,
  cachedFingerprints: readonly string[],
): Promise<{ readonly existingSet: ReadonlySet<string>; readonly latestQuota?: { usedBytes: number; quotaBytes: number } }> {
  if (cachedFingerprints.length === 0) return { existingSet: new Set() };
  const folderScope = this.deps.getFolderScope?.(folderId);
  const existing = new Set<string>();
  let latestQuota: { usedBytes: number; quotaBytes: number } | undefined;

  for (let i = 0; i < cachedFingerprints.length; i += 2000) {
    const res = await fetch(`${this.deps.apiBaseUrl}/api/v1/public/desktop/asset-sync/preview-dedup`, {
      method: 'POST',
      headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fingerprints: cachedFingerprints.slice(i, i + 2000),
        ...(folderScope?.scope ? { scope: folderScope.scope } : {}),
        ...(folderScope?.storeId !== undefined ? { storeId: folderScope.storeId } : {}),
      }),
      signal: this.runAbortController?.signal,
    });
    if (!res.ok) continue;
    const json = (await res.json()) as {
      data?: { existingFingerprints?: string[]; quota?: { usedBytes: number; quotaBytes: number } };
    };
    for (const fp of json.data?.existingFingerprints ?? []) existing.add(fp);
    if (json.data?.quota) latestQuota = json.data.quota;
  }
  return { existingSet: existing, latestQuota };
}

// 5. 单文件预处理、统一结批与待确认项安全移除（覆盖 F-02 / F-03 / F-06 / F-07）
// - 先算稳定文件 sourceSha256 → 查 preprocessStore.lookupCache(cacheKey)：
//     将全部命中条目的 processedSha256 批量送 verifyCachedEntries(preview-dedup)；
//     若命中 existingSet → 零转码直接 dedupSkipped += 1（并按 pendingId 移除待确认项）；
//     若未命中（云端已删）→ 失效该条本地缓存，进入常规预处理管道；
// - 用 latestQuota ?? deps.getAssetQuota() 检查 isAssetQuotaFull：
//     若空间已满 → stats.quotaBlocked = remaining.length，写入中文 skipReasons，跳过全部预处理与上传，直接汇入统一结批尾段（不提前 return）；
// - 未命中缓存且空间未满 → routeCandidateBeforeProbe(..., binReady: binaryManager.isReady())：
//     - PENDING_IMAGE_DECISION → preprocessStore.addPendingImage（pendingDecisionCount += 1，不阻塞本批）；
//     - PROBE_VIDEO → ensureReady → probeMedia → decideAfterVideoProbe：
//         - PROBE_INVALID → 按 FR-05 降级直传或 failed；
//         - PENDING_OVERLENGTH → preprocessStore.addPendingVideo（pendingDecisionCount += 1，不阻塞本批）；
//         - REJECT_OVERSIZE_COMPRESS_DISABLED → stats.filterSkipped += 1，记 skipReasons（不静默压损）；
//         - COMPRESS_VIDEO → compressVideo；
//     - COMPRESS_IMAGE → ensureReady → compressImage；
// - 异常降级：组件下载失败 / 转码失败 / 空间不足时，若原件 <= 套餐上限且格式受 932 支持 → 改传原件并追加 COPY-09 轻提示；否则记 failed；
// - 上传 confirm 成功后：若使用了临时产物 → preprocessStore.recordSuccessMapping + 累加 savedBytes；
//   若来自待确认定向批次（pendingId 存在）→ 仅在 confirm 成功 / DEDUP_SKIPPED / 永久失败后调用 preprocessStore.removePendingById(pendingId)；
// - finally：无论成功、失败、去重跳过或取消，立即 fsp.rm(tempPath, { force: true }) 清理临时产物；
// - 统一结批尾段（F-06）：即使本批全部空间满拦截或全部挂起待确认，仍执行：
//     1) 若 activeBatchId 存在 → POST /api/v1/public/desktop/asset-sync/batches/:batchId/complete
//        （空间满时 status='PARTIAL_BLOCKED'，全批待确认时 status='COMPLETED'）；
//     2) 若 executionId 存在 → onRemoteResult({ ..., output: JSON.stringify({ data: { batchId: activeBatchId, stats, pendingDecisionCount, summaryZh } }) })。
```

---

## 五、本机持久化存储（`preprocess-store.ts`）

> 变更类型：新增文件 `apps/desktop-agent/src/preprocess/preprocess-store.ts`。

```ts
// [拟新增 — apps/desktop-agent/src/preprocess/preprocess-store.ts]
export interface PreprocessCacheEntry {
  readonly processedSha256: string;
  readonly processedSizeBytes: number;
  readonly originalSizeBytes: number;
  readonly outputFileName: string;
  readonly outputMimeType: string;
  readonly trimSeconds: number | null;
  readonly updatedAtMs: number;
}

export interface PendingOverlengthVideoItem {
  readonly id: string;
  readonly folderId: string;
  readonly filePath: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly durationSec: number;
  readonly maxDurationSec: number;
  readonly maxMinutes: number;
  readonly createdAtIso: string;
}

export interface PendingOversizeImageItem {
  readonly id: string;
  readonly folderId: string;
  readonly filePath: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly mimeType: string;
  readonly isHeic: boolean;
  readonly createdAtIso: string;
}
```

**不变量与生命周期清理（F-03 / F-08）**：
1. 所有写操作串行化（`writeChain`）并采用 `${filePath}.${pid}.${ts}.tmp` + `fsp.rename` 原子落盘，防止进程强退导致 JSON 半截损坏。
2. `preprocess-cache.json` 上限 5,000 条，超限时按 `updatedAtMs` 淘汰最旧条目；提供 `invalidateCache(cacheKey)` 供 `preview-dedup` 发现云端已删时精准失效。
3. 待确认队列返回给 Renderer 展示时**不暴露 `filePath`**（仅在主进程按 `id` 索引真实路径），彻底维持 922 安全红线。
4. 提供 `removePendingById(id)`（单条确认入库/永久失败后精准移除）、`removePendingByFolder(folderId)`（`desktop:remove-folder` 目录解绑联动清理）与 `clearAll()`（`onRevoked` 设备吊销时清空待确认队列与本地缓存）。
