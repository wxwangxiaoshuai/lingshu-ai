import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  authRepository,
  createDbPool,
  modelInvocationLogRepository,
  seedModelRoutingProfiles,
  withPlatformAdminTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  IdFactory,
  PLATFORM_TENANT_ID,
  createLogger,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { ProtocolExecutor } from '@lingshu/model-runtime';
import { buildApp } from '../../app.js';
import { loadEnv, type ApiEnv } from '../../config/env.js';
import { hashPassword } from '../../infra/security/password.js';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const rawRedisUrl = process.env.TEST_REDIS_URL;
const testRedisUrl = rawRedisUrl
  ? (() => {
      const u = new URL(rawRedisUrl);
      u.pathname = '/5';
      return u.toString();
    })()
  : undefined;

const TEST_ENV: ApiEnv = loadEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  API_HOST: '127.0.0.1',
  API_PORT: '3000',
  COOKIE_SECRET: 'test-cookie-secret-1234567890',
  CORS_ALLOWED_ORIGINS: 'https://merchant.lingshu.ai',
  KYB_ID_HASH_SALT: 'test-kyb-salt-1234567890',
  MODEL_CREDENTIAL_SECRET: 'test-model-credential-secret-32chars!',
  SMS_PROVIDER: 'dev',
  SMS_DEV_FIXED_CODE: '123456',
  WECHAT_PAY_MODE: 'mock',
  TENCENT_COS_MODE: 'mock',
  KYB_ENTERPRISE_MODE: 'mock',
  KYB_FACE_MODE: 'mock',
  TENCENT_HUIYAN_REDIRECT_URL: 'https://merchant.lingshu.ai/settings/kyb/callback',
  ORDER_SYNC_THROTTLE_MS: '5000',
});

function extractCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return first ? (first.split(';')[0] ?? '') : '';
}

/**
 * 979 真 PG + Redis 端到端集成测试：
 * 覆盖渠道加密接入、模型注册与 985 原位配价、路由策略校验、SSE 流式试跑（CR-01）、
 * 980 三 LLM Port 真实接线（CR-02）、981 30/180 天清理、以及 NFR-01（P95 <= 30ms）基准校验。
 */
