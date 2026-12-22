import {
  AppError,
  type ImageGenModelConfig,
  type ModelAsyncJobId,
  type TenantContext,
  type VideoGenModelConfig,
} from '@lingshu/shared';
import { modelAsyncJobRepository, withTenantTransaction } from '@lingshu/db';
import type {
  AsyncJobHandle,
  ImageGenSubmitRequest,
  MediaImageRef,
  ModelAsyncJobSnapshot,
  VideoGenSubmitRequest,
} from '../types.js';
import {
  resolveImageMultiplierBps,
  resolveVideoMultiplierBps,
  scaleUnitsByMultiplierBps,
} from '../domain/media-metering.js';
import {
  cancelAsyncModelJob,
  submitAsyncModelJob,
} from '../core/async-job-engine.js';
import { toAsyncJobSnapshot, type AsyncEngineDeps } from '../core/async-job-helpers.js';

async function resolveImageRefUrl(
  deps: AsyncEngineDeps,
  ctx: TenantContext,
  ref: MediaImageRef,
): Promise<string> {
  if (ref.cosFileId) {
    if (!deps.fileResolver) {
      throw AppError.of({
        code: 'SYS_INTERNAL_ERROR',
        httpStatus: 500,
        message: '未配置文件解析适配器，无法读取租户 COS 图片',
      });
    }
    const resolved = await deps.fileResolver.resolveFileForInference(ctx, ref.cosFileId);
    return resolved.signedUrl;
  }
  if (ref.imageUrl) return ref.imageUrl;
  throw AppError.validation({ image: ['请提供 cosFileId 或 imageUrl'] });
}

export interface MediaCapability {
  submitImageJob(
    ctx: TenantContext,
    req: ImageGenSubmitRequest,
    retriedFromJobId?: ModelAsyncJobId,
  ): Promise<AsyncJobHandle>;
  submitVideoJob(
    ctx: TenantContext,
    req: VideoGenSubmitRequest,
    retriedFromJobId?: ModelAsyncJobId,
  ): Promise<AsyncJobHandle>;
  getJob(ctx: TenantContext, jobId: ModelAsyncJobId): Promise<ModelAsyncJobSnapshot>;
  cancelJob(ctx: TenantContext, jobId: ModelAsyncJobId): Promise<ModelAsyncJobSnapshot>;
}

