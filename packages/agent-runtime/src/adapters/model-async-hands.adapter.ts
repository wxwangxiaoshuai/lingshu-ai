import { agentLedgerRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import type {
  AsrAudioSource,
  MediaImageRef,
  ModelRuntimeClient,
} from '@lingshu/model-runtime';
import {
  AppError,
  SYSTEM_ROUTING_PROFILE_KEYS,
  type AgentLedgerEntryId,
  type HandsExecutionStatus,
  type Logger,
  type ModelAsyncJobId,
  type TenantContext,
} from '@lingshu/shared';
import type { HandsDispatchPort } from '../ports/hands-dispatch.port.js';

export const AGENT_HANDS_BIZ_TYPE = 'AGENT_HANDS_EXECUTION' as const;

/** 按模态对齐 model-runtime 真实异步超时上限（video/asr 为 30 分钟，image/tts 为 15 分钟） */
const HANDS_TIMEOUT_BY_MEDIA_KIND: Readonly<Record<string, number>> = {
  video: 1_800_000,
  asr: 1_800_000,
  image: 900_000,
  tts: 900_000,
};

export interface ModelAsyncHandsAdapterDeps {
  readonly db: LingShuDb;
  readonly modelRuntime: ModelRuntimeClient;
  readonly logger?: Logger;
}

function mapModelJobStatusToHandsStatus(status: string): HandsExecutionStatus {
  switch (status) {
    case 'QUEUED':
    case 'PENDING':
      return 'ACCEPTED';
    case 'RUNNING':
    case 'TRANSFERRING':
      return 'RUNNING';
    case 'SUCCEEDED':
      return 'COMPLETED';
    case 'CANCELLED':
      return 'CANCELLED';
    default:
      return 'FAILED';
  }
}

/**
 * Brain-Hands 异步模型作业适配器（D5 / FR-04 / D8）：
 * - dispatchExecution 支持 image / video / asr / tts 四类异步模型作业并透传完整可选参数；
 * - 按模态返回真实 timeoutMs，对齐 model-runtime 超时上限；
 * - model_async_jobs 自身托管 hold_id，因此返回 billingHoldId: null，杜绝与 AGENT_WAIT_DEADLINE_SWEEP 交叉释放；
 * - cancelExecution 区分 404（MODEL_ASYNC_JOB_NOT_FOUND -> CANCELLED）与瞬时网络异常（UNREACHABLE）。
 */
export function createModelAsyncHandsAdapter(deps: ModelAsyncHandsAdapterDeps): HandsDispatchPort {
  async function resolveModelJobId(
    ctx: TenantContext,
    executionId: AgentLedgerEntryId,
  ): Promise<ModelAsyncJobId | null> {
    const entry = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      agentLedgerRepository.findById(tx, ctx.tenantId, executionId),
    );
    const jobId = entry?.evidenceRefsJson?.['modelAsyncJobId'] ?? entry?.evidenceRefsJson?.['externalJobId'];
    return typeof jobId === 'string' && jobId.length > 0 ? (jobId as ModelAsyncJobId) : null;
  }

  return {
    channel: 'MODEL_ASYNC',

    async dispatchExecution(ctx, req) {
      const kind = typeof req.args['mediaKind'] === 'string' ? req.args['mediaKind'] : 'image';
      const timeoutMs = HANDS_TIMEOUT_BY_MEDIA_KIND[kind] ?? req.timeoutMs;
      const customProfile = typeof req.args['profileKey'] === 'string' ? req.args['profileKey'] : undefined;

      let handle: { readonly jobId: ModelAsyncJobId };

      if (kind === 'video') {
        const prompt = typeof req.args['prompt'] === 'string' ? req.args['prompt'] : '';
        if (!prompt.trim()) {
          throw AppError.validation({ prompt: ['异步视频生成任务缺少 prompt 参数'] });
        }
        handle = await deps.modelRuntime.media.submitVideoJob(ctx, {
          target: { mode: 'profile', profileKey: customProfile ?? SYSTEM_ROUTING_PROFILE_KEYS.MEDIA_VIDEO_GEN },
          idempotencyKey: req.executionId,
          prompt,
          ...(req.args['firstFrame'] ? { firstFrame: req.args['firstFrame'] as MediaImageRef } : {}),
          ...(req.args['lastFrame'] ? { lastFrame: req.args['lastFrame'] as MediaImageRef } : {}),
          ...(Array.isArray(req.args['referenceImages'])
            ? { referenceImages: req.args['referenceImages'] as readonly MediaImageRef[] }
            : {}),
          ...(typeof req.args['durationSeconds'] === 'number'
            ? { durationSeconds: req.args['durationSeconds'] }
            : {}),
          ...(typeof req.args['resolution'] === 'string'
            ? { resolution: req.args['resolution'] as '480p' | '720p' | '1080p' }
            : {}),
          ...(typeof req.args['aspectRatio'] === 'string'
            ? { aspectRatio: req.args['aspectRatio'] as '16:9' | '9:16' | '1:1' | '4:3' | '3:4' }
            : {}),
          ...(typeof req.args['generateAudio'] === 'boolean'
            ? { generateAudio: req.args['generateAudio'] }
            : {}),
          ...(typeof req.args['seed'] === 'number' ? { seed: req.args['seed'] } : {}),
          ...(typeof req.args['watermark'] === 'boolean' ? { watermark: req.args['watermark'] } : {}),
          bizType: AGENT_HANDS_BIZ_TYPE,
          bizRefId: req.executionId,
        });
      } else if (kind === 'asr') {
        const source = req.args['source'] as AsrAudioSource | undefined;
        if (!source || typeof source !== 'object' || !source.mimeType) {
          throw AppError.validation({ source: ['异步语音转写任务缺少合法的音频 source 参数'] });
        }
        handle = await deps.modelRuntime.speech.submitTranscribeJob(ctx, {
          target: { mode: 'profile', profileKey: customProfile ?? SYSTEM_ROUTING_PROFILE_KEYS.SPEECH_ASR },
          idempotencyKey: req.executionId,
          source,
          ...(typeof req.args['languageHint'] === 'string' ? { languageHint: req.args['languageHint'] } : {}),
          ...(typeof req.args['enableDiarization'] === 'boolean'
            ? { enableDiarization: req.args['enableDiarization'] }
            : {}),
          ...(Array.isArray(req.args['hotwords']) ? { hotwords: req.args['hotwords'] as string[] } : {}),
          ...(typeof req.args['estimatedDurationSeconds'] === 'number'
            ? { estimatedDurationSeconds: req.args['estimatedDurationSeconds'] }
            : {}),
          bizType: AGENT_HANDS_BIZ_TYPE,
          bizRefId: req.executionId,
        });
      } else if (kind === 'tts') {
        const text = typeof req.args['text'] === 'string' ? req.args['text'] : '';
        if (!text.trim()) {
          throw AppError.validation({ text: ['异步语音合成任务缺少 text 参数'] });
        }
        handle = await deps.modelRuntime.speech.submitSynthesizeJob(ctx, {
          target: { mode: 'profile', profileKey: customProfile ?? SYSTEM_ROUTING_PROFILE_KEYS.SPEECH_TTS },
          idempotencyKey: req.executionId,
          text,
          ...(typeof req.args['voiceId'] === 'string' ? { voiceId: req.args['voiceId'] } : {}),
          ...(typeof req.args['speed'] === 'number' ? { speed: req.args['speed'] } : {}),
          ...(typeof req.args['format'] === 'string'
            ? { format: req.args['format'] as 'mp3' | 'wav' | 'pcm' | 'opus' | 'aac' | 'flac' }
            : {}),
          bizType: AGENT_HANDS_BIZ_TYPE,
          bizRefId: req.executionId,
        });
      } else {
        const prompt = typeof req.args['prompt'] === 'string' ? req.args['prompt'] : '';
        if (!prompt.trim()) {
          throw AppError.validation({ prompt: ['异步图像生成任务缺少 prompt 参数'] });
        }
        handle = await deps.modelRuntime.media.submitImageJob(ctx, {
          target: { mode: 'profile', profileKey: customProfile ?? SYSTEM_ROUTING_PROFILE_KEYS.MEDIA_IMAGE_GEN },
          idempotencyKey: req.executionId,
          prompt,
          ...(typeof req.args['negativePrompt'] === 'string'
            ? { negativePrompt: req.args['negativePrompt'] }
            : {}),
          ...(Array.isArray(req.args['referenceImages'])
            ? { referenceImages: req.args['referenceImages'] as readonly MediaImageRef[] }
            : {}),
          ...(req.args['maskImage'] ? { maskImage: req.args['maskImage'] as MediaImageRef } : {}),
          ...(typeof req.args['aspectRatio'] === 'string'
            ? { aspectRatio: req.args['aspectRatio'] as '1:1' | '16:9' | '9:16' | '4:3' | '3:4' }
            : {}),
          ...(typeof req.args['size'] === 'string' ? { size: req.args['size'] } : {}),
          ...(typeof req.args['quality'] === 'string'
            ? { quality: req.args['quality'] as 'standard' | 'hd' | 'ultra' }
            : {}),
          ...(typeof req.args['n'] === 'number' ? { n: req.args['n'] } : {}),
          ...(typeof req.args['seed'] === 'number' ? { seed: req.args['seed'] } : {}),
          ...(typeof req.args['watermark'] === 'boolean' ? { watermark: req.args['watermark'] } : {}),
          bizType: AGENT_HANDS_BIZ_TYPE,
          bizRefId: req.executionId,
        });
      }

      return {
        status: 'ACCEPTED',
        externalJobId: handle.jobId,
        // model_async_jobs 自托管计费 Hold，账本 billingHoldId 显式置 null（D5）
        billingHoldId: null,
        timeoutMs,
        evidenceRefs: { modelAsyncJobId: handle.jobId },
      };
    },

    async queryExecution(ctx, executionId) {
      const jobId = await resolveModelJobId(ctx, executionId);
      if (!jobId) return { status: 'NOT_FOUND' };
      const snap = await deps.modelRuntime.media.getJob(ctx, jobId);
      const mapped = mapModelJobStatusToHandsStatus(snap.status);
      return {
        status: mapped,
        ...(mapped === 'COMPLETED'
          ? {
              output: JSON.stringify({
                jobId,
                outputFiles: snap.outputFiles,
                ...(snap.result !== undefined ? { result: snap.result } : {}),
              }),
            }
          : {}),
        ...(snap.errorCode ? { errorCode: snap.errorCode } : {}),
        evidenceRefs: { modelAsyncJobId: jobId, outputFiles: snap.outputFiles },
      };
    },

    async cancelExecution(ctx, executionId) {
      const jobId = await resolveModelJobId(ctx, executionId);
      if (!jobId) return { status: 'UNREACHABLE' };
      try {
        const snap = await deps.modelRuntime.media.cancelJob(ctx, jobId);
        if (snap.status === 'SUCCEEDED') {
          return {
            status: 'ALREADY_COMPLETED',
            output: JSON.stringify({
              jobId,
              outputFiles: snap.outputFiles,
              ...(snap.result !== undefined ? { result: snap.result } : {}),
            }),
          };
        }
        if (snap.status === 'CANCELLED' || snap.status === 'FAILED' || snap.status === 'TIMEOUT') {
          return { status: 'CANCELLED' };
        }
        return { status: 'CANCELLING' };
      } catch (err) {
        if (err instanceof AppError && (err.code === 'MODEL_ASYNC_JOB_NOT_FOUND' || err.httpStatus === 404)) {
          deps.logger?.warn(
            { traceId: ctx.traceId, tenantId: ctx.tenantId, executionId, jobId },
            '异步模型作业不存在（404），按已取消处理',
          );
          return { status: 'CANCELLED' };
        }
        return { status: 'UNREACHABLE' };
      }
    },
  };
}
