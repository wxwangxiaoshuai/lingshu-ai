import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { createRedisClient } from '@lingshu/redis';
import {
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  createLogger,
  type ConnectorId,
  type PlanCode,
  type TenantContext,
  type TenantId,
  type TenantIndustry,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  capabilityConnectorRepository,
  createDbPool,
  seedOfficialAgentCapabilities,
  seedSystemInternalConnectors,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createResilienceExecutor } from '../adapters/resilience-executor.js';
import { resolveCredentialKeyRing } from '../security/credential-cipher.js';
import { createConnectorService } from './connector.service.js';
import { createConnectorTemplateService, evaluateWebhookResponse } from './connector-template.service.js';
import { createCredentialVaultService } from './credential-vault.service.js';
import { createRuntimeBridgeService } from './runtime-bridge.service.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

describe.skipIf(!TEST_DB_URL || !TEST_REDIS_URL)(
  '904 ConnectorTemplateService & RuntimeBridge PG+Redis 集成测试',
  () => {
    let dbHandle: DbPoolHandle;
    let redisHandle: ReturnType<typeof createRedisClient>;
    let redis: Redis;
    const tenantId = IdFactory.tenant() as TenantId;
    const ownerUserId = IdFactory.user() as UserId;
    const operatorUserId = IdFactory.user() as UserId;
    const logger = createLogger('cap-hub-904-test');

    let currentPlan: PlanCode = 'PRO';
    let currentIndustry: TenantIndustry = 'retail';
    const createdConnectorIds: ConnectorId[] = [];
    let weatherOriginalStatus: 'ACTIVE' | 'DISABLED' | 'SUSPENDED_BY_PLATFORM' | null = null;
    let weatherConnectorId: ConnectorId | null = null;

    const makeCtx = (
      role: TenantContext['role'],
      userId: UserId,
      planCode: PlanCode = currentPlan,
    ): TenantContext => ({
      traceId: IdFactory.trace() as TraceId,
      tenantId,
      userId,
      role,
      entitlements: { planCode },
    });

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('fail-errcode')) {
        return new Response(JSON.stringify({ errcode: 310000, errmsg: 'sign not match' }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 0, msg: 'ok' }), { status: 200 });
    };

    let connectorService: ReturnType<typeof createConnectorService>;
    let templateService: ReturnType<typeof createConnectorTemplateService>;
    let runtimeBridge: ReturnType<typeof createRuntimeBridgeService>;

    beforeAll(async () => {
      dbHandle = createDbPool({ connectionString: TEST_DB_URL! });
      redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
      redis = redisHandle.client;
      await seedOfficialAgentCapabilities(dbHandle.db);
      await seedSystemInternalConnectors(dbHandle.db);

      const keyRing = resolveCredentialKeyRing({
        CONNECTOR_CREDENTIAL_KEY_V1: 'a'.repeat(64),
        CONNECTOR_CREDENTIAL_ACTIVE_KEY_VERSION: 'v1',
      });
      const credentialVault = createCredentialVaultService({
        db: dbHandle.db,
        redis,
        keyRing,
        fetchImpl: mockFetch,
        logger,
      });
      const resilienceExecutor = createResilienceExecutor(redis);
      connectorService = createConnectorService({
        db: dbHandle.db,
        redis,
        credentialVault,
        resilienceExecutor,
        fetchImpl: mockFetch,
        allowLocalhostDev: false,
        resolvePlanCode: async () => currentPlan,
        logger,
      });
      templateService = createConnectorTemplateService({
        db: dbHandle.db,
        redis,
        credentialVault,
        connectorService,
        fetchImpl: mockFetch,
        allowLocalhostDev: false,
        resolveTenantMeta: async () => ({ industry: currentIndustry, planCode: currentPlan }),
        logger,
      });
      runtimeBridge = createRuntimeBridgeService({
        db: dbHandle.db,
        credentialVault,
        resilienceExecutor,
        fetchImpl: mockFetch,
        logger,
      });
    });

    afterAll(async () => {
      // 恢复 weather_intel 原始状态并彻底清理本测试租户数据
      if (weatherConnectorId && weatherOriginalStatus) {
        await withPlatformAdminTransaction(dbHandle.db, (ptx) =>
          capabilityConnectorRepository.update(ptx, PLATFORM_TENANT_ID, weatherConnectorId!, {
            status: weatherOriginalStatus!,
            actorUserId: ownerUserId,
          }),
        ).catch(() => undefined);
      }
      const client = await dbHandle.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
        await client.query('DELETE FROM connector_invocation_audits WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM connector_auth_requests WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM connector_credentials WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM connector_installations WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM connectors WHERE tenant_id = $1', [tenantId]);
        await client.query('DELETE FROM tenant_agent_bindings WHERE tenant_id = $1', [tenantId]);
        await client.query('COMMIT');
      } finally {
        client.release();
      }
      await redis.del(RedisKeys.capabilityConnectorCache(tenantId)).catch(() => undefined);
      await redisHandle.close();
      await dbHandle.close();
    });

    it('群机器人测试识别 HTTP 200 业务错码，多实例创建与运营 URL 脱敏生效', async () => {
      expect(evaluateWebhookResponse('{"errcode":310000,"errmsg":"sign"}').ok).toBe(false);
      expect(evaluateWebhookResponse('{"code":0}').ok).toBe(true);

      const ownerCtx = makeCtx('tenant_owner', ownerUserId, 'PRO');
      const failTest = await templateService.testTemplateConnection(ownerCtx, 'webhook_group_markdown', {
        fields: { webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=fail-errcode-tok' },
      });
      expect(failTest.ok).toBe(false);
      expect(failTest.message).toContain('sign not match');

      const inst1 = await templateService.instantiateTemplate(ownerCtx, 'webhook_group_card', {
        name: '销售高意向线索群',
        ownerScope: 'TENANT',
        fields: { webhookUrl: 'https://open.example.com/open-apis/bot/v2/hook/secret-token-1' },
      });
      const inst2 = await templateService.instantiateTemplate(ownerCtx, 'webhook_group_card', {
        name: '老板经营日报群',
        ownerScope: 'TENANT',
        fields: { webhookUrl: 'https://open.example.com/open-apis/bot/v2/hook/secret-token-2' },
      });
      createdConnectorIds.push(inst1.connector.id, inst2.connector.id);
      expect(inst1.connector.id).not.toBe(inst2.connector.id);
      expect(inst1.connector.templateCode).toBe('webhook_group_card');
      expect(inst1.connector.toolsSnapshot[0]?.hitlLevel).toBe('L2_INLINE_CONFIRM');

      // 运营视角列表与详情均脱敏 Webhook 路径尾段
      const opCtx = makeCtx('store_operator', operatorUserId, 'PRO');
      const opList = await connectorService.listVisibleConnectors(opCtx);
      const seen1 = opList.find((c) => c.id === inst1.connector.id);
      expect(String(seen1?.endpointConfig.url)).toContain('/hook/***');
      expect(String(seen1?.endpointConfig.url)).not.toContain('secret-token-1');
      expect(seen1?.toolsSnapshot[0]?.httpSpec?.urlTemplate).toContain('/hook/***');

      const opDetail = await connectorService.getConnectorDetail(opCtx, inst1.connector.id);
      expect(String(opDetail.endpointConfig.url)).toContain('/hook/***');
    });

    it('L3 套餐降级保护（沙箱/编辑/启用/运行期全拦截）且 ACTIVE 态 weather_intel 绝不泄漏至商家运行期', async () => {
      const ownerProCtx = makeCtx('tenant_owner', ownerUserId, 'PRO');
      const l3Inst = await templateService.instantiateTemplate(ownerProCtx, 'bridge_store_sales', {
        name: '自建POS业绩',
        ownerScope: 'TENANT',
        fields: { endpointUrl: 'https://api.example.com/cyj/store-sales' },
      });
      createdConnectorIds.push(l3Inst.connector.id);

      // 将 weather_intel 临时置为 ACTIVE 验证 P0-1 隔离
      const weatherRow = await withPlatformAdminTransaction(dbHandle.db, (ptx) =>
        capabilityConnectorRepository.findSystemInternalBySlugPlatform(ptx, 'weather_intel'),
      );
      expect(weatherRow).not.toBeNull();
      weatherConnectorId = weatherRow!.id as ConnectorId;
      weatherOriginalStatus = weatherRow!.status;
      await withPlatformAdminTransaction(dbHandle.db, (ptx) =>
        capabilityConnectorRepository.update(ptx, PLATFORM_TENANT_ID, weatherConnectorId!, {
          status: 'ACTIVE',
          actorUserId: ownerUserId,
        }),
      );

      // 验证 ACTIVE 态 weather_intel 不出现在商家运行期目录与工具解析
      const proSummary = await runtimeBridge.capabilityProvider.buildCatalogSummary(ownerProCtx);
      expect(proSummary).not.toContain('weather_intel');
      const proResolveWeather = await runtimeBridge.capabilityProvider.resolveConnectorTools(ownerProCtx, [
        'weather_intel',
      ]);
      expect(proResolveWeather.tools).toHaveLength(0);

      // 降级为 LITE：L3 实例在沙箱、编辑、重新启用与运行期 resolveSingleTool 全部拦截，停用放行
      currentPlan = 'LITE';
      const ownerLiteCtx = makeCtx('tenant_owner', ownerUserId, 'LITE');
      await expect(
        connectorService.sandboxRunTool(ownerLiteCtx, l3Inst.connector.id, {
          rawToolName: 'get_store_sales',
          args: { startDate: '2026-01-01', endDate: '2026-01-01' },
        }),
      ).rejects.toThrow(/专业版/);
      await expect(
        connectorService.updateConnector(ownerLiteCtx, l3Inst.connector.id, { name: '改名' }),
      ).rejects.toThrow(/专业版/);
      await expect(
        connectorService.updateInstallation(ownerLiteCtx, l3Inst.connector.id, { enabled: true }),
      ).rejects.toThrow(/专业版/);
      // 停用放行
      const disabledInstall = await connectorService.updateInstallation(ownerLiteCtx, l3Inst.connector.id, {
        enabled: false,
      });
      expect(disabledInstall.enabled).toBe(false);

      const singleTool = await runtimeBridge.capabilityProvider.resolveSingleTool(
        ownerLiteCtx,
        l3Inst.connector.id,
        'get_store_sales',
      );
      expect(singleTool).toBeNull();

      currentPlan = 'PRO';
    });

    it('运行期三态过滤（null / [] / 显式列表）+ USER 私有 + 929 单轮覆写正确闭环', async () => {
      const ownerCtx = makeCtx('tenant_owner', ownerUserId, 'PRO');
      const userPrivate = await templateService.instantiateTemplate(ownerCtx, 'webhook_group_internal', {
        name: '老板个人测试群',
        ownerScope: 'USER',
        fields: { webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=personal-k' },
      });
      createdConnectorIds.push(userPrivate.connector.id);
      const tenantConnId = createdConnectorIds[0]!;
      const policy = { mode: 'ALLOWLIST' as const, allowedCategories: ['office_general' as const], allowedConnectorIds: [] };

      // 1. boundConnectorIds = []：禁止所有 TENANT，但本人 USER 私有仍生效
      const resEmpty = await runtimeBridge.capabilityProvider.resolveConnectorTools(
        ownerCtx,
        [tenantConnId, userPrivate.connector.id],
        undefined,
        policy,
        { isOrchestrator: false, boundConnectorIds: [] },
      );
      expect(resEmpty.blockedByPolicyConnectors).toContain(tenantConnId);
      expect(resEmpty.tools.some((t) => t.connectorId === userPrivate.connector.id)).toBe(true);

      // 2. boundConnectorIds = [tenantConnId]：仅允许指定 TENANT + 本人 USER
      const resExplicit = await runtimeBridge.capabilityProvider.resolveConnectorTools(
        ownerCtx,
        [tenantConnId, createdConnectorIds[1]!],
        undefined,
        policy,
        { isOrchestrator: false, boundConnectorIds: [tenantConnId] },
      );
      expect(resExplicit.tools.some((t) => t.connectorId === tenantConnId)).toBe(true);
      expect(resExplicit.blockedByPolicyConnectors).toContain(createdConnectorIds[1]!);

      // 3. 929 单轮屏蔽 selectedConnectorIds=[] 拥有最高优先级
      const resMuted = await runtimeBridge.capabilityProvider.buildCatalogSummary(
        ownerCtx,
        [],
        policy,
        { isOrchestrator: true, boundConnectorIds: null },
      );
      expect(resMuted).toBe('');
    });
  },
);
