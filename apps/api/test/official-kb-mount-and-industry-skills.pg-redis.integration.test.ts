import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AppError,
  IdFactory,
  KB_CONSTANTS,
  OFFICIAL_COMMON_KB_IDS,
  OFFICIAL_KB_IDS,
  PLATFORM_TENANT_ID,
  createLogger,
  type AgentSkillId,
  type KbId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  agentPresetRepository,
  agentSkillRepository,
  createDbPool,
  kbRepository,
  seedOfficialAgentCapabilities,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  OFFICIAL_KB_SEEDS,
  createOfficialKbMountService,
  seedOfficialKnowledgeBases,
  type OfficialKbEmbeddingProvider,
} from '@lingshu/kb';
import {
  createDbSkillCatalogAdapter,
  intersectKbSearchScope,
  resolveEffectiveKbSearchScope,
} from '@lingshu/agent-runtime';
import { createAgentSkillService } from '@lingshu/core-domains/agent-ops';
import type { ConnectorService } from '@lingshu/capability-hub';
import { createAgentDossierService } from '../src/modules/agent/agent-dossier.service.js';
import { registerMerchantTenantRoutes } from '../src/modules/tenant/merchant-tenant.routes.js';
import type { AuthGuards } from '../src/plugins/auth-guard.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL;
const logger = createLogger('official-kb-mount-skills-test');

const dummyEmbeddingProvider: OfficialKbEmbeddingProvider = {
  modelKey: 'embedding.test_deterministic',
  dimensions: KB_CONSTANTS.DEFAULT_EMBEDDING_DIMENSIONS,
  async embedBatch(texts) {
    return texts.map((t) => {
      const vec = new Array<number>(KB_CONSTANTS.DEFAULT_EMBEDDING_DIMENSIONS).fill(0);
      vec[t.length % KB_CONSTANTS.DEFAULT_EMBEDDING_DIMENSIONS] = 1;
      return vec;
    });
  },
};

