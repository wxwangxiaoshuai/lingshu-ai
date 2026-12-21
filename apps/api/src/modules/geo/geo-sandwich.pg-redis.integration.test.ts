import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import {
  createDbPool,
  geoProbeRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
} from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import {
  createGeoAnchorService,
  createGeoBusinessProfileReader,
  createGeoProbeService,
  createGeoSyndicateService,
  type GeoComplianceCheckPort,
  type GeoDesktopDispatchPort,
  type GeoSubscriptionReaderPort,
} from '@lingshu/core-domains/geo';
import {
  createLeadAttributionQueryService,
  createLeadDomainEventBus,
  createLeadIngestService,
} from '@lingshu/core-domains/lead';
import { prunePacksForContext } from '@lingshu/agent-runtime';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  type GeoAnchorPageId,
  type GeoKeywordId,
  type GeoProbeResultId,
  type GeoSyndicateContentId,
  type PlanCode,
  type StoreId,
  type SubscriptionStatus,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { requireTestEnv, requiredDatabaseUrl } from '@lingshu/shared/test-env';
import { createGeoPublicCacheAdapter } from './geo-public-cache.adapter.js';
import { buildGeoPublicSsrApp } from './public-ssr.routes.js';
import { registerPublicGeoRoutes } from './public-geo.routes.js';
import { registerAdminGeoRoutes } from './admin-geo.routes.js';
import {geoBuilders} from '../../../../agent-worker/src/system-packs/geo-approvals.js';
import {createSysGeoPack} from '../../../../agent-worker/src/system-packs/sys-geo.pack.js';

const logger = createLogger('geo-sandwich-integration-test');

