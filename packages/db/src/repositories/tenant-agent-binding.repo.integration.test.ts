import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  IdFactory,
  PLATFORM_TENANT_ID,
  createLogger,
  type KbId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { eq, inArray } from 'drizzle-orm';
import { createDbPool, withPlatformAdminTransaction, withTenantTransaction } from '../client.js';
import { agentPresets, agentPresetVersions, agentSkills, tenantAgentBindings } from '../schema/agent.js';
import { knowledgeBases, kbTenantMounts } from '../schema/kb.js';
import { agentPresetRepository } from './agent-preset.repo.js';
import { agentSkillRepository } from './agent-skill.repo.js';
import { kbRepository } from './kb.repository.js';
import { tenantAgentBindingRepository } from './tenant-agent-binding.repo.js';
import { seedOfficialAgentCapabilities } from '../seeds/agent-presets.seed.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const describeDb = describe;

describeDb('tenantAgentBindingRepository & 0036 PG integration', () => {
  const logger = createLogger('test-tenant-agent-binding');
  let handle: ReturnType<typeof createDbPool>;
  const tenantA = IdFactory.tenant();
  const tenantB = IdFactory.tenant();
  const actorA = IdFactory.user();
  const actorB = IdFactory.user();
  const createdPlatformKbIds: KbId[] = [];
  const createdPresetCodes: string[] = [];
  const createdSkillIds: string[] = [];

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true });
    handle = createDbPool({ connectionString: TEST_DB_URL!, logger });
    await assertTestPing(await handle.ping(), 'PostgreSQL');
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    await withPlatformAdminTransaction(handle.db, async (tx) => {
      await tx.delete(tenantAgentBindings).where(inArray(tenantAgentBindings.tenantId, [tenantA, tenantB]));
      if (createdPlatformKbIds.length > 0) {
        await tx.delete(kbTenantMounts).where(inArray(kbTenantMounts.kbId, createdPlatformKbIds));
        await tx.delete(knowledgeBases).where(inArray(knowledgeBases.id, createdPlatformKbIds));
      }
      if (createdPresetCodes.length > 0) {
        await tx.delete(agentPresetVersions).where(inArray(agentPresetVersions.agentCode, createdPresetCodes));
        await tx.delete(agentPresets).where(inArray(agentPresets.agentCode, createdPresetCodes));
      }
      if (createdSkillIds.length > 0) {
        await tx.delete(agentSkills).where(inArray(agentSkills.id, createdSkillIds));
      }
    });
    await handle.close();
  });

  it('租户隔离、2 席置顶上限与单条原子 SQL 批量清理均在真机 PG 上生效', async () => {
    const kb1 = IdFactory.kb();
    const kb2 = IdFactory.kb();

    // 1. 绑定 KB 与 2 席置顶技能
    await withTenantTransaction(handle.db, tenantA, async (tx) => {
      await tenantAgentBindingRepository.upsertBoundKbIds(tx, tenantA, {
        agentCode: 'acquisition',
        boundKbIds: [kb1, kb2],
        actorUserId: actorA,
      });
      await tenantAgentBindingRepository.syncSkillBindingForAgents(tx, tenantA, {
        skillCode: 'tenant_sk_1',
        assignedAgentCodes: ['acquisition', 'geo'],
        pinnedAgentCodes: ['acquisition'],
        actorUserId: actorA,
      });
      await tenantAgentBindingRepository.syncSkillBindingForAgents(tx, tenantA, {
        skillCode: 'tenant_sk_2',
        assignedAgentCodes: ['acquisition'],
        pinnedAgentCodes: ['acquisition'],
        actorUserId: actorA,
      });
    });

    // 2. 第 3 个技能尝试置顶给 acquisition 触发 422 AGENT_PINNED_SKILL_LIMIT_EXCEEDED
    await expect(
      withTenantTransaction(handle.db, tenantA, (tx) =>
        tenantAgentBindingRepository.syncSkillBindingForAgents(tx, tenantA, {
          skillCode: 'tenant_sk_3',
          assignedAgentCodes: ['acquisition'],
          pinnedAgentCodes: ['acquisition'],
          agentNameMap: new Map([['acquisition', '获客官']]),
          actorUserId: actorA,
        }),
      ),
    ).rejects.toMatchObject({ code: 'AGENT_PINNED_SKILL_LIMIT_EXCEEDED', httpStatus: 422 });

    // 3. 跨租户 B 完全不可见租户 A 绑定
    const tenantBRows = await withTenantTransaction(handle.db, tenantB, (tx) =>
      tenantAgentBindingRepository.listByTenant(tx, tenantB),
    );
    expect(tenantBRows).toHaveLength(0);

    // 4. 预检命中 GIN 索引并执行单条原子 SQL 批量剔除技能与 KB
    await withTenantTransaction(handle.db, tenantA, async (tx) => {
      const skillRefs = await tenantAgentBindingRepository.listAgentRefsBySkillCode(tx, tenantA, 'tenant_sk_1');
      expect(skillRefs).toEqual(
        expect.arrayContaining([
          { agentCode: 'acquisition', isPinned: true },
          { agentCode: 'geo', isPinned: false },
        ]),
      );
      const clearedSkillRows = await tenantAgentBindingRepository.removeSkillCodeReferences(
        tx,
        tenantA,
        'tenant_sk_1',
        actorA,
      );
      expect(clearedSkillRows).toBe(2);

      const kbRefs = await tenantAgentBindingRepository.listAgentCodesReferencingKb(tx, tenantA, kb1);
      expect(kbRefs).toEqual(['acquisition']);
      const clearedKbRows = await tenantAgentBindingRepository.removeKbIdReferences(tx, tenantA, kb1, actorA);
      expect(clearedKbRows).toBe(1);

      const acq = await tenantAgentBindingRepository.findByAgentCode(tx, tenantA, 'acquisition');
      expect(acq?.boundKbIds).toEqual([kb2]);
      expect(acq?.assignedSkillCodes).toEqual(['tenant_sk_2']);
      expect(acq?.pinnedSkillCodes).toEqual(['tenant_sk_2']);
    });
  });

  it('官方知识库行业正交过滤（BR-09）与平台级原子防脏清理在真机 PG 上生效', async () => {
    const kbFood = IdFactory.kb();
    const kbHome = IdFactory.kb();
    const kbAll = IdFactory.kb();
    createdPlatformKbIds.push(kbFood, kbHome, kbAll);

    await withPlatformAdminTransaction(handle.db, async (tx) => {
      await kbRepository.create(tx, PLATFORM_TENANT_ID, {
        id: kbFood,
        name: '餐饮官方库',
        scope: 'PLATFORM_SHARED',
        industry: 'local_food',
        bizScope: 'brand_product',
        status: 'PUBLISHED',
        embeddingModelKey: 'embedding.default',
        embeddingDimensions: 1024,
        createdBy: actorA,
      });
      await kbRepository.create(tx, PLATFORM_TENANT_ID, {
        id: kbHome,
        name: '家居官方库',
        scope: 'PLATFORM_SHARED',
        industry: 'home_service',
        bizScope: 'service_faq',
        status: 'PUBLISHED',
        embeddingModelKey: 'embedding.default',
        embeddingDimensions: 1024,
        createdBy: actorA,
      });
      await kbRepository.create(tx, PLATFORM_TENANT_ID, {
        id: kbAll,
        name: '全行业通用库',
        scope: 'PLATFORM_SHARED',
        industry: null,
        bizScope: 'general',
        status: 'PUBLISHED',
        embeddingModelKey: 'embedding.default',
        embeddingDimensions: 1024,
        createdBy: actorA,
      });
    });

    // 本地餐饮租户（未挂载任何库）仅见餐饮库 + 全行业通用库
    const foodVisible = await withTenantTransaction(handle.db, PLATFORM_TENANT_ID, (tx) =>
      kbRepository.listPlatformKbsForTenant(tx, PLATFORM_TENANT_ID, {
        tenantIndustry: 'local_food',
        mountedKbIds: [],
      }),
    );
    const foodIds = foodVisible.map((k) => k.id);
    expect(foodIds).toContain(kbFood);
    expect(foodIds).toContain(kbAll);
    expect(foodIds).not.toContain(kbHome);

    // 改行业为家居服务但已挂载餐饮库：保留餐饮库 + 新增家居库 + 通用库
    const switchedVisible = await withTenantTransaction(handle.db, PLATFORM_TENANT_ID, (tx) =>
      kbRepository.listPlatformKbsForTenant(tx, PLATFORM_TENANT_ID, {
        tenantIndustry: 'home_service',
        mountedKbIds: [kbFood],
      }),
    );
    const switchedIds = switchedVisible.map((k) => k.id);
    expect(switchedIds).toContain(kbFood);
    expect(switchedIds).toContain(kbHome);
    expect(switchedIds).toContain(kbAll);

    // 平台级防脏清理：清理 preset 版本对技能/连接器/官方库的引用 + 跨租户绑定
    const testCode = `test_clean_${Date.now()}`;
    createdPresetCodes.push(testCode);
    const skillId = IdFactory.agentSkill();
    createdSkillIds.push(skillId);

    await withTenantTransaction(handle.db, PLATFORM_TENANT_ID, (tx) =>
      agentSkillRepository.create(tx, PLATFORM_TENANT_ID, {
        id: skillId,
        skillCode: 'sk_cleanup_test',
        scope: 'PLATFORM',
        category: 'general',
        title: '清理测试技能',
        summary: 's',
        content: 'c',
        requiredConnectors: ['conn_clean_1'],
        actorUserId: actorA,
      }),
    );

    await withPlatformAdminTransaction(handle.db, async (tx) => {
      const presetId = IdFactory.agentPreset();
      await agentPresetRepository.createPresetPlatform(tx, {
        id: presetId,
        agentCode: testCode,
        name: '清理测试员工',
        category: 'CONTENT_GROWTH',
      });
      await agentPresetRepository.createVersionPlatform(tx, {
        id: IdFactory.agentPresetVersion(),
        presetId,
        agentCode: testCode,
        version: 1,
        status: 'PUBLISHED',
        systemPrompt: 'p',
        allowedTools: ['kb_search'],
        boundSkillCodes: ['sk_cleanup_test'],
        featuredSkillCodes: ['sk_cleanup_test'],
        connectorPolicy: { mode: 'ALLOWLIST', allowedCategories: [], allowedConnectorIds: ['conn_clean_1'] },
        kbPolicy: { mode: 'SCOPED', recommendedBizScopes: [], recommendedPlatformKbIds: [kbFood] },
        createdBy: actorA,
      });

      expect(await agentPresetRepository.removeSkillCodeFromVersionsPlatform(tx, 'sk_cleanup_test')).toBeGreaterThanOrEqual(1);
      expect(await agentPresetRepository.removeConnectorFromVersionsPlatform(tx, 'conn_clean_1', 'slug_clean_1')).toBeGreaterThanOrEqual(1);
      expect(await agentSkillRepository.removeConnectorFromSkillsPlatform(tx, 'conn_clean_1', 'slug_clean_1')).toBeGreaterThanOrEqual(1);
      expect(await agentPresetRepository.removePlatformKbFromVersionsPlatform(tx, kbFood)).toBeGreaterThanOrEqual(1);

      const ver = await agentPresetRepository.findVersionPlatform(tx, testCode, 1);
      expect(ver?.boundSkillCodes).toEqual([]);
      expect(ver?.featuredSkillCodes).toEqual([]);
      expect(ver?.connectorPolicy.allowedConnectorIds).toEqual([]);
      expect(ver?.kbPolicy.recommendedPlatformKbIds).toEqual([]);

      const [sk] = await tx.select().from(agentSkills).where(eq(agentSkills.id, skillId));
      expect(sk?.requiredConnectors).toEqual([]);
    });

    // 幂等 Seed 连续跑两次验证：第二次全部跳过且无升级/退役变更
    await seedOfficialAgentCapabilities(handle.db);
    const secondRun = await seedOfficialAgentCapabilities(handle.db);
    expect(secondRun.skills.createdCount).toBe(0);
    expect(secondRun.skills.upgradedCount).toBe(0);
    expect(secondRun.presets.createdCount).toBe(0);
    expect(secondRun.presets.upgradedCount).toBe(0);
    expect(secondRun.presets.skippedCount).toBe(10);
  });

  it('904 bound_connector_ids 三态持久化、原位装备与软删不污染 NULL 行', async () => {
    const connA = IdFactory.connector();
    const connB = IdFactory.connector();

    await withTenantTransaction(handle.db, tenantA, async (tx) => {
      // 1. 写入知识库绑定时，boundConnectorIds 保持 NULL
      const kbRow = await tenantAgentBindingRepository.upsertBoundKbIds(tx, tenantA, {
        agentCode: 'radar',
        boundKbIds: ['kb_1'],
        actorUserId: actorA,
      });
      expect(kbRow.boundConnectorIds).toBeNull();

      // 2. 写入显式空数组 []（明确禁用）不冲掉 boundKbIds
      const disabledRow = await tenantAgentBindingRepository.upsertBoundConnectorIds(tx, tenantA, {
        agentCode: 'radar',
        boundConnectorIds: [],
        actorUserId: actorA,
      });
      expect(disabledRow.boundConnectorIds).toEqual([]);
      expect(disabledRow.boundKbIds).toEqual(['kb_1']);

      // 3. 原位装备：[] 态追加 connA
      const equippedFromEmpty = await tenantAgentBindingRepository.equipConnectorOnAgent(tx, tenantA, {
        agentCode: 'radar',
        connectorId: connA,
        policyIncludesNew: true,
        currentDefaultMatchedIds: [],
        actorUserId: actorA,
      });
      expect(equippedFromEmpty?.boundConnectorIds).toEqual([connA]);

      // 4. NULL 态且新连接器命中默认策略：保持 NULL
      const geoEquippedNull = await tenantAgentBindingRepository.equipConnectorOnAgent(tx, tenantA, {
        agentCode: 'geo',
        connectorId: connA,
        policyIncludesNew: true,
        currentDefaultMatchedIds: [connA],
        actorUserId: actorA,
      });
      expect(geoEquippedNull?.boundConnectorIds).toBeNull();

      // 5. NULL 态但新连接器未命中默认策略：固化 [默认集合 + 新连接器]
      const acqEquipped = await tenantAgentBindingRepository.equipConnectorOnAgent(tx, tenantA, {
        agentCode: 'acquisition',
        connectorId: connB,
        policyIncludesNew: false,
        currentDefaultMatchedIds: [connA],
        actorUserId: actorA,
      });
      expect(acqEquipped?.boundConnectorIds).toEqual([connA, connB]);

      // 6. 软删除 connA：仅清理非 NULL 引用行，绝不把 geo 的 NULL 改为 []
      const affected = await tenantAgentBindingRepository.removeConnectorIdReferences(tx, tenantA, connA, actorA);
      expect(affected).toBe(2);

      const radarAfter = await tenantAgentBindingRepository.findByAgentCode(tx, tenantA, 'radar');
      const geoAfter = await tenantAgentBindingRepository.findByAgentCode(tx, tenantA, 'geo');
      const acqAfter = await tenantAgentBindingRepository.findByAgentCode(tx, tenantA, 'acquisition');
      expect(radarAfter?.boundConnectorIds).toEqual([]);
      expect(geoAfter?.boundConnectorIds).toBeNull();
      expect(acqAfter?.boundConnectorIds).toEqual([connB]);

      // 7. 重置回 NULL（恢复默认推荐）
      const resetRow = await tenantAgentBindingRepository.upsertBoundConnectorIds(tx, tenantA, {
        agentCode: 'acquisition',
        boundConnectorIds: null,
        actorUserId: actorA,
      });
      expect(resetRow.boundConnectorIds).toBeNull();
    });
  });
});
