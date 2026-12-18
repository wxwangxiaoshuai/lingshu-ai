import { resolveFeaturedSkillsForDossier } from '../src/modules/agent/agent-dossier.helpers.js';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectorService } from '@lingshu/capability-hub';
import {
  agentPresetRepository,
  agentSkillRepository,
  createDbPool,
  kbRepository,
  OFFICIAL_AGENT_SKILL_SEEDS,
  seedOfficialAgentSkills,
  storeRepository,
  tenantAgentBindingRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
} from '@lingshu/db';
import { createKbManagementService } from '@lingshu/kb';
import { createRedisClient } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  PLATFORM_TENANT_ID,
  type AgentSkillId,
  type KbId,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import { createAgentDossierService } from '../src/modules/agent/agent-dossier.service.js';
import { createAgentPresetService } from '../src/modules/agent/agent-preset.service.js';
import { createAgentSkillService } from '../src/modules/agent/agent-skill.service.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;
const describeReal = describe;

describeReal('数字员工四元能力闭环、档案聚合与防脏清理（真机 PG + Redis 集成测试）', () => {
  let dbHandle: ReturnType<typeof createDbPool>;
  let redisHandle: ReturnType<typeof createRedisClient>;
  const suffix = Date.now().toString(36);
  const tenantId = IdFactory.tenant();
  const ownerUserId = IdFactory.user();
  const adminUserId = IdFactory.user();
  const targetAgentCode = 'acquisition';

  const ownerCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId: ownerUserId,
    role: 'tenant_owner',
    entitlements: {
      planCode: 'PRO',
      canExecuteActiveAiTasks: true,
      allowTempHire: true,
      enabledAgents: ['orchestrator', 'acquisition', 'legal'],
    },
  };
  const adminCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: PLATFORM_TENANT_ID,
    userId: adminUserId,
    role: 'platform_admin',
  };

  const createdKbIds: KbId[] = [];
  const createdPlatformKbIds: KbId[] = [];
  const createdTenantSkillIds: AgentSkillId[] = [];
  const createdPlatformSkillIds: AgentSkillId[] = [];
  const createdStoreIds: StoreId[] = [];

  const mockConnectorService = {
    async listVisibleConnectors() {
      return [];
    },
  } as unknown as ConnectorService;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: TEST_DB_URL! });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({
      url: TEST_REDIS_URL!,
      purpose: 'general',
      logger: createLogger('test-dossier-redis'),
    });
    await assertTestPing(await redisHandle.ping(), 'Redis');
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await tenantRepository.create(tx, {
        id: tenantId,
        name: `测试四元能力租户_${suffix}`,
        industry: 'beauty_health',
        status: 'ACTIVE',
      });
    });
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    if (dbHandle) {
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        for (const kbId of createdPlatformKbIds) {
          await tenantAgentBindingRepository.removeKbIdReferencesPlatform(tx, kbId);
          await kbRepository.softDeletePlatformMountsByKbPlatform(tx, kbId);
          await kbRepository.softDelete(tx, PLATFORM_TENANT_ID, kbId);
        }
        await tx.execute(
          `DELETE FROM tenant_agent_bindings WHERE tenant_id = '${tenantId}'`,
        );
        await tx.execute(
          `DELETE FROM agent_skills WHERE tenant_id = '${tenantId}'`,
        );
        for (const sid of createdPlatformSkillIds) {
          await tx.execute(`DELETE FROM agent_skills WHERE id = '${sid}'`);
        }
        for (const kbId of createdKbIds) {
          await tx.execute(`DELETE FROM knowledge_bases WHERE id = '${kbId}'`);
        }
        for (const kbId of createdPlatformKbIds) {
          await tx.execute(`DELETE FROM knowledge_bases WHERE id = '${kbId}'`);
        }
        for (const storeId of createdStoreIds) {
          await tx.execute(`DELETE FROM stores WHERE id = '${storeId}'`);
        }
        await tx.execute(`DELETE FROM audit_logs WHERE actor_user_id IN ('${ownerUserId}', '${adminUserId}')`);
        await tx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
      });
      await dbHandle.close();
    }
    if (redisHandle) {
      await redisHandle.close();
    }
  });

  it('技能准备随选中项变化，过期保存不能覆盖新版本', async () => {
    const service = createAgentSkillService({ db: dbHandle.db });
    const dossier = createAgentDossierService({ db: dbHandle.db, connectorService: mockConnectorService });
    const skill = await service.createTenantSkill(ownerCtx, {
      skillCode: `prep_${suffix}`, title: '审校', summary: '测试', content: '审校文案',
      assignedAgentCodes: [targetAgentCode], pinnedAgentCodes: [targetAgentCode],
      sampleOutputContent: '**初稿**',
      preparation: { userProvides: '待审文案', dataScopeSummary: '品牌手册', boundarySummary: '不发布' },
    });
    try {
      // 从不限切到两个绑定时，旧精选不能挤占首屏，显式精选也不应补满。
      const codes = ['contract', 'review', 'rewrite', 'reply'];
      const visibleSkillsByCode = new Map(codes.map(skillCode => [skillCode, { ...skill, skillCode, scope: 'PLATFORM' as const }]));
      for (const maxCount of [3, 4] as const) {
        const show = (featuredSkillCodes: string[]) => resolveFeaturedSkillsForDossier({
          isOrchestrator: false, boundSkillCodes: codes.slice(2), pinnedSkillCodes: [],
          featuredSkillCodes, visibleSkillsByCode, maxCount,
        }).map(card => card.skillCode);
        expect(show(codes)).toEqual(['rewrite', 'reply']);
        expect(show(['contract', 'reply'])).toEqual(['reply']);
        expect(show([])).toEqual(['rewrite', 'reply']);
      }
      const other = await dossier.getAgentDossierForMerchant(ownerCtx, 'legal');
      expect(other.tab2_skillsAndData.skills.some(s => s.skillCode === skill.skillCode)).toBe(false);
      const data = await dossier.getAgentDossierForMerchant(ownerCtx, targetAgentCode);
      const card = data.tab1_capabilities.featuredSkills.find(x => x.skillCode === skill.skillCode);
      expect(card?.guide).toEqual(skill.preparation);
      expect(card?.sampleOutputContent).toBe('**初稿**');
      expect(card).not.toHaveProperty('sampleFormat');
      const expectedUpdatedAt = skill.updatedAt.toISOString();
      const saved = await service.updateTenantSkill(ownerCtx, skill.id as AgentSkillId, { expectedUpdatedAt, title: '更新标题' });
      expect(saved.preparation).toEqual(skill.preparation);
      await expect(service.updateTenantSkill(ownerCtx, skill.id as AgentSkillId, {
        expectedUpdatedAt, preparation: null,
      })).rejects.toMatchObject({ httpStatus: 409 });
    } finally {
      // 本用例使用的置顶名额不能影响后续上限校验。
      await service.deleteTenantSkill(ownerCtx, skill.id as AgentSkillId);
    }
  });

  it('团队名录、4 Tab 档案、精准 KB 绑定与删除防脏原子清理闭环', async () => {
    const dossierService = createAgentDossierService({
      db: dbHandle.db,
      connectorService: mockConnectorService,
    });
    const kbService = createKbManagementService({
      db: dbHandle.db,
      jobQueue: { enqueue: async () => ({ jobId: 'noop' }) } as never,
      fileService: {} as never,
      fileQueryPort: {} as never,
      modelRuntime: {} as never,
      meteringService: {} as never,
      tokenizer: {} as never,
      logger: createLogger('test-kb'),
    });

    // 1. 构造 3 个平台官方库：同行业 beauty_medical、全行业 null、异行业 local_food
    const sameIndKb = await kbService.createPlatformKbAdmin(
      { traceId: adminCtx.traceId, actorId: adminUserId },
      { name: `医美合规库_${suffix}`, industry: 'beauty_health', bizScope: 'compliance_legal' },
    );
    const generalKb = await kbService.createPlatformKbAdmin(
      { traceId: adminCtx.traceId, actorId: adminUserId },
      { name: `全行业通用库_${suffix}`, industry: null, bizScope: 'general' },
    );
    const otherIndKb = await kbService.createPlatformKbAdmin(
      { traceId: adminCtx.traceId, actorId: adminUserId },
      { name: `餐饮专属库_${suffix}`, industry: 'local_food', bizScope: 'brand_product' },
    );
    createdPlatformKbIds.push(sameIndKb.id as KbId, generalKb.id as KbId, otherIndKb.id as KbId);
    for (const kb of [sameIndKb, generalKb, otherIndKb]) {
      await kbService.updatePlatformKbAdmin(
        { traceId: adminCtx.traceId, actorId: adminUserId },
        kb.id as KbId,
        { status: 'PUBLISHED' },
      );
    }

    // 2. 验证商家端官方库目录仅返回同行业与全行业通用，过滤异行业；且直接跨行业挂载返回 403
    const catalog = await kbService.listPlatformCatalog(ownerCtx);
    const catalogIds = new Set(catalog.map((k) => k.id));
    expect(catalogIds.has(sameIndKb.id)).toBe(true);
    expect(catalogIds.has(generalKb.id)).toBe(true);
    expect(catalogIds.has(otherIndKb.id)).toBe(false);

    await expect(
      kbService.mountPlatformKb(ownerCtx, otherIndKb.id as KbId),
    ).rejects.toMatchObject({ httpStatus: 403 });

    // 3. 创建门店私有知识库并精准绑定给获客官
    const ownKb = await kbService.createMerchantKb(ownerCtx, {
      name: `本店爆款套餐_${suffix}`,
      scope: 'TENANT_GLOBAL',
      bizScope: 'brand_product',
    });
    createdKbIds.push(ownKb.id as KbId);

    // 总管家禁止修改绑定
    await expect(
      dossierService.updateAgentKbBindingForMerchant(ownerCtx, 'orchestrator', [ownKb.id]),
    ).rejects.toMatchObject({ code: 'AGENT_ORCHESTRATOR_LOCKED', httpStatus: 422 });

    await dossierService.updateAgentKbBindingForMerchant(ownerCtx, targetAgentCode, [ownKb.id]);

    // 4. 读取团队名录与 4 Tab 档案
    const team = await dossierService.listTeamDirectoryForMerchant(ownerCtx);
    // 逐个打开目录返回的档案，核对卡片、精选及已掌握技能的一致性。
    for (const item of team.items) {
      const profile = await dossierService.getAgentDossierForMerchant(ownerCtx, item.agentCode);
      expect(profile.header.accessDecision).toBe(item.accessDecision);
      const mastered = profile.tab2_skillsAndData.skills.map(skill => skill.skillCode);
      const featured = profile.tab1_capabilities.featuredSkills.map(skill => skill.skillCode);
      expect(mastered).toEqual(expect.arrayContaining(featured));
      expect(featured.slice(0, item.featuredSkills.length)).toEqual(item.featuredSkills.map(skill => skill.skillCode));
    }
    const acqCard = team.items.find((i) => i.agentCode === targetAgentCode);
    expect(acqCard).toBeDefined();
    expect(acqCard!.roleCategoryLabel).toBeTruthy();

    const dossier = await dossierService.getAgentDossierForMerchant(ownerCtx, targetAgentCode);
    expect(dossier.tab2_skillsAndData.isUsingExplicitKbBinding).toBe(true);
    expect(dossier.tab2_skillsAndData.boundKbIds).toContain(ownKb.id);
    expect(dossier.tab2_skillsAndData.skills.every((s) => s.category !== 'system_ops')).toBe(true);

    // 5. 预检引用并删除知识库，验证同事务原子剔除零残留
    const refs = await kbService.getMerchantKbReferences(ownerCtx, ownKb.id as KbId);
    expect(refs.affectedAgents.some((a) => a.agentCode === targetAgentCode)).toBe(true);

    await kbService.deleteMerchantKb(ownerCtx, ownKb.id as KbId);
    const afterBinding = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      tenantAgentBindingRepository.findByAgentCode(tx, tenantId, targetAgentCode),
    );
    expect(afterBinding?.boundKbIds ?? []).not.toContain(ownKb.id);
  });

  it('私有技能归属/置顶 2 席上限、总管家保护、system_ops 隔离与禁用原子清理', async () => {
    const skillService = createAgentSkillService({ db: dbHandle.db });
    const presetService = createAgentPresetService({
      db: dbHandle.db,
      redis: redisHandle.client,
    });

    // 1. 禁止归属给总管家
    await expect(
      skillService.createTenantSkill(ownerCtx, {
        skillCode: `priv_orch_${suffix}`,
        category: 'content_growth',
        title: '非法归属总管家',
        summary: '摘要',
        content: '内容',
        assignedAgentCodes: ['orchestrator'],
      }),
    ).rejects.toMatchObject({ code: 'AGENT_ORCHESTRATOR_LOCKED', httpStatus: 422 });

    // 2. 置顶 2 个私有技能成功，第 3 个触达上限返回 422 AGENT_PINNED_SKILL_LIMIT_EXCEEDED
    const s1 = await skillService.createTenantSkill(ownerCtx, {
      skillCode: `priv_pin1_${suffix}`,
      category: 'content_growth',
      title: '本店置顶招式1',
      summary: '摘要1',
      content: '正文1',
      assignedAgentCodes: [targetAgentCode],
      pinnedAgentCodes: [targetAgentCode],
    });
    const s2 = await skillService.createTenantSkill(ownerCtx, {
      skillCode: `priv_pin2_${suffix}`,
      category: 'content_growth',
      title: '本店置顶招式2',
      summary: '摘要2',
      content: '正文2',
      assignedAgentCodes: [targetAgentCode],
      pinnedAgentCodes: [targetAgentCode],
    });
    createdTenantSkillIds.push(s1.id as AgentSkillId, s2.id as AgentSkillId);

    await expect(
      skillService.createTenantSkill(ownerCtx, {
        skillCode: `priv_pin3_${suffix}`,
        category: 'content_growth',
        title: '本店置顶招式3',
        summary: '摘要3',
        content: '正文3',
        assignedAgentCodes: [targetAgentCode],
        pinnedAgentCodes: [targetAgentCode],
      }),
    ).rejects.toMatchObject({ code: 'AGENT_PINNED_SKILL_LIMIT_EXCEEDED', httpStatus: 422 });

    // 3. 预检引用后禁用 s1，验证同事务原子清理 assigned/pinned
    const refs = await skillService.getTenantSkillReferences(ownerCtx, s1.id as AgentSkillId);
    expect(refs.affectedAgents).toEqual(
      expect.arrayContaining([expect.objectContaining({ agentCode: targetAgentCode, isPinned: true })]),
    );
    await skillService.updateTenantSkill(ownerCtx, s1.id as AgentSkillId, { enabled: false });
    const afterRefs = await skillService.getTenantSkillReferences(ownerCtx, s1.id as AgentSkillId);
    expect(afterRefs.affectedAgents).toHaveLength(0);

    // 4. 平台侧 system_ops 技能不对商家可见
    const sysSkill = await skillService.createPlatformSkill(adminCtx, {
      skillCode: `sys_ops_test_${suffix}`,
      scope: 'PLATFORM',
      category: 'system_ops',
      title: '内部系统操作测试',
      summary: '仅总管家',
      content: 'SOP',
    });
    createdPlatformSkillIds.push(sysSkill.id as AgentSkillId);
    const merchantList = await skillService.listTenantSkills(ownerCtx, { includeOfficial: true });
    expect(merchantList.items.some((s) => s.skillCode === sysSkill.skillCode)).toBe(false);

    // 5. 管理端修改总管家策略收窄必须被锁定拦截
    const orch = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      agentPresetRepository.findByCodePlatform(tx, 'orchestrator'),
    );
    expect(orch).toBeDefined();
    await expect(
      presetService.createVersion(adminCtx, 'orchestrator', {
        systemPrompt: '尝试收窄总管家',
        allowedTools: ['kb_search'],
        connectorPolicy: { mode: 'NONE', allowedCategories: [], allowedConnectorIds: [] },
      }),
    ).rejects.toMatchObject({ code: 'AGENT_ORCHESTRATOR_LOCKED', httpStatus: 422 });
  });

  it('多店 store_manager 保存 boundKbIds 不抹除他店私域库，且官方技能 Seed 不复活已软删记录', async () => {
    const dossierService = createAgentDossierService({
      db: dbHandle.db,
      connectorService: mockConnectorService,
    });
    const kbService = createKbManagementService({
      db: dbHandle.db,
      jobQueue: { enqueue: async () => ({ jobId: 'noop' }) } as never,
      fileService: {} as never,
      fileQueryPort: {} as never,
      modelRuntime: {} as never,
      meteringService: {} as never,
      tokenizer: {} as never,
      logger: createLogger('test-kb-multistore'),
    });

    const storeAId = IdFactory.store();
    const storeBId = IdFactory.store();
    createdStoreIds.push(storeAId, storeBId);
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await storeRepository.create(tx, { id: storeAId, tenantId, name: `静安店_${suffix}` });
      await storeRepository.create(tx, { id: storeBId, tenantId, name: `徐汇店_${suffix}` });
    });

    const storeAKb = await kbService.createMerchantKb(ownerCtx, {
      name: `静安店私域库_${suffix}`,
      scope: 'STORE_SCOPED',
      storeId: storeAId,
      bizScope: 'brand_product',
    });
    const storeBKb = await kbService.createMerchantKb(ownerCtx, {
      name: `徐汇店私域库_${suffix}`,
      scope: 'STORE_SCOPED',
      storeId: storeBId,
      bizScope: 'brand_product',
    });
    createdKbIds.push(storeAKb.id as KbId, storeBKb.id as KbId);

    // 老板先绑定静安店私域库
    await dossierService.updateAgentKbBindingForMerchant(ownerCtx, targetAgentCode, [storeAKb.id]);

    // 徐汇店店长查看档案仅看到可见绑定，保存徐汇店私域库时必须保留静安店绑定
    const managerBCtx: TenantContext = {
      ...ownerCtx,
      userId: IdFactory.user(),
      role: 'store_manager',
      storeId: storeBId,
    };
    const dossierForManagerB = await dossierService.getAgentDossierForMerchant(managerBCtx, targetAgentCode);
    expect(dossierForManagerB.tab2_skillsAndData.boundKbIds).not.toContain(storeAKb.id);

    const updatedForManagerB = await dossierService.updateAgentKbBindingForMerchant(
      managerBCtx,
      targetAgentCode,
      [storeBKb.id],
    );
    expect(updatedForManagerB.boundKbIds).toEqual([storeBKb.id]);

    const bindingAfter = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      tenantAgentBindingRepository.findByAgentCode(tx, tenantId, targetAgentCode),
    );
    expect(bindingAfter?.boundKbIds).toEqual(expect.arrayContaining([storeAKb.id, storeBKb.id]));

    // P1-1：软删一条官方技能后重跑 seedOfficialAgentSkills，不得复活该技能（结束后恢复现场）
    await seedOfficialAgentSkills(dbHandle.db);
    const targetSeedCode = OFFICIAL_AGENT_SKILL_SEEDS[0]!.skillCode;
    const existingPlatformSkills = await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, (tx) =>
      agentSkillRepository.listByTenant(tx, PLATFORM_TENANT_ID, { scope: 'PLATFORM' }),
    );
    const sampleSkill = existingPlatformSkills.find((s) => s.skillCode === targetSeedCode);
    expect(sampleSkill).toBeDefined();
    // 只临时改变删除标记，避免改写官方技能的更新人及时间。
    const mark = new Date().toISOString();
    const id = sampleSkill!.id;
    expect(id).toMatch(/^[a-zA-Z0-9_-]+$/);
    const changeMark = (restore: boolean) => withPlatformAdminTransaction(dbHandle.db, (tx) =>
      tx.execute(`UPDATE agent_skills SET deleted_at = ${restore ? 'NULL' : "'"+mark+"'"}
        WHERE tenant_id = '${PLATFORM_TENANT_ID}' AND id = '${id}'
        AND deleted_at ${restore ? "= '"+mark+"'" : 'IS NULL'}`),
    );
    const changed = await changeMark(false);
    expect(changed.rowCount).toBe(1);
    try {
      const seedRes = await seedOfficialAgentSkills(dbHandle.db);
      expect(seedRes.createdCount).toBe(0);
      const activeAfterSeed = await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, (tx) =>
        agentSkillRepository.listByTenant(tx, PLATFORM_TENANT_ID, { scope: 'PLATFORM' }),
      );
      expect(activeAfterSeed.some((s) => s.skillCode === targetSeedCode)).toBe(false);
    } finally {
      await changeMark(true);
    }
  });
});
