import path from 'node:path';
import { assetMediaLimits, type AssetMediaType, type PreprocessPreferences } from '@lingshu/shared';

/** 本机预处理策略版本号（影响缓存键，策略不兼容变更时递增） */
export const PREPROCESS_PROFILE_VERSION = 1;
/** 大视频自动压缩体积阈值（30 MiB） */
export const VIDEO_COMPRESS_SIZE_THRESHOLD_BYTES = 30 * 1024 * 1024;
/** 组件未安装时触发视频探测的最小体积阈值（10 MiB，兼顾 AC-02 零打扰） */
export const VIDEO_PROBE_MIN_SIZE_BYTES = 10 * 1024 * 1024;
/** 视频输出长边上限（1080p） */
export const VIDEO_MAX_LONG_EDGE = 1920;
/** 图片自动压缩体积阈值（5 MiB） */
export const IMAGE_COMPRESS_SIZE_THRESHOLD_BYTES = 5 * 1024 * 1024;
/** 图片输出长边上限（2560px） */
export const IMAGE_MAX_LONG_EDGE = 2560;
/** 超长截取安全裕度（0.5 秒），防容器帧对齐导致云端 ffprobe 向上取整越界 */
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

/** 按 MIME 前缀分类媒体大类 */
export function classifyMimeToMediaType(mimeType: string): AssetMediaType {
  if (mimeType.startsWith('video/')) return 'VIDEO';
  if (mimeType.startsWith('audio/')) return 'AUDIO';
  return 'IMAGE';
}

/**
 * 预处理探测前路由判定（不含 ffprobe 探测后的时长/分辨率分支）：
 * - 音频始终直传；
 * - 图片开关关闭时：超 20 MB 或 HEIC/HEIF 进入待确认队列，其余原图直传（严禁静默压损）；
 * - 图片开关开启时：> 5 MB 或 HEIC/HEIF 进入压缩（2 MB 普通 JPG 直接上传，不触发组件下载）；
 * - 视频：当本地 FFmpeg 已就绪（binReady=true）时对所有视频执行轻量 ffprobe，确保关闭压缩时中等体积超长视频也能被提前拦截；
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
 * 视频 ffprobe 探测后决策纯函数：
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
  const maxDurationSec = Math.floor((limits.durationMs ?? 180_000) / 1000);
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

/** 判断原文件本身是否符合 932 套餐上限且可直接降级直传（FR-05） */
export function isOriginalEligibleForDirectFallback(input: {
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly durationSec?: number;
  readonly planCode?: string;
}): boolean {
  // HEIC/HEIF 虽在 932 白名单内但桌面降级时仍可按体积判断；视频若已知超时长则不可直传
  const mediaType = classifyMimeToMediaType(input.mimeType);
  const limits = resolvePlanMediaLimits(mediaType, input.planCode);
  if (input.sizeBytes > limits.bytes) return false;
  if (limits.durationMs !== null && input.durationSec !== undefined && input.durationSec > 0) {
    if (input.durationSec * 1000 > limits.durationMs) return false;
  }
  return true;
}
