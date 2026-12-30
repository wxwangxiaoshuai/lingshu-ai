import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createConnectorService,
  createConnectorTemplateService,
  createCredentialVaultService,
  createResilienceExecutor,
  resolveCredentialKeyRing,
} from '@lingshu/capability-hub';
import {
  createDbPool,
  seedOfficialAgentCapabilities,
  tenantRepository,
  withTenantTransaction,
} from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  type PlanCode,
  type TenantContext,
  type TenantIndustry,
} from '@lingshu/shared';
import { createAgentDossierService } from '../src/modules/agent/agent-dossier.service.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

describe.skipIf(!TEST_DB_URL || !TEST_REDIS_URL)(
  '904 官方连接器模板与员工档案能力简化（真机 PG + Redis 集成测试）',
  () => {
    let dbHandle: ReturnType<typeof createDbPool>;
    let redisHandle: ReturnType<typeof createRedisClient>;
    const tenantId = IdFactory.tenant();
    const ownerId = IdFactory.user();
    const operatorId = IdFactory.user();
    const logger = createLogger('test-904-api');

    let planCode: PlanCode = 'PRO';
    const industry: TenantIndustry = 'retail';

    const makeCtx = (role: TenantContext['role'], userId = ownerId): TenantContext => ({
      traceId: IdFactory.trace(),
      tenantId,
      userId,
      role,
      entitlements: {
        planCode,
        canExecuteActiveAiTasks: true,
        allowTempHire: true,
        enabledAgents: ['orchestrator', 'acquisition', 'radar', 'wecom_basic', 'legal'],
      },
    });

    const mockFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ code: 0, msg: 'ok' }), { status: 200 });

    let connectorService: ReturnType<typeof createConnectorService>;
    let templateService: ReturnType<typeof createConnectorTemplateService>;
    let dossierService: ReturnType<typeof createAgentDossierService>;

    beforeAll(async () => {
      dbHandle = createDbPool({ connectionString: TEST_DB_URL! });
      redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
      await seedOfficialAgentCapabilities(dbHandle.db);

      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        await tenantRepository.create(tx, {
          id: tenantId,
          name: `904测试零售租户_${Date.now().toString(36)}`,
          industry,
          status: 'ACTIVE',
        });
      });

      const keyRing = resolveCredentialKeyRing({
        CONNECTOR_CREDENTIAL_KEY_V1: 'b'.repeat(64),
        CONNECTOR_CREDENTIAL_ACTIVE_KEY_VERSION: 'v1',
      });
      const credentialVault = createCredentialVaultService({
        db: dbHandle.db,
        redis: redisHandle.client,
        keyRing,
        fetchImpl: mockFetch,
        logger,
      });
      const resilienceExecutor = createResilienceExecutor(redisHandle.client);
      connectorService = createConnectorService({
        db: dbHandle.db,
        redis: redisHandle.client,
        credentialVault,
        resilienceExecutor,
        fetchImpl: mockFetch,
        allowLocalhostDev: false,
        resolvePlanCode: async () => planCode,
        logger,
      });
      templateService = createConnectorTemplateService({
        db: dbHandle.db,
        redis: redisHandle.client,
        credentialVault,
        connectorService,
        fetchImpl: mockFetch,
        allowLocalhostDev: false,
        resolveTenantMeta: async () => ({ industry, planCode }),
        logger,
      });
      dossierService = createAgentDossierService({
        db: dbHandle.db,
        connectorService,
      });
    });

    afterAll(async () => {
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
        await client.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
        await client.query('COMMIT');
      } finally {
        client.release();
      }
      await redisHandle.client.del(RedisKeys.capabilityConnectorCache(tenantId)).catch(() => undefined);
      await redisHandle.close();
      await dbHandle.close();
    });

    it('AC-02/AC-04：行业置顶模板目录 + 员工档案开箱即用本领（总管家 6 摘要、获客官无误展）', async () => {
      const ownerCtx = makeCtx('tenant_owner');
      const catalog = await templateService.listTemplates(ownerCtx);
      expect(catalog.tenantIndustry).toBe('retail');
      expect(catalog.items).toHaveLength(10);
      expect(catalog.items[0]?.templateCode).toBe('express_logistics_query');
      expect(catalog.items[0]?.isIndustryRecommended).toBe(true);

      const orchDossier = await dossierService.getAgentDossierForMerchant(ownerCtx, 'orchestrator');
      expect(orchDossier.tab2_skillsAndData.nativeAbilities).toHaveLength(6);
      expect(orchDossier.tab2_skillsAndData.canAdjustConnectorBinding).toBe(false);

      const acqDossier = await dossierService.getAgentDossierForMerchant(ownerCtx, 'acquisition');
      expect(acqDossier.tab2_skillsAndData.nativeAbilities.length).toBeGreaterThan(0);
      expect(
        acqDossier.tab2_skillsAndData.nativeAbilities.some((a) => a.code === 'sys_overview'),
      ).toBe(false);
    });

    it('AC-05：三态装备（[] 禁止 / 显式列表 / null 恢复默认）、原位去连接自动装备与运营越权保护', async () => {
      const ownerCtx = makeCtx('tenant_owner');
      const opCtx = makeCtx('store_operator', operatorId);

      // 1. 老板原位「去连接」为 radar 创建 TENANT 群卡片机器人，自动装备
      const inst = await templateService.instantiateTemplate(ownerCtx, 'webhook_group_card', {
        name: '高意向线索提醒群',
        ownerScope: 'TENANT',
        fields: { webhookUrl: 'https://open.example.com/open-apis/bot/v2/hook/radar-hook-1' },
        bindAgentCode: 'radar',
      });
      expect(inst.autoEquipped).toBe(true);

      // 2. 老板将 radar 外部工具全部取消勾选 -> 持久化为 []
      const disabledRes = await dossierService.updateAgentBindingForMerchant(ownerCtx, 'radar', {
        boundConnectorIds: [],
      });
      expect(disabledRes.boundConnectorIds).toEqual([]);

      const radarAfterDisable = await dossierService.getAgentDossierForMerchant(ownerCtx, 'radar');
      expect(radarAfterDisable.tab2_skillsAndData.boundConnectorIds).toEqual([]);
      expect(radarAfterDisable.tab2_skillsAndData.tenantConnectors[0]?.isEquipped).toBe(false);
      expect(radarAfterDisable.tab2_skillsAndData.recommendedTemplates.length).toBeLessThanOrEqual(3);

      // 3. 总管家锁定返回 422
      await expect(
        dossierService.updateAgentBindingForMerchant(ownerCtx, 'orchestrator', {
          boundConnectorIds: [],
        }),
      ).rejects.toThrow(/锁定/);

      // 4. 运营创建 USER 私有实例不污染租户绑定，且不可将 USER 实例写入租户绑定
      const userInst = await templateService.instantiateTemplate(opCtx, 'webhook_group_internal', {
        name: '运营个人提醒群',
        ownerScope: 'USER',
        fields: { webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=op-key-1' },
        bindAgentCode: 'radar',
      });
      expect(userInst.autoEquipped).toBe(false);
      expect(userInst.equipNotice).toContain('个人私有');

      await expect(
        dossierService.updateAgentBindingForMerchant(ownerCtx, 'radar', {
          boundConnectorIds: [userInst.connector.id],
        }),
      ).rejects.toThrow(/团队共享/);

      // 5. 运营查看档案为只读态，可见本人 personalConnectors
      const opDossier = await dossierService.getAgentDossierForMerchant(opCtx, 'radar');
      expect(opDossier.tab2_skillsAndData.canAdjustConnectorBinding).toBe(false);
      expect(opDossier.tab2_skillsAndData.personalConnectors).toHaveLength(1);

      // 6. 老板一键恢复默认推荐（null）
      const resetRes = await dossierService.updateAgentBindingForMerchant(ownerCtx, 'radar', {
        boundConnectorIds: null,
      });
      expect(resetRes.boundConnectorIds).toBeNull();
    });
  },
);
