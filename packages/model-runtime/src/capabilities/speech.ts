import { Readable } from 'node:stream';
import {
  AppError,
  type AsrModelConfig,
  type ModelAsyncJobId,
  type TenantContext,
  type TtsModelConfig,
} from '@lingshu/shared';
import type {
  AsrAsyncSubmitRequest,
  AsrTranscribeRequest,
  AsrTranscribeResult,
  AsyncJobHandle,
  ResolvedModelCandidate,
  TtsAsyncSubmitRequest,
  TtsSynthesizeRequest,
  TtsSynthesizeResult,
} from '../types.js';
import type { PipelineDeps } from '../core/runtime-pipeline.js';
import { executeModalityWithGovernance } from '../core/modality-pipeline.js';
import { ZERO_TOKEN_USAGE } from '../domain/token-normalizer.js';
import { countTtsChars, toAsrBilledSeconds, toTtsKiloCharUnits } from '../domain/media-metering.js';
import { submitAsyncModelJob } from '../core/async-job-engine.js';
import { MEDIA_MAX_BYTES, type AsyncEngineDeps } from '../core/async-job-helpers.js';
import { fetchSafeRemoteBuffer } from '../domain/ssrf-guard.js';

const COPY_04_SYNC_LIMIT_MESSAGE = '当前音频或文本超出同步快捷处理上限，请改用异步作业接口提交。';
const MAX_SYNC_ASR_DURATION_SEC = 60;
const MAX_SYNC_ASR_BYTES = 25 * 1024 * 1024;

/** BR-09：TTS 跨渠道容灾音色保护校验（禁止在 allowVoiceFallback=false 时静默换音色） */
export function resolveTtsVoiceForCandidate(input: {
  readonly requestedVoiceId?: string;
  readonly candidate: ResolvedModelCandidate;
  readonly attemptIndex: number;
  readonly allowVoiceFallback: boolean;
}): { readonly voiceId: string; readonly voiceFallbackApplied: boolean } {
  const cfg = input.candidate.configJson as TtsModelConfig;
  if (!input.requestedVoiceId) {
    if (!cfg.defaultVoice) {
      throw AppError.of({
        code: 'VALIDATION_FAILED',
        httpStatus: 422,
        message: '该语音合成模型未配置默认音色，请显式指定 voiceId',
      });
    }
    return { voiceId: cfg.defaultVoice, voiceFallbackApplied: false };
  }

  const inCatalog = cfg.voiceCatalog.some((v) => v.id === input.requestedVoiceId);
  if (input.attemptIndex === 0) {
    if (!inCatalog && !cfg.allowCustomVoiceId) {
      throw AppError.of({
        code: 'MODEL_CAPABILITY_MISMATCH',
        httpStatus: 422,
        message: `目标语音模型不支持自定义音色：${input.requestedVoiceId}`,
      });
    }
    return { voiceId: input.requestedVoiceId, voiceFallbackApplied: false };
  }

  // 备渠道容灾（attemptIndex > 0）
  if (inCatalog) {
    return { voiceId: input.requestedVoiceId, voiceFallbackApplied: false };
  }
  if (!input.allowVoiceFallback) {
    throw AppError.of({
      code: 'MODEL_CAPABILITY_MISMATCH',
      httpStatus: 503,
      message: '主语音渠道不可用，且路由策略禁止跨渠道静默切换音色',
      retryable: false,
    });
  }
  if (!cfg.defaultVoice) {
    throw AppError.of({
      code: 'MODEL_CAPABILITY_MISMATCH',
      httpStatus: 503,
      message: '备语音模型未配置默认音色，无法回退',
      retryable: false,
    });
  }
  return { voiceId: cfg.defaultVoice, voiceFallbackApplied: true };
}

export interface SpeechCapability {
  transcribe(ctx: TenantContext, req: AsrTranscribeRequest): Promise<AsrTranscribeResult>;
  submitTranscribeJob(
    ctx: TenantContext,
    req: AsrAsyncSubmitRequest,
    retriedFromJobId?: ModelAsyncJobId,
  ): Promise<AsyncJobHandle>;
  synthesize(ctx: TenantContext, req: TtsSynthesizeRequest): Promise<TtsSynthesizeResult>;
  submitSynthesizeJob(
    ctx: TenantContext,
    req: TtsAsyncSubmitRequest,
    retriedFromJobId?: ModelAsyncJobId,
  ): Promise<AsyncJobHandle>;
}

