import type { Redis } from 'ioredis';
import type { LingShuDb } from '@lingshu/db';
import type {
  ModelBillingPort,
  ModelInputGuardPort,
  ModelRuntimeClient,
  ProtocolExecutor,
} from './types.js';
import type { ComplexityRouterPort } from './domain/tier-router.js';
import { createModelConfigCache, type ModelConfigCache } from './infra/config-cache.js';
import { createRedisRateLimiter, type ModelRateLimiter } from './infra/redis-rate-limiter.js';
import { createRedisCircuitBreaker, type ModelCircuitBreaker } from './infra/redis-circuit-breaker.js';
import { createVercelProtocolExecutor } from './protocols/vercel-driver.js';
import { discoverVendorModels, probeProviderConnection } from './protocols/discovery.js';
import { createChatCapability } from './capabilities/chat.js';
import { createJevCapability } from './capabilities/jev.js';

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
export * from './infra/config-cache.js';
export * from './infra/redis-rate-limiter.js';
export * from './infra/redis-circuit-breaker.js';

export interface CreateModelRuntimeDeps {
  readonly db: LingShuDb;
  readonly redis: Redis;
  readonly credentialSecret: string;
  readonly billingPort: ModelBillingPort;
  readonly inputGuard?: ModelInputGuardPort;
  readonly customRouter?: ComplexityRouterPort;
  readonly protocolExecutor?: ProtocolExecutor;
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

  const pipelineDeps = {
    db: deps.db,
    configCache,
    rateLimiter,
    circuitBreaker,
    billingPort: deps.billingPort,
    inputGuard: deps.inputGuard,
    customRouter: deps.customRouter,
  };

  const client: ModelRuntimeClient = {
    chat: createChatCapability(pipelineDeps, executor),
    jev: createJevCapability(pipelineDeps, executor),
    adminOps: {
      probeProvider: probeProviderConnection,
      discoverVendorModels,
    },
  };

  return { client, configCache, circuitBreaker, rateLimiter };
}
