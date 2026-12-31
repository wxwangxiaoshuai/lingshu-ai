import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  VIRAL_BGM_MANIFEST,
  type HoldId,
  type Logger,
  type TenantContext,
  type TenantId,
  type ViralDraftId,
  type ViralRenderJobId,
  type ViralStoryboardSegment,
  type ViralVideoPack,
} from '@lingshu/shared';
import { viralRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import { computeAudioTrackHash } from '@lingshu/core-domains/viral';

const execFileAsync = promisify(execFile);

export class ViralRenderCancelledError extends Error {
  constructor() {
    super('VIRAL_RENDER_CANCELLED');
  }
}

export interface ViralVideoRenderPayload {
  readonly tenantId: TenantId;
  readonly renderJobId: ViralRenderJobId;
  readonly draftId: ViralDraftId;
  readonly draftVersion: number;
  readonly holdId: HoldId | null;
  readonly ctx: TenantContext;
}

export interface ViralVideoRenderDeps {
  readonly db: LingShuDb;
  readonly logger: Logger;
  readonly ffmpegTimeoutMs?: number;
  readonly cos: {
    downloadToFile(fileIdOrKey: string, destPath: string): Promise<string>;
    uploadVideoStream(tenantId: TenantId, localPath: string): Promise<string>;
    deleteBestEffort(tenantId: TenantId, fileId: string): Promise<void>;
    exists?(cosKey: string): Promise<boolean>;
  };
  readonly speech: {
    synthesize(
      ctx: TenantContext,
      input: {
        readonly target: { readonly mode: 'profile'; readonly profileKey: 'speech.tts' };
        readonly idempotencyKey: string;
        readonly text: string;
        readonly voiceId: string;
        readonly saveToCos: true;
        readonly billingContext:
          | {
              readonly mode: 'AGGREGATE_TO_PARENT';
              readonly parentBizKey: string;
              readonly parentHoldId: HoldId;
            }
          | {
              readonly mode: 'PLATFORM_WAIVED';
              readonly reason: string;
            };
      },
    ): Promise<{
      readonly fileId?: string;
      readonly durationMs?: number;
      readonly voiceFallbackApplied?: boolean;
      readonly meta: { readonly invocationId: string; readonly modelKey: string };
      readonly billingSummary?: { readonly points: number; readonly costCnyMicros: number };
    }>;
  };
  readonly metering: {
    settleAggregatedCommit(
      ctx: TenantContext,
      input: {
        readonly holdId: HoldId;
        readonly actualPoints: number;
        readonly costCnyMicros: number;
        readonly breakdown: ReadonlyArray<{
          readonly invocationId: string;
          readonly modelKey: string;
          readonly capabilityFamily: string;
          readonly points: number;
          readonly costCnyMicros: number;
        }>;
        readonly meta?: Record<string, unknown>;
      },
    ): Promise<void>;
    releaseHold(
      ctx: TenantContext,
      input: { readonly holdId: HoldId; readonly failureReason: string; readonly forceCancel?: boolean },
    ): Promise<void>;
  };
  /** 可注入替换（用于集成测试无 FFmpeg 场景或压测），默认走真实沙箱 FFmpeg/ffprobe */
  readonly runFfmpeg?: (args: readonly string[], timeoutMs: number) => Promise<void>;
  readonly probeLocalFile?: (localPath: string) => Promise<{
    readonly width: number;
    readonly height: number;
    readonly durationMs: number;
  }>;
}

async function defaultProbeLocalFile(localPath: string): Promise<{
  readonly width: number;
  readonly height: number;
  readonly durationMs: number;
}> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', localPath],
    { timeout: 15_000 },
  );
  const parsed = JSON.parse(stdout) as {
    streams?: Array<{ width?: number; height?: number }>;
    format?: { duration?: string };
  };
  const videoStream = parsed.streams?.find((s) => typeof s.width === 'number' && typeof s.height === 'number');
  const durationSec = Number(parsed.format?.duration ?? 0);
  return {
    width: videoStream?.width ?? 0,
    height: videoStream?.height ?? 0,
    durationMs: Math.round(durationSec * 1000),
  };
}

async function defaultRunSandboxedFfmpeg(args: readonly string[], timeoutMs: number): Promise<void> {
  await execFileAsync(
    'ffmpeg',
    ['-y', '-protocol_whitelist', 'file', '-threads', '1', '-max_alloc', '134217728', ...args],
    { timeout: timeoutMs, killSignal: 'SIGKILL' },
  );
}

async function mapWithBoundedConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function runNext(): Promise<void> {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => runNext()));
  return results;
}

