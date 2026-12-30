import fsp from 'node:fs/promises';
import type { DesktopPreprocessStage } from '@lingshu/shared';
import { computeFileSha256, type ScannedCandidateFile } from '../sync/scanner.js';
import type { PreprocessBinaryManager } from './binary-manager.js';
import { DesktopMediaProcessor, DiskSpaceInsufficientError } from './media-processor.js';
import {
  decideAfterVideoProbe,
  isOriginalEligibleForDirectFallback,
  resolvePlanMediaLimits,
  routeCandidateBeforeProbe,
} from './preprocess-policy.js';
import type { DesktopPreprocessStore } from './preprocess-store.js';

export interface PreparedUploadCandidate {
  readonly sourceCandidate: ScannedCandidateFile;
  readonly sourceSha256: string;
  readonly cacheKey: string;
  readonly uploadFilePath: string;
  readonly uploadFileName: string;
  readonly uploadMimeType: string;
  readonly uploadSizeBytes: number;
  readonly uploadSha256: string;
  readonly isTempFile: boolean;
  readonly trimSeconds: number | null;
  readonly pendingId?: string;
}

export type PreprocessOneOutcome =
  | { readonly kind: 'READY'; readonly prepared: PreparedUploadCandidate; readonly degradedNotice?: string }
  | { readonly kind: 'PENDING_DECISION' }
  | { readonly kind: 'FILTER_SKIPPED'; readonly reasonZh: string }
  | { readonly kind: 'FAILED'; readonly reasonZh: string };

export interface PreprocessRunnerDeps {
  readonly folderId: string;
  readonly planCode?: string;
  readonly preprocessStore: DesktopPreprocessStore;
  readonly binaryManager: PreprocessBinaryManager;
  readonly mediaProcessor: DesktopMediaProcessor;
  readonly signal?: AbortSignal;
  readonly onStage: (stage: DesktopPreprocessStage, fileName: string, percent?: number | null) => void;
}

function formatRequiredMb(bytes: number): string {
  const mb = Math.max(1, Math.ceil(bytes / (1024 * 1024)));
  return `${mb} MB`;
}

/**
 * 921 单文件本机预处理协调器：
 * 串联路由判定 → 按需组件就绪 → ffprobe 探测 → 超长/超限图片挂起 → 压缩 → 异常降级直传。
 */
