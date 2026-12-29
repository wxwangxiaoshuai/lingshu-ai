import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createPgCatalogPricingStore,
  createRedisCatalogPricingCache,
  loadPlanAgentAccessPolicy,
} from '@lingshu/core-domains/catalog-pricing';
import {
  agentPresetRepository,
  agentSkillRepository,
  createDbPool,
  OFFICIAL_AGENT_SKILL_SEEDS,
  SEED_907_HIDE_NOTE,
  seedOfficialAgentCapabilities,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  ACTIVE_OFFICIAL_AI_AGENT_CODES,
  IdFactory,
  PLATFORM_TENANT_ID,
  createLogger,
  type AgentSkillId,
  type TenantContext,
  type UserId,
} from '@lingshu/shared';
import { assertTestPing, requireTestEnv, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { createAgentPresetService } from '../src/modules/agent/agent-preset.service.js';
import { seedCatalogAndPricing } from '../src/modules/catalog-pricing/catalog-pricing.seed.js';

const PG_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const REDIS_URL = process.env.TEST_REDIS_URL;
const silentLogger = createLogger('test-agent-seed-smooth-upgrade', 'silent');

const SIX_SECTION_HEADINGS = [
  '【角色定位与经营使命】',
  '【核心工作流与工具纪律】',
  '【业务红线与零编造原则】',
  '【分级确认与权限边界】',
  '【表达风格与去黑话规范】',
  '【跨岗协作与资产反哺】',
] as const;

describe('官方种子 Zero-Overwrite 平滑升级、套餐缓存失效与管理端能力包继承（真实 PG + Redis）', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;

  const adminUserId: UserId = IdFactory.user();
  const adminCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: PLATFORM_TENANT_ID,
    userId: adminUserId,
    role: 'platform_admin',
  };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: PG_URL! });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: REDIS_URL!, purpose: 'general', logger: silentLogger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    try {
      const cache = createRedisCatalogPricingCache(redisHandle.client, silentLogger);
      await cache.invalidateSku('PLAN_LITE').catch(() => {});
    } finally {
      await redisHandle?.close();
      await dbHandle?.close();
    }
  });

  it('AC-01/AC-05/AC-06: 官方员工 6 段式提示词、29 启用技能落库 requiredSystemPacks 与连续执行严格幂等', async () => {
    await seedOfficialAgentCapabilities(dbHandle.db);
    const secondRun = await seedOfficialAgentCapabilities(dbHandle.db);

    expect(secondRun.presets.createdCount).toBe(0);
    expect(secondRun.presets.upgradedCount).toBe(0);
    expect(secondRun.presets.disabledCount).toBe(0);
    expect(secondRun.presets.retiredCount).toBe(0);
    expect(secondRun.skills.createdCount).toBe(0);
    expect(secondRun.skills.upgradedCount).toBe(0);
    expect(secondRun.skills.disabledCount).toBe(0);
    expect(secondRun.skills.retiredCount).toBe(0);

    // 验证 7 位核心员工 6 段式提示词、岗位改名与能力包绑定，以及 growth_trial 软删、live/voice 停用
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      const activePresets = await agentPresetRepository.listPresetsPlatform(tx, { status: 'ACTIVE' });
      const activeCodes = activePresets.filter((p) => p.isOfficial).map((p) => p.agentCode);
      for (const code of ACTIVE_OFFICIAL_AI_AGENT_CODES) {
        expect(activeCodes).toContain(code);
      }
      expect(activeCodes).not.toContain('growth_trial');
      expect(activeCodes).not.toContain('live_host');
      expect(activeCodes).not.toContain('voice_outbound');

      const wecom = activePresets.find((p) => p.agentCode === 'wecom_basic');
      const radar = activePresets.find((p) => p.agentCode === 'radar');
      const coach = activePresets.find((p) => p.agentCode === 'private_skill');
      const brain = activePresets.find((p) => p.agentCode === 'multi_store_brain');
      expect(wecom?.name).toBe('企微私域管家');
      expect(radar?.name).toBe('全域拓客雷达');
      expect(coach?.name).toBe('AI 销冠教练');
      expect(brain?.name).toBe('经营分析大脑');

      for (const coreCode of [
        'orchestrator',
        'acquisition',
        'geo',
        'wecom_basic',
        'radar',
        'private_skill',
        'multi_store_brain',
      ]) {
        const versions = await agentPresetRepository.listVersionsPlatform(tx, coreCode);
        const pub = versions.find((v) => v.status === 'PUBLISHED');
        expect(pub).toBeDefined();
        for (const heading of SIX_SECTION_HEADINGS) {
          expect(pub!.systemPrompt).toContain(heading);
        }
        if (coreCode === 'orchestrator') {
          expect(pub!.harnessPolicy?.systemPackBindings).toBeUndefined();
          expect(pub!.delegateTargetCodes).not.toContain('growth_trial');
          expect(pub!.delegateTargetCodes).not.toContain('live_host');
          expect(pub!.delegateTargetCodes).not.toContain('voice_outbound');
        } else {
          expect((pub!.harnessPolicy?.systemPackBindings ?? []).length).toBeGreaterThanOrEqual(5);
        }
        if (coreCode === 'geo') {
          expect(pub!.allowedTools.some((t) => t.startsWith('geo_'))).toBe(false);
        }
      }

      const live = await agentPresetRepository.findByCodePlatform(tx, 'live_host');
      const voice = await agentPresetRepository.findByCodePlatform(tx, 'voice_outbound');
      expect(live?.status).toBe('DISABLED');
      expect(voice?.status).toBe('DISABLED');
      const liveVersions = await agentPresetRepository.listVersionsPlatform(tx, 'live_host');
      expect(liveVersions.some((v) => v.changeNote === SEED_907_HIDE_NOTE)).toBe(true);
    });

    // 验证 29 个启用态官方技能均具备 requiredSystemPacks、示例与起手词
    await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, async (tx) => {
      const skills = await agentSkillRepository.listByTenant(tx, PLATFORM_TENANT_ID, {
        scope: 'PLATFORM',
        enabledOnly: true,
      });
      const byCode = new Map(skills.map((s) => [s.skillCode, s]));
      for (const spec of OFFICIAL_AGENT_SKILL_SEEDS) {
        const row = byCode.get(spec.skillCode);
        expect(row).toBeDefined();
        expect(row!.sampleOutputContent?.trim().length).toBeGreaterThan(10);
        expect(row!.starterPrompt?.trim().length).toBeGreaterThan(5);
        expect(row!.requiredSystemPacks).toEqual(spec.requiredSystemPacks ?? []);
      }
    });
  });

  it('AC-06: 四重 Zero-Overwrite 保护（人工停用正式员工、人工重启 live_host、人工改写/软删技能）与现场还原', async () => {
    await seedOfficialAgentCapabilities(dbHandle.db);

    const skillCodeEdited = 'acq_invite_script';
    const skillCodeDeleted = 'bi_periodic_review';
    let originalEditedSkill: { id: AgentSkillId; summary: string; updatedBy: UserId } | null = null;
    let originalDeletedSkillId: AgentSkillId | null = null;

    try {
      // 1) 管理员手工停用正式员工 acquisition（不发版），管理员手工重启 live_host（已有 SEED_907_HIDE_NOTE）
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        await agentPresetRepository.updatePresetPlatform(tx, 'acquisition', { status: 'DISABLED' });
        await agentPresetRepository.updatePresetPlatform(tx, 'live_host', { status: 'ACTIVE' });
      });

      // 2) 管理员改写 1 个技能并软删 1 个技能
      await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, async (tx) => {
        const all = await agentSkillRepository.listByTenant(tx, PLATFORM_TENANT_ID, {
          scope: 'PLATFORM',
        });
        const s1 = all.find((s) => s.skillCode === skillCodeEdited)!;
        const s2 = all.find((s) => s.skillCode === skillCodeDeleted)!;
        originalEditedSkill = { id: s1.id as AgentSkillId, summary: s1.summary, updatedBy: s1.updatedBy as UserId };
        originalDeletedSkillId = s2.id as AgentSkillId;

        await agentSkillRepository.update(tx, PLATFORM_TENANT_ID, s1.id as AgentSkillId, {
          summary: '管理员手工定制摘要',
          actorUserId: adminUserId,
        });
        await agentSkillRepository.softDelete(tx, PLATFORM_TENANT_ID, s2.id as AgentSkillId, adminUserId);
      });

      // 3) 再次运行种子升级：4 处人工操作必须 100% 受保护
      await seedOfficialAgentCapabilities(dbHandle.db);

      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        const acq = await agentPresetRepository.findByCodePlatform(tx, 'acquisition');
        const live = await agentPresetRepository.findByCodePlatform(tx, 'live_host');
        expect(acq?.status).toBe('DISABLED');
        expect(live?.status).toBe('ACTIVE');
      });

      await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, async (tx) => {
        const all = await agentSkillRepository.listByTenant(tx, PLATFORM_TENANT_ID, {
          scope: 'PLATFORM',
          includeDeleted: true,
        });
        const s1 = all.find((s) => s.skillCode === skillCodeEdited)!;
        const s2 = all.find((s) => s.skillCode === skillCodeDeleted)!;
        expect(s1.summary).toBe('管理员手工定制摘要');
        expect(s1.updatedBy).toBe(adminUserId);
        expect(s2.deletedAt).not.toBeNull();
      });
    } finally {
      // 彻底还原现场（在 PlatformTx 内执行以穿透 FORCE RLS），保证本地共享 PG 零脏数据残留
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        await agentPresetRepository.updatePresetPlatform(tx, 'acquisition', { status: 'ACTIVE' });
        await agentPresetRepository.updatePresetPlatform(tx, 'live_host', { status: 'DISABLED' });
        if (originalEditedSkill) {
          await agentSkillRepository.update(tx, PLATFORM_TENANT_ID, originalEditedSkill.id, {
            summary: originalEditedSkill.summary,
            actorUserId: originalEditedSkill.updatedBy,
          });
        }
      });
      if (originalDeletedSkillId) {
        const client = await dbHandle.pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
          await client.query(
            'UPDATE agent_skills SET deleted_at = NULL, updated_by = $1 WHERE id = $2',
            ['usr_system_skill_seed', originalDeletedSkillId],
          );
          await client.query('COMMIT');
        } finally {
          client.release();
        }
      }
    }
  });

  it('AC-07: 老库 catalog_skus 旧编制 + Redis 热缓存，经 seedCatalogAndPricing 刷新后立即实时生效且保留人工调价', async () => {
    const cache = createRedisCatalogPricingCache(redisHandle.client, silentLogger);
    const store = createPgCatalogPricingStore(dbHandle.db);
    await seedCatalogAndPricing(dbHandle.db, silentLogger, cache);

    const beforeLite = await store.findSkuByCode('PLAN_LITE');
    expect(beforeLite).not.toBeNull();
    const customPrice = 259_000_000;

    try {
      // 模拟老库 PLAN_LITE：人工调过价，同时 payload 残留旧编制与临时雇佣池
      await store.updateSkuWithSnapshot('PLAN_LITE', (prev) => ({
        next: {
          purchaseChannel: prev.purchaseChannel,
          displayName: prev.displayName,
          description: '管理员手工改价版描述',
          badgeText: prev.badgeText,
          highlight: prev.highlight,
          sortOrder: prev.sortOrder,
          status: prev.status,
          basePriceMicros: customPrice,
          cycleDiscounts: prev.cycleDiscounts,
          payload: {
            ...prev.payload,
            enabledAgents: ['orchestrator', 'acquisition'],
            features: ['orchestrator', 'acquisition'],
            tempHireableAgents: ['radar', 'private_skill'],
            allowTempHire: true,
          },
          eligibilityRule: prev.eligibilityRule,
          updatedBy: adminUserId,
          changeNote: '模拟老库人工改价与旧编制',
        },
        changeNote: '模拟老库人工改价与旧编制',
        actorId: adminUserId,
      }));
      await cache.invalidateSku('PLAN_LITE');

      // 灌入 Redis 活跃目录热缓存
      const stalePolicy = await loadPlanAgentAccessPolicy({ db: dbHandle.db, cache, planCode: 'LITE' });
      expect(stalePolicy.enabledAgents).toEqual(['orchestrator', 'acquisition']);
      expect(stalePolicy.tempHireableAgents).toEqual(['radar', 'private_skill']);

      // 执行带 Redis 缓存端口的平滑同步
      const upgraded = await seedCatalogAndPricing(dbHandle.db, silentLogger, cache);
      expect(upgraded.upgradedSkus).toBeGreaterThanOrEqual(1);

      // 立即查询：缓存已失效并实时返回全量 8 位正式员工，且保留人工调价与描述
      const freshPolicy = await loadPlanAgentAccessPolicy({ db: dbHandle.db, cache, planCode: 'LITE' });
      expect(freshPolicy.enabledAgents).toEqual([...ACTIVE_OFFICIAL_AI_AGENT_CODES]);
      expect(freshPolicy.tempHireableAgents).toEqual([]);

      const afterLite = await store.findSkuByCode('PLAN_LITE');
      expect(afterLite?.basePriceMicros).toBe(customPrice);
      expect(afterLite?.description).toBe('管理员手工改价版描述');
      expect(afterLite?.updatedBy).toBe(adminUserId);

      // 二次运行严格幂等
      const again = await seedCatalogAndPricing(dbHandle.db, silentLogger, cache);
      expect(again.upgradedSkus).toBe(0);
    } finally {
      // 还原 PLAN_LITE 至基准状态并清理缓存
      if (beforeLite) {
        await store.updateSkuWithSnapshot('PLAN_LITE', (prev) => ({
          next: {
            purchaseChannel: prev.purchaseChannel,
            displayName: beforeLite.displayName,
            description: beforeLite.description,
            badgeText: beforeLite.badgeText,
            highlight: beforeLite.highlight,
            sortOrder: beforeLite.sortOrder,
            status: beforeLite.status,
            basePriceMicros: beforeLite.basePriceMicros,
            cycleDiscounts: beforeLite.cycleDiscounts,
            payload: beforeLite.payload,
            eligibilityRule: beforeLite.eligibilityRule,
            updatedBy: 'usr_system_seed',
            changeNote: '测试结束还原 PLAN_LITE',
          },
          changeNote: '测试结束还原 PLAN_LITE',
          actorId: 'usr_system_seed',
        }));
      }
      await cache.invalidateSku('PLAN_LITE');
    }
  });

  it('D1(P0-2): 管理端 createVersion 与 updateDraftVersion 不传 systemPackBindings 时自动继承且无实质变化不递增 configRevision', async () => {
    await seedOfficialAgentCapabilities(dbHandle.db);
    const service = createAgentPresetService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger: silentLogger,
    });

    let createdDraftVersion: number | null = null;
    try {
      const versions = await service.listVersions('private_skill');
      const published = versions.items.find((v) => v.status === 'PUBLISHED');
      expect(published).toBeDefined();
      const expectedBindings = published!.harnessPolicy?.systemPackBindings;
      expect(expectedBindings?.length).toBeGreaterThanOrEqual(5);

      // 1) createVersion 仅提交 11 个标量字段（不含 systemPackBindings）
      const draft = await service.createVersion(adminCtx, 'private_skill', {
        systemPrompt: published!.systemPrompt,
        modelProfileKey: published!.modelProfileKey,
        allowedTools: published!.allowedTools,
        featuredSkillCodes: published!.featuredSkillCodes,
        connectorPolicy: published!.connectorPolicy,
        kbPolicy: published!.kbPolicy,
        delegateTargetCodes: published!.delegateTargetCodes,
        handoffTargetCodes: published!.handoffTargetCodes,
        boundSkillCodes: published!.boundSkillCodes,
        harnessPolicy: { maxSteps: 14, outputComplianceMode: 'OFF' },
        changeNote: '测试仅改步数不丢能力包',
      });
      createdDraftVersion = draft.version;
      expect(draft.harnessPolicy?.systemPackBindings).toEqual(expectedBindings);

      // 2) updateDraftVersion 再次提交相同标量（不传 systemPackBindings），不应清空且不误递增 configRevision
      const noOp = await service.updateDraftVersion(adminCtx, 'private_skill', draft.version, {
        expectedRevision: draft.configRevision,
        harnessPolicy: { maxSteps: 14, outputComplianceMode: 'OFF' },
      });
      expect(noOp.configRevision).toBe(draft.configRevision);
      expect(noOp.harnessPolicy?.systemPackBindings).toEqual(expectedBindings);

      // 3) updateDraftVersion 修改 maxSteps 为 16（不传 systemPackBindings），递增 revision 但完整保留能力包
      const updated = await service.updateDraftVersion(adminCtx, 'private_skill', draft.version, {
        expectedRevision: draft.configRevision,
        harnessPolicy: { maxSteps: 16, outputComplianceMode: 'OFF' },
      });
      expect(updated.configRevision).toBe(draft.configRevision + 1);
      expect(updated.harnessPolicy?.maxSteps).toBe(16);
      expect(updated.harnessPolicy?.systemPackBindings).toEqual(expectedBindings);
    } finally {
      if (createdDraftVersion !== null) {
        await service.deleteDraftVersion(adminCtx, 'private_skill', createdDraftVersion).catch(() => {});
        const client = await dbHandle.pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
          await client.query(
            'DELETE FROM audit_logs WHERE actor_user_id = $1 AND target_type = $2',
            [adminUserId, 'agent_preset_version'],
          );
          await client.query('COMMIT');
        } finally {
          client.release();
        }
      }
    }
  });
});