export function createSpeechCapability(
  pipelineDeps: PipelineDeps,
  asyncDeps: AsyncEngineDeps,
): SpeechCapability {
  return {
    /** 短音频同步快捷转写（<=60s / <=25MB，走实时池不与长视频互相阻塞，BR-10） */
    async transcribe(ctx, req) {
      if (req.estimatedDurationSeconds && req.estimatedDurationSeconds > MAX_SYNC_ASR_DURATION_SEC) {
        throw AppError.of({
          code: 'VALIDATION_FAILED',
          httpStatus: 422,
          message: COPY_04_SYNC_LIMIT_MESSAGE,
        });
      }

      let audioBuffer: Buffer;
      let fileName = req.source.fileName ?? 'audio.mp3';
      let mimeType = req.source.mimeType;

      if (req.source.buffer) {
        if (req.source.buffer.byteLength > MAX_SYNC_ASR_BYTES) {
          throw AppError.of({ code: 'VALIDATION_FAILED', httpStatus: 422, message: COPY_04_SYNC_LIMIT_MESSAGE });
        }
        audioBuffer = Buffer.from(req.source.buffer);
      } else {
        let downloadUrl = req.source.signedUrl;
        if (req.source.cosFileId) {
          if (!asyncDeps.fileResolver) {
            throw AppError.of({ code: 'SYS_INTERNAL_ERROR', httpStatus: 500, message: '未配置文件解析适配器' });
          }
          const info = await asyncDeps.fileResolver.resolveFileForInference(ctx, req.source.cosFileId);
          if (info.sizeBytes > MAX_SYNC_ASR_BYTES) {
            throw AppError.of({ code: 'VALIDATION_FAILED', httpStatus: 422, message: COPY_04_SYNC_LIMIT_MESSAGE });
          }
          downloadUrl = info.signedUrl;
          mimeType = info.mimeType || mimeType;
          fileName = info.fileName ?? fileName;
        }
        if (!downloadUrl) {
          throw AppError.validation({ source: ['请提供 cosFileId、signedUrl 或音频 buffer'] });
        }
        try {
          const fetched = await fetchSafeRemoteBuffer(downloadUrl, {
            ...asyncDeps.ssrfOptions,
            maxBytes: MAX_SYNC_ASR_BYTES,
            timeoutMs: 30_000,
          });
          audioBuffer = fetched.buffer;
        } catch (err) {
          if (err instanceof AppError && err.httpStatus === 413) {
            throw AppError.of({ code: 'VALIDATION_FAILED', httpStatus: 422, message: COPY_04_SYNC_LIMIT_MESSAGE });
          }
          throw err;
        }
      }

      const estimatedSeconds = Math.max(1, Math.ceil(req.estimatedDurationSeconds ?? 15));
      const execRes = await executeModalityWithGovernance(pipelineDeps, {
        ctx,
        target: req.target,
        idempotencyKey: req.idempotencyKey,
        capabilityFamily: 'speech.asr',
        requiredCapability: 'asr',
        preferRealtimePoolForSync: true,
        redactedRequestSummary: { mimeType, bytes: audioBuffer.byteLength, estimatedSeconds },
        billingContext: req.billingContext,
        agentTrace: req.agentTrace,
        signal: req.signal,
        estimateForMode(_mode) {
          return { usage: { mode: 'FLAT_UNIT', quantity: estimatedSeconds }, rateLimitEstimatedTokens: 64 };
        },
        async executeAttempt(candidate, attemptSignal) {
          const out = await asyncDeps.asrDriver.transcribeSync({
            provider: candidate.provider,
            providerModelId: candidate.providerModelId,
            audioBuffer,
            fileName,
            mimeType,
            languageHint: req.languageHint,
            hotwords: req.hotwords,
            signal: attemptSignal,
          });
          return {
            data: out,
            tokenUsage: ZERO_TOKEN_USAGE,
            flatUnits: toAsrBilledSeconds(out.durationMs),
            responseSummary: { chars: out.text.length, segments: out.segments.length, durationMs: out.durationMs },
          };
        },
      });

      return {
        text: execRes.data.text,
        segments: execRes.data.segments,
        language: execRes.data.language,
        durationMs: execRes.data.durationMs,
        meta: execRes.meta,
        billingSummary: execRes.billingSummary,
      };
    },

    /** 长音视频异步转写提交（强制走 media_async 独立池） */
    async submitTranscribeJob(ctx, req, retriedFromJobId) {
      let audioUrl = req.source.signedUrl;
      if (req.source.cosFileId) {
        if (!asyncDeps.fileResolver) {
          throw AppError.of({ code: 'SYS_INTERNAL_ERROR', httpStatus: 500, message: '未配置文件解析适配器' });
        }
        const info = await asyncDeps.fileResolver.resolveFileForInference(ctx, req.source.cosFileId);
        audioUrl = info.signedUrl;
      }
      if (!audioUrl) {
        throw AppError.validation({ source: ['异步语音转写请提供 cosFileId 或可访问音频地址'] });
      }

      const estimatedSeconds = Math.max(1, Math.ceil(req.estimatedDurationSeconds ?? 60));
      return submitAsyncModelJob(asyncDeps, {
        ctx,
        target: req.target,
        idempotencyKey: req.idempotencyKey,
        capabilityFamily: 'speech.asr',
        requiredCapability: 'asr',
        billingContext: req.billingContext,
        agentTrace: req.agentTrace,
        bizType: req.bizType,
        bizRefId: req.bizRefId,
        retriedFromJobId,
        redactedInputSummary: {
          mimeType: req.source.mimeType,
          fileName: req.source.fileName,
          estimatedDurationSeconds: estimatedSeconds,
          enableDiarization: req.enableDiarization ?? false,
        },
        validateCandidateConfig(candidate) {
          const cfg = candidate.configJson as AsrModelConfig;
          if (estimatedSeconds > cfg.maxAsyncDurationSeconds) {
            throw AppError.of({
              code: 'MODEL_CAPABILITY_MISMATCH',
              httpStatus: 422,
              message: `音频时长超出模型最大支持上限（${cfg.maxAsyncDurationSeconds} 秒）`,
            });
          }
        },
        estimateForCandidate() {
          return { multiplierBps: 10_000, estimatedUnits: estimatedSeconds };
        },
        async submitToVendor(candidate) {
          const res = await asyncDeps.asrDriver.submitAsync({
            provider: candidate.provider,
            providerModelId: candidate.providerModelId,
            audioUrl: audioUrl!,
            languageHint: req.languageHint,
            enableDiarization: req.enableDiarization,
            hotwords: req.hotwords,
            signal: AbortSignal.timeout(30_000),
          });
          return { vendorTaskId: res.vendorTaskId, supportsWebhook: res.supportsWebhook };
        },
      });
    },

    /** 短文本同步快捷语音合成（受 maxSyncChars 限制，走实时池，支持 BR-09 音色保护） */
    async synthesize(ctx, req) {
      const format = req.format ?? 'mp3';
      const speed = req.speed ?? 1.0;
      const saveToCos = req.saveToCos ?? true;

      const execRes = await executeModalityWithGovernance(pipelineDeps, {
        ctx,
        target: req.target,
        idempotencyKey: req.idempotencyKey,
        capabilityFamily: 'speech.tts',
        requiredCapability: 'tts',
        preferRealtimePoolForSync: true,
        redactedRequestSummary: { chars: req.text.length, voiceId: req.voiceId, format, speed },
        billingContext: req.billingContext,
        agentTrace: req.agentTrace,
        signal: req.signal,
        estimateForMode(_mode, candidate) {
          const cfg = candidate.configJson as TtsModelConfig;
          const estChars = countTtsChars(req.text, cfg.charCountMode);
          return {
            usage: { mode: 'FLAT_UNIT', quantity: toTtsKiloCharUnits(estChars) },
            rateLimitEstimatedTokens: 64,
          };
        },
        async executeAttempt(candidate, attemptSignal, _report, _dims, attemptMeta) {
          const cfg = candidate.configJson as TtsModelConfig;
          const charCount = countTtsChars(req.text, cfg.charCountMode);
          if (charCount > cfg.maxSyncChars) {
            throw AppError.of({
              code: 'VALIDATION_FAILED',
              httpStatus: 422,
              message: COPY_04_SYNC_LIMIT_MESSAGE,
            });
          }
          const voiceRes = resolveTtsVoiceForCandidate({
            requestedVoiceId: req.voiceId,
            candidate,
            attemptIndex: attemptMeta?.attemptIndex ?? 0,
            allowVoiceFallback: attemptMeta?.allowVoiceFallback ?? false,
          });
          const out = await asyncDeps.ttsDriver.synthesize({
            provider: candidate.provider,
            providerModelId: candidate.providerModelId,
            text: req.text,
            voiceId: voiceRes.voiceId,
            speed,
            format,
            sampleRate: req.sampleRate,
            vendorExtras: req.vendorExtras,
            signal: attemptSignal,
          });
          const billedChars = out.upstreamBilledChars ?? charCount;
          let fileId: TtsSynthesizeResult['fileId'];
          if (saveToCos && asyncDeps.mediaStoragePort) {
            const stored = await asyncDeps.mediaStoragePort.transferFromStream(ctx, {
              bizScene: 'generated_audio',
              fileName: `tts_${Date.now()}.${format}`,
              mimeType: out.mimeType,
              stream: Readable.from([out.audioBuffer]),
              contentLength: out.audioBuffer.byteLength,
              maxSizeBytes: MEDIA_MAX_BYTES.audio,
              idempotencyKey: `tts_sync:${req.idempotencyKey}`,
            });
            fileId = stored.fileId;
          }
          return {
            data: {
              fileId,
              audioBuffer: saveToCos ? undefined : out.audioBuffer,
              mimeType: out.mimeType,
              durationMs: out.durationMs,
              billedChars,
              charCountMode: cfg.charCountMode,
              voiceId: voiceRes.voiceId,
              voiceFallbackApplied: voiceRes.voiceFallbackApplied,
            },
            tokenUsage: ZERO_TOKEN_USAGE,
            flatUnits: toTtsKiloCharUnits(billedChars),
            responseSummary: { billedChars, voiceId: voiceRes.voiceId, fileId },
          };
        },
      });

      return {
        ...execRes.data,
        meta: execRes.meta,
        billingSummary: execRes.billingSummary,
      };
    },

    /** 长文本异步语音合成提交（走 media_async 池，Worker 异步执行并转存 COS） */
    async submitSynthesizeJob(ctx, req, retriedFromJobId) {
      const format = req.format ?? 'mp3';
      const speed = req.speed ?? 1.0;

      return submitAsyncModelJob(asyncDeps, {
        ctx,
        target: req.target,
        idempotencyKey: req.idempotencyKey,
        capabilityFamily: 'speech.tts',
        requiredCapability: 'tts',
        billingContext: req.billingContext,
        agentTrace: req.agentTrace,
        bizType: req.bizType,
        bizRefId: req.bizRefId,
        retriedFromJobId,
        redactedInputSummary: {
          textPreview: req.text.slice(0, 120),
          charLength: req.text.length,
          voiceId: req.voiceId,
          format,
          speed,
        },
        deferredWorkerPayload: {
          text: req.text,
          voiceId: req.voiceId,
          speed,
          format,
          sampleRate: req.sampleRate,
          vendorExtras: req.vendorExtras,
        },
        validateCandidateConfig(candidate) {
          const cfg = candidate.configJson as TtsModelConfig;
          const billedChars = countTtsChars(req.text, cfg.charCountMode);
          if (billedChars > cfg.maxAsyncChars) {
            throw AppError.of({
              code: 'VALIDATION_FAILED',
              httpStatus: 422,
              message: `合成文本字符数超出模型最大上限（${cfg.maxAsyncChars}）`,
            });
          }
          resolveTtsVoiceForCandidate({
            requestedVoiceId: req.voiceId,
            candidate,
            attemptIndex: 0,
            allowVoiceFallback: false,
          });
        },
        estimateForCandidate(candidate) {
          const cfg = candidate.configJson as TtsModelConfig;
          const billedChars = countTtsChars(req.text, cfg.charCountMode);
          return { multiplierBps: 10_000, estimatedUnits: toTtsKiloCharUnits(billedChars) };
        },
        async submitToVendor() {
          return { vendorTaskId: null, immediateWorkerExec: true, supportsWebhook: false };
        },
      });
    },
  };
}