export async function preprocessSingleCandidate(
  deps: PreprocessRunnerDeps,
  input: {
    readonly candidate: ScannedCandidateFile;
    readonly sourceSha256: string;
    readonly cacheKey: string;
    readonly trimSeconds: number | null;
    readonly pendingId?: string;
  },
): Promise<PreprocessOneOutcome> {
  const { candidate, sourceSha256, cacheKey, trimSeconds, pendingId } = input;
  const prefs = deps.preprocessStore.getPreferences();

  const makeDirect = (degradedNotice?: string): PreprocessOneOutcome => ({
    kind: 'READY',
    prepared: {
      sourceCandidate: candidate,
      sourceSha256,
      cacheKey,
      uploadFilePath: candidate.filePath,
      uploadFileName: candidate.fileName,
      uploadMimeType: candidate.mimeType,
      uploadSizeBytes: candidate.sizeBytes,
      uploadSha256: sourceSha256,
      isTempFile: false,
      trimSeconds,
      pendingId,
    },
    degradedNotice,
  });

  // 定向截取批次直接走视频探测与压缩
  const route =
    trimSeconds !== null
      ? ({ kind: 'PROBE_VIDEO', allowCompress: true } as const)
      : routeCandidateBeforeProbe({
          mimeType: candidate.mimeType,
          sizeBytes: candidate.sizeBytes,
          prefs,
          planCode: deps.planCode,
          binReady: deps.binaryManager.isReady(),
        });

  if (route.kind === 'DIRECT_UPLOAD') return makeDirect();

  if (route.kind === 'PENDING_IMAGE_DECISION') {
    await deps.preprocessStore.addPendingImage({
      folderId: deps.folderId,
      filePath: candidate.filePath,
      fileName: candidate.fileName,
      sizeBytes: candidate.sizeBytes,
      mimeType: candidate.mimeType,
      isHeic: route.isHeic,
    });
    return { kind: 'PENDING_DECISION' };
  }

  let knownDurationSec: number | undefined;
  try {
    // 仅在组件未就绪时广播下载状态，避免已安装场景队列状态闪烁（C-06）
    if (!deps.binaryManager.isReady()) {
      deps.onStage('DOWNLOADING_BIN', candidate.fileName, null);
    }
    const bin = await deps.binaryManager.ensureReady(deps.signal);

    if (route.kind === 'COMPRESS_IMAGE') {
      deps.onStage('COMPRESSING', candidate.fileName, 0);
      const limits = resolvePlanMediaLimits('IMAGE', deps.planCode);
      const compressed = await deps.mediaProcessor.compressImage(bin, {
        sourcePath: candidate.filePath,
        sourceFileName: candidate.fileName,
        sourceSizeBytes: candidate.sizeBytes,
        maxBytes: limits.bytes,
        signal: deps.signal,
      });
      const uploadSha256 = await computeFileSha256(compressed.outputPath);
      return {
        kind: 'READY',
        prepared: {
          sourceCandidate: candidate,
          sourceSha256,
          cacheKey,
          uploadFilePath: compressed.outputPath,
          uploadFileName: compressed.outputFileName,
          uploadMimeType: compressed.outputMimeType,
          uploadSizeBytes: compressed.outputSizeBytes,
          uploadSha256,
          isTempFile: true,
          trimSeconds: null,
          pendingId,
        },
      };
    }

    // PROBE_VIDEO
    deps.onStage('PROBING', candidate.fileName, null);
    const probe = await deps.mediaProcessor.probeMedia(bin, candidate.filePath, deps.signal);
    knownDurationSec = probe.durationSec;

    const decision = decideAfterVideoProbe({
      mimeType: candidate.mimeType,
      sizeBytes: candidate.sizeBytes,
      probe,
      allowCompress: route.allowCompress,
      trimSeconds,
      planCode: deps.planCode,
    });

    if (decision.kind === 'PROBE_INVALID') {
      throw new Error('PROBE_DURATION_INVALID');
    }
    if (decision.kind === 'PENDING_OVERLENGTH') {
      await deps.preprocessStore.addPendingVideo({
        folderId: deps.folderId,
        filePath: candidate.filePath,
        fileName: candidate.fileName,
        sizeBytes: candidate.sizeBytes,
        durationSec: probe.durationSec,
        maxDurationSec: decision.maxDurationSec,
        maxMinutes: decision.maxMinutes,
      });
      return { kind: 'PENDING_DECISION' };
    }
    if (decision.kind === 'REJECT_OVERSIZE_COMPRESS_DISABLED') {
      return { kind: 'FILTER_SKIPPED', reasonZh: decision.reasonZh };
    }
    if (decision.kind === 'DIRECT_UPLOAD') {
      return makeDirect();
    }

    // COMPRESS_VIDEO
    const limits = resolvePlanMediaLimits('VIDEO', deps.planCode);
    const maxDurationSec = Math.floor((limits.durationMs ?? 180_000) / 1000);
    deps.onStage('COMPRESSING', candidate.fileName, 0);
    const res = await deps.mediaProcessor.compressVideo(bin, {
      sourcePath: candidate.filePath,
      sourceFileName: candidate.fileName,
      sourceMimeType: candidate.mimeType,
      sourceSizeBytes: candidate.sizeBytes,
      probe,
      maxBytes: limits.bytes,
      maxDurationSec,
      trimSeconds,
      onProgress: (p) => deps.onStage('COMPRESSING', candidate.fileName, p),
      signal: deps.signal,
    });

    if (res.usedOriginal) return makeDirect();
    const uploadSha256 = await computeFileSha256(res.outputPath);
    return {
      kind: 'READY',
      prepared: {
        sourceCandidate: candidate,
        sourceSha256,
        cacheKey,
        uploadFilePath: res.outputPath,
        uploadFileName: res.outputFileName,
        uploadMimeType: res.outputMimeType,
        uploadSizeBytes: res.outputSizeBytes,
        uploadSha256,
        isTempFile: true,
        trimSeconds,
        pendingId,
      },
    };
  } catch (err) {
    if (deps.signal?.aborted) {
      return { kind: 'FAILED', reasonZh: '已取消同步' };
    }
    // FR-05：原文件本身合规且非定向截取时平滑降级直传原件
    const canFallback =
      trimSeconds === null &&
      isOriginalEligibleForDirectFallback({
        mimeType: candidate.mimeType,
        sizeBytes: candidate.sizeBytes,
        durationSec: knownDurationSec,
        planCode: deps.planCode,
      });
    if (canFallback) {
      return makeDirect(`${candidate.fileName} 压缩未完成，已自动改传原件。`);
    }
    if (err instanceof DiskSpaceInsufficientError) {
      return {
        kind: 'FAILED',
        reasonZh: `本机可用磁盘空间不足，请至少预留 ${formatRequiredMb(err.requiredBytes)} 后重试。`,
      };
    }
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'OUTPUT_EXCEEDS_MAX_BYTES') {
      return { kind: 'FAILED', reasonZh: '视频画面过于复杂，压缩后仍超过上限，建议裁剪后重试' };
    }
    if (msg === 'BINARY_CHECKSUM_MISMATCH') {
      return { kind: 'FAILED', reasonZh: '压缩组件安全校验未通过，已自动清理，请重试' };
    }
    return { kind: 'FAILED', reasonZh: '压缩组件下载或处理失败，请检查网络后重试' };
  }
}

/** 清理临时产物（单文件完成/失败/取消后立即调用） */
export async function cleanupPreparedTempFile(prepared: PreparedUploadCandidate): Promise<void> {
  if (!prepared.isTempFile) return;
  await fsp.rm(prepared.uploadFilePath, { force: true }).catch(() => undefined);
}
