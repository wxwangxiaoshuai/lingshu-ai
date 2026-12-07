import type { Redis } from 'ioredis';
import type { LingShuDb } from '@lingshu/db';
import type {
  ModelBillingPort,
  ModelFileResolverPort,
  ModelInputGuardPort,
  ModelRuntimeClient,
  ProtocolExecutor,
} from './types.js';
import type { ComplexityRouterPort } from './domain/tier-router.js';
import { createModelConfigCache, type ModelConfigCache } from './infra/config-cache.js';
import { createRedisRateLimiter, type ModelRateLimiter } from './infra/redis-rate-limiter.js';
import { createRedisCircuitBreaker, type ModelCircuitBreaker } from './infra/redis-circuit-breaker.js';
import { createVercelProtocolExecutor } from './protocols/vercel-driver.js';
import { createHttpEmbeddingDriver, type EmbeddingProtocolDriver } from './protocols/embedding-driver.js';
import { createHttpRerankDriver, type RerankProtocolDriver } from './protocols/rerank-driver.js';
import { createHttpOcrDriver, type OcrProviderDriver } from './protocols/ocr-driver.js';
import { createHttpModerationDriver, type ModerationProtocolDriver } from './protocols/moderation-driver.js';
import { discoverVendorModels, probeProviderConnection } from './protocols/discovery.js';
import { createChatCapability } from './capabilities/chat.js';
import { createJevCapability } from './capabilities/jev.js';
import { createEmbeddingCapability } from './capabilities/embedding.js';
import { createRerankCapability } from './capabilities/rerank.js';
import { createOcrCapability } from './capabilities/ocr.js';
import { createModerationCapability } from './capabilities/moderation.js';

export * from './types.js';
export * from './domain/tier-router.js';
export * from './domain/param-merger.js';
export * from './domain/token-normalizer.js';
export * from './domain/json-repair.js';
export * from './domain/jev-calibrator.js';
export * from './domain/redactor.js';
export * from './domain/error-classifier.js';
export * from './security/credential-cipher.js';
export * from './protocols/presets.js';
export * from './protocols/discovery.js';
export * from './protocols/embedding-driver.js';
export * from './protocols/rerank-driver.js';
export * from './protocols/ocr-driver.js';
export * from './protocols/moderation-driver.js';
export * from './capabilities/embedding.js';
export * from './capabilities/rerank.js';
export * from './capabilities/ocr.js';
export * from './capabilities/moderation.js';
export * from './core/candidate-planner.js';
export * from './core/modality-pipeline.js';
export * from './infra/config-cache.js';
export * from './infra/redis-rate-limiter.js';
export * from './infra/redis-circuit-breaker.js';

export interface CreateModelRuntimeDeps {
  readonly db: LingShuDb;
  readonly redis: Redis;
  readonly credentialSecret: string;
  readonly billingPort: ModelBillingPort;
  readonly fileResolver?: ModelFileResolverPort;
  readonly inputGuard?: ModelInputGuardPort;
  readonly customRouter?: ComplexityRouterPort;
  readonly protocolExecutor?: ProtocolExecutor;
  readonly embeddingDriver?: EmbeddingProtocolDriver;
  readonly rerankDriver?: RerankProtocolDriver;
  readonly ocrDriver?: OcrProviderDriver;
  readonly moderationDriver?: ModerationProtocolDriver;
  readonly l1TtlMs?: number;
}

export interface ModelRuntimeInstance {
  readonly client: ModelRuntimeClient;
  readonly configCache: ModelConfigCache;
  readonly circuitBreaker: ModelCircuitBreaker;
  readonly rateLimiter: ModelRateLimiter;
}

/**
 * 显式工厂注入构造全平台唯一的 ModelRuntime 执行底座
 */
export function createModelRuntime(deps: CreateModelRuntimeDeps): ModelRuntimeInstance {
  const configCache = createModelConfigCache({
    db: deps.db,
    redis: deps.redis,
    credentialSecret: deps.credentialSecret,
    l1TtlMs: deps.l1TtlMs,
  });
  const rateLimiter = createRedisRateLimiter(deps.redis);
  const circuitBreaker = createRedisCircuitBreaker(deps.redis);
  const executor = deps.protocolExecutor ?? createVercelProtocolExecutor();
  const embeddingDriver = deps.embeddingDriver ?? createHttpEmbeddingDriver();
  const rerankDriver = deps.rerankDriver ?? createHttpRerankDriver();
  const ocrDriver = deps.ocrDriver ?? createHttpOcrDriver(executor);
  const moderationDriver = deps.moderationDriver ?? createHttpModerationDriver(executor);

  const pipelineDeps = {
    db: deps.db,
    configCache,
    rateLimiter,
    circuitBreaker,
    billingPort: deps.billingPort,
    fileResolver: deps.fileResolver,
    inputGuard: deps.inputGuard,
    customRouter: deps.customRouter,
  };

  const client: ModelRuntimeClient = {
    chat: createChatCapability(pipelineDeps, executor),
    jev: createJevCapability(pipelineDeps, executor),
    embedding: createEmbeddingCapability(pipelineDeps, embeddingDriver),
    rerank: createRerankCapability(pipelineDeps, rerankDriver),
    ocr: createOcrCapability(pipelineDeps, ocrDriver),
    moderation: createModerationCapability(pipelineDeps, moderationDriver),
    adminOps: {
      probeProvider: probeProviderConnection,
      discoverVendorModels,
    },
  };

  return { client, configCache, circuitBreaker, rateLimiter };
}
