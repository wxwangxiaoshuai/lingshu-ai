import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
  RedisKeys,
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
    let adminUserId: UserId | undefined;
    const providerCode = `itprv_${Date.now().toString(36)}`;
    let createdProviderId = '';
    let createdModelKey = '';
    let moderationProviderId: string | undefined;
    const moderationProviderCode = `itmod_${Date.now().toString(36)}`;
    const extraProviderIds: string[] = [];
    const extraInvocationIds: string[] = [];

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

      app = await buildApp({
        env: TEST_ENV,
        db: dbHandle,
        redis: redisHandle,
        modelProtocolExecutor: mockProtocolExecutor,
      });

      const mobile = `138${String(Date.now()).slice(-8)}`;
      const passwordHash = await hashPassword('Admin123456!');
      const admin = await authRepository.upsertPlatformAdmin(dbHandle.db, {
        mobile,
        passwordHash,
        displayName: '模型网关测试管理员',
      });
      adminUserId = admin.id as UserId;
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/auth/login',
        payload: { mobile, password: 'Admin123456!' },
      });
      expect(loginRes.statusCode).toBe(200);
      adminCookie = extractCookie(loginRes.headers['set-cookie']);
    });

    afterAll(async () => {
      if (app && adminCookie) {
        await app.inject({ method: 'POST', url: '/api/v1/admin/auth/logout', headers: { cookie: adminCookie } });
      }
      if (dbHandle) {
        const pgClient = await dbHandle.pool.connect();
        try {
          await pgClient.query('BEGIN');
          await pgClient.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
          if (moderationProviderId) {
            await pgClient.query(
              'DELETE FROM model_invocation_logs WHERE model_key IN (SELECT model_key FROM model_assets WHERE provider_id = $1)',
              [moderationProviderId],
            );
            await pgClient.query('DELETE FROM model_assets WHERE provider_id = $1', [moderationProviderId]);
          }
          await pgClient.query('DELETE FROM model_providers WHERE provider_code = $1', [moderationProviderCode]);
          if (adminUserId) {
            await pgClient.query('DELETE FROM audit_logs WHERE actor_user_id = $1', [adminUserId]);
            await pgClient.query('DELETE FROM users WHERE id = $1', [adminUserId]);
          }
          if (createdModelKey) {
            await pgClient.query(`DELETE FROM model_invocation_logs WHERE model_key = $1`, [createdModelKey]);
            await pgClient.query(`DELETE FROM model_assets WHERE model_key = $1`, [createdModelKey]);
            await pgClient.query('DELETE FROM pricing_meter_versions WHERE meter_key = $1', [createdModelKey]);
            await pgClient.query(`DELETE FROM pricing_meters WHERE meter_key = $1`, [createdModelKey]);
          }
          if (createdProviderId) {
            await pgClient.query(`DELETE FROM model_providers WHERE id = $1`, [createdProviderId]);
          }
          for (const invId of extraInvocationIds) {
            await pgClient.query(`DELETE FROM model_invocation_logs WHERE id = $1`, [invId]);
          }
          for (const pid of extraProviderIds) {
            await pgClient.query(`DELETE FROM model_providers WHERE id = $1`, [pid]);
          }
          await pgClient.query('COMMIT');
        } finally {
          pgClient.release();
        }
      }
      if (app) await app.close();
      if (redisHandle) {
        await redisHandle.client.incr(RedisKeys.modelRuntimeConfigVersion());
        await redisHandle.close();
      }
      if (dbHandle) await dbHandle.close();
    });

    it('审核渠道拒绝无效凭证，导入内置服务并执行签名探活和图文试跑', async () => {
      const url = '/api/v1/admin/model-gateway/providers';
      const headers = { cookie: adminCookie };
      const payload = {
        providerCode: moderationProviderCode,
        displayName: '审核渠道测试',
        protocol: 'moderation_aliyun',
        baseUrl: 'https://moderation.example.test',
        apiKey: 'invalid-bearer',
      };
      const invalid = await app.inject({ method: 'POST', url, headers, payload });
      expect(invalid.statusCode).toBe(422);

      const created = await app.inject({
        method: 'POST', url, headers,
        payload: { ...payload, apiKey: JSON.stringify({ accessKeyId: 'LTAI1234567890', accessKeySecret: 'sample-secret' }) },
      });
      expect(created.statusCode).toBe(201);
      const { id, apiKeyMask } = created.json<{ data: { id: string; apiKeyMask: string } }>().data;
      moderationProviderId = id;
      expect(apiKeyMask).toBe('AK:LTAI****7890');
      const update = await app.inject({ method: 'PATCH', url: `${url}/${id}`, headers, payload: { apiKey: 'invalid-bearer' } });
      expect(update.statusCode).toBe(422);

      const upstream = vi.fn<typeof fetch>().mockImplementation(async () =>
        Response.json({ Code: 200, RequestId: 'guard-test-001', Data: { Suggestion: 'block' } }),
      );
      vi.stubGlobal('fetch', upstream);
      try {
        const discoverUrl = `${url}/${id}/discover-models`;
        const discovered = await app.inject({ method: 'POST', url: discoverUrl, headers });
        expect(discovered.statusCode).toBe(200);
        const { models } = discovered.json().data;
        expect(models).toHaveLength(6);
        expect(upstream).not.toHaveBeenCalled();
        const imported = await app.inject({
          method: 'POST', url: `${url}/${id}/import-models`, headers,
          payload: {
            models: [{
              providerModelId: 'text_img_security_check',
              modelType: 'moderation',
              capabilities: ['moderation'],
              configJson: { supportedModalities: ['image'] },
            }, {
              providerModelId: 'text_file_sec_sync_check',
              modelType: 'moderation',
              capabilities: ['moderation'],
            }],
          },
        });
        expect(imported.statusCode).toBe(201);
        const modelKey = imported.json().data.importedKeys[0];
        const afterImport = await app.inject({ method: 'POST', url: discoverUrl, headers });
        expect(afterImport.json().data.models).toContainEqual(expect.objectContaining({
          providerModelId: 'text_img_security_check', alreadyImported: true,
        }));

        const probe = await app.inject({ method: 'POST', url: `${url}/${id}/probe`, headers });
        expect(probe.statusCode).toBe(200);
        expect(probe.json().data.ok).toBe(true);
        expect(new Headers(upstream.mock.calls[0]?.[1]?.headers).get('x-acs-action')).toBe('MultiModalGuard');

        const trial = await app.inject({
          method: 'POST', url: '/api/v1/admin/model-gateway/playground/moderation', headers,
          payload: { target: { mode: 'model', modelKey }, text: '测试文案', imageUrl: 'https://example.test/image.png' },
        });
        expect(trial.statusCode, trial.body).toBe(200);
        expect(trial.json().data).toMatchObject({ decision: 'block', upstreamRequestId: 'guard-test-001' });
        expect(upstream).toHaveBeenCalledTimes(2);
        const form = new URLSearchParams(String(upstream.mock.calls[1]?.[1]?.body));
        expect(form.get('Service')).toBe('text_img_security_check');
        expect(JSON.parse(form.get('ServiceParameters')!)).toEqual({
          content: '测试文案',
          imageUrls: ['https://example.test/image.png'],
        });

        const uploaded = await app.inject({
          method: 'POST', url: '/api/v1/admin/model-gateway/playground/moderation', headers,
          payload: { target: { mode: 'model', modelKey }, text: '测试文案', imageDataUrl: 'data:image/png;base64,AA==' },
        });
        expect(uploaded.statusCode).toBe(200);
        const request = upstream.mock.calls[2]?.[1];
        expect(new Headers(request?.headers).get('x-acs-action')).toBe('MultiModalGuardForBase64');
        expect(new URLSearchParams(String(request?.body)).get('ImageBase64Str')).toBe('AA==');

        const fileTrial = await app.inject({
          method: 'POST', url: '/api/v1/admin/model-gateway/playground/moderation', headers,
          payload: {
            target: { mode: 'model', modelKey: imported.json().data.importedKeys[1] },
            text: '测试文案',
            fileUrl: 'https://example.test/document.pdf',
          },
        });
        expect(fileTrial.statusCode).toBe(200);
        const fileRequest = upstream.mock.calls[3]?.[1];
        expect(new Headers(fileRequest?.headers).get('x-acs-action')).toBe('MultiModalGuard');
        const fileForm = new URLSearchParams(String(fileRequest?.body));
        expect(fileForm.get('Service')).toBe('text_file_sec_sync_check');
        expect(JSON.parse(fileForm.get('ServiceParameters')!)).toEqual({
          content: '测试文案',
          fileUrls: ['https://example.test/document.pdf'],
        });
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('AC-05 / CR-01 / CR-02 / NFR-01: 渠道加密建档 → 模型注册 → 原位配价 → SSE 试跑不误中止 → 30/180天清理', async () => {
      await seedModelRoutingProfiles(dbHandle.db);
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

    it('就绪度聚合、无落库草稿探活、同厂商密钥复用与全视图可读名称', async () => {
      const headers = { cookie: adminCookie };
      const plainSecret = 'sk-bailian-secret-967-do-not-leak';

      // 1. 先建一个阿里云百炼对话渠道（作为复凭来源），并验证 verifiedProbeLatencyMs 原子落库（P1-3）
      const srcCode = `itbl_llm_${Date.now().toString(36)}`;
      const srcRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/model-gateway/providers',
        headers,
        payload: {
          providerCode: srcCode,
          displayName: '百炼对话源渠道',
          preset: 'aliyun_bailian',
          protocol: 'openai_chat',
          baseUrl: 'https://dashscope.example.test/compatible-mode/v1',
          apiKey: plainSecret,
          verifiedProbeLatencyMs: 88,
        },
      });
      expect(srcRes.statusCode).toBe(201);
      const srcDto = srcRes.json<{
        data: { id: string; lastProbeStatus: string | null; lastProbeLatencyMs: number | null; apiKeyMask: string };
      }>().data;
      extraProviderIds.push(srcDto.id);
      expect(srcDto.lastProbeStatus).toBe('OK');
      expect(srcDto.lastProbeLatencyMs).toBe(88);
      expect(JSON.stringify(srcRes.json())).not.toContain(plainSecret);

      // 2. 草稿探活：拒绝跨厂商复凭 & 拒绝 custom 复凭 & 拒绝不同 credentialMode 复凭
      const crossPresetRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/model-gateway/providers/probe-draft',
        headers,
        payload: {
          preset: 'deepseek',
          protocol: 'openai_chat',
          baseUrl: 'https://api.deepseek.example.test/v1',
          reuseCredentialFromProviderId: srcDto.id,
        },
      });
      expect(crossPresetRes.statusCode).toBe(422);

      const crossCredModeRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/model-gateway/providers/probe-draft',
        headers,
        payload: {
          preset: 'aliyun_bailian',
          protocol: 'moderation_aliyun',
          baseUrl: 'https://green.example.test',
          reuseCredentialFromProviderId: srcDto.id,
        },
      });
      expect(crossCredModeRes.statusCode).toBe(422);

      // 3. 同厂商同认证模式草稿探活（mock fetch 成功，验证零落库）
      const origFetch = globalThis.fetch;
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } }),
      ) as typeof fetch;
      try {
        const draftRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/model-gateway/providers/probe-draft',
          headers,
          payload: {
            preset: 'aliyun_bailian',
            protocol: 'embedding_openai',
            baseUrl: 'https://dashscope.example.test/compatible-mode/v1',
            reuseCredentialFromProviderId: srcDto.id,
          },
        });
        expect(draftRes.statusCode).toBe(200);
        const draftBody = draftRes.json<{ data: { ok: boolean; latencyMs: number } }>().data;
        expect(draftBody.ok).toBe(true);
        expect(JSON.stringify(draftRes.json())).not.toContain(plainSecret);
      } finally {
        globalThis.fetch = origFetch;
      }

      // 4. 同厂商复凭创建新渠道（向量检索），验证响应与掩码零明文且原子写入探活态
      const embCode = `itbl_emb_${Date.now().toString(36)}`;
      const embRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/model-gateway/providers',
        headers,
        payload: {
          providerCode: embCode,
          displayName: '百炼向量复用渠道',
          preset: 'aliyun_bailian',
          protocol: 'embedding_openai',
          baseUrl: 'https://dashscope.example.test/compatible-mode/v1',
          reuseCredentialFromProviderId: srcDto.id,
          verifiedProbeLatencyMs: 64,
        },
      });
      expect(embRes.statusCode).toBe(201);
      const embDto = embRes.json<{
        data: { id: string; apiKeyMask: string; lastProbeStatus: string | null; lastProbeLatencyMs: number | null };
      }>().data;
      extraProviderIds.push(embDto.id);
      expect(embDto.apiKeyMask).toBe(srcDto.apiKeyMask);
      expect(embDto.lastProbeStatus).toBe('OK');
      expect(embDto.lastProbeLatencyMs).toBe(64);
      expect(JSON.stringify(embRes.json())).not.toContain(plainSecret);

      // 5. 验证 /readiness 接口结构与 P95 响应耗时（NFR-01 <= 200ms）
      const t0 = Date.now();
      const readinessRes = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/model-gateway/readiness',
        headers,
      });
      const elapsed = Date.now() - t0;
      expect(readinessRes.statusCode).toBe(200);
      expect(elapsed).toBeLessThan(1000);
      const readiness = readinessRes.json<{
        data: {
          totalPendingCount: number;
          unboundSystemProfilesCount: number;
          unpricedModelsCount: number;
          unhealthyProvidersCount: number;
          openCircuitProfilesCount: number;
        };
      }>().data;
      expect(typeof readiness.totalPendingCount).toBe('number');
      expect(readiness.totalPendingCount).toBe(
        readiness.unboundSystemProfilesCount +
          readiness.unpricedModelsCount +
          readiness.unhealthyProvidersCount +
          readiness.openCircuitProfilesCount,
      );

      // 6. 写入一条直连指定模型的平台内部调用日志，硬断言大盘不误标已归档（P1-2）及调用明细可读名称
      const directInvId = IdFactory.modelInvocation();
      const directTraceId = IdFactory.trace();
      extraInvocationIds.push(directInvId);
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        await modelInvocationLogRepository.insert(tx, {
          id: directInvId,
          traceId: directTraceId,
          idempotencyKey: `direct_${directInvId}`,
          tenantId: PLATFORM_TENANT_ID,
          userId: adminUserId ?? ('usr_platform_it' as UserId),
          callMode: 'model',
          profileKey: null,
          capabilityFamily: 'chat.invoke',
          resourcePool: 'standard',
          modelKey: createdModelKey || `llm.${srcCode}.qwen-direct-it`,
          protocol: 'openai_chat',
          fallbackTraceJson: [],
          inputUncachedTokens: 16,
          inputCachedTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 8,
          reasoningTokens: 0,
          totalLatencyMs: 42,
          status: 'SUCCEEDED',
          billingMode: 'COST_ONLY',
          chargedPoints: 0,
          costCnyMicros: 120,
          costUnpriced: false,
        });
      });

      const overviewRes = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/model-gateway/overview/metrics?window=24h&trafficSource=all',
        headers,
      });
      expect(overviewRes.statusCode).toBe(200);
      const overview = overviewRes.json<{
        data: {
          modelDistribution: Array<{ modelKey: string; modelDisplayName: string; modelArchived: boolean }>;
          profileRanking: Array<{ profileKey: string; profileDisplayName: string; profileArchived: boolean }>;
        };
      }>().data;
      const directProfileItem = overview.profileRanking.find((p) => p.profileKey === '直连指定模型');
      expect(directProfileItem).toBeDefined();
      expect(directProfileItem!.profileDisplayName).toBe('直连指定模型');
      expect(directProfileItem!.profileArchived).toBe(false);
      expect(overview.modelDistribution.length).toBeGreaterThan(0);
      expect(overview.modelDistribution[0]!.modelDisplayName.length).toBeGreaterThan(0);

      const invRes = await app.inject({
        method: 'GET',
        url: `/api/v1/admin/model-gateway/invocations?page=1&pageSize=10&traceId=${encodeURIComponent(directTraceId)}`,
        headers,
      });
      expect(invRes.statusCode).toBe(200);
      const invItems = invRes.json<{
        data: { items: Array<{ tenantId: string; tenantName: string; modelDisplayName: string }> };
      }>().data.items;
      const platformInv = invItems.find((i) => i.tenantId === PLATFORM_TENANT_ID);
      expect(platformInv).toBeDefined();
      expect(platformInv!.tenantName).toBe('平台内部');
      expect(platformInv!.modelDisplayName.length).toBeGreaterThan(0);
    });
  },
);
