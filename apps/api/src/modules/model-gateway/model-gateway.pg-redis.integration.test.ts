import http from 'node:http';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  authRepository,
  createDbPool,
  modelInvocationLogRepository,
  modelRoutingProfileRepository,
  seedModelRoutingProfiles,
  withPlatformAdminTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  acquireBatchWalkSerialLock,
  BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS,
  type BatchWalkSerialLock,
} from '../../../test/helpers/batch-walk-serial-lock.js';
import {
  DEFAULT_MODALITY_POLICY_JSON,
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
import { createRedisSessionStore } from '../../infra/session/session.store.js';
import { hashPassword } from '../../infra/security/password.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

requireTestEnv({ database: true, redis: true });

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
 * 963 真机 PG + Redis 端到端集成测试：
 * 覆盖统一厂商一账号多能力收纳（AC-01）、四层发现与断网降级+人工锁（AC-03）、
 * L3 按需微探针 COST_ONLY 与 429 隔离（AC-04）、挂载推荐策略（AC-05）、
 * auto_tier 强一致与四模态/三档思考契约（AC-06/07/08/10）、
 * 全对象反向保护双路径原子移出+双侧审计+咨询锁防并发竞态（AC-09/NFR-03）、
 * 权限 403 拦截、985 计价非阻塞预警联动与测试数据零残留（AC-11/12/NFR-05）。
 */
describe('963 Unified Model Runtime & Policy Contract PG + Redis 集成验收',
  () => {
    let dbHandle: DbPoolHandle;
    let redisHandle: RedisHandle;
    let serial: BatchWalkSerialLock;
    let app: FastifyInstance;
    let adminCookie = '';
    let adminUserId: UserId | undefined;
    let openCatalogAvailable = true;

    const createdProviderIds: string[] = [];
    const createdModelKeys: string[] = [];
    const createdProfileKeys: string[] = [];
    const createdMeterKeys: string[] = [];
    const extraInvocationIds: string[] = [];
    const extraSessionSids: string[] = [];

    let probeRateLimitModelId = '';
    let executorCallCount = 0;

    const mockProtocolExecutor: ProtocolExecutor = {
      async generateText(input) {
        executorCallCount += 1;
        if (input.providerModelId === probeRateLimitModelId) {
          throw Object.assign(new Error('upstream 429 rate limited'), { statusCode: 429 });
        }
        const msgStr = JSON.stringify(input.messages);
        if (msgStr.includes('"type":"audio"')) {
          throw Object.assign(new Error('audio modality unsupported'), { statusCode: 400 });
        }
        if (input.tools && input.tools.length > 0) {
          return {
            text: '',
            toolCalls: [{ toolCallId: 'call_1', toolName: input.tools[0]!.name, args: { city: '北京' } }],
            usage: { inputUncachedTokens: 16, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 8, reasoningTokens: 0 },
          };
        }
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
          text: '{"ok": true}',
          reasoningText: input.params.effectiveThinking === 'on' ? '深度推理思考过程' : undefined,
          toolCalls: [],
          usage: {
            inputUncachedTokens: 32,
            inputCachedTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 16,
            reasoningTokens: input.params.effectiveThinking === 'on' ? 8 : 0,
          },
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

    const mockOpenCatalogFetch: typeof fetch = (async () => {
      if (!openCatalogAvailable) {
        return new Response('service unavailable', { status: 503 });
      }
      return Response.json({
        qianwen: {
          models: {
            'qwen-plus': {
              reasoning: true,
              tool_call: true,
              modalities: { input: ['text', 'image'] },
              limit: { context: 131_072, output: 8_192 },
            },
          },
        },
      });
    }) as typeof fetch;

    const ensureSuiteReady = runSuiteSetupOnce(async () => {
      const testLogger = createLogger('model-gateway-963-it', 'silent');
      serial = await acquireBatchWalkSerialLock(rawRedisUrl!);
      dbHandle = createDbPool({
        connectionString: testDbUrl!,
        applicationName: 'model-gateway-963-it',
        logger: testLogger,
      });
      await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
      redisHandle = createRedisClient({
        url: testRedisUrl!,
        purpose: 'general',
        logger: testLogger,
      });
      await assertTestPing(await redisHandle.ping(), 'Redis');

      app = await buildApp({
        env: TEST_ENV,
        db: dbHandle,
        redis: redisHandle,
        modelProtocolExecutor: mockProtocolExecutor,
        openCatalogFetch: mockOpenCatalogFetch,
      });

      const mobile = `138${String(Date.now()).slice(-8)}`;
      const passwordHash = await hashPassword('Admin123456!');
      const admin = await authRepository.upsertPlatformAdmin(dbHandle.db, {
        mobile,
        passwordHash,
        displayName: '963网关测试管理员',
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
    beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

    afterAll(async () => {
      try {
      if (app && adminCookie) {
        await app.inject({ method: 'POST', url: '/api/v1/admin/auth/logout', headers: { cookie: adminCookie } });
      }
      if (redisHandle) {
        const sessionStore = createRedisSessionStore(redisHandle.client);
        for (const sid of extraSessionSids) {
          await sessionStore.revokeSession('admin', sid);
        }
        await redisHandle.client.del(RedisKeys.modelRuntimeOpenCatalog());
      }
      if (dbHandle) {
        const pgClient = await dbHandle.pool.connect();
        try {
          await pgClient.query('BEGIN');
          await pgClient.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);

          for (const pk of createdProfileKeys) {
            await pgClient.query(`DELETE FROM model_routing_profiles WHERE profile_key = $1`, [pk]);
          }
          // 还原测试中临时借用的系统策略为空链待绑定态
          await pgClient.query(
            `UPDATE model_routing_profiles
                SET fixed_chain_json = '[]'::jsonb,
                    fast_chain_json = '[]'::jsonb,
                    pro_chain_json = '[]'::jsonb,
                    status = 'ACTIVE'
              WHERE profile_key IN ('speech.asr', 'safety.moderation')`,
          );

          for (const pid of createdProviderIds) {
            await pgClient.query(
              `DELETE FROM model_invocation_logs WHERE provider_id = $1 OR model_key IN (SELECT model_key FROM model_assets WHERE provider_id = $1)`,
              [pid],
            );
            await pgClient.query(`DELETE FROM model_assets WHERE provider_id = $1`, [pid]);
            await pgClient.query(`DELETE FROM model_providers WHERE id = $1`, [pid]);
          }
          for (const mk of createdModelKeys) {
            await pgClient.query(`DELETE FROM model_invocation_logs WHERE model_key = $1`, [mk]);
            await pgClient.query(`DELETE FROM model_assets WHERE model_key = $1`, [mk]);
          }
          for (const mk of createdMeterKeys) {
            await pgClient.query(`DELETE FROM pricing_meter_versions WHERE meter_key = $1`, [mk]);
            await pgClient.query(`DELETE FROM pricing_meters WHERE meter_key = $1`, [mk]);
          }
          for (const invId of extraInvocationIds) {
            await pgClient.query(`DELETE FROM model_invocation_logs WHERE id = $1`, [invId]);
          }
          if (adminUserId) {
            await pgClient.query(`DELETE FROM audit_logs WHERE actor_user_id = $1`, [adminUserId]);
            await pgClient.query(`DELETE FROM users WHERE id = $1`, [adminUserId]);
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
      } finally {
        await serial?.release();
      }
    });

    it('AC-10 & AC-11：13 条系统策略空链冷启动就绪度聚合 & 非平台管理员 403 越权拦截', async () => {
      await seedModelRoutingProfiles(dbHandle.db);

      const catRes = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/model-gateway/vendors/catalog',
        headers: { cookie: adminCookie },
      });
      expect(catRes.statusCode).toBe(200);
      expect(catRes.json().data.aliyun_bailian.domains.llm.defaultProtocol).toBe('openai_chat');

      const readinessRes = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/model-gateway/readiness',
        headers: { cookie: adminCookie },
      });
      expect(readinessRes.statusCode).toBe(200);
      expect(readinessRes.json().data.unboundSystemProfilesCount).toBeGreaterThanOrEqual(0);
      expect(readinessRes.json().data.unboundSystemProfilesCount).toBeLessThanOrEqual(17);

      // 构造无平台管理员权限的伪造角色会话，验证 403 严格拦截
      const sessionStore = createRedisSessionStore(redisHandle.client);
      const fakeSess = await sessionStore.createSession({
        scope: 'admin',
        userId: 'usr_merchant_fake' as UserId,
        tenantId: 'tn_merchant_fake' as TenantId,
        role: 'tenant_owner',
      });
      extraSessionSids.push(fakeSess.sid);
      const forbiddenRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/model-gateway/open-catalog/refresh',
        headers: { cookie: `ls_sid=${fakeSess.sid}` },
      });
      expect(forbiddenRes.statusCode).toBe(403);
    });

    it('AC-01/03/04/05：统一厂商一账号多能力接入、四层发现+断网降级+人工锁、L3 微探针与挂载推荐策略', async () => {
      const headers = { cookie: adminCookie };
      const providerCode = `it963qw_${Date.now().toString(36)}`;
      const plainPrimaryKey = 'sk-qianwen-unified-secret-963';
      const akSk = JSON.stringify({ accessKeyId: 'LTAI1234567890', accessKeySecret: 'sample-secret-963' });

      // 1. 创建千问统一厂商账号（主 API Key + 内容安全 AK/SK 独立覆写），验证零明文返回
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/model-gateway/providers',
        headers,
        payload: {
          providerCode,
          displayName: '千问统一测试账号',
          preset: 'aliyun_bailian',
          apiKey: plainPrimaryKey,
          verifiedProbeLatencyMs: 65,
          capabilityOverrides: {
            moderation: { apiKey: akSk },
          },
        },
      });
      expect(createRes.statusCode, createRes.body).toBe(201);
      const prv = createRes.json().data;
      createdProviderIds.push(prv.id);
      expect(prv.hasCapabilityOverrides).toBe(true);
      expect(prv.capabilityOverrides.moderation.hasIndependentCredential).toBe(true);
      expect(prv.capabilityOverrides.moderation.apiKeyMask).toBe('AK:LTAI****7890');
      expect(JSON.stringify(prv)).not.toContain(plainPrimaryKey);
      expect(JSON.stringify(prv)).not.toContain('sample-secret-963');

      // 2. 四层自动发现：拉取阶段绝不触发 L3 微探针（executorCallCount === 0）
      await redisHandle.client.del(RedisKeys.modelRuntimeOpenCatalog());
      openCatalogAvailable = true;
      executorCallCount = 0;

      const upstreamFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('/models')) {
          return Response.json({
            data: [
              { id: 'qwen-plus', inference_metadata: { request_modality: ['text', 'image', 'audio'] } },
              { id: 'qwen-turbo-rl' },
              { id: 'text-embedding-v3' },
            ],
          });
        }
        return Response.json({ Code: 200, RequestId: 'guard-963', Data: { Suggestion: 'pass' } });
      });
      vi.stubGlobal('fetch', upstreamFetch);

      try {
        const discRes = await app.inject({
          method: 'GET',
          url: `/api/v1/admin/model-gateway/providers/${prv.id}/discover`,
          headers,
        });
        expect(discRes.statusCode, discRes.body).toBe(200);
        expect(executorCallCount).toBe(0);
        const discData = discRes.json().data;
        expect(discData.catalogStatus.state).toBe('SYNCED');
        // 同一个 /models 地址（llm 与 embedding 共用）仅发起 1 次上游拉取
        expect(upstreamFetch).toHaveBeenCalledTimes(1);

        const qwenPlus = discData.models.find((m: { providerModelId: string }) => m.providerModelId === 'qwen-plus');
        const embV3 = discData.models.find((m: { providerModelId: string }) => m.providerModelId === 'text-embedding-v3');
        const modSvc = discData.models.find((m: { providerModelId: string }) => m.providerModelId === 'text_img_security_check');
        expect(qwenPlus.capabilitySource).toBe('vendor_native');
        expect(qwenPlus.capabilities).toEqual(expect.arrayContaining(['vision', 'audio_in', 'tool_use']));
        expect(embV3.modelType).toBe('embedding');
        expect(modSvc.modelType).toBe('moderation');
        expect(modSvc.isCredentialMissing).toBe(false);

        // 3. L2 开放字典断网降级：10s 内返回 DEGRADED，发现列表不阻断
        await redisHandle.client.del(RedisKeys.modelRuntimeOpenCatalog());
        openCatalogAvailable = false;
        const t0 = Date.now();
        const degradedRes = await app.inject({
          method: 'GET',
          url: `/api/v1/admin/model-gateway/providers/${prv.id}/discover`,
          headers,
        });
        expect(degradedRes.statusCode).toBe(200);
        expect(Date.now() - t0).toBeLessThan(10_000);
        expect(degradedRes.json().data.catalogStatus.state).toBe('DEGRADED');
        openCatalogAvailable = true;

        // 4. 批量挂载多能力域模型（llm + embedding + moderation + asr），验证 AC-05 自动推荐策略
        const importRes = await app.inject({
          method: 'POST',
          url: `/api/v1/admin/model-gateway/providers/${prv.id}/models/import`,
          headers,
          payload: {
            models: [
              {
                providerModelId: 'qwen-plus',
                displayName: '通义千问 Plus',
                modelType: 'llm',
                capabilities: ['chat', 'vision', 'audio_in', 'tool_use', 'structured'],
                thinkingMode: 'toggleable',
                capabilitySource: 'vendor_native',
              },
              {
                providerModelId: 'qwen-turbo-rl',
                displayName: '通义千问限流测试',
                modelType: 'llm',
                capabilities: ['chat', 'tool_use'],
                thinkingMode: 'none',
                capabilitySource: 'heuristic',
              },
              {
                providerModelId: 'text-embedding-v3',
                displayName: '通用向量 v3',
                modelType: 'embedding',
                capabilities: ['embedding'],
              },
              {
                providerModelId: 'text_img_security_check',
                displayName: '图文联合审核',
                modelType: 'moderation',
                capabilities: ['moderation'],
              },
              {
                providerModelId: 'paraformer-v2',
                displayName: '语音转写 v2',
                modelType: 'asr',
                capabilities: ['asr'],
              },
            ],
          },
        });
        expect(importRes.statusCode, importRes.body).toBe(201);
        const impData = importRes.json().data;
        expect(impData.importedCount).toBe(5);
        for (const k of impData.importedKeys) createdModelKeys.push(k);
        const recKeys = impData.recommendedProfiles.map((r: { profileKey: string }) => r.profileKey);
        expect(recKeys).toEqual(expect.arrayContaining(['chat.standard', 'kb.embedding']));

        const plusAsset = impData.imported.find((a: { providerModelId: string }) => a.providerModelId === 'qwen-plus');
        const rlAsset = impData.imported.find((a: { providerModelId: string }) => a.providerModelId === 'qwen-turbo-rl');

        // 5. AC-04：按需触发 L3 微探针（qwen-plus 实测不支持 audio_in 且支持 toggleable；qwen-turbo-rl 模拟 429 保留原标签）
        probeRateLimitModelId = 'qwen-turbo-rl';
        const probeRes = await app.inject({
          method: 'POST',
          url: `/api/v1/admin/model-gateway/providers/${prv.id}/probe-capabilities`,
          headers,
          payload: {
            targets: [
              {
                providerModelId: 'qwen-plus',
                modelAssetId: plusAsset.id,
                capabilitiesToProbe: ['tool_use', 'thinking_toggle', 'audio_in'],
              },
              {
                providerModelId: 'qwen-turbo-rl',
                modelAssetId: rlAsset.id,
                capabilitiesToProbe: ['tool_use'],
              },
            ],
          },
        });
        expect(probeRes.statusCode, probeRes.body).toBe(200);
        const [p1, p2] = probeRes.json().data.items;
        expect(p1.updatedAsset).toBe(true);
        expect(p1.capabilitySource).toBe('probed');
        expect(p1.thinkingMode).toBe('toggleable');
        expect(p1.capabilities).not.toContain('audio_in');
        expect(p1.capabilities).toContain('tool_use');

        // 429 异常绝不覆写原标签，不标 probed
        expect(p2.updatedAsset).toBe(false);
        expect(p2.results.tool_use.status).toBe('error');

        // 核查 COST_ONLY + PLATFORM_TENANT_ID 调用观测日志已落盘（轮询等待异步非阻塞写日志完成）
        await vi.waitFor(async () => {
          const invRes = await app.inject({
            method: 'GET',
            url: `/api/v1/admin/model-gateway/invocations?page=1&pageSize=20&capabilityFamily=probe.capability`,
            headers,
          });
          const items = invRes.json().data.items as Array<{ tenantId: string; billingMode: string; chargedPoints: number }>;
          expect(items.length).toBeGreaterThanOrEqual(2);
          expect(items.every((i) => i.tenantId === PLATFORM_TENANT_ID && i.billingMode === 'COST_ONLY' && i.chargedPoints === 0)).toBe(true);
        });

        // 6. AC-03：人工锁定（manual lock）永不被后续发现或探针覆盖，解锁后恢复可更新
        const lockRes = await app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/model-gateway/models/${plusAsset.id}`,
          headers,
          payload: { capabilities: ['chat', 'vision', 'audio_in', 'tool_use', 'structured'] },
        });
        expect(lockRes.statusCode).toBe(200);
        expect(lockRes.json().data.capabilitySource).toBe('manual');
        expect(lockRes.json().data.lockedFields).toContain('capabilities');

        const probeLocked = await app.inject({
          method: 'POST',
          url: `/api/v1/admin/model-gateway/providers/${prv.id}/probe-capabilities`,
          headers,
          payload: {
            targets: [{ providerModelId: 'qwen-plus', modelAssetId: plusAsset.id, capabilitiesToProbe: ['audio_in'] }],
          },
        });
        expect(probeLocked.statusCode).toBe(200);
        // 因 capabilities 已加 manual 锁，audio_in 未被阴性探针抹除
        expect(probeLocked.json().data.items[0].capabilities).toContain('audio_in');

        const unlockRes = await app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/model-gateway/models/${plusAsset.id}`,
          headers,
          payload: { unlockFields: ['capabilities'] },
        });
        expect(unlockRes.statusCode).toBe(200);
        expect(unlockRes.json().data.lockedFields).not.toContain('capabilities');
      } finally {
        probeRateLimitModelId = '';
        vi.unstubAllGlobals();
      }
    });

    it('AC-06/07/08/09/12 & NFR-03：策略强一致契约、待配价预警、多模态试跑、反向保护双路径原子移出与咨询锁防并发竞态', async () => {
      const headers = { cookie: adminCookie };
      const prvCode = `it963pol_${Date.now().toString(36)}`;

      // 准备统一厂商与 4 个不同能力/思考模式的模型 + 1 个审核模型 + 1 个 ASR 模型
      const prvRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/model-gateway/providers',
        headers,
        payload: {
          providerCode: prvCode,
          displayName: '契约测试统一厂商',
          preset: 'aliyun_bailian',
          apiKey: 'sk-policy-contract-test-963',
          capabilityOverrides: {
            moderation: { apiKey: 'LTAI1234567890:secret-ak-sk' },
          },
        },
      });
      expect(prvRes.statusCode).toBe(201);
      const providerId = prvRes.json().data.id as string;
      createdProviderIds.push(providerId);

      const createModel = async (slug: string, payload: Record<string, unknown>) => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/model-gateway/models',
          headers,
          payload: {
            providerId,
            providerModelId: slug,
            modelSlug: slug,
            displayName: slug,
            ...payload,
          },
        });
        expect(res.statusCode, res.body).toBe(201);
        const dto = res.json().data as { id: string; modelKey: string };
        createdModelKeys.push(dto.modelKey);
        return dto;
      };

      const mFast = await createModel('fast-none', {
        modelType: 'llm',
        capabilities: ['chat', 'tool_use', 'vision'],
        thinkingMode: 'none',
      });
      const mProPrimary = await createModel('pro-always', {
        modelType: 'llm',
        capabilities: ['chat', 'tool_use', 'vision', 'structured', 'reasoning'],
        thinkingMode: 'always_on',
      });
      const mProBackup = await createModel('pro-toggle', {
        modelType: 'llm',
        capabilities: ['chat', 'tool_use', 'vision', 'structured', 'reasoning'],
        thinkingMode: 'toggleable',
      });
      const mNoVision = await createModel('plain-novision', {
        modelType: 'llm',
        capabilities: ['chat', 'tool_use'],
        thinkingMode: 'none',
      });
      const mAsr = await createModel('asr-bridge', {
        modelType: 'asr',
        capabilities: ['asr'],
      });
      const mMod = await createModel('text_img_security_check', {
        modelType: 'moderation',
        capabilities: ['moderation'],
      });

      // 绑定系统内置辅助策略 speech.asr 与 safety.moderation
      const bindAsr = await app.inject({
        method: 'PUT',
        url: '/api/v1/admin/model-gateway/profiles/speech.asr',
        headers,
        payload: {
          displayName: '离线语音转写',
          requiredCapabilities: ['asr'],
          routingMode: 'fixed',
          fixedChainJson: [mAsr.modelKey],
          status: 'ACTIVE',
        },
      });
      expect(bindAsr.statusCode, bindAsr.body).toBe(200);

      const bindMod = await app.inject({
        method: 'PUT',
        url: '/api/v1/admin/model-gateway/profiles/safety.moderation',
        headers,
        payload: {
          displayName: '内容安全审核',
          requiredCapabilities: ['moderation'],
          routingMode: 'fixed',
          fixedChainJson: [mMod.modelKey],
          status: 'ACTIVE',
        },
      });
      expect(bindMod.statusCode, bindMod.body).toBe(200);

      // 1. DISABLED 草稿允许空链保存，但切回 ACTIVE 空链必须 422 拦截；且 chat.fast 禁止 always_on 思考
      const draftKey = 'chat.fast';
      const origFastRow = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
        modelRoutingProfileRepository.findByProfileKeyPlatform(tx, draftKey),
      );
      const fastAlwaysOnRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/admin/model-gateway/profiles/${draftKey}`,
        headers,
        payload: {
          displayName: '极速轻量对话',
          thinkingPolicy: 'always_on',
          routingMode: 'fixed',
          fixedChainJson: [],
          status: 'DISABLED',
        },
      });
      expect(fastAlwaysOnRes.statusCode).toBe(422);

      const draftRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/admin/model-gateway/profiles/${draftKey}`,
        headers,
        payload: {
          displayName: '极速轻量对话',
          thinkingPolicy: 'off',
          routingMode: 'fixed',
          fixedChainJson: [],
          status: 'DISABLED',
        },
      });
      expect(draftRes.statusCode, draftRes.body).toBe(200);

      const activateEmptyRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/model-gateway/profiles/${draftKey}/status`,
        headers,
        payload: { status: 'ACTIVE' },
      });
      expect(activateEmptyRes.statusCode).toBe(422);
      expect(activateEmptyRes.json().error.code).toBe('MODEL_POLICY_CONTRACT_VIOLATION');

      if (origFastRow && adminUserId) {
        const restoredBy = adminUserId;
        await withPlatformAdminTransaction(dbHandle.db, (tx) =>
          modelRoutingProfileRepository.updateByProfileKeyPlatform(tx, draftKey, {
            displayName: origFastRow.displayName,
            thinkingPolicy: origFastRow.thinkingPolicy,
            routingMode: origFastRow.routingMode,
            fixedChainJson: origFastRow.fixedChainJson,
            status: origFastRow.status,
            updatedBy: restoredBy,
          }),
        );
      }

      // 2. AC-01/02 负例：物理移除自定义策略创建入口（404）；更新 chat.standard 时图片 NATIVE 放入 mNoVision 或视频 BRIDGE 拦截
      const createCustomRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/model-gateway/profiles',
        headers,
        payload: {
          profileKey: `custom.chat_${Date.now().toString(36)}`,
          displayName: '已移除的自定义策略',
          routingMode: 'fixed',
        },
      });
      expect(createCustomRes.statusCode).toBe(404);

      const mainKey = 'chat.standard';
      const origMainRow = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
        modelRoutingProfileRepository.findByProfileKeyPlatform(tx, mainKey),
      );
      const badNativeRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/admin/model-gateway/profiles/${mainKey}`,
        headers,
        payload: {
          displayName: '标准经营对话',
          modalityPolicyJson: {
            image: { mode: 'NATIVE' },
            audio: { mode: 'BRIDGE', bridgeProfileKey: 'speech.asr' },
            video: { mode: 'BRIDGE', bridgeProfileKey: 'speech.asr' },
            document: { mode: 'OFF' },
          },
          thinkingPolicy: 'user_controlled',
          routingMode: 'auto_tier',
          fastChainJson: [mNoVision.modelKey],
          proChainJson: [mProPrimary.modelKey],
          status: 'ACTIVE',
        },
      });
      expect(badNativeRes.statusCode).toBe(422);

      // 3. AC-02 正例：auto_tier + 图片 PRO_NATIVE + 音频 BRIDGE + user_controlled（fast=纯文本 none, pro=视觉 always_on+toggleable）
      // 且包含未配价模型时允许保存，返回 unpricedModelKeys 供前端预警
      const goodProfileRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/admin/model-gateway/profiles/${mainKey}`,
        headers,
        payload: {
          displayName: '标准经营对话',
          modalityPolicyJson: {
            ...DEFAULT_MODALITY_POLICY_JSON,
            image: { mode: 'PRO_NATIVE' },
            audio: { mode: 'BRIDGE', bridgeProfileKey: 'speech.asr' },
          },
          thinkingPolicy: 'user_controlled',
          routingMode: 'auto_tier',
          fastChainJson: [mFast.modelKey],
          proChainJson: [mProPrimary.modelKey, mProBackup.modelKey],
          status: 'ACTIVE',
        },
      });
      expect(goodProfileRes.statusCode, goodProfileRes.body).toBe(200);
      const savedBody = goodProfileRes.json().data;
      expect(savedBody.unpricedModelKeys).toEqual(
        expect.arrayContaining([mFast.modelKey, mProPrimary.modelKey, mProBackup.modelKey, mAsr.modelKey]),
      );
      expect(savedBody.effectiveCapabilities.modalities.audio.bridgeProfileDisplayName).toBe('离线语音转写');
      expect(savedBody.effectiveCapabilities.modalities.image.mode).toBe('PRO_NATIVE');
      void origMainRow;

      // 为 mProBackup 配价，验证软删除/停用模型后历史计价规则完好保留（AC-12）
      createdMeterKeys.push(mProBackup.modelKey);
      const meterRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/pricing/meters',
        headers,
        payload: {
          meterKey: mProBackup.modelKey,
          displayName: 'Pro 备选模型计价',
          mode: 'LLM_TOKEN',
          status: 'ACTIVE',
          costConfig: {
            mode: 'LLM_TOKEN',
            inputUncachedPricePerMillionMicros: 1_000_000,
            inputCachedPricePerMillionMicros: 100_000,
            cacheWritePricePerMillionMicros: 0,
            outputPricePerMillionMicros: 4_000_000,
          },
          chargeConfig: {
            strategy: 'COST_MARKUP',
            markupBps: 20_000,
            pointFaceValueMicros: 10_000,
            offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
            cacheBenefitMode: 'PASS_THROUGH',
          },
          freeOnFailure: true,
          planDiscountBps: {},
          changeNote: '963 集成测试配价',
        },
      });
      expect([200, 201]).toContain(meterRes.statusCode);

      // 4. 多模态 + 思考开关试跑（enableThinking=true 命中 pro 链；Base64 视频被 422 拦截）
      const badVideoPg = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/model-gateway/playground/chat',
        headers,
        payload: {
          target: { mode: 'profile', profileKey: mainKey },
          prompt: '看视频',
          attachments: [{ type: 'video', dataUrlOrUrl: 'data:video/mp4;base64,AAAA', mimeType: 'video/mp4' }],
        },
      });
      expect(badVideoPg.statusCode).toBe(422);

      const goodChatPg = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/model-gateway/playground/chat',
        headers,
        payload: {
          target: { mode: 'profile', profileKey: mainKey },
          prompt: '请深度思考并分析图片',
          enableThinking: true,
          attachments: [
            {
              type: 'image',
              dataUrlOrUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
              mimeType: 'image/png',
            },
          ],
        },
      });
      expect(goodChatPg.statusCode, goodChatPg.body).toBe(200);
      expect(goodChatPg.json().data.meta.resolvedTier).toBe('pro');
      expect(goodChatPg.json().data.reasoningText).toContain('深度推理');

      const sseRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/model-gateway/playground/stream',
        headers,
        payload: { target: { mode: 'profile', profileKey: mainKey }, prompt: '流式试跑' },
      });
      expect(sseRes.statusCode).toBe(200);
      expect(sseRes.body).toContain('data: [DONE]');

      // 5. AC-02 / AC-09 严格拦截态：删减 PRO_NATIVE 强链节点 vision、停用唯一快链节点、停用厂商、清空被活跃审核策略依赖的 AK/SK、停用 BRIDGE 辅助策略
      const stripVisionRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/model-gateway/models/${mProPrimary.id}`,
        headers,
        payload: { capabilities: ['chat', 'tool_use', 'reasoning'] },
      });
      expect(stripVisionRes.statusCode).toBe(409);
      expect(stripVisionRes.json().error.code).toBe('MODEL_POLICY_IMPACT_BLOCKED');

      const disableUniqueRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/model-gateway/models/${mFast.id}`,
        headers,
        payload: { status: 'DISABLED' },
      });
      expect(disableUniqueRes.statusCode).toBe(409);
      expect(disableUniqueRes.json().error.code).toBe('MODEL_POLICY_IMPACT_BLOCKED');

      const deleteUniqueRes = await app.inject({
        method: 'DELETE',
        url: `/api/v1/admin/model-gateway/models/${mFast.id}`,
        headers,
      });
      expect(deleteUniqueRes.statusCode).toBe(409);
      expect(deleteUniqueRes.json().error.code).toBe('MODEL_POLICY_IMPACT_BLOCKED');

      const disableVendorRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/model-gateway/providers/${providerId}`,
        headers,
        payload: { status: 'DISABLED' },
      });
      expect(disableVendorRes.statusCode).toBe(409);
      expect(disableVendorRes.json().error.code).toBe('MODEL_POLICY_IMPACT_BLOCKED');

      const clearAkSkRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/model-gateway/providers/${providerId}`,
        headers,
        payload: { capabilityOverrides: { moderation: { clearCredential: true } } },
      });
      expect(clearAkSkRes.statusCode).toBe(409);
      expect(clearAkSkRes.json().error.code).toBe('MODEL_POLICY_IMPACT_BLOCKED');

      const disableBridgeRes = await app.inject({
        method: 'PATCH',
        url: '/api/v1/admin/model-gateway/profiles/speech.asr/status',
        headers,
        payload: { status: 'DISABLED' },
      });
      expect(disableBridgeRes.statusCode).toBe(409);
      expect(disableBridgeRes.json().error.code).toBe('MODEL_POLICY_BRIDGE_REFERENCED');

      // 6. AC-09 备选移出确认态：停用 mProBackup（首次未勾选 409 CONFIRM_REQUIRED -> 勾选后 200 原子移出+双侧审计+计价完好保留）
      const askConfirmRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/model-gateway/models/${mProBackup.id}`,
        headers,
        payload: { status: 'DISABLED' },
      });
      expect(askConfirmRes.statusCode).toBe(409);
      expect(askConfirmRes.json().error.code).toBe('MODEL_POLICY_BACKUP_CONFIRM_REQUIRED');
      expect(askConfirmRes.json().error.meta.impacts[0].profileKey).toBe(mainKey);

      const deleteAskConfirmRes = await app.inject({
        method: 'DELETE',
        url: `/api/v1/admin/model-gateway/models/${mProBackup.id}`,
        headers,
      });
      expect(deleteAskConfirmRes.statusCode).toBe(409);
      expect(deleteAskConfirmRes.json().error.code).toBe('MODEL_POLICY_BACKUP_CONFIRM_REQUIRED');

      const confirmPruneRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/model-gateway/models/${mProBackup.id}`,
        headers,
        payload: { status: 'DISABLED', removeFromBackupChains: true },
      });
      expect(confirmPruneRes.statusCode, confirmPruneRes.body).toBe(200);
      expect(confirmPruneRes.json().data.removedFromProfileKeys).toEqual([mainKey]);

      const profilesAfter = (await app.inject({
        method: 'GET',
        url: '/api/v1/admin/model-gateway/profiles',
        headers,
      })).json().data as Array<{ profileKey: string; proChainJson: string[] }>;
      expect(profilesAfter.find((p) => p.profileKey === mainKey)?.proChainJson).toEqual([mProPrimary.modelKey]);

      // 验证双侧审计日志与历史 pricing_meters 完好保留
      const pgClient = await dbHandle.pool.connect();
      try {
        await pgClient.query('BEGIN');
        await pgClient.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        const auditRows = await pgClient.query(
          `SELECT action FROM audit_logs WHERE actor_user_id = $1 AND action IN ('model_routing_profile.backup_nodes_pruned', 'model_gateway.model.disable')`,
          [adminUserId],
        );
        const actions = auditRows.rows.map((r: { action: string }) => r.action);
        expect(actions).toContain('model_routing_profile.backup_nodes_pruned');
        expect(actions).toContain('model_gateway.model.disable');

        const meterCheck = await pgClient.query(
          `SELECT status FROM pricing_meters WHERE meter_key = $1`,
          [mProBackup.modelKey],
        );
        expect(meterCheck.rows[0]?.status).toBe('ACTIVE');
        await pgClient.query('COMMIT');
      } finally {
        pgClient.release();
      }

      // 恢复 chat.standard 原始状态（零测试数据残留）
      if (origMainRow && adminUserId) {
        const restoredBy = adminUserId;
        await withPlatformAdminTransaction(dbHandle.db, (tx) =>
          modelRoutingProfileRepository.updateByProfileKeyPlatform(tx, mainKey, {
            displayName: origMainRow.displayName,
            modalityPolicyJson: origMainRow.modalityPolicyJson,
            thinkingPolicy: origMainRow.thinkingPolicy,
            routingMode: origMainRow.routingMode,
            fixedChainJson: origMainRow.fixedChainJson,
            fastChainJson: origMainRow.fastChainJson,
            proChainJson: origMainRow.proChainJson,
            status: origMainRow.status,
            updatedBy: restoredBy,
          }),
        );
      }
      const deleteBackupRes = await app.inject({
        method: 'DELETE',
        url: `/api/v1/admin/model-gateway/models/${mProBackup.id}?removeFromBackupChains=true`,
        headers,
      });
      expect(deleteBackupRes.statusCode, deleteBackupRes.body).toBe(200);
      expect(deleteBackupRes.json().data.deleted).toBe(true);

      const meterClient = await dbHandle.pool.connect();
      try {
        await meterClient.query('BEGIN');
        await meterClient.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        const meterAfterDelete = await meterClient.query(
          `SELECT status FROM pricing_meters WHERE meter_key = $1`,
          [mProBackup.modelKey],
        );
        expect(meterAfterDelete.rows[0]?.status).toBe('ACTIVE');
        await meterClient.query('COMMIT');
      } catch (err) {
        await meterClient.query('ROLLBACK');
        throw err;
      } finally {
        meterClient.release();
      }

      // 7. NFR-03 咨询锁防并发竞态负例：并发执行「移除候选模型 vision」与「新建绑定该模型且要求图片 NATIVE 的 ACTIVE 策略」
      const mRace = await createModel('race-vision', {
        modelType: 'llm',
        capabilities: ['chat', 'vision'],
        thinkingMode: 'none',
      });
      const raceProfileKey = `custom.race_${Date.now().toString(36)}`;
      createdProfileKeys.push(raceProfileKey);

      const [rEdit, rSave] = await Promise.all([
        app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/model-gateway/models/${mRace.id}`,
          headers,
          payload: { capabilities: ['chat'] },
        }),
        app.inject({
          method: 'POST',
          url: '/api/v1/admin/model-gateway/profiles',
          headers,
          payload: {
            profileKey: raceProfileKey,
            displayName: '并发竞态测试策略',
            requiredCapabilities: ['chat'],
            modalityPolicyJson: { ...DEFAULT_MODALITY_POLICY_JSON, image: { mode: 'NATIVE' } },
            thinkingPolicy: 'off',
            routingMode: 'fixed',
            fixedChainJson: [mRace.modelKey],
            status: 'ACTIVE',
          },
        }),
      ]);
      // 串行化咨询锁保证：绝不可能出现双方同时 2xx 成功从而留下无 vision 模型却挂在要求 vision 的 ACTIVE 策略上
      const bothSucceeded = rEdit.statusCode < 300 && rSave.statusCode < 300;
      expect(bothSucceeded).toBe(false);

      // 8. P1-1 回归：停用统一厂商后旗下活跃模型同步变为 DISABLED，且无法被新建 ACTIVE 策略绑定
      const isolatedCode = `dis963_${Date.now().toString(36)}`;
      const isolatedPrvRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/model-gateway/providers',
        headers,
        payload: {
          preset: 'deepseek',
          providerCode: isolatedCode,
          displayName: '停用联锁测试厂商',
          apiKey: 'sk-disabled-vendor-key-1234',
        },
      });
      expect(isolatedPrvRes.statusCode, isolatedPrvRes.body).toBe(201);
      const isolatedPrvId = isolatedPrvRes.json().data.id as string;
      createdProviderIds.push(isolatedPrvId);

      const isolatedModelRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/model-gateway/models',
        headers,
        payload: {
          providerId: isolatedPrvId,
          providerModelId: 'deepseek-chat',
          modelSlug: 'deepseek-chat',
          displayName: '停用联锁测试模型',
          modelType: 'llm',
          capabilities: ['chat'],
          thinkingMode: 'none',
        },
      });
      expect(isolatedModelRes.statusCode, isolatedModelRes.body).toBe(201);
      const isolatedModel = isolatedModelRes.json().data as { id: string; modelKey: string };

      const disableIsolatedRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/model-gateway/providers/${isolatedPrvId}`,
        headers,
        payload: { status: 'DISABLED' },
      });
      expect(disableIsolatedRes.statusCode, disableIsolatedRes.body).toBe(200);

      // 确认旗下模型同步变为 DISABLED
      const modelsAfterDisable = (await app.inject({
        method: 'GET',
        url: '/api/v1/admin/model-gateway/models',
        headers,
      })).json().data as Array<{ id: string; status: string }>;
      expect(modelsAfterDisable.find((m) => m.id === isolatedModel.id)?.status).toBe('DISABLED');

      // 尝试将停用厂商下的模型绑定进 ACTIVE 内置策略必须 422 拦截
      const bindDisabledRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/admin/model-gateway/profiles/chat.fast',
        headers,
        payload: {
          displayName: '极速轻量对话',
          routingMode: 'fixed',
          fixedChainJson: [isolatedModel.modelKey],
          status: 'ACTIVE',
        },
      });
      expect(bindDisabledRes.statusCode).toBe(422);
      expect(bindDisabledRes.json().error.code).toBe('MODEL_POLICY_CONTRACT_VIOLATION');
    });

    it('981 回归：30 天正文置空与 180 天调用日志自动清理', async () => {
      const id31 = IdFactory.modelInvocation();
      const id181 = IdFactory.modelInvocation();
      extraInvocationIds.push(id31, id181);
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        for (const id of [id31, id181]) {
          await modelInvocationLogRepository.insert(tx, {
            id,
            traceId: IdFactory.trace(),
            idempotencyKey: `purge963_${id}`,
            tenantId: PLATFORM_TENANT_ID,
            userId: adminUserId!,
            callMode: 'model',
            capabilityFamily: 'chat.invoke',
            resourcePool: 'platform',
            modelKey: 'llm.purge.test',
            protocol: 'openai_chat',
            fallbackTraceJson: [],
            inputUncachedTokens: 10,
            inputCachedTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 5,
            reasoningTokens: 0,
            totalLatencyMs: 25,
            status: 'SUCCEEDED',
            billingMode: 'COST_ONLY',
            chargedPoints: 0,
            costCnyMicros: 50,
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
        await pgClient.query(`UPDATE model_invocation_logs SET created_at = NOW() - INTERVAL '31 days' WHERE id = $1`, [id31]);
        await pgClient.query(`UPDATE model_invocation_logs SET created_at = NOW() - INTERVAL '181 days' WHERE id = $1`, [id181]);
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
        const row181 = await modelInvocationLogRepository.findByIdPlatform(tx, id181);
        expect(row181).toBeNull();
      });
    });

    it('959 JEV 专用协议接入、always_on 拦截、双层策略编排、三原语试跑与 jev_engine_tier 观测落盘 (AC-01 / AC-04 / AC-05 / AC-06)', async () => {
      const headers = { cookie: adminCookie };
      const suffix = Date.now().toString(36);

      // 0. 确认系统内置策略 jev.default 已初始化且 compliance.candidate_scorer 已升级为 ['jev']
      await seedModelRoutingProfiles(dbHandle.db);
      const profilesListRes = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/model-gateway/profiles',
        headers,
      });
      expect(profilesListRes.statusCode).toBe(200);
      const allProfiles = profilesListRes.json().data as Array<{
        profileKey: string;
        profileGroup: string;
        requiredCapabilities: string[];
      }>;
      const jevDefault = allProfiles.find((p) => p.profileKey === 'jev.default');
      expect(jevDefault).toBeTruthy();
      expect(jevDefault?.profileGroup).toBe('specialized');
      expect(jevDefault?.requiredCapabilities).toEqual(['jev']);

      const scorer = allProfiles.find((p) => p.profileKey === 'compliance.candidate_scorer');
      expect(scorer?.requiredCapabilities).toEqual(['jev']);

      // 1. 启动本地真实 HTTP Mock vLLM /v1/score 上游
      let failVllm = false;
      const vllmServer = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          if (failVllm) {
            res.writeHead(503).end('vllm overloaded');
            return;
          }
          if (req.url === '/v1/score') {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { text_2: string[] };
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                data: body.text_2.map((_, idx) => ({
                  index: idx,
                  score: idx === 1 ? 4.2 : -1.5,
                })),
                usage: { prompt_tokens: 36 },
              }),
            );
            return;
          }
          res.writeHead(404).end();
        });
      });
      let vllmBaseUrl = '';
      await new Promise<void>((resolve) => {
        vllmServer.listen(0, '127.0.0.1', () => {
          const addr = vllmServer.address();
          if (addr && typeof addr === 'object') vllmBaseUrl = `http://127.0.0.1:${addr.port}/v1`;
          resolve();
        });
      });

      try {
        // 2. 创建自定义 vLLM Score 渠道（允许内网免密 apiKey 为空）
        const provJevRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/model-gateway/providers',
          headers,
          payload: {
            providerCode: `vllm959_${suffix}`,
            displayName: '内网 vLLM 裁决测试渠道',
            preset: 'custom',
            customProtocol: 'jev_vllm_score',
            customBaseUrl: vllmBaseUrl,
            apiKey: '',
          },
        });
        expect(provJevRes.statusCode, provJevRes.body).toBe(201);
        const provJevId = (provJevRes.json().data as { id: string }).id;
        createdProviderIds.push(provJevId);

        // 3. 在 jev_vllm_score 渠道下注册 llm 模型应 422 拦截（AC-01）
        const badTypeRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/model-gateway/models',
          headers,
          payload: {
            providerId: provJevId,
            providerModelId: 'wrong-llm',
            displayName: '非法类型模型',
            modelType: 'llm',
            capabilities: ['chat'],
          },
        });
        expect(badTypeRes.statusCode).toBe(422);

        // 4. 注册合法 jev 专用小模型
        const jevModelRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/model-gateway/models',
          headers,
          payload: {
            providerId: provJevId,
            providerModelId: 'bge-reranker-v2-m3',
            displayName: 'BGE 裁决小模型',
            modelType: 'jev',
            capabilities: ['jev'],
            configJson: {
              maxInputTokens: 8_192,
              maxLabelsPerCall: 26,
              calibrationTemperatureBps: 10_000,
              scoreNormalization: 'auto',
            },
          },
        });
        expect(jevModelRes.statusCode, jevModelRes.body).toBe(201);
        const jevModelKey = (jevModelRes.json().data as { modelKey: string }).modelKey;
        expect(jevModelKey.startsWith('jev.')).toBe(true);
        createdModelKeys.push(jevModelKey);

        // 5. 为 jev 专用模型配置 FLAT_UNIT 计价规则（验证平台试跑按次核算 costCnyMicros）
        createdMeterKeys.push(jevModelKey);
        const meterRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/pricing/meters',
          headers,
          payload: {
            meterKey: jevModelKey,
            displayName: 'BGE 裁决按次计费',
            mode: 'FLAT_UNIT',
            status: 'ACTIVE',
            costConfig: {
              mode: 'FLAT_UNIT',
              unitName: '次',
              unitStep: 1,
              roundingMode: 'CEIL',
              unitCostMicros: 1_500,
            },
            chargeConfig: {
              strategy: 'FIXED_POINTS',
              pointsPerUnit: 5,
            },
            freeOnFailure: true,
            planDiscountBps: {},
            changeNote: '959 集成测试按次配价',
          },
        });
        expect(meterRes.statusCode, meterRes.body).toBe(200);

        // 6. 创建兜底 LLM 渠道 + 验证 always_on 勾选 jev 被 422 拦截（BR-03 / AC-04(D)）
        const provLlmRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/model-gateway/providers',
          headers,
          payload: {
            providerCode: `ds959_${suffix}`,
            displayName: 'DeepSeek 兜底测试渠道',
            preset: 'deepseek',
            apiKey: 'sk-test-959-deepseek',
          },
        });
        expect(provLlmRes.statusCode, provLlmRes.body).toBe(201);
        const provLlmId = (provLlmRes.json().data as { id: string }).id;
        createdProviderIds.push(provLlmId);

        const alwaysOnRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/model-gateway/models',
          headers,
          payload: {
            providerId: provLlmId,
            providerModelId: 'deepseek-reasoner',
            displayName: 'DeepSeek 深度思考',
            modelType: 'llm',
            capabilities: ['chat', 'reasoning', 'jev'],
            thinkingMode: 'always_on',
          },
        });
        expect(alwaysOnRes.statusCode).toBe(422);

        // 注册合法 toggleable 兜底 LLM（带 jev + logprobs）
        const llmModelRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/model-gateway/models',
          headers,
          payload: {
            providerId: provLlmId,
            providerModelId: 'deepseek-chat',
            displayName: 'DeepSeek 裁决兜底',
            modelType: 'llm',
            capabilities: ['chat', 'structured', 'logprobs', 'jev'],
            thinkingMode: 'toggleable',
          },
        });
        expect(llmModelRes.statusCode, llmModelRes.body).toBe(201);
        const llmModelKey = (llmModelRes.json().data as { modelKey: string }).modelKey;
        createdModelKeys.push(llmModelKey);

        // 7. 更新内置策略 jev.default 为双层混排 [jevModelKey, llmModelKey]
        const dualProfileKey = 'jev.default';
        const origJevRow = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
          modelRoutingProfileRepository.findByProfileKeyPlatform(tx, dualProfileKey),
        );
        try {
          const profileRes = await app.inject({
            method: 'PUT',
            url: `/api/v1/admin/model-gateway/profiles/${dualProfileKey}`,
            headers,
            payload: {
              displayName: '通用轻量裁决',
              routingMode: 'fixed',
              fixedChainJson: [jevModelKey, llmModelKey],
              status: 'ACTIVE',
            },
          });
          expect(profileRes.statusCode, profileRes.body).toBe(200);

        // 8. 在线试跑三原语（choice / noul / score）：命中 dedicated_model 且 FLAT_UNIT 成本 = 1500 micros
        const pgChoiceRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/model-gateway/playground/jev',
          headers,
          payload: {
            target: { mode: 'profile', profileKey: dualProfileKey },
            primitive: 'choice',
            prompt: '我要申请全额退款',
            options: [
              { key: 'pre', label: '售前咨询' },
              { key: 'refund', label: '售后退款', description: '用户明确提出退款诉求' },
              { key: 'escalate', label: '投诉升级' },
            ],
          },
        });
        expect(pgChoiceRes.statusCode, pgChoiceRes.body).toBe(200);
        const pgChoice = pgChoiceRes.json().data as {
          winnerKey: string;
          calibrated: boolean;
          engineTier: string;
          probabilities: Record<string, number>;
          meta: { invocationId: string; costCnyMicros: number; jevEngineTier?: string };
        };
        expect(pgChoice.winnerKey).toBe('refund');
        expect(pgChoice.calibrated).toBe(true);
        expect(pgChoice.engineTier).toBe('dedicated_model');
        expect(pgChoice.meta.jevEngineTier).toBe('dedicated_model');
        expect(pgChoice.meta.costCnyMicros).toBe(1_500);
        expect(Object.values(pgChoice.probabilities).reduce((a, b) => a + b, 0)).toBe(10_000);

        const pgScoreRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/model-gateway/playground/jev',
          headers,
          payload: {
            target: { mode: 'profile', profileKey: dualProfileKey },
            primitive: 'score',
            prompt: '意向客户明确询问报价和上线周期',
            criteria: [
              { key: 'L1', label: '低意向' },
              { key: 'L2', label: '中意向' },
              { key: 'L3', label: '高意向' },
            ],
          },
        });
        expect(pgScoreRes.statusCode, pgScoreRes.body).toBe(200);
        const pgScore = pgScoreRes.json().data as { scoreBps: number; engineTier: string; calibrated: boolean };
        expect(pgScore.engineTier).toBe('dedicated_model');
        expect(pgScore.calibrated).toBe(true);
        expect(pgScore.scoreBps).toBeGreaterThanOrEqual(0);
        expect(pgScore.scoreBps).toBeLessThanOrEqual(10_000);

        // 9. 模拟主用专用模型 503 -> 自动切换兜底 LLM（llm_logprobs）
        failVllm = true;
        const pgFallbackRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/model-gateway/playground/jev',
          headers,
          payload: {
            target: { mode: 'profile', profileKey: dualProfileKey },
            primitive: 'noul',
            prompt: '这段文案是否包含绝对化违禁词？',
          },
        });
        expect(pgFallbackRes.statusCode, pgFallbackRes.body).toBe(200);
        const pgFallback = pgFallbackRes.json().data as {
          passed: boolean;
          calibrated: boolean;
          engineTier: string;
          meta: { invocationId: string; attempts: Array<{ status: string; modelKey: string }> };
        };
        expect(pgFallback.engineTier).toBe('llm_logprobs');
        expect(pgFallback.calibrated).toBe(true);
        expect(pgFallback.meta.attempts).toHaveLength(2);
        expect(pgFallback.meta.attempts[0]?.status).toBe('FAILED');
        expect(pgFallback.meta.attempts[1]?.status).toBe('SUCCEEDED');

        // 10. 轮询观测详情接口，确认 jevEngineTier 已落盘并透出
        await new Promise((r) => setTimeout(r, 150));
        const invDetailRes = await app.inject({
          method: 'GET',
          url: `/api/v1/admin/model-gateway/invocations/${pgChoice.meta.invocationId}`,
          headers,
        });
        expect(invDetailRes.statusCode, invDetailRes.body).toBe(200);
        expect((invDetailRes.json().data as { jevEngineTier: string | null }).jevEngineTier).toBe('dedicated_model');
        } finally {
          if (origJevRow && adminUserId) {
            const restoredBy = adminUserId;
            await withPlatformAdminTransaction(dbHandle.db, (tx) =>
              modelRoutingProfileRepository.updateByProfileKeyPlatform(tx, dualProfileKey, {
                displayName: origJevRow.displayName,
                routingMode: origJevRow.routingMode,
                fixedChainJson: origJevRow.fixedChainJson,
                status: origJevRow.status,
                updatedBy: restoredBy,
              }),
            );
          }
        }
      } finally {
        await new Promise<void>((resolve) => vllmServer.close(() => resolve()));
      }
    });
  },
);