/**
 * 931 零时间轴轻量短视频自动成片处理器（独立队列 viral_media_render, concurrency: 2）：
 * - 严格对齐 P0-1 / P1-4 / P1-7 / R2-P1-5；
 * - 批量查音轨缓存 -> 有界并发 3 调 977 TTS（AGGREGATE_TO_PARENT）-> 容灾音色禁写缓存；
 * - 全命中缓存传 actualPoints: 0 走 RELEASED_ZERO_USAGE 零扣分；
 * - 产物落库与聚合结算解耦，结算超时留待 viral.settlement-recovery 补结，绝不丢产物或误释冻。
 */
export async function executeViralVideoRenderJob(
  deps: ViralVideoRenderDeps,
  job: ViralVideoRenderPayload,
): Promise<void> {
  const workDir = path.join(os.tmpdir(), 'lingshu-viral', job.renderJobId);
  await fs.mkdir(workDir, { recursive: true });
  const probeFile = deps.probeLocalFile ?? defaultProbeLocalFile;
  const runFfmpeg = deps.runFfmpeg ?? defaultRunSandboxedFfmpeg;
  const timeoutMs = deps.ffmpegTimeoutMs ?? 180_000;

  let holdId = job.holdId;
  let persistedForSettlement = false;

  try {
    const initial = await withTenantTransaction(deps.db, job.tenantId, async (tx) => {
      const [draft, renderJob] = await Promise.all([
        viralRepository.findDraftById(tx, job.tenantId, job.draftId),
        viralRepository.findRenderJobById(tx, job.tenantId, job.renderJobId),
      ]);
      if (renderJob && renderJob.status === 'QUEUED') {
        await viralRepository.updateRenderJob(tx, job.tenantId, job.renderJobId, {
          status: 'RUNNING',
          startedAt: new Date(),
        });
      }
      return { draft, renderJob };
    });

    const { draft, renderJob } = initial;
    // 终态幂等守卫：SUCCEEDED/FAILED 的 Hold 已结算或已释放，重复投递（补入队竞态、stall 重投）
    // 绝不能再次渲染、回退终态或对已结算 Hold 二次动作
    if (renderJob && (renderJob.status === 'SUCCEEDED' || renderJob.status === 'FAILED')) {
      deps.logger.warn(
        { tenantId: job.tenantId, renderJobId: job.renderJobId, status: renderJob.status },
        '追爆渲染任务已处于终态，忽略重复投递',
      );
      return;
    }
    if (!draft || !renderJob || renderJob.status === 'CANCELLED' || draft.version !== job.draftVersion) {
      const hadHold = Boolean(holdId);
      if (holdId) {
        await deps.metering.releaseHold(job.ctx, {
          holdId,
          failureReason: 'DRAFT_SUPERSEDED_OR_CANCELLED',
          forceCancel: true,
        });
        holdId = null;
      }
      if (renderJob && renderJob.status !== 'CANCELLED') {
        await withTenantTransaction(deps.db, job.tenantId, (tx) =>
          viralRepository.updateRenderJob(tx, job.tenantId, job.renderJobId, {
            status: 'CANCELLED',
            settlementStatus: hadHold ? 'RELEASED' : 'SETTLED',
            errorCode: 'DRAFT_SUPERSEDED_OR_CANCELLED',
            errorMessage: '草稿已变更或已失效，已取消本次渲染任务',
            finishedAt: new Date(),
          }),
        );
      }
      return;
    }

    // 平台承担（holdId === null）允许跳过预冻结；TTS 子调用改走 PLATFORM_WAIVED 仅记 COGS 不扣费

    const storyboard = (draft.storyboardJson ?? []) as unknown as ViralStoryboardSegment[];
    const videoPack = (draft.videoPackJson ?? {}) as Partial<ViralVideoPack>;
    const voiceId = videoPack.voiceId ?? 'voice_female_warm';

    // 1. 单次批量查 viral_audio_tracks 缓存（宪章第 11 条）
    const hashedSegments = storyboard.map((seg) => ({
      seg,
      audioHash: computeAudioTrackHash(seg.spokenText, voiceId),
    }));
    const cachedRows = await withTenantTransaction(deps.db, job.tenantId, (tx) =>
      viralRepository.findAudioTracksByHashes(
        tx,
        job.tenantId,
        hashedSegments.map((h) => h.audioHash),
      ),
    );
    const cachedMap = new Map(cachedRows.map((r) => [r.audioHash, r]));

    const breakdown: Array<{
      invocationId: string;
      modelKey: string;
      capabilityFamily: string;
      points: number;
      costCnyMicros: number;
    }> = [];
    let reusedTtsCount = 0;
    let synthesizedTtsCount = 0;

    // 2. 有界并发（3）获取或合成音频轨
    const audioFiles = await mapWithBoundedConcurrency(hashedSegments, 3, async ({ seg, audioHash }) => {
      const currentJob = await withTenantTransaction(deps.db, job.tenantId, (tx) =>
        viralRepository.findRenderJobById(tx, job.tenantId, job.renderJobId),
      );
      if (!currentJob || currentJob.status === 'CANCELLED') {
        throw new ViralRenderCancelledError();
      }
      const cached = cachedMap.get(audioHash);
      if (cached) {
        reusedTtsCount += 1;
        const localPath = await deps.cos.downloadToFile(
          cached.cosFileId,
          path.join(workDir, `${seg.segmentId}.mp3`),
        );
        return { segmentId: seg.segmentId, localPath, durationMs: cached.durationMs };
      }

      synthesizedTtsCount += 1;
      const tts = await deps.speech.synthesize(job.ctx, {
        target: { mode: 'profile', profileKey: 'speech.tts' },
        idempotencyKey: `viral_tts:${job.renderJobId}:${seg.segmentId}`,
        text: seg.spokenText,
        voiceId,
        saveToCos: true,
        billingContext: holdId
          ? {
              mode: 'AGGREGATE_TO_PARENT',
              parentBizKey: `viral_render:${job.renderJobId}`,
              parentHoldId: holdId,
            }
          : {
              mode: 'PLATFORM_WAIVED',
              reason: 'VIRAL_VIDEO_RENDER_PLATFORM_ABSORBED',
            },
      });
      if (!tts.fileId) throw new Error('TTS_FILE_ID_MISSING');

      const localPath = await deps.cos.downloadToFile(tts.fileId, path.join(workDir, `${seg.segmentId}.mp3`));
      // R2-P1-5：durationMs 可选时经 ffprobeLocalFile 回填精确时长
      const durationMs = tts.durationMs ?? (await probeFile(localPath)).durationMs;

      // 容灾音色禁写缓存防污染；ON CONFLICT DO NOTHING 防并发 COS 孤儿
      if (!tts.voiceFallbackApplied) {
        const inserted = await withTenantTransaction(deps.db, job.tenantId, (tx) =>
          viralRepository.insertAudioTrackIfAbsent(tx, job.tenantId, {
            audioHash,
            voiceId,
            cosFileId: tts.fileId!,
            durationMs,
          }),
        );
        if (!inserted) {
          void deps.cos.deleteBestEffort(job.tenantId, tts.fileId);
        }
      }
      if (tts.billingSummary) {
        breakdown.push({
          invocationId: tts.meta.invocationId,
          modelKey: tts.meta.modelKey,
          capabilityFamily: 'speech.tts',
          points: tts.billingSummary.points,
          costCnyMicros: tts.billingSummary.costCnyMicros,
        });
      }
      return { segmentId: seg.segmentId, localPath, durationMs };
    });

    // 3. 检测内置 BGM 是否存在（缺失则优雅降级静音并记录告警，R5）
    const bgmEntry = VIRAL_BGM_MANIFEST.find((b) => b.id === (videoPack.bgmId ?? 'bgm_none'));
    let bgmLocalPath: string | null = null;
    if (bgmEntry?.cosKey) {
      const exists = deps.cos.exists ? await deps.cos.exists(bgmEntry.cosKey) : true;
      if (exists) {
        bgmLocalPath = await deps.cos.downloadToFile(bgmEntry.cosKey, path.join(workDir, 'bgm.mp3'));
      } else {
        deps.logger.warn({ tenantId: job.tenantId, bgmId: bgmEntry.id }, '平台 BGM 缺失，自动降级静音合成');
      }
    }

    // 4. 执行沙箱 FFmpeg 渲染（输出 1080x1920 9:16，多段音频 concat 拼接 + 可选 BGM 混音，不足 15s 尾帧补齐，P1-9）
    const outputMp4 = path.join(workDir, 'output.mp4');
    const totalAudioSec = Math.max(15, Math.min(60, Math.ceil(audioFiles.reduce((s, a) => s + a.durationMs, 0) / 1000)));
    let mergedAudioPath: string | null = null;
    if (audioFiles.length === 1) {
      mergedAudioPath = audioFiles[0]!.localPath;
    } else if (audioFiles.length > 1) {
      const concatListPath = path.join(workDir, 'audio-concat.txt');
      const concatManifest = audioFiles.map((a) => `file '${a.localPath.replace(/'/g, "'\\''")}'`).join('\n');
      await fs.writeFile(concatListPath, concatManifest, 'utf8');
      mergedAudioPath = path.join(workDir, 'merged-voice.mp3');
      await runFfmpeg(['-f', 'concat', '-safe', '0', '-i', concatListPath, '-c', 'copy', mergedAudioPath], timeoutMs);
    }

    const ffmpegArgs: string[] = [
      '-f', 'lavfi', '-i', `color=c=0x0F172A:s=1080x1920:d=${totalAudioSec}`,
    ];
    if (mergedAudioPath) {
      ffmpegArgs.push('-i', mergedAudioPath);
    }
    if (bgmLocalPath) {
      ffmpegArgs.push('-i', bgmLocalPath);
    }
    if (mergedAudioPath && bgmLocalPath) {
      ffmpegArgs.push(
        '-filter_complex', '[1:a]volume=1.0[v];[2:a]volume=0.2[b];[v][b]amix=inputs=2:duration=first[aout]',
        '-map', '0:v', '-map', '[aout]',
      );
    } else if (mergedAudioPath) {
      ffmpegArgs.push('-map', '0:v', '-map', '1:a');
    } else if (bgmLocalPath) {
      ffmpegArgs.push('-map', '0:v', '-map', '1:a');
    }
    ffmpegArgs.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', outputMp4);
    await runFfmpeg(ffmpegArgs, timeoutMs);

    const probe = await probeFile(outputMp4);
    const durationSec = probe.durationMs / 1000;
    if (probe.width !== 1080 || probe.height !== 1920 || durationSec < 15 || durationSec > 60) {
      throw new Error(`RENDER_SPEC_MISMATCH:${probe.width}x${probe.height}@${durationSec.toFixed(1)}s`);
    }

    const videoFileId = await deps.cos.uploadVideoStream(job.tenantId, outputMp4);
    const actualPoints = breakdown.reduce((sum, item) => sum + item.points, 0);
    const costCnyMicros = breakdown.reduce((sum, item) => sum + item.costCnyMicros, 0);
    const settlementPayload = {
      holdId: holdId!,
      actualPoints,
      costCnyMicros,
      breakdown,
      meta: { renderJobId: job.renderJobId, reusedTtsCount, synthesizedTtsCount },
    };

    // 5. 先落库产物与待结算载荷（乐观锁 WHERE version = draftVersion），与聚合结算解耦（P0-1）
    await withTenantTransaction(deps.db, job.tenantId, async (tx) => {
      await viralRepository.updateRenderJob(tx, job.tenantId, job.renderJobId, {
        status: 'SUCCEEDED',
        reusedTtsCount,
        synthesizedTtsCount,
        outputVideoFileId: videoFileId,
        durationMs: probe.durationMs,
        settlementStatus: holdId ? 'PENDING' : 'SETTLED',
        settlementPayloadJson: holdId ? (settlementPayload as unknown as Record<string, unknown>) : null,
        finishedAt: new Date(),
      });
      await viralRepository.updateDraftWithVersion(tx, job.tenantId, job.draftId, job.draftVersion, {
        renderedVideoFileId: videoFileId,
        renderedForVersion: job.draftVersion,
      });
    });
    persistedForSettlement = true;

    // 6. 产物落库后幂等结算；若此处超时失败绝不回滚产物或误释冻，交由 viral.settlement-recovery 补结
    if (holdId) {
      await deps.metering.settleAggregatedCommit(job.ctx, settlementPayload);
      await withTenantTransaction(deps.db, job.tenantId, (tx) =>
        viralRepository.updateRenderJob(tx, job.tenantId, job.renderJobId, { settlementStatus: 'SETTLED' }),
      );
      holdId = null;
    }
  } catch (err) {
    if (!persistedForSettlement) {
      const isCancelled = err instanceof ViralRenderCancelledError;
      if (holdId) {
        await deps.metering.releaseHold(job.ctx, {
          holdId,
          failureReason: isCancelled ? 'RENDER_CANCELLED' : 'RENDER_FAILED',
          forceCancel: isCancelled,
        });
      }
      await withTenantTransaction(deps.db, job.tenantId, (tx) =>
        viralRepository.updateRenderJob(tx, job.tenantId, job.renderJobId, {
          status: isCancelled ? 'CANCELLED' : 'FAILED',
          settlementStatus: holdId ? 'RELEASED' : 'SETTLED',
          errorCode: isCancelled ? 'RENDER_CANCELLED' : 'RENDER_FAILED',
          errorMessage: err instanceof Error ? err.message.slice(0, 240) : '渲染失败',
          finishedAt: new Date(),
        }),
      );
    }
    throw err;
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}