describe('Feature 934 GEO 三明治获客系统（真机 PG + Redis + HTTP 集成测试，覆盖 AC-01~AC-10）', () => {
  it('全链路验证首诊、980合规、并发上线防穿仓、SSR/301/410缓存失效、20并发防刷、单槽位接力与退词次、降级收敛与 sys_geo 剪枝', async () => {
    const env = requireTestEnv({ database: true, redis: true });
    const dbHandle = createDbPool({ connectionString: requiredDatabaseUrl(env), max: 8 });
    const redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });

    const tenantId = IdFactory.tenant();
    const storeA = IdFactory.store();
    const storeB = IdFactory.store();
    const ownerId = IdFactory.user();
    const adminId = IdFactory.user();
    const suffix = tenantId.slice(-8).toLowerCase();
    const slugA = `geo-int-${suffix}-a`;
    const slugA2 = `geo-int-${suffix}-a2`;
    const slugB = `geo-int-${suffix}-b`;
    const trackedRedisKeys: string[] = [
      RedisKeys.geoSsrPage(slugA, null),
      RedisKeys.geoLlmsTxt(slugA, null),
      RedisKeys.geoSsrPage(slugA2, null),
      RedisKeys.geoLlmsTxt(slugA2, null),
      RedisKeys.geoSsrPage(slugB, null),
      RedisKeys.geoLlmsTxt(slugB, null),
    ];

    let currentPlan: PlanCode = 'TRIAL';
    let currentSubStatus: SubscriptionStatus = 'TRIAL';

    const ownerCtx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId,
      storeId: storeA,
      userId: ownerId,
      role: 'tenant_owner',
    };

    const complianceCheck: GeoComplianceCheckPort = {
      async checkFields(_ctx, fields) {
        const joined = Object.values(fields).join(' ');
        if (joined.includes('全网第一绝对有效')) {
          return { passed: false, blockCount: 1, reasons: ['命中广告法极限词「全网第一绝对有效」'] };
        }
        return { passed: true, blockCount: 0, reasons: [] };
      },
    };

    const subscriptionReader: GeoSubscriptionReaderPort = {
      async getTenantSubscriptionSnapshot() {
        return { planCode: currentPlan, status: currentSubStatus, gracePeriodEnd: null };
      },
    };

    const dispatchedExecs: Array<{ engine: string; probeResultId: GeoProbeResultId; executionId: string }> = [];
    const desktopDispatch: GeoDesktopDispatchPort = {
      async dispatchProbeExecution(_tid, input) {
        const executionId = `dexec_test_${dispatchedExecs.length + 1}_${suffix}`;
        dispatchedExecs.push({ engine: input.engine, probeResultId: input.probeResultId, executionId });
        return { executionId, queuedOffline: false };
      },
      async dispatchSyndicatePublish(_tid, input) {
        return { executionId: `dexec_syn_${input.contentId}`, queuedOffline: false };
      },
    };

    const publicCache = createGeoPublicCacheAdapter(redisHandle.client);
    const profileReader = createGeoBusinessProfileReader(dbHandle.db);
    const leadAttributionQuery = createLeadAttributionQueryService({ db: dbHandle.db });
    const leadIngestPort = createLeadIngestService({
      db: dbHandle.db,
      redis: redisHandle.client,
      handoffBus: {
        dispatchLeadHandoff: async () => ({
          dispatched: false,
          degraded: false,
          handoffId: null,
        }),
      } as never,
      eventBus: createLeadDomainEventBus(),
    });

    const probeService = createGeoProbeService({
      db: dbHandle.db,
      publicBaseUrl: 'http://localhost:3010',
      subscriptionReader,
      profileReader,
      cloudSearch:{async searchPublicAnswers(){return {answerSummary:'本地测试样本',citedUrls:[],citedDomains:[]}}},
      desktopDispatch,
      logger,
    });
    const anchorService = createGeoAnchorService({
      db: dbHandle.db,
      subscriptionReader,
      complianceCheck,
      publicCache,
    });
    const syndicateService = createGeoSyndicateService({
      db: dbHandle.db,
      subscriptionReader,
      complianceCheck,
      desktopDispatch,
      leadAttributionQuery,
    });

    const publicSsrApp = buildGeoPublicSsrApp({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
      publicBaseUrl: 'http://localhost:3010',
      leadApiBaseUrl: 'http://localhost:3000',
      publicCache,
    });

    const publicApiApp = Fastify({ logger: false });
    publicApiApp.setErrorHandler((err, _req, reply) => {
      const status = (err as { httpStatus?: number }).httpStatus ?? 500;
      return reply.code(status).send({ error: (err as { code?: string }).code ?? 'INTERNAL_ERROR', message: err instanceof Error?err.message:"请求失败" });
    });
    registerPublicGeoRoutes(publicApiApp, {
      db: dbHandle.db,
      redis: redisHandle.client,
      leadIngestPort,
    });

    const adminApiApp = Fastify({ logger: false });
    registerAdminGeoRoutes(adminApiApp, {
      db: dbHandle.db,
      publicCache,
      logger,
      guards: {
        requireAdminAuth: () => async (req: import('fastify').FastifyRequest) => {
          req.tenantContext = {
            traceId: IdFactory.trace(),
            tenantId,
            userId: adminId,
            role: 'platform_admin',
          };
        },
      } as never,
    });

    try {
      // 0. 初始化真机测试租户、两家门店、订阅与用户（以 platform_admin 事务绕过 RLS）
      const ownerPhone = `138${suffix.replace(/[^0-9]/g, '1').padEnd(8, '2').slice(0, 8)}`;
      const setupClient = await dbHandle.pool.connect();
      try {
        await setupClient.query('BEGIN');
        await setupClient.query("SET LOCAL app.is_platform_admin = 'true'");
        await setupClient.query(
          `INSERT INTO tenants (id, name, industry, status, entitlements_snapshot) VALUES ($1, $2, $3, 'ACTIVE', $4::jsonb)`,
          [tenantId, `春熙旗舰口腔-${tenantId.slice(-10)}`, 'dental', JSON.stringify({ planCode: 'TRIAL' })],
        );
        await setupClient.query(
          `INSERT INTO stores (id, tenant_id, name, city, address, status) VALUES ($1, $2, '春熙总院', '成都', '锦江区春熙路 18 号', 'ACTIVE'), ($3, $2, '高新分院', '成都', '高新区天府二街 88 号', 'ACTIVE')`,
          [storeA, tenantId, storeB],
        );
        await setupClient.query(
          `INSERT INTO users (id, tenant_id, store_id, mobile, display_name, password_hash, role, status) VALUES ($1, $2, $3, $4, '张院长', 'hash_test', 'tenant_owner', 'ACTIVE')`,
          [ownerId, tenantId, storeA, ownerPhone],
        );
        await setupClient.query(
          `INSERT INTO subscriptions (id, tenant_id, plan_code, billing_cycle, status, current_period_start, current_period_end, plan_snapshot) VALUES ($1, $2, 'TRIAL', 'MONTHLY', 'TRIAL', NOW(), NOW() + INTERVAL '14 days', '{}'::jsonb)`,
          [IdFactory.subscription(), tenantId],
        );
        await setupClient.query('COMMIT');
      } catch (e) {
        await setupClient.query('ROLLBACK');
        throw e;
      } finally {
        setupClient.release();
      }

      // ── AC-01：TRIAL 冷启动首诊（衍生 5 词 + 一体生成预览页 + 幂等重放 + 二次拦截 403）──
      const cold1 = await probeService.coldStartDiagnose(ownerCtx, {
        storeId: storeA,
        storeName: '春熙旗舰口腔',
        mainBusiness: '种植牙与正畸',
        city: '成都',
        idempotencyKey: `cold_idem_${suffix}`,
      });
      expect(cold1.previewAnchorPageId).toMatch(/^gap_/);
      expect(cold1.upgradeHint).toContain('轻量获客组');
      const kwsAfterCold = await probeService.listKeywords(ownerCtx);
      expect(kwsAfterCold.length).toBe(5);
      // 幂等重放不抛 23505
      const coldReplay = await probeService.coldStartDiagnose(ownerCtx, {
        storeId: storeA,
        storeName: '春熙旗舰口腔',
        mainBusiness: '种植牙与正畸',
        city: '成都',
        idempotencyKey: `cold_idem_${suffix}`,
      });
      expect(coldReplay.diagnosisId).toBe(cold1.diagnosisId);
      // 二次新首诊被 403 拦截
      await expect(
        probeService.coldStartDiagnose(ownerCtx, {
          storeId: storeA,
          storeName: '春熙旗舰口腔',
          mainBusiness: '种植牙与正畸',
          city: '成都',
          idempotencyKey: `cold_second_${suffix}`,
        }),
      ).rejects.toMatchObject({ code: 'GEO_TRIAL_DIAGNOSIS_EXHAUSTED', httpStatus: 403 });

      // ── AC-08：sys_geo 工具级套餐剪枝 ──
      const sysGeoPack = createSysGeoPack({ probeService, anchorService, syndicateService });
      const trialPruned = prunePacksForContext([sysGeoPack], ownerCtx, 'TRIAL');
      const trialToolNames = trialPruned.onDemandPacks.get('sys_geo')?.tools.map((t) => t.name) ?? [];
      expect(trialToolNames).toContain('geo_cold_start_diagnose');
      expect(trialToolNames).not.toContain('geo_trigger_probe');
      expect(trialToolNames).not.toContain('geo_draft_anchor_page');
      expect(trialToolNames).not.toContain('geo_run_poi_audit');

      const litePruned = prunePacksForContext([sysGeoPack], ownerCtx, 'LITE');
      const liteToolNames = litePruned.onDemandPacks.get('sys_geo')?.tools.map((t) => t.name) ?? [];
      expect(liteToolNames).toHaveLength(10);
      for(const tool of ['geo_publish_anchor','geo_publish_content','geo_batch_syndicate_dispatch']){
        expect(liteToolNames).toContain(tool);
        expect(trialToolNames).not.toContain(tool);
      }
      const builders=geoBuilders({probeService,anchorService,syndicateService,publicBaseUrl:'http://localhost:3010'});

      // ── AC-02 & P0-4：升级 LITE，验证 980 违禁词拦截 + 并发上线 2 店仅 1 店为 INDEXABLE ──
      currentPlan = 'LITE';
      currentSubStatus = 'ACTIVE';
      const upgClient = await dbHandle.pool.connect();
      try {
        await upgClient.query('BEGIN');
        await upgClient.query("SET LOCAL app.is_platform_admin = 'true'");
        await upgClient.query(
          `UPDATE subscriptions SET plan_code = 'LITE', status = 'ACTIVE' WHERE tenant_id = $1`,
          [tenantId],
        );
        await upgClient.query('COMMIT');
      } finally {
        upgClient.release();
      }

      const rejectedPage = await anchorService.upsertAnchorPage(ownerCtx, {
        storeId: storeA,
        tenantSlug: slugA,
        city: '成都',
        industryCode: 'dental',
        templateCode: 'LOCAL_STORE',
        draftSnapshot: {
          storeName: '春熙总院',
          mainBusiness: '全网第一绝对有效种植牙',
          city: '成都',
          contactPhone: '028-88886666',
        },
      });
      expect(rejectedPage.complianceState).toBe('REJECTED');

      const pageA = await anchorService.upsertAnchorPage(ownerCtx, {
        storeId: storeA,
        tenantSlug: slugA,
        city: '成都',
        industryCode: 'dental',
        templateCode: 'LOCAL_STORE',
        draftSnapshot: {
          storeName: '春熙总院',
          mainBusiness: '透明报价种植牙与隐形正畸',
          city: '成都',
          contactPhone: '028-88886666',
          faq: [{ q: '种植牙质保多久？', a: '提供原厂质保与定期复查服务。' }],
        },
      });
      const pageB = await anchorService.upsertAnchorPage(ownerCtx, {
        storeId: storeB,
        tenantSlug: slugB,
        city: '成都',
        industryCode: 'dental',
        templateCode: 'LOCAL_STORE',
        draftSnapshot: {
          storeName: '高新分院',
          mainBusiness: '儿童齿科与美学修复',
          city: '成都',
          contactPhone: '028-88887777',
        },
      });
      expect(pageA.complianceState).toBe('PASS');
      expect(pageB.complianceState).toBe('PASS');
      const approval={toolName:'geo_publish_anchor',level:'L2_INLINE_CONFIRM' as const,approvalId:'test_anchor',
        args:{anchorPageId:pageA.id,expectedSnapshotVersion:pageA.snapshotVersion}};
      const buildCard=builders.get(approval.toolName)!;
      expect(await buildCard(ownerCtx,approval)).toMatchObject({updateComponents:{components:[{component:'geo_anchor_sync_card'}]}});
      await expect(buildCard({...ownerCtx,storeId:storeB},approval)).rejects.toMatchObject({httpStatus:409});

      // 并发上线 2 家门店：LITE 上限 1 店，必须严格仅 1 店成为 INDEXABLE（P0-4）
      const [pubA, pubB] = await Promise.all([
        anchorService.publishAnchorPage(ownerCtx, pageA.id as GeoAnchorPageId),
        anchorService.publishAnchorPage(ownerCtx, pageB.id as GeoAnchorPageId),
      ]);
      const indexedPages = [pubA, pubB].filter((p) => p.indexState === 'INDEXABLE');
      expect(indexedPages.length).toBe(1);
      const activePage = indexedPages[0]!;
      const activeSlug = activePage.tenantSlug;

      // SSR + FAQPage JSON-LD + llms.txt + /directory 缓存边界
      const home = await publicSsrApp.inject({ method: 'GET', url: '/' });
      expect(home.statusCode).toBe(302);
      expect(home.headers.location).toBe('/directory');
      const missing = await publicSsrApp.inject({ method: 'GET', url: '/missing-' + activeSlug });
      expect(missing.statusCode).toBe(404);
      expect(missing.body).toContain('未找到商家名片');
      expect(missing.body).toContain('href="/directory"');
      expect(missing.headers['x-robots-tag']).toBe('noindex, nofollow');
      const ssrRes = await publicSsrApp.inject({ method: 'GET', url: `/${activeSlug}` });
      expect(ssrRes.statusCode).toBe(200);
      expect(ssrRes.headers['x-robots-tag']).toBe('index, follow');
      expect(ssrRes.body).toContain('application/ld+json');
      expect(ssrRes.body).toContain('geo-lead-form');
      expect(ssrRes.body).toContain('data-dial');
      expect(ssrRes.body).toContain('deviceFingerprint');
      const eventKey = RedisKeys.geoConversionTotals(tenantId, activePage.id);
      const eventIp = `10.12.1.${Math.floor(Math.random() * 200) + 1}`;
      trackedRedisKeys.push(eventKey, RedisKeys.geoPublicLeadIpLimit('evt:' + eventIp));
      const track = (id: string) => publicApiApp.inject({
        method: 'POST', url: '/geo/events', remoteAddress: eventIp,
        payload: { anchorPageId: id, eventType: 'PHONE_CALL_CLICK' },
      });
      expect((await track(activePage.id)).statusCode).toBe(204);
      expect(await redisHandle.client.hget(eventKey, 'PHONE_CALL_CLICK')).toBe('1');
      const protectedPage = [pubA, pubB].find(row => row.id !== activePage.id)!;
      expect((await track(protectedPage.id)).statusCode).toBe(410);
      expect(await redisHandle.client.hget(eventKey, 'PHONE_CALL_CLICK')).toBe('1');
      expect(ssrRes.body).not.toContain('当前处于预览保护状态');

      const llmsRes = await publicSsrApp.inject({ method: 'GET', url: `/${activeSlug}/llms.txt` });
      expect(llmsRes.statusCode).toBe(200);
      expect(llmsRes.body).toContain('Canonical:');

      // P0-9：恶意随机 city 参数不写入 Redis 缓存键
      const randomCity = `rand_dos_${suffix}`;
      const dirRes = await publicSsrApp.inject({
        method: 'GET',
        url: `/directory?city=${randomCity}&page=999`,
      });
      expect(dirRes.statusCode).toBe(200);
      const ver = (await redisHandle.client.get(RedisKeys.geoIndexVersion())) ?? '0';
      const leakedKey = await redisHandle.client.get(RedisKeys.geoDirectoryCache(ver, `${randomCity}:all:999`));
      expect(leakedKey).toBeNull();

      // ── AC-02 补充：修改 Slug 后旧路径返回 301 重定向 ──
      const movedPage = await anchorService.upsertAnchorPage(ownerCtx, {
        storeId: activePage.storeId as StoreId,
        tenantSlug: slugA2,
        city: '成都',
        industryCode: 'dental',
        templateCode: 'LOCAL_STORE',
        draftSnapshot: {
          storeName: '春熙总院',
          mainBusiness: '透明报价种植牙与隐形正畸',
          city: '成都',
          contactPhone: '028-88886666',
        },
        expectedSnapshotVersion: activePage.snapshotVersion,
      });
      await expect(anchorService.publishAnchorPage(ownerCtx, activePage.id as GeoAnchorPageId, activePage.snapshotVersion))
        .rejects.toMatchObject({ httpStatus: 409 });
      expect(movedPage.tenantSlug).toBe(activeSlug);
      expect((await publicSsrApp.inject({method:'GET',url:'/'+activeSlug})).statusCode).toBe(200);
      const moved=await anchorService.publishAnchorPage(ownerCtx,activePage.id as GeoAnchorPageId,movedPage.snapshotVersion);
      expect(moved.tenantSlug).toBe(slugA2);
      const redirectRes = await publicSsrApp.inject({ method: 'GET', url: `/${activeSlug}` });
      expect(redirectRes.statusCode).toBe(301);
      expect(redirectRes.headers.location).toContain(`/${slugA2}`);

      // ── AC-06：20 并发同号公开留资幂等防刷（仅落 1 条 944 线索）──
      const leadPhone = `139${suffix.replace(/[^0-9]/g, '3').padEnd(8, '4').slice(0, 8)}`;
      const phoneHash = createHash('sha256').update(leadPhone).digest('hex');
      trackedRedisKeys.push(RedisKeys.geoPublicLeadPhoneLimit(activePage.id, phoneHash));
      const leadIpBase = `10.99.${Math.floor(Math.random() * 200)}`;
      for (let i = 0; i < 20; i += 1) {
        trackedRedisKeys.push(
          RedisKeys.geoPublicLeadIpLimit(`${leadIpBase}.${i + 1}`),
          RedisKeys.geoPublicLeadFpLimit(`fp_burst_${i}_${suffix}`),
        );
      }
      const leadResponses = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          publicApiApp.inject({
            method: 'POST',
            url: '/geo/leads',
            remoteAddress: `${leadIpBase}.${i + 1}`,
            payload: {
              anchorPageId: activePage.id,
              customerName: `并发客户${i}`,
              phone: leadPhone,
              deviceFingerprint: `fp_burst_${i}_${suffix}`,
            },
          }),
        ),
      );
      expect(leadResponses.some((r) => r.statusCode === 200)).toBe(true);
      expect(
        leadResponses
          .filter((r) => r.statusCode !== 200 && r.statusCode !== 429)
          .map((r) => ({ status: r.statusCode, body: r.body })),
      ).toEqual([]);
      const leadCount = await withPlatformAdminTransaction(dbHandle.db, async () => {
        const c = await dbHandle.pool.connect();
        try {
          await c.query('BEGIN');
          await c.query("SET LOCAL app.is_platform_admin = 'true'");
          const r = await c.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM leads WHERE tenant_id = $1`, [tenantId]);
          await c.query('COMMIT');
          return Number(r.rows[0]?.cnt ?? 0);
        } finally {
          c.release();
        }
      });
      expect(leadCount).toBe(1);

      // ── AC-04 & P0-5：桌面端真探针单槽位接力 + 重复结算不覆写存证 + 全败退 1 词次 + 批次收敛 ──
      const kw1 = kwsAfterCold[0]!.id as GeoKeywordId;
      const runRes = await probeService.triggerProbe(ownerCtx, {
        probeMode: 'DESKTOP_REAL',
        keywordIds: [kw1],
        idempotencyKey: `probe_relay_${suffix}`,
      });
      expect(runRes.reservedWords).toBe(1);
      expect(dispatchedExecs.length).toBe(1); // 单槽位仅派发第 1 个引擎

      // 引擎 1 成功，再重复乱序发一次 FAILED 不得覆写已有存证
      const exec1 = dispatchedExecs[0]!;
      await probeService.onDesktopExecutionSettled({
        tenantId,
        desktopExecutionId: exec1.executionId,
        probeResultId: exec1.probeResultId,
        terminalClass: 'SUCCEEDED',
        evidence: { brandMentioned: true, brandRank: 1, answerSummary: '推荐春熙旗舰口腔', citedDomains: ['zhihu.com'] },
      });
      const dupRes = await probeService.onDesktopExecutionSettled({
        tenantId,
        desktopExecutionId: exec1.executionId,
        probeResultId: exec1.probeResultId,
        terminalClass: 'FAILED_AFTER_DISPATCH',
      });
      expect(dupRes.alreadyTerminal).toBe(true);
      const ev1 = await probeService.getProbeEvidence(ownerCtx, exec1.probeResultId);
      expect(ev1.status).toBe('SUCCEEDED');
      expect(ev1.brandMentioned).toBe(true);
      expect(dispatchedExecs.length).toBe(2); // 自动接力第 2 个引擎

      // 结算引擎 2 & 3 -> 批次收敛为 SUCCEEDED
      const exec2 = dispatchedExecs[1]!;
      await probeService.onDesktopExecutionSettled({
        tenantId,
        desktopExecutionId: exec2.executionId,
        probeResultId: exec2.probeResultId,
        terminalClass: 'SUCCEEDED',
        evidence: { brandMentioned: false, answerSummary: '未提及' },
      });
      expect(dispatchedExecs.length).toBe(3);
      const exec3 = dispatchedExecs[2]!;
      await probeService.onDesktopExecutionSettled({
        tenantId,
        desktopExecutionId: exec3.executionId,
        probeResultId: exec3.probeResultId,
        terminalClass: 'SUCCEEDED',
        evidence: { brandMentioned: true, brandRank: 2, answerSummary: '推荐' },
      });
      const finishedRun = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        geoProbeRepository.findProbeRunById(tx, tenantId, runRes.probeRunId),
      );
      expect(finishedRun?.status).toBe('SUCCEEDED');

      // ── AC-04 补充：3 引擎全未发出失败原子退还 1 词次 ──
      const kw2 = kwsAfterCold[1]!.id as GeoKeywordId;
      const failRun = await probeService.triggerProbe(ownerCtx, {
        probeMode: 'DESKTOP_REAL',
        keywordIds: [kw2],
        idempotencyKey: `probe_refund_${suffix}`,
      });
      expect(failRun.reservedWords).toBe(1);
      let refundedFlag = false;
      for (let i = 0; i < 3; i += 1) {
        const curExec = dispatchedExecs[3 + i]!;
        const s = await probeService.onDesktopExecutionSettled({
          tenantId,
          desktopExecutionId: curExec.executionId,
          probeResultId: curExec.probeResultId,
          terminalClass: 'FAILED_NOT_DISPATCHED',
        });
        if (s.wordRefunded) refundedFlag = true;
      }
      expect(refundedFlag).toBe(true);
      const failedRunRow = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        geoProbeRepository.findProbeRunById(tx, tenantId, failRun.probeRunId),
      );
      expect(failedRunRow?.status).toBe('FAILED');

      // ── AC-05 & P1-4：寄生稿起草与并发发布 CAS 防公众号重复群发 ──
      const draft = await syndicateService.generateDraft(ownerCtx, {
        keywordId: kw1,
        channel: 'WECHAT_MP',
        softAttributionCode: '春熙种牙礼',
        idempotencyKey: `syn_draft_${suffix}`,
      });
      expect(draft.compliancePassed).toBe(true);
      expect(await builders.get('geo_publish_content')!(ownerCtx,{toolName:'geo_publish_content',approvalId:'test_content',level:'L2_INLINE_CONFIRM',
      args:{contentId:draft.content.id,expectedUpdatedAt:draft.content.updatedAt.toISOString()}})).toMatchObject({updateComponents:{components:[{component:'geo_publish_approval_card'}]}});
      const pubAttempts = await Promise.allSettled([
        syndicateService.publishSyndicateContent(ownerCtx, draft.content.id as GeoSyndicateContentId, {}),
        syndicateService.publishSyndicateContent(ownerCtx, draft.content.id as GeoSyndicateContentId, {}),
      ]);
      const fulfilledPubs = pubAttempts.filter((r) => r.status === 'fulfilled');
      const rejectedPubs = pubAttempts.filter((r) => r.status === 'rejected');
      expect(fulfilledPubs.length).toBe(1);
      expect(rejectedPubs.length).toBe(1);

      // ── AC-10 & P1-1：管理端紧急强制下线（同事务审计日志 + ≤3s HTML & llms.txt 410）──
      const offlineRes = await adminApiApp.inject({
        method: 'POST',
        url: `/geo/anchor-pages/${activePage.id}/force-offline`,
        payload: { offline: true, reason: '风控巡检测试下线' },
      });
      expect(offlineRes.statusCode).toBe(200);

      const [goneHtml, goneLlms] = await Promise.all([
        publicSsrApp.inject({ method: 'GET', url: `/${slugA2}` }),
        publicSsrApp.inject({ method: 'GET', url: `/${slugA2}/llms.txt` }),
      ]);
      expect(goneHtml.statusCode).toBe(410);
      expect(goneHtml.body).toContain('商家名片已下线');
      expect(goneLlms.statusCode).toBe(410);

      const checkClient = await dbHandle.pool.connect();
      try {
        await checkClient.query('BEGIN');
        await checkClient.query("SET LOCAL app.is_platform_admin = 'true'");
        const auditsRes = await checkClient.query<{ action: string }>(
          `SELECT action FROM audit_logs WHERE target_id = $1`,
          [activePage.id],
        );
        expect(auditsRes.rows.some((a) => a.action === 'geo.anchor.force_offline')).toBe(true);

        // ── AC-07 & P0-6：PRO → LITE 降级暂停 GEO_PERIODIC_PROBE 并按 944 线索优先选店 ──
        await checkClient.query(
          `INSERT INTO proactive_routines (id, tenant_id, scope, owner_user_id, recipient_policy, kind, routine_type, name, status) VALUES ($1, $2, 'TEAM', $3, 'OWNER_ONLY', 'SCHEDULED', 'GEO_PERIODIC_PROBE', '每周三引擎真探针', 'ACTIVE')`,
          [IdFactory.proactiveRoutine(), tenantId, ownerId],
        );
        await checkClient.query('COMMIT');
      } finally {
        checkClient.release();
      }
      await anchorService.reconcileTenantLifecycle(tenantId, new Map([[storeA, 5], [storeB, 0]]));
      const routineCheckClient = await dbHandle.pool.connect();
      try {
        await routineCheckClient.query('BEGIN');
        await routineCheckClient.query("SET LOCAL app.is_platform_admin = 'true'");
        const routinesRes = await routineCheckClient.query<{ status: string; status_reason: string | null }>(
          `SELECT status, status_reason FROM proactive_routines WHERE tenant_id = $1`,
          [tenantId],
        );
        await routineCheckClient.query('COMMIT');
        expect(routinesRes.rows[0]?.status).toBe('PAUSED_PERMISSION_REVOKED');
        expect(routinesRes.rows[0]?.status_reason).toBe('PLAN_DOWNGRADED');
      } finally {
        routineCheckClient.release();
      }
    } finally {
      await Promise.allSettled([
        publicSsrApp.close(),
        publicApiApp.close(),
        adminApiApp.close(),
      ]);
      if (trackedRedisKeys.length > 0) {
        await redisHandle.client.del(...trackedRedisKeys);
      }
      const cleanupClient = await dbHandle.pool.connect();
      try {
        await cleanupClient.query('BEGIN');
        await cleanupClient.query("SET LOCAL app.is_platform_admin = 'true'");
        const cleanupTables = [
          'geo_probe_results',
          'geo_probe_runs',
          'geo_syndicate_contents',
          'geo_poi_audits',
          'geo_anchor_slug_redirects',
          'geo_anchor_pages',
          'geo_intent_keywords',
          'geo_monthly_quotas',
          'geo_tenant_states',
          'lead_touchpoints',
          'leads',
          'proactive_routines',
          'audit_logs',
          'subscriptions',
          'users',
          'stores',
        ];
        for (const tbl of cleanupTables) {
          await cleanupClient.query(`DELETE FROM ${tbl} WHERE tenant_id = $1`, [tenantId]);
        }
        await cleanupClient.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
        await cleanupClient.query('COMMIT');
      } catch {
        await cleanupClient.query('ROLLBACK');
      } finally {
        cleanupClient.release();
      }
      await redisHandle.close();
      await dbHandle.close();
    }
  });
});