describe.skipIf(!TEST_DB_URL)(
  '906 真机 PG 集成验收：自动挂载防回挂、A→B→A 切回恢复、24 行业技能与专项换装（AC-02 ~ AC-06）',
  () => {
    let dbHandle: DbPoolHandle;
    const createdTenantIds: TenantId[] = [];
    const createdSkillIds: AgentSkillId[] = [];
    const officialKbIdList = OFFICIAL_KB_SEEDS.map((s) => s.id);
    let preExistingRealOfficialKbIds = new Set<string>();

    beforeAll(async () => {
      dbHandle = createDbPool({ connectionString: TEST_DB_URL!, applicationName: 'test-906-api', logger });
      const client = await dbHandle.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        const res = await client.query<{ id: string; embedding_model_key: string }>(
          `SELECT id, embedding_model_key FROM knowledge_bases WHERE tenant_id = $1 AND id = ANY($2::text[])`,
          [PLATFORM_TENANT_ID, officialKbIdList],
        );
        preExistingRealOfficialKbIds = new Set(
          res.rows
            .filter((r) => !r.embedding_model_key.startsWith('embedding.test_'))
            .map((r) => r.id),
        );
        await client.query('COMMIT');
      } finally {
        client.release();
      }
      await seedOfficialKnowledgeBases({
        db: dbHandle.db,
        logger,
        specs: OFFICIAL_KB_SEEDS,
        embeddingProvider: dummyEmbeddingProvider,
      });
    }, 30_000);

    afterAll(async () => {
      const client = await dbHandle.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        for (const sid of createdSkillIds) {
          await client.query('DELETE FROM agent_skills WHERE id = $1', [sid]);
        }
        for (const tid of createdTenantIds) {
          await client.query('DELETE FROM tenant_agent_bindings WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM kb_tenant_mounts WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM stores WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM tenants WHERE id = $1', [tid]);
        }
        // 清理本次测试创建的假向量官方库，确保共享本地 PG 零残留
        const kbIdsToClean = officialKbIdList.filter((id) => !preExistingRealOfficialKbIds.has(id));
        if (kbIdsToClean.length > 0) {
          await client.query(
            `DELETE FROM kb_chunk_vectors WHERE tenant_id = $1 AND kb_id = ANY($2::text[])`,
            [PLATFORM_TENANT_ID, kbIdsToClean],
          );
          await client.query(
            `DELETE FROM kb_child_chunks WHERE tenant_id = $1 AND kb_id = ANY($2::text[])`,
            [PLATFORM_TENANT_ID, kbIdsToClean],
          );
          await client.query(
            `DELETE FROM kb_parent_chunks WHERE tenant_id = $1 AND kb_id = ANY($2::text[])`,
            [PLATFORM_TENANT_ID, kbIdsToClean],
          );
          await client.query(
            `DELETE FROM kb_documents WHERE tenant_id = $1 AND kb_id = ANY($2::text[])`,
            [PLATFORM_TENANT_ID, kbIdsToClean],
          );
          await client.query(
            `DELETE FROM kb_tenant_mounts WHERE kb_id = ANY($1::text[])`,
            [kbIdsToClean],
          );
          await client.query(
            `DELETE FROM knowledge_bases WHERE tenant_id = $1 AND id = ANY($2::text[])`,
            [PLATFORM_TENANT_ID, kbIdsToClean],
          );
        }
        await client.query('COMMIT');
      } finally {
        client.release();
      }
      await dbHandle.close();
    });

    async function createTestTenant(industry: string, subIndustry: string | null = null): Promise<{
      tenantId: TenantId;
      storeId: StoreId;
    }> {
      const tenantId = IdFactory.tenant();
      const storeId = IdFactory.store();
      createdTenantIds.push(tenantId);
      const client = await dbHandle.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        await client.query(
          `INSERT INTO tenants (id, name, industry, sub_industry, status)
           VALUES ($1, $2, $3, $4, 'ACTIVE')`,
          [tenantId, `906测试_${tenantId}`, industry, subIndustry],
        );
        await client.query(
          `INSERT INTO stores (id, tenant_id, name, status)
           VALUES ($1, $2, '测试主店', 'ACTIVE')`,
          [storeId, tenantId],
        );
        await client.query('COMMIT');
      } finally {
        client.release();
      }
      return { tenantId, storeId };
    }

    it('AC-02 / AC-05 / FR-11: 24 条行业技能与 8 位员工推荐官方库幂等落库，且管理端校验 targetAgentCodes', async () => {
      await seedOfficialAgentCapabilities(dbHandle.db);
      const second = await seedOfficialAgentCapabilities(dbHandle.db);
      expect(second.skills.createdCount).toBe(0);
      expect(second.skills.upgradedCount).toBe(0);

      const { industrySkills, legalVer, geoVer } = await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        const ind = await agentSkillRepository.listPlatformSkillsPlatform(tx, { scope: 'INDUSTRY' });
        const legalPreset = await agentPresetRepository.findByCodePlatform(tx, 'legal');
        const geoPreset = await agentPresetRepository.findByCodePlatform(tx, 'geo');
        const lVer = legalPreset?.publishedVersion
          ? await agentPresetRepository.findVersionPlatform(tx, 'legal', legalPreset.publishedVersion)
          : null;
        const gVer = geoPreset?.publishedVersion
          ? await agentPresetRepository.findVersionPlatform(tx, 'geo', geoPreset.publishedVersion)
          : null;
        return { industrySkills: ind, legalVer: lVer, geoVer: gVer };
      });

      expect(industrySkills.filter((s) => s.enabled)).toHaveLength(24);
      expect(legalVer?.kbPolicy.recommendedPlatformKbIds).toContain(OFFICIAL_KB_IDS.COMPLIANCE_REDLINES);
      expect(geoVer?.kbPolicy.recommendedPlatformKbIds).toContain(OFFICIAL_KB_IDS.VIRAL_GEO_GUIDE);

      // FR-11 & P2-3：管理端校验 targetAgentCodes
      const skillSvc = createAgentSkillService({ db: dbHandle.db });
      const adminCtx: TenantContext = {
        tenantId: PLATFORM_TENANT_ID,
        userId: 'usr_admin_906' as UserId,
        role: 'platform_admin',
        traceId: 'trc_admin_906' as TraceId,
      };
      await expect(
        skillSvc.createPlatformSkill(adminCtx, {
          skillCode: 'test_plat_invalid_targets',
          scope: 'PLATFORM',
          title: '测试非法目标',
          summary: '测试',
          content: '测试',
          targetAgentCodes: ['geo'],
        }),
      ).rejects.toMatchObject({ httpStatus: 422 });

      await expect(
        skillSvc.createPlatformSkill(adminCtx, {
          skillCode: 'test_ind_orch_target',
          scope: 'INDUSTRY',
          industryCode: 'b2b_service',
          title: '测试总管家禁止',
          summary: '测试',
          content: '测试',
          targetAgentCodes: ['orchestrator'],
        }),
      ).rejects.toMatchObject({ httpStatus: 422 });

      const created = await skillSvc.createPlatformSkill(adminCtx, {
        skillCode: 'test_ind_valid_target',
        scope: 'INDUSTRY',
        industryCode: 'b2b_service',
        title: '测试合法行业技能',
        summary: '测试',
        content: '测试正文',
        targetAgentCodes: ['geo', 'geo'],
      });
      createdSkillIds.push(created.id as AgentSkillId);
      expect(created.targetAgentCodes).toEqual(['geo']);
    }, 20_000);

    it('AC-03 / AC-04: general 目录可见与防回挂、local_food → b2b_service → local_food 切回恢复', async () => {
      const mountSvc = createOfficialKbMountService({ db: dbHandle.db, logger });

      // 1) general 租户自动挂载包含 3 通用 + general 官方库，手动卸载后仍可见于目录、补齐绝不回挂
      const gen = await createTestTenant('general');
      const genMount = await mountSvc.autoMountForTenant(gen.tenantId, 'general');
      expect(genMount.mountedKbIds).toEqual(
        expect.arrayContaining([...OFFICIAL_COMMON_KB_IDS, OFFICIAL_KB_IDS.IND_GENERAL]),
      );

      await withTenantTransaction(dbHandle.db, gen.tenantId, (tx) =>
        kbRepository.unmountPlatformKb(tx, gen.tenantId, OFFICIAL_KB_IDS.IND_GENERAL, 'USER_MANUAL'),
      );
      const genCatalogAfterUnmount = await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, (tx) =>
        kbRepository.listPlatformKbsForTenant(tx, PLATFORM_TENANT_ID, {
          tenantIndustry: 'general',
          mountedKbIds: [],
        }),
      );
      expect(genCatalogAfterUnmount.some((k) => k.id === OFFICIAL_KB_IDS.IND_GENERAL)).toBe(true);

      const reAuto = await mountSvc.autoMountForTenant(gen.tenantId, 'general');
      expect(reAuto.mountedKbIds).toHaveLength(0);
      expect(reAuto.skippedByManualUnmount).toBe(1);

      // 1b) 离线批量补齐（backfillAllTenantsOfficialKbMounts）：补齐缺失租户、跳过手动卸载租户
      const retail = await createTestTenant('retail');
      const backfill = await mountSvc.backfillAllTenantsOfficialKbMounts({ batchSize: 50 });
      expect(backfill.scannedTenants).toBeGreaterThanOrEqual(2);
      const retailMounted = await withTenantTransaction(dbHandle.db, retail.tenantId, (tx) =>
        kbRepository.listActiveMountedPlatformKbIds(tx, retail.tenantId),
      );
      expect(retailMounted).toEqual(
        expect.arrayContaining([...OFFICIAL_COMMON_KB_IDS, OFFICIAL_KB_IDS.IND_RETAIL]),
      );
      const genMountedAfterBackfill = await withTenantTransaction(dbHandle.db, gen.tenantId, (tx) =>
        kbRepository.listActiveMountedPlatformKbIds(tx, gen.tenantId),
      );
      expect(genMountedAfterBackfill).not.toContain(OFFICIAL_KB_IDS.IND_GENERAL);

      // 1c) 老板手动卸载后再次手动挂载，恢复活跃态
      await withTenantTransaction(dbHandle.db, gen.tenantId, (tx) =>
        kbRepository.mountPlatformKb(tx, gen.tenantId, {
          id: IdFactory.kbMount(),
          kbId: OFFICIAL_KB_IDS.IND_GENERAL,
          mountedBy: 'usr_owner_gen' as UserId,
          mountSource: 'USER_MANUAL',
        }),
      );
      const genMountedAfterManualRestore = await withTenantTransaction(dbHandle.db, gen.tenantId, (tx) =>
        kbRepository.listActiveMountedPlatformKbIds(tx, gen.tenantId),
      );
      expect(genMountedAfterManualRestore).toContain(OFFICIAL_KB_IDS.IND_GENERAL);

      // 2) local_food 租户：手动卸载 viral_geo_guide，切 b2b_service 再切回 local_food
      const food = await createTestTenant('local_food');
      await mountSvc.autoMountForTenant(food.tenantId, 'local_food');
      await withTenantTransaction(dbHandle.db, food.tenantId, (tx) =>
        kbRepository.unmountPlatformKb(tx, food.tenantId, OFFICIAL_KB_IDS.VIRAL_GEO_GUIDE, 'USER_MANUAL'),
      );

      const switch1 = await mountSvc.syncOnIndustryChange(food.tenantId, {
        oldIndustry: 'local_food',
        newIndustry: 'b2b_service',
        actorUserId: 'usr_owner_906' as UserId,
      });
      expect(switch1.unmountedKbIds).toEqual([OFFICIAL_KB_IDS.IND_LOCAL_FOOD]);
      expect(switch1.mountedKbIds).toEqual([OFFICIAL_KB_IDS.IND_B2B_SERVICE]);

      const switch2 = await mountSvc.syncOnIndustryChange(food.tenantId, {
        oldIndustry: 'b2b_service',
        newIndustry: 'local_food',
        actorUserId: 'usr_owner_906' as UserId,
      });
      expect(switch2.unmountedKbIds).toEqual([OFFICIAL_KB_IDS.IND_B2B_SERVICE]);
      expect(switch2.mountedKbIds).toEqual([OFFICIAL_KB_IDS.IND_LOCAL_FOOD]);

      const finalMounted = await withTenantTransaction(dbHandle.db, food.tenantId, (tx) =>
        kbRepository.listActiveMountedPlatformKbIds(tx, food.tenantId),
      );
      expect(finalMounted).toContain(OFFICIAL_KB_IDS.IND_LOCAL_FOOD);
      expect(finalMounted).not.toContain(OFFICIAL_KB_IDS.IND_B2B_SERVICE);
      expect(finalMounted).not.toContain(OFFICIAL_KB_IDS.VIRAL_GEO_GUIDE);
    });

    it('AC-06 / P0-1: 专项数字员工按行业自动换装、跨行业 skill_load 拒绝与 SCOPED 严苛交集零回归', async () => {
      const food = await createTestTenant('local_food');
      const b2b = await createTestTenant('b2b_service', 'b2b_saas');
      const industryByTenant = new Map<string, string>([
        [food.tenantId, 'local_food'],
        [b2b.tenantId, 'b2b_service'],
      ]);

      const skillCatalog = createDbSkillCatalogAdapter({
        db: dbHandle.db,
        tenantProfile: {
          async getProfile(tid) {
            return {
              tenantId: tid,
              tenantName: '测试企业',
              industry: industryByTenant.get(tid) ?? 'general',
              planCode: 'PRO' as const,
            };
          },
        },
      });

      const foodCtx: TenantContext = {
        tenantId: food.tenantId,
        storeId: food.storeId,
        userId: 'usr_owner_food' as UserId,
        role: 'tenant_owner',
        traceId: 'trc_food_906' as TraceId,
      };
      const b2bCtx: TenantContext = {
        tenantId: b2b.tenantId,
        storeId: b2b.storeId,
        userId: 'usr_owner_b2b' as UserId,
        role: 'tenant_owner',
        traceId: 'trc_b2b_906' as TraceId,
      };

      const foodWecomSkills = await skillCatalog.resolveForTenant(foodCtx, {
        agentCode: 'wecom_basic',
        boundSkillCodes: ['wecom_consult_reply'],
        isOrchestrator: false,
      });
      const foodWecomCodes = foodWecomSkills.map((s) => s.skillCode);
      expect(foodWecomCodes).toContain('wecom_consult_reply');
      expect(foodWecomCodes).toContain('ind_food_groupon_scrm');
      expect(foodWecomCodes).toContain('ind_food_mealtime_wakeup');
      expect(foodWecomCodes).not.toContain('ind_b2b_authority_geo');

      // 跨行业 skill_load 严格拒绝
      const crossLoad = await skillCatalog.loadSkillContent(foodCtx, 'ind_b2b_authority_geo', {
        agentCode: 'geo',
        boundSkillCodes: ['geo_visibility_diagnosis'],
        isOrchestrator: false,
      });
      expect(crossLoad).toBeNull();

      // b2b_service 的 geo 自动换装 ind_b2b_authority_geo
      const b2bGeoSkills = await skillCatalog.resolveForTenant(b2bCtx, {
        agentCode: 'geo',
        boundSkillCodes: ['geo_visibility_diagnosis'],
        isOrchestrator: false,
      });
      expect(b2bGeoSkills.map((s) => s.skillCode)).toContain('ind_b2b_authority_geo');

      // P0-1：SCOPED 员工自动纳入同行业官方库 ID，花名册显式传 kbIds 放行，越权 bizScopes 仍拦截
      const legalScope = resolveEffectiveKbSearchScope(
        {
          mode: 'SCOPED',
          recommendedBizScopes: ['compliance_legal'],
          recommendedPlatformKbIds: [OFFICIAL_KB_IDS.COMPLIANCE_REDLINES],
        },
        [],
        false,
        'b2b_service',
      );
      expect(legalScope.mode).toBe('SCOPED');
      if (legalScope.mode === 'SCOPED') {
        expect(legalScope.platformKbIds).toContain(OFFICIAL_KB_IDS.IND_B2B_SERVICE);
      }
      const allowedIndustryLookup = intersectKbSearchScope(
        legalScope,
        [OFFICIAL_KB_IDS.IND_B2B_SERVICE],
        ['general'],
      );
      expect(allowedIndustryLookup.empty).toBe(false);

      const blockedCrossBiz = intersectKbSearchScope(legalScope, undefined, ['sales_script']);
      expect(blockedCrossBiz.empty).toBe(false);
      if (!blockedCrossBiz.empty) {
        // 严苛不放通租户自有库（bizScopes=[]）
        expect(blockedCrossBiz.bizScopes).toEqual([]);
      }
    });

    it('AC-04 / AC-06: PATCH /tenant/profile 路由切行业原子同步，且员工档案接口 dossierSkills 与 isRecommendedByPolicy 即时同源切换', async () => {
      const t = await createTestTenant('local_food', 'restaurant');
      const mountSvc = createOfficialKbMountService({ db: dbHandle.db, logger });
      await mountSvc.autoMountForTenant(t.tenantId, 'local_food');

      let activeCtx: TenantContext = {
        tenantId: t.tenantId,
        storeId: t.storeId,
        userId: 'usr_owner_route_906' as UserId,
        role: 'tenant_owner',
        traceId: 'trc_route_906' as TraceId,
      };

      const app = Fastify();
      app.setErrorHandler((err, _req, reply) => {
        if (err instanceof AppError) {
          return reply.status(err.httpStatus).send({ code: err.code, message: err.message });
        }
        return reply.status(500).send({ message: err instanceof Error ? err.message : String(err) });
      });
      const stubGuards = {
        requireMerchantAuth: () => async (req: { tenantContext?: TenantContext; traceId?: TraceId }) => {
          req.tenantContext = activeCtx;
          req.traceId = activeCtx.traceId;
        },
      } as unknown as AuthGuards;

      registerMerchantTenantRoutes(app, {
        db: dbHandle.db,
        guards: stubGuards,
        officialKbMountService: mountSvc,
      });

      const dossierSvc = createAgentDossierService({
        db: dbHandle.db,
        connectorService: {
          listVisibleConnectors: async () => [],
        } as unknown as ConnectorService,
      });

      // 切换前：local_food 档案应含 local_food 官方库推荐标记，不含 ind_b2b_authority_geo
      const beforeDossier = await dossierSvc.getAgentDossierForMerchant(activeCtx, 'geo');
      expect(
        beforeDossier.tab2_skillsAndData.availableKbs.find((k) => k.id === OFFICIAL_KB_IDS.IND_LOCAL_FOOD)
          ?.isRecommendedByPolicy,
      ).toBe(true);
      expect(beforeDossier.tab2_skillsAndData.skills.map((s) => s.skillCode)).not.toContain(
        'ind_b2b_authority_geo',
      );

      // 非老板（store_manager）调用 PATCH /tenant/profile 必须 403
      activeCtx = { ...activeCtx, role: 'store_manager' };
      const forbiddenRes = await app.inject({
        method: 'PATCH',
        url: '/tenant/profile',
        payload: { industry: 'b2b_service', subIndustry: 'b2b_saas' },
      });
      expect(forbiddenRes.statusCode).toBe(403);

      // 老板调用 PATCH /tenant/profile 切换到 b2b_service/b2b_saas，同事务原子卸旧挂新
      activeCtx = { ...activeCtx, role: 'tenant_owner' };
      const okRes = await app.inject({
        method: 'PATCH',
        url: '/tenant/profile',
        payload: { industry: 'b2b_service', subIndustry: 'b2b_saas' },
      });
      expect(okRes.statusCode).toBe(200);

      const mountedAfter = await withTenantTransaction(dbHandle.db, t.tenantId, (tx) =>
        kbRepository.listActiveMountedPlatformKbIds(tx, t.tenantId),
      );
      expect(mountedAfter).toContain(OFFICIAL_KB_IDS.IND_B2B_SERVICE);
      expect(mountedAfter).not.toContain(OFFICIAL_KB_IDS.IND_LOCAL_FOOD);

      // 切换后：geo 员工档案即时同步 ind_b2b_authority_geo 技能与 IND_B2B_SERVICE 推荐标记
      const afterDossier = await dossierSvc.getAgentDossierForMerchant(activeCtx, 'geo');
      expect(afterDossier.tab2_skillsAndData.skills.map((s) => s.skillCode)).toContain(
        'ind_b2b_authority_geo',
      );
      expect(
        afterDossier.tab2_skillsAndData.availableKbs.find((k) => k.id === OFFICIAL_KB_IDS.IND_B2B_SERVICE)
          ?.isRecommendedByPolicy,
      ).toBe(true);

      await app.close();
    }, 20_000);
  },
);
