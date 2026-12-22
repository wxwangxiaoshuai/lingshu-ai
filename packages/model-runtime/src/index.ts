import type { Redis } from 'ioredis';
import {
  AppError,
  SYSTEM_ROUTING_PROFILE_KEYS,
  createLogger,
  type ModelAsyncJobId,
  type ModelTarget,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import { modelAsyncJobRepository, withPlatformAdminTransaction, type LingShuDb } from '@lingshu/db';
import { createRedisLock, type DistributedLockPort } from '@lingshu/redis';
import type {
  AsyncJobHandle,
  ModelAsyncQueuePort,
  ModelBillingPort,
  ModelFileResolverPort,
  ModelInputGuardPort,
  ModelMediaStoragePort,
  ModelRuntimeClient,
  ModerationCheckRequest,
  ModerationCheckResult,
  ProtocolExecutor,
} from './types.js';
import type { ComplexityRouterPort } from './domain/tier-router.js';
import type { SsrfGuardOptions } from './domain/ssrf-guard.js';
import { createModelConfigCache, type ModelConfigCache } from './infra/config-cache.js';
import { createRedisRateLimiter, type ModelRateLimiter } from './infra/redis-rate-limiter.js';
import { createRedisCircuitBreaker, type ModelCircuitBreaker } from './infra/redis-circuit-breaker.js';
import { createRedisStickyStore } from './infra/redis-sticky-store.js';
import { createJevComplexityRouter } from './domain/jev-complexity-router.js';
import { sweepModelDrifts } from './core/drift-sweep.js';
import { createVercelProtocolExecutor } from './protocols/vercel-driver.js';
import { createHttpEmbeddingDriver, type EmbeddingProtocolDriver } from './protocols/embedding-driver.js';
import { createHttpRerankDriver, type RerankProtocolDriver } from './protocols/rerank-driver.js';
import { createHttpOcrDriver, type OcrProviderDriver } from './protocols/ocr-driver.js';
import { createHttpModerationDriver, type ModerationProtocolDriver } from './protocols/moderation-driver.js';
import { createHttpImageDriver, type ImageProtocolDriver } from './protocols/image-driver.js';
import { createHttpVideoDriver, type VideoProtocolDriver } from './protocols/video-driver.js';
import { createHttpAsrDriver, type AsrProtocolDriver } from './protocols/asr-driver.js';
import { createHttpTtsDriver, type TtsProtocolDriver } from './protocols/tts-driver.js';
import { createHttpJevDriver, type JevProtocolDriver } from './protocols/jev-driver.js';
import { discoverVendorModels, probeProviderConnection } from './protocols/discovery.js';
import { getOpenCatalog } from './protocols/open-catalog.js';
import { discoverUnifiedProviderModels, probeUnifiedProviderConnection } from './protocols/unified-discovery.js';
import { probeModelCapabilities } from './protocols/capability-probe.js';
import { createChatCapability } from './capabilities/chat.js';
import { createJevCapability } from './capabilities/jev.js';
import { createEmbeddingCapability } from './capabilities/embedding.js';
import { createRerankCapability } from './capabilities/rerank.js';
import { createOcrCapability } from './capabilities/ocr.js';
import { createModerationCapability } from './capabilities/moderation.js';
import { createMediaCapability } from './capabilities/media.js';
import { createMediaRouteEstimator } from './capabilities/media-route-estimator.js';
import { createSpeechCapability } from './capabilities/speech.js';
import { createRealtimeVoiceCapability } from './capabilities/realtime-voice.js';
import { createModelAsyncJobCompletionRegistry } from './core/completion-registry.js';
import { createCapabilityIntrospector } from './core/capability-introspector.js';
import {
  processAsyncPollTick,
  reconcileStaleAsyncJobs,
  releaseStuckHoldPlatform,
} from './core/async-job-engine.js';
import { resolveUnknownDispatchPlatform } from './core/async-dispatch.js';
import { rebuildJobTenantContext, type AsyncEngineDeps } from './core/async-job-helpers.js';

export * from './types.js';
export * from './domain/tier-router.js';
export * from './domain/canary-router.js';
export * from './domain/jev-complexity-router.js';
export * from './domain/drift-detector.js';
export * from './domain/param-merger.js';
export * from './domain/thinking-params.js';
export * from './domain/token-normalizer.js';
export * from './domain/json-repair.js';
export * from './domain/jev-calibrator.js';
export * from './domain/redactor.js';
export * from './domain/error-classifier.js';
export * from './domain/media-metering.js';
export * from './domain/ssrf-guard.js';
export * from './security/credential-cipher.js';
export { parseAcs3Credential } from './protocols/acs3-signer.js';
export * from './protocols/presets.js';
export * from './protocols/heuristics.js';
export * from './protocols/open-catalog.js';
export * from './protocols/unified-discovery.js';
export * from './protocols/capability-probe.js';
export * from './protocols/model-preset-specs.js';
export * from './protocols/discovery.js';
export * from './protocols/embedding-driver.js';
export * from './protocols/rerank-driver.js';
export * from './protocols/ocr-driver.js';
export * from './protocols/moderation-driver.js';
export * from './protocols/image-driver.js';
export * from './protocols/video-driver.js';
export * from './protocols/asr-driver.js';
export * from './protocols/tts-driver.js';
export * from './protocols/jev-driver.js';
export * from './capabilities/embedding.js';
export * from './capabilities/rerank.js';
export * from './capabilities/ocr.js';
export * from './capabilities/moderation.js';
export * from './capabilities/media.js';
export * from './capabilities/speech.js';
export * from './capabilities/realtime-voice.js';
export * from './core/candidate-planner.js';
export * from './core/modality-pipeline.js';
export * from './core/async-job-helpers.js';
export * from './core/async-job-engine.js';
export * from './core/completion-registry.js';
export * from './core/capability-introspector.js';
export * from './core/drift-sweep.js';
export * from './adapters/model-billing.adapter.js';
export * from './adapters/model-file-resolver.adapter.js';
export * from './adapters/model-media-storage.adapter.js';
export * from './adapters/model-runtime-compliance.adapters.js';
export * from './infra/config-cache.js';
export * from './infra/redis-rate-limiter.js';
export * from './infra/redis-circuit-breaker.js';
export * from './infra/redis-sticky-store.js';

export interface CreateModelRuntimeDeps {
  readonly db: LingShuDb;
  readonly redis: Redis;
  readonly redisLock?: DistributedLockPort;
  readonly credentialSecret: string;
  readonly billingPort: ModelBillingPort;
  readonly fileResolver?: ModelFileResolverPort;
  readonly mediaStoragePort?: ModelMediaStoragePort;
  readonly asyncQueuePort?: ModelAsyncQueuePort;
  readonly webhookBaseUrl?: string;
  readonly ssrfOptions?: SsrfGuardOptions;
  readonly moderationCheck?: (
    ctx: import('@lingshu/shared').TenantContext,
    req: ModerationCheckRequest,
  ) => Promise<ModerationCheckResult>;
  readonly inputGuard?: ModelInputGuardPort;
  readonly customRouter?: ComplexityRouterPort;
  readonly protocolExecutor?: ProtocolExecutor;
  readonly embeddingDriver?: EmbeddingProtocolDriver;
  readonly rerankDriver?: RerankProtocolDriver;
  readonly ocrDriver?: OcrProviderDriver;
  readonly moderationDriver?: ModerationProtocolDriver;
  readonly imageDriver?: ImageProtocolDriver;
  readonly videoDriver?: VideoProtocolDriver;
  readonly asrDriver?: AsrProtocolDriver;
  readonly ttsDriver?: TtsProtocolDriver;
  readonly jevDriver?: JevProtocolDriver;
  readonly l1TtlMs?: number;
  readonly openCatalogPrimaryUrl?: string;
  readonly openCatalogMirrorUrl?: string;
  readonly openCatalogFetch?: typeof fetch;
}

export interface ModelRuntimeInstance {
  readonly client: ModelRuntimeClient;
  readonly configCache: ModelConfigCache;
  readonly circuitBreaker: ModelCircuitBreaker;
  readonly rateLimiter: ModelRateLimiter;
}

/**
 * 显式工厂注入构造全平台唯一的 ModelRuntime 执行底座（979 + 978 + 977 + 963 全模态统一厂商底座）
 */
export function createModelRuntime(deps: CreateModelRuntimeDeps): ModelRuntimeInstance {
  const logger = createLogger('model-runtime');
  const configCache = createModelConfigCache({
    db: deps.db,
    redis: deps.redis,
    credentialSecret: deps.credentialSecret,
    l1TtlMs: deps.l1TtlMs,
  });
  const rateLimiter = createRedisRateLimiter(deps.redis);
  const circuitBreaker = createRedisCircuitBreaker(deps.redis);
  const stickyStore = createRedisStickyStore(deps.redis, logger);
  const redisLock = deps.redisLock ?? createRedisLock(deps.redis, logger);
  const executor = deps.protocolExecutor ?? createVercelProtocolExecutor();
  const embeddingDriver = deps.embeddingDriver ?? createHttpEmbeddingDriver();
  const rerankDriver = deps.rerankDriver ?? createHttpRerankDriver();
  const ocrDriver = deps.ocrDriver ?? createHttpOcrDriver(executor);
  const moderationDriver = deps.moderationDriver ?? createHttpModerationDriver(executor);
  const imageDriver = deps.imageDriver ?? createHttpImageDriver();
  const videoDriver = deps.videoDriver ?? createHttpVideoDriver();
  const asrDriver = deps.asrDriver ?? createHttpAsrDriver({ ssrfOptions: deps.ssrfOptions });
  const ttsDriver = deps.ttsDriver ?? createHttpTtsDriver({ ssrfOptions: deps.ssrfOptions });
  const jevDriver = deps.jevDriver ?? createHttpJevDriver({ ssrfOptions: deps.ssrfOptions });

  // 955 P1-2：基础管线不含 customRouter，供 jevCap 及多模态能力使用，从装配层杜绝 JEV 递归调用
  const basePipelineDeps = {
    db: deps.db,
    configCache,
    rateLimiter,
    circuitBreaker,
    stickyStore,
    billingPort: deps.billingPort,
    fileResolver: deps.fileResolver,
    inputGuard: deps.inputGuard,
  };
  const jevCap = createJevCapability(basePipelineDeps, executor, jevDriver);
  const defaultCustomRouter = createJevComplexityRouter({
    logger,
    isJevProfileBound: async () => {
      const snapshot = await configCache.getSnapshot();
      const p = snapshot.profilesByKey.get(SYSTEM_ROUTING_PROFILE_KEYS.JEV_DEFAULT);
      return Boolean(p && (p.fixedChainJson.length > 0 || p.fastChainJson.length > 0));
    },
    invokeJevChoice: (ctx, req) => jevCap.choice(ctx, req),
  });
  const pipelineDeps = {
    ...basePipelineDeps,
    customRouter: deps.customRouter ?? defaultCustomRouter,
  };

  const moderationCap = createModerationCapability(pipelineDeps, moderationDriver);
  const completionRegistry = createModelAsyncJobCompletionRegistry(logger);

  const asyncDeps: AsyncEngineDeps = {
    db: deps.db,
    redis: deps.redis,
    redisLock,
    configCache,
    circuitBreaker,
    rateLimiter,
    billingPort: deps.billingPort,
    fileResolver: deps.fileResolver,
    mediaStoragePort: deps.mediaStoragePort,
    asyncQueuePort: deps.asyncQueuePort,
    completionRegistry,
    imageDriver,
    videoDriver,
    asrDriver,
    ttsDriver,
    moderationCheck: deps.moderationCheck ?? ((ctx, req) => moderationCap.check(ctx, req)),
    webhookBaseUrl: deps.webhookBaseUrl,
    ssrfOptions: deps.ssrfOptions,
    logger,
  };

  const mediaCap = createMediaCapability(asyncDeps);
  const speechCap = createSpeechCapability(pipelineDeps, asyncDeps);
  const realtimeVoiceCap = createRealtimeVoiceCapability();

  async function retryJobPlatform(
    jobId: ModelAsyncJobId,
    actor: { readonly userId: UserId; readonly traceId: TraceId },
  ): Promise<AsyncJobHandle> {
    const oldJob = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.findByIdPlatform(tx, jobId),
    );
    if (!oldJob) {
      throw AppError.of({ code: 'MODEL_ASYNC_JOB_NOT_FOUND', httpStatus: 404, message: '异步模型作业不存在' });
    }
    if (oldJob.status !== 'FAILED' && oldJob.status !== 'TIMEOUT') {
      throw AppError.conflict('仅失败或超时终态作业允许重新发起', 'RESOURCE_CONFLICT');
    }

    const baseCtx = rebuildJobTenantContext(oldJob);
    const retryCtx = { ...baseCtx, traceId: actor.traceId };
    const target: ModelTarget =
      oldJob.callMode === 'profile' && oldJob.profileKey
        ? { mode: 'profile', profileKey: oldJob.profileKey }
        : { mode: 'model', modelKey: oldJob.modelKey ?? '' };
    const summary = oldJob.inputSummaryJson ?? {};
    const retryIdem = `retry:${oldJob.id}:${Date.now()}`;

    if (oldJob.capabilityFamily === 'media.image_gen') {
      return mediaCap.submitImageJob(
        retryCtx,
        {
          target,
          idempotencyKey: retryIdem,
          prompt: String(summary['promptPreview'] ?? '重新生成'),
          size: typeof summary['size'] === 'string' ? summary['size'] : undefined,
          aspectRatio:
            typeof summary['aspectRatio'] === 'string'
              ? (summary['aspectRatio'] as '1:1' | '16:9' | '9:16' | '4:3' | '3:4')
              : undefined,
          quality: (summary['quality'] as 'standard' | 'hd' | 'ultra' | undefined) ?? 'standard',
          n: typeof summary['n'] === 'number' ? summary['n'] : 1,
          bizType: oldJob.bizType ?? undefined,
          bizRefId: oldJob.bizRefId ?? undefined,
        },
        jobId,
      );
    }
    if (oldJob.capabilityFamily === 'media.video_gen') {
      return mediaCap.submitVideoJob(
        retryCtx,
        {
          target,
          idempotencyKey: retryIdem,
          prompt: String(summary['promptPreview'] ?? '重新生成视频'),
          resolution: (summary['resolution'] as '480p' | '720p' | '1080p' | undefined) ?? '720p',
          aspectRatio:
            typeof summary['aspectRatio'] === 'string'
              ? (summary['aspectRatio'] as '1:1' | '16:9' | '9:16' | '4:3' | '3:4')
              : undefined,
          durationSeconds: typeof summary['durationSeconds'] === 'number' ? summary['durationSeconds'] : 5,
          generateAudio: Boolean(summary['generateAudio']),
          bizType: oldJob.bizType ?? undefined,
          bizRefId: oldJob.bizRefId ?? undefined,
        },
        jobId,
      );
    }
    if (oldJob.capabilityFamily === 'speech.tts') {
      return speechCap.submitSynthesizeJob(
        retryCtx,
        {
          target,
          idempotencyKey: retryIdem,
          text: String(summary['textPreview'] ?? '重新合成语音'),
          voiceId: typeof summary['voiceId'] === 'string' ? summary['voiceId'] : undefined,
          format:
            typeof summary['format'] === 'string'
              ? (summary['format'] as 'mp3' | 'wav' | 'pcm' | 'opus' | 'aac' | 'flac')
              : undefined,
          speed: typeof summary['speed'] === 'number' ? summary['speed'] : undefined,
          bizType: oldJob.bizType ?? undefined,
          bizRefId: oldJob.bizRefId ?? undefined,
        },
        jobId,
      );
    }
    throw AppError.of({
      code: 'VALIDATION_FAILED',
      httpStatus: 422,
      message: '语音转写任务请由业务方携带原始音频文件重新发起',
    });
  }

  const capabilityIntrospector = createCapabilityIntrospector({
    configCache,
    circuitBreaker,
  });

  const client: ModelRuntimeClient = {
    resolveEffectiveCapabilities: capabilityIntrospector.resolveEffectiveCapabilities,
    estimateMediaRoute: createMediaRouteEstimator(asyncDeps),
    chat: createChatCapability(pipelineDeps, executor),
    jev: jevCap,
    embedding: createEmbeddingCapability(pipelineDeps, embeddingDriver),
    rerank: createRerankCapability(pipelineDeps, rerankDriver),
    ocr: createOcrCapability(pipelineDeps, ocrDriver),
    moderation: moderationCap,
    media: mediaCap,
    speech: speechCap,
    realtimeVoice: realtimeVoiceCap,
    asyncOps: {
      processPollTick: (jobId) => processAsyncPollTick(asyncDeps, jobId),
      reconcileStaleJobs: (batchSize) => reconcileStaleAsyncJobs(asyncDeps, batchSize),
      retryJobPlatform,
      releaseStuckHoldPlatform: (jobId, actor) => releaseStuckHoldPlatform(asyncDeps, jobId, actor),
      resolveUnknownDispatchPlatform: (jobId, actor, command) =>
        resolveUnknownDispatchPlatform(asyncDeps, jobId, actor, command),
      completionRegistry,
    },
    adminOps: {
      probeProvider: probeProviderConnection,
      discoverVendorModels,
      probeUnifiedProvider: (account, probeDomain) => probeUnifiedProviderConnection(account, probeDomain),
      discoverUnifiedProvider: async (account, options) => {
        const catalog = await getOpenCatalog(deps.redis, {
          primaryUrl: deps.openCatalogPrimaryUrl,
          mirrorUrl: deps.openCatalogMirrorUrl,
          fetchImpl: deps.openCatalogFetch,
        });
        return discoverUnifiedProviderModels(account, {
          domain: options?.domain,
          catalog,
          timeoutMs: options?.timeoutMs,
        });
      },
      sweepModelDrifts: (options) =>
        sweepModelDrifts(
          {
            db: deps.db,
            redis: deps.redis,
            redisLock,
            configCache,
            logger,
            openCatalogPrimaryUrl: deps.openCatalogPrimaryUrl,
            openCatalogMirrorUrl: deps.openCatalogMirrorUrl,
            openCatalogFetch: deps.openCatalogFetch,
          },
          options,
        ),
      refreshOpenCatalog: async () => {
        const res = await getOpenCatalog(deps.redis, {
          forceRefresh: true,
          primaryUrl: deps.openCatalogPrimaryUrl,
          mirrorUrl: deps.openCatalogMirrorUrl,
          fetchImpl: deps.openCatalogFetch,
        });
        return {
          state: res.state,
          ...(res.syncedAt ? { syncedAt: res.syncedAt } : {}),
          modelCount: res.modelCount,
          ...(res.message ? { message: res.message } : {}),
        };
      },
      probeCapabilities: (actor, targets) =>
        probeModelCapabilities(
          {
            db: deps.db,
            executor,
            operatorUserId: actor.userId,
            traceId: actor.traceId,
          },
          targets,
        ),
    },
  };

  return { client, configCache, circuitBreaker, rateLimiter };
}
export {createAssetEncoder,createAssetModelBounds} from './adapters/asset-encoder.js';
export {createAssetModelRunner} from './adapters/asset-understanding.js';