export function createMediaCapability(deps: AsyncEngineDeps): MediaCapability {
  return {
    async submitImageJob(ctx, req, retriedFromJobId) {
      const n = Math.max(1, Math.trunc(req.n ?? 1));
      const quality = req.quality ?? 'standard';
      // 延迟执行载荷仅保存文件引用（cosFileId），禁止持久化预签名 URL，防止排队期间撤权/源释放绕过复验。
      const workerPayload = {
        prompt: req.prompt,
        negativePrompt: req.negativePrompt,
        referenceImages: req.referenceImages,
        maskImage: req.maskImage,
        size: req.size,
        aspectRatio: req.aspectRatio,
        quality,
        n,
        seed: req.seed,
        watermark: req.watermark ?? false,
      };

      return submitAsyncModelJob(deps, {
        ctx,
        target: req.target,
        idempotencyKey: req.idempotencyKey,
        capabilityFamily: 'media.image_gen',
        requiredCapability: req.maskImage ? 'image_edit' : 'image_gen',
        billingContext: req.billingContext,
        bizType: req.bizType,
        bizRefId: req.bizRefId,
        retriedFromJobId,
        redactedInputSummary: {
          promptPreview: req.prompt.slice(0, 120),
          size: req.size,
          aspectRatio: req.aspectRatio,
          quality,
          n,
          referenceImageCount: req.referenceImages?.length ?? 0,
        },
        deferredWorkerPayload: workerPayload,
        validateCandidateConfig(candidate) {
          const cfg = candidate.configJson as ImageGenModelConfig;
          if (n > cfg.maxImagesPerCall) {
            throw AppError.of({
              code: 'MODEL_CAPABILITY_MISMATCH',
              httpStatus: 422,
              message: `单次出图张数（${n}）超过模型上限（${cfg.maxImagesPerCall}）`,
            });
          }
          if ((req.referenceImages?.length ?? 0) > cfg.maxReferenceImages) {
            throw AppError.of({
              code: 'MODEL_CAPABILITY_MISMATCH',
              httpStatus: 422,
              message: `参考图数量超过模型上限（${cfg.maxReferenceImages}）`,
            });
          }
          if (req.size && cfg.supportedSizes.length > 0 && !cfg.supportedSizes.includes(req.size)) {
            throw AppError.of({
              code: 'MODEL_CAPABILITY_MISMATCH',
              httpStatus: 422,
              message: `目标图像模型不支持尺寸 ${req.size}`,
            });
          }
        },
        estimateForCandidate(candidate) {
          const cfg = candidate.configJson as ImageGenModelConfig;
          const multiplierBps = resolveImageMultiplierBps(cfg, quality);
          return { multiplierBps, estimatedUnits: scaleUnitsByMultiplierBps(n, multiplierBps) };
        },
        async submitToVendor(candidate, webhookUrl) {
          // D2 方案 A：image_openai 延迟至 Worker 执行，避免阻塞 API 线程；参考图由 Worker 消费前现签复验
          if (candidate.provider.protocol === 'image_openai') {
            return { vendorTaskId: null, immediateWorkerExec: true, supportsWebhook: false };
          }
          const referenceImageUrls = req.referenceImages?.length
            ? await Promise.all(req.referenceImages.map((r) => resolveImageRefUrl(deps, ctx, r)))
            : undefined;
          const maskImageUrl = req.maskImage ? await resolveImageRefUrl(deps, ctx, req.maskImage) : undefined;
          const res = await deps.imageDriver.submitAsync({
            provider: candidate.provider,
            providerModelId: candidate.providerModelId,
            prompt: req.prompt,
            negativePrompt: req.negativePrompt,
            referenceImageUrls,
            maskImageUrl,
            size: req.size,
            aspectRatio: req.aspectRatio,
            quality,
            n,
            seed: req.seed,
            watermark: req.watermark ?? false,
            webhookUrl,
            signal: AbortSignal.timeout(30_000),
          });
          return { vendorTaskId: res.vendorTaskId, supportsWebhook: res.supportsWebhook };
        },
      });
    },

    async submitVideoJob(ctx, req, retriedFromJobId) {
      const firstFrameUrl = req.firstFrame ? await resolveImageRefUrl(deps, ctx, req.firstFrame) : undefined;
      const lastFrameUrl = req.lastFrame ? await resolveImageRefUrl(deps, ctx, req.lastFrame) : undefined;
      const referenceImageUrls = req.referenceImages?.length
        ? await Promise.all(req.referenceImages.map((r) => resolveImageRefUrl(deps, ctx, r)))
        : undefined;
      const resolution = req.resolution ?? '720p';
      const generateAudio = req.generateAudio ?? false;

      return submitAsyncModelJob(deps, {
        ctx,
        target: req.target,
        idempotencyKey: req.idempotencyKey,
        capabilityFamily: 'media.video_gen',
        requiredCapability: 'video_gen',
        billingContext: req.billingContext,
        bizType: req.bizType,
        bizRefId: req.bizRefId,
        retriedFromJobId,
        redactedInputSummary: {
          promptPreview: req.prompt.slice(0, 120),
          resolution,
          durationSeconds: req.durationSeconds ?? 5,
          aspectRatio: req.aspectRatio,
          generateAudio,
          hasFirstFrame: Boolean(firstFrameUrl),
          hasLastFrame: Boolean(lastFrameUrl),
        },
        validateCandidateConfig(candidate) {
          const cfg = candidate.configJson as VideoGenModelConfig;
          if (!cfg.supportedResolutions.includes(resolution)) {
            throw AppError.of({
              code: 'MODEL_CAPABILITY_MISMATCH',
              httpStatus: 422,
              message: `目标视频模型不支持分辨率 ${resolution}`,
            });
          }
          const dur = req.durationSeconds ?? cfg.supportedDurations[0] ?? 5;
          if (!cfg.supportedDurations.includes(dur)) {
            throw AppError.of({
              code: 'MODEL_CAPABILITY_MISMATCH',
              httpStatus: 422,
              message: `目标视频模型不支持时长 ${dur} 秒`,
            });
          }
          if (generateAudio && !cfg.supportsAudio) {
            throw AppError.of({
              code: 'MODEL_CAPABILITY_MISMATCH',
              httpStatus: 422,
              message: '目标视频模型不支持原生音画同步（音效）',
            });
          }
          if (lastFrameUrl && !cfg.supportsLastFrame) {
            throw AppError.of({
              code: 'MODEL_CAPABILITY_MISMATCH',
              httpStatus: 422,
              message: '目标视频模型不支持尾帧控制',
            });
          }
        },
        estimateForCandidate(candidate) {
          const cfg = candidate.configJson as VideoGenModelConfig;
          const durationSeconds = req.durationSeconds ?? cfg.supportedDurations[0] ?? 5;
          const multiplierBps = resolveVideoMultiplierBps(cfg, resolution, generateAudio);
          return {
            multiplierBps,
            estimatedUnits: scaleUnitsByMultiplierBps(durationSeconds, multiplierBps),
          };
        },
        async submitToVendor(candidate, webhookUrl) {
          const cfg = candidate.configJson as VideoGenModelConfig;
          const durationSeconds = req.durationSeconds ?? cfg.supportedDurations[0] ?? 5;
          const res = await deps.videoDriver.submitAsync({
            provider: candidate.provider,
            providerModelId: candidate.providerModelId,
            prompt: req.prompt,
            firstFrameUrl,
            lastFrameUrl,
            referenceImageUrls,
            durationSeconds,
            resolution,
            aspectRatio: req.aspectRatio,
            generateAudio,
            seed: req.seed,
            watermark: req.watermark ?? false,
            webhookUrl,
            signal: AbortSignal.timeout(30_000),
          });
          return { vendorTaskId: res.vendorTaskId, supportsWebhook: res.supportsWebhook };
        },
      });
    },

    async getJob(ctx, jobId) {
      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        modelAsyncJobRepository.findById(tx, ctx.tenantId, jobId),
      );
      if (!row) {
        throw AppError.of({
          code: 'MODEL_ASYNC_JOB_NOT_FOUND',
          httpStatus: 404,
          message: '异步模型作业不存在',
        });
      }
      return toAsyncJobSnapshot(row);
    },

    async cancelJob(ctx, jobId) {
      return cancelAsyncModelJob(deps, ctx, jobId);
    },
  };
}