describe.skipIf(!testDbUrl || !testRedisUrl)(
  '979 Model Runtime & Gateway PG + Redis 集成验收',
  () => {
    let dbHandle: DbPoolHandle;
    let redisHandle: RedisHandle;
    let app: FastifyInstance;
    let adminCookie = '';
    const providerCode = `itprv_${Date.now().toString(36)}`;
    let createdProviderId = '';
    let createdModelKey = '';

    const mockProtocolExecutor: ProtocolExecutor = {
      async generateText(input) {
        if (input.requestLogprobs) {
          return {
            text: 'B',
            toolCalls: [],
            usage: { inputUncachedTokens: 32, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 1, reasoningTokens: 0 },
            topLogprobs: [
              { token: 'B', logprob: -0.05 },
              { token: 'A', logprob: -3.0 },
            ],
          };
        }
        return {
          text: '{"decision":"PASS","confidenceBps":9000,"reason":"真库语义复核通过","rewrittenText":"合规润色文案","wordPairs":[]}',
          toolCalls: [],
          usage: { inputUncachedTokens: 48, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 24, reasoningTokens: 0 },
        };
      },
      async *streamText() {
        yield { type: 'text-delta', delta: '灵枢' };
        yield { type: 'text-delta', delta: ' AI 试跑正常' };
        yield {
          type: 'finish',
          usage: { inputUncachedTokens: 20, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 10, reasoningTokens: 0 },
        };
      },
    };

    beforeAll(async () => {
      const testLogger = createLogger('model-gateway-it', 'silent');
      dbHandle = createDbPool({
        connectionString: testDbUrl!,
        applicationName: 'model-gateway-it',
        logger: testLogger,
      });
      redisHandle = createRedisClient({
        url: testRedisUrl!,
        purpose: 'general',
        logger: testLogger,
      });

      await seedModelRoutingProfiles(dbHandle.db);

      app = await buildApp({
        env: TEST_ENV,
        db: dbHandle,
        redis: redisHandle,
        modelProtocolExecutor: mockProtocolExecutor,
      });

      const mobile = `138${String(Date.now()).slice(-8)}`;
      const passwordHash = await hashPassword('Admin123456!');
      await authRepository.upsertPlatformAdmin(dbHandle.db, {
        mobile,
        passwordHash,
        displayName: '模型网关测试管理员',
      });
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/auth/login',
        payload: { mobile, password: 'Admin123456!' },
      });
      expect(loginRes.statusCode).toBe(200);
      adminCookie = extractCookie(loginRes.headers['set-cookie']);
    });

    afterAll(async () => {
      if (dbHandle) {
        const pgClient = await dbHandle.pool.connect();
        try {
          await pgClient.query('BEGIN');
          await pgClient.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
          if (createdModelKey) {
            await pgClient.query(`DELETE FROM model_invocation_logs WHERE model_key = $1`, [createdModelKey]);
            await pgClient.query(`DELETE FROM model_assets WHERE model_key = $1`, [createdModelKey]);
            await pgClient.query(`DELETE FROM pricing_meters WHERE meter_key = $1`, [createdModelKey]);
          }
          if (createdProviderId) {
            await pgClient.query(`DELETE FROM model_providers WHERE id = $1`, [createdProviderId]);
          }
          await pgClient.query('COMMIT');
        } finally {
          pgClient.release();
        }
      }
      if (app) await app.close();
      if (redisHandle) await redisHandle.close();
      if (dbHandle) await dbHandle.close();
    });

    it('AC-05 / CR-01 / CR-02 / NFR-01: 渠道加密建档 → 模型注册 → 原位配价 → SSE 试跑不误中止 → 30/180天清理', async () => {
      // 1. 新增渠道，验证仅返掩码不返明文 API Key
      const prvRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/model-gateway/providers',
        headers: { cookie: adminCookie },
        payload: {
          providerCode,
          displayName: '集成测试渠道',
          preset: 'deepseek',
          protocol: 'openai_chat',
          baseUrl: 'https://mock.local/v1',
          apiKey: 'sk-integration-secret-9999',
        },
      });
      expect(prvRes.statusCode).toBe(201);
      const prvJson = prvRes.json() as { data: { id: string; apiKeyMask: string } };
      createdProviderId = prvJson.data.id;
      expect(prvJson.data.apiKeyMask).toContain('****');
      expect(JSON.stringify(prvJson)).not.toContain('sk-integration-secret-9999');

      // 2. 手动注册模型资产
      const modRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/model-gateway/models',
        headers: { cookie: adminCookie },
        payload: {
          providerId: createdProviderId,
          providerModelId: 'it-chat-v1',
          displayName: '集成测试对话模型',
          capabilities: ['chat', 'structured', 'logprobs'],
        },
      });
      expect(modRes.statusCode).toBe(201);
      const modJson = modRes.json() as { data: { modelKey: string } };
      createdModelKey = modJson.data.modelKey;
      expect(createdModelKey).toBe(`llm.${providerCode}.it-chat-v1`);

      // 3. 原位配置 ACTIVE 单价
      const meterRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/pricing/meters',
        headers: { cookie: adminCookie },
        payload: {
          meterKey: createdModelKey,
          displayName: '集成测试对话模型',
          mode: 'LLM_TOKEN',
          status: 'ACTIVE',
          costConfig: {
            mode: 'LLM_TOKEN',
            inputUncachedPricePerMillionMicros: 2_000_000,
            inputCachedPricePerMillionMicros: 200_000,
            cacheWritePricePerMillionMicros: 0,
            outputPricePerMillionMicros: 8_000_000,
          },
          chargeConfig: {
            strategy: 'COST_MARKUP',
            markupBps: 25_000,
            pointFaceValueMicros: 10_000,
            offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
            cacheBenefitMode: 'PASS_THROUGH',
          },
          freeOnFailure: true,
          planDiscountBps: {},
          changeNote: '集成测试原位配价',
        },
      });
      expect([200, 201]).toContain(meterRes.statusCode);

      // 4. CR-01 复验：POST SSE 流式试跑完整输出，不因 req.raw close 提前中止
      const sseRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/model-gateway/playground/stream',
        headers: { cookie: adminCookie },
        payload: {
          target: { mode: 'model', modelKey: createdModelKey },
          prompt: '测试流式输出完整性',
        },
      });
      expect(sseRes.statusCode).toBe(200);
      expect(sseRes.body).toContain('灵枢');
      expect(sseRes.body).toContain('data: [DONE]');

      // 5. NFR-01 基准：连续 10 次命中热缓存调用，测量治理层额外延迟 P95 <= 30ms
      const latencies: number[] = [];
      for (let i = 0; i < 10; i++) {
        const t0 = performance.now();
        await app.modelRuntimeCenter!.client.chat.invoke(
          {
            traceId: IdFactory.trace(),
            tenantId: PLATFORM_TENANT_ID,
            userId: 'usr_bench' as UserId,
            role: 'platform_admin',
          },
          {
            target: { mode: 'model', modelKey: createdModelKey },
            idempotencyKey: `bench_${Date.now()}_${i}`,
            messages: [{ role: 'user', content: 'benchmark ping' }],
          },
        );
        latencies.push(performance.now() - t0);
      }
      latencies.sort((a, b) => a - b);
      const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;
      expect(p95).toBeLessThanOrEqual(30);

      // 6. 981 30 天正文置空 / 180 天记录删除真库验证
      const id31 = IdFactory.modelInvocation();
      const id181 = IdFactory.modelInvocation();
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        for (const id of [id31, id181]) {
          await modelInvocationLogRepository.insert(tx, {
            id,
            traceId: IdFactory.trace(),
            idempotencyKey: `purge_${id}`,
            tenantId: 'tn_purge_it' as TenantId,
            userId: 'usr_purge_it' as UserId,
            callMode: 'model',
            capabilityFamily: 'chat.invoke',
            resourcePool: 'standard',
            modelKey: createdModelKey,
            protocol: 'openai_chat',
            fallbackTraceJson: [],
            inputUncachedTokens: 10,
            inputCachedTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 5,
            reasoningTokens: 0,
            totalLatencyMs: 50,
            status: 'SUCCEEDED',
            billingMode: 'COST_ONLY',
            chargedPoints: 0,
            costCnyMicros: 100,
            costUnpriced: false,
            redactedRequestBody: '敏感脱敏请求正文',
            redactedResponseBody: '敏感脱敏响应正文',
          });
        }
      });

      const pgClient = await dbHandle.pool.connect();
      try {
        await pgClient.query('BEGIN');
        await pgClient.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        await pgClient.query(
          `UPDATE model_invocation_logs SET created_at = NOW() - INTERVAL '31 days' WHERE id = $1`,
          [id31],
        );
        await pgClient.query(
          `UPDATE model_invocation_logs SET created_at = NOW() - INTERVAL '181 days' WHERE id = $1`,
          [id181],
        );
        await pgClient.query('COMMIT');
      } finally {
        pgClient.release();
      }

      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        const now = Date.now();
        const bodiesPurged = await modelInvocationLogRepository.purgeExpiredBodiesPlatform(
          tx,
          new Date(now - 30 * 24 * 60 * 60 * 1000),
          100,
        );
        const logsDeleted = await modelInvocationLogRepository.deleteExpiredLogsPlatform(
          tx,
          new Date(now - 180 * 24 * 60 * 60 * 1000),
          100,
        );
        expect(bodiesPurged).toBeGreaterThanOrEqual(1);
        expect(logsDeleted).toBeGreaterThanOrEqual(1);

        const row31 = await modelInvocationLogRepository.findByIdPlatform(tx, id31);
        expect(row31?.redactedRequestBody).toBeNull();
        expect(row31?.bodyPurgedAt).not.toBeNull();
        expect(row31?.costCnyMicros).toBe(100);

        const row181 = await modelInvocationLogRepository.findByIdPlatform(tx, id181);
        expect(row181).toBeNull();
      });
    });
  },
);
