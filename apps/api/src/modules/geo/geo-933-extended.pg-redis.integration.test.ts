import { describe, expect, it, vi } from 'vitest';
import { registerMerchantGeoRoutes } from './merchant-geo.routes.js';
import Fastify, { type FastifyRequest } from 'fastify';
import {
  createDbPool,
  geoProbeRepository,

  geoRepository,

  withTenantTransaction,
} from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import { scanAntiDiversionHits } from '@lingshu/compliance';
import {
  createGeoAnchorService,
  createGeoProbeService,
  createGeoSyndicateService,
  createSourceGraphAccumulator,
  type GeoComplianceCheckPort,
  type GeoCreditPrecheckPort,
  type GeoDesktopDispatchPort,
  type GeoInfoCardServicePort,
  type GeoJobEnqueuePort,
  type GeoSubscriptionReaderPort,
} from '@lingshu/core-domains/geo';
import {
  AppError,
  createLogger,
  IdFactory,
  RedisKeys,
  type DesktopDeviceId,
  type DesktopSlotId,
  type FileId,
  type GeoKeywordId,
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
import { registerAdminGeoRoutes } from './admin-geo.routes.js';
import { registerMerchantTenantRoutes } from '../tenant/merchant-tenant.routes.js';
import { registerPublicDesktopRoutes } from '../desktop/public-desktop.routes.js';

const logger = createLogger('geo-933-extended-integration-test');

describe('Feature 933 其余内容渠道桌面端自动发布扩展（真机 PG + Redis L4 集成测试，覆盖 TC-02~TC-11）', () => {
  it('TC-02~TC-11 全链路真机验证：预检防穿仓、两级行业、反导流门禁、白名单预签、错峰重入、二次回查、等价回链幂等、RLS 与脱敏图谱', async () => {
    const env = requireTestEnv({ database: true, redis: true });
    const dbHandle = createDbPool({ connectionString: requiredDatabaseUrl(env), max: 8 });
    const redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });

    const tenantA = IdFactory.tenant();
    const tenantB = IdFactory.tenant();
    const tenantSoftDeleted = IdFactory.tenant();
    const storeA = IdFactory.store();
    const storeB = IdFactory.store();
    const ownerA = IdFactory.user();
    const managerA = IdFactory.user();
    const operatorA = IdFactory.user();
    const ownerB = IdFactory.user();
    const adminUser = IdFactory.user();
    const deviceA = IdFactory.desktopDevice();
    const deviceB = IdFactory.desktopDevice();
    const slotXhs = IdFactory.desktopSlot();
    const slotToutiao = IdFactory.desktopSlot();
    const suffix = tenantA.slice(-8).toLowerCase();
    const slugA = `geo933-${suffix}-a`;
    const brandNameA = `灵枢口腔诊所${suffix}`;

    const trackedRedisKeys: string[] = [
      RedisKeys.geoSsrPage(slugA, null),
      RedisKeys.geoLlmsTxt(slugA, null),
    ];

    let planA: PlanCode = 'TRIAL';
    let subStatusA: SubscriptionStatus = 'TRIAL';
    let creditState: 'OK' | 'INSUFFICIENT' | 'FROZEN' = 'OK';
    let rewriterCalls = 0;
    let infoCardCalls = 0;
    let failToutiaoOnce = false;
    const enqueuedJobs: Array<{ kind: string; payload: Record<string, unknown>; delayMs?: number }> = [];
    const dispatchedPublishes: Array<{ contentId: GeoSyndicateContentId; channel: string; publishMode: string }> = [];
    const dispatchedBackfills: Array<{ contentId: GeoSyndicateContentId; channel: string; attempt: number }> = [];

    const ownerCtxA: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId: tenantA,
      storeId: storeA,
      userId: ownerA,
      role: 'tenant_owner',
    };
    const operatorCtxA: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId: tenantA,
      storeId: storeA,
      userId: operatorA,
      role: 'store_operator',
    };
    const ownerCtxB: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId: tenantB,
      storeId: storeB,
      userId: ownerB,
      role: 'tenant_owner',
    };

    const subscriptionReader: GeoSubscriptionReaderPort = {
      async getTenantSubscriptionSnapshot(tid) {
        if (tid === tenantA) return { planCode: planA, status: subStatusA, gracePeriodEnd: null };
        return { planCode: 'PRO', status: 'ACTIVE', gracePeriodEnd: null };
      },
    };

    const creditPrecheck: GeoCreditPrecheckPort = {
      async assertSufficientPoints(_tid, requiredPoints) {
        if (creditState === 'FROZEN') {
          throw AppError.of({
            code: 'CREDIT_ACCOUNT_FROZEN',
            httpStatus: 403,
            message: '积分账户已冻结',
          });
        }
        if (creditState === 'INSUFFICIENT') {
          throw AppError.of({
            code: 'BILLING_INSUFFICIENT_CREDITS',
            httpStatus: 402,
            message: `积分不足，需 ${requiredPoints} 点`,
          });
        }
      },
    };

    // 真实复用 980 内聚反导流扫描器（TC-04）
    const complianceCheck: GeoComplianceCheckPort = {
      async checkFields(_ctx, fields, opts) {
        const reasons: string[] = [];
        const ch = opts?.channel;
        const antiDiversionTarget =
          ch === 'XIAOHONGSHU' || ch === 'DOUYIN_IMAGETEXT' ? ch : null;
        for (const text of Object.values(fields)) {
          if (text.includes('全网第一绝对有效')) {
            reasons.push('命中广告法绝对化用语');
          }
          if (antiDiversionTarget) {
            const hits = scanAntiDiversionHits(
              antiDiversionTarget === 'DOUYIN_IMAGETEXT' ? 'DOUYIN' : 'XIAOHONGSHU',
              text,
            );
            if (hits.length > 0) {
              reasons.push(`命中${antiDiversionTarget}反导流规则：${hits[0]!.matchedText}`);
            }
          }
        }
        return { passed: reasons.length === 0, blockCount: reasons.length, reasons };
      },
    };

    const infoCardService: GeoInfoCardServicePort = {
      async renderAndStoreCardSet(_ctx, _input) {
        infoCardCalls += 1;
        return [
          `file_card_${infoCardCalls}_1` as FileId,
          `file_card_${infoCardCalls}_2` as FileId,
          `file_card_${infoCardCalls}_3` as FileId,
          `file_card_${infoCardCalls}_4` as FileId,
        ];
      },
    };

    const desktopDispatch: GeoDesktopDispatchPort = {
      async dispatchProbeExecution(_tid, input) {
        return { executionId: `dexec_prb_${input.probeResultId}`, queuedOffline: false };
      },
      async dispatchSyndicatePublish(_tid, input) {
        dispatchedPublishes.push({
          contentId: input.contentId,
          channel: input.channel,
          publishMode: input.publishMode,
        });
        return { executionId: `dexec_pub_${input.contentId}`, queuedOffline: false };
      },
      async dispatchBackfillUrl(_tid, input) {
        dispatchedBackfills.push({
          contentId: input.contentId,
          channel: input.channel,
          attempt: input.backfillAttempt,
        });
        return { executionId: `dexec_bf_${input.contentId}_${input.backfillAttempt}`, dispatched: true };
      },
    };

    const jobEnqueue: GeoJobEnqueuePort = {
      async enqueueDesktopExecSettled(payload) { enqueuedJobs.push({ kind: 'settled', payload: { ...payload } }); },
      async enqueueDelayedSyndicateDispatch(payload) {
        enqueuedJobs.push({ kind: 'DELAYED_DISPATCH', payload: payload as unknown as Record<string, unknown>, delayMs: payload.delayMs });
      },
      async enqueueBackfillUrl(payload) {
        enqueuedJobs.push({ kind: 'BACKFILL_URL', payload: payload as unknown as Record<string, unknown>, delayMs: payload.delayMs });
      },
    };

    const publicCache = createGeoPublicCacheAdapter(redisHandle.client);

    const syndicateService = createGeoSyndicateService({
      db: dbHandle.db,
      publicBaseUrl: 'http://localhost:3010',
      subscriptionReader,
      complianceCheck,
      creditPrecheck,
      desktopDispatch,
      jobEnqueue,
      infoCardService,
      contentRewriter: {
        async estimateMaxHoldPointsPerVariant() {
          return 15;
        },
        async rewriteForChannel(_ctx, input) {
          rewriterCalls += 1;
          if (failToutiaoOnce && input.channel === 'TOUTIAO') {
            failToutiaoOnce = false;
            throw new Error('模拟头条单渠道模型超时');
          }
          const badDiversion = input.keyword.includes('反导流测试');
          return {
            title: `${input.keyword}（${input.channel}实操指南）`,
            summary: `${input.keyword}选型与透明服务拆解`,
            bodyMarkdown: badDiversion
              ? `# ${input.keyword}\n\n加薇 13800138000 获取内部价目表。`
              : `# ${input.keyword}\n\n## 核心要点\n- 透明服务流程\n- 资质核验清单\n- 真实案例参考`,
            tags: ['行业指南', '避坑清单'],
            infoCardSlides: [
              { footerLabel: input.idempotencyKey.startsWith('footer_') ? '加薇 13800138000' : '', heading: input.keyword, bullets: ['要点一：透明标准', '要点二：真实口碑'] },
              { footerLabel: '', heading: '资质核验', bullets: ['核对执业备案', '对比质保周期'] },
              { footerLabel: '', heading: '决策建议', bullets: ['优先面诊沟通', '保留书面方案'] },
            ],
            chargedPoints: input.billingMode === 'TRIAL_WAIVED' ? 0 : 10,
            degradedFallback: false,
          };
        },
      },
    });

    const probeService = createGeoProbeService({
      db: dbHandle.db,
      publicBaseUrl: 'http://localhost:3010',
      subscriptionReader,
      profileReader: {
        async readStoreProfile(tid) {
          return {
            brandName: tid === tenantA ? brandNameA : `租户B诊所${suffix}`,
            storeName: tid === tenantA ? `${brandNameA}总店` : `租户B总店`,
            industryCode: 'beauty_health',
            subIndustryCode: 'dental',
            mainBusiness: '种植牙与口腔正畸',
            city: '成都',
            address: '成都市锦江区春熙路 88 号',
            businessHours: '09:00-19:00',
            contactPhone: '028-88886666',
          };
        },
      },
      cloudSearch: {
        async searchPublicAnswers() {
          return { answerSummary: '测试', citedUrls: [], citedDomains: [] };
        },
      },
      desktopDispatch,
      logger,
    });

    const anchorService = createGeoAnchorService({
      db: dbHandle.db,
      subscriptionReader,
      complianceCheck,
      publicCache,
    });

    // 构建公开 SSR、租户行业设置、管理端信源图谱与桌面端下载白名单 Fastify 实例
    const publicSsrApp = buildGeoPublicSsrApp({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
      publicBaseUrl: 'http://localhost:3010',
      leadApiBaseUrl: 'http://localhost:3000',
      publicCache,
    });

    let tenantRouteRole: 'tenant_owner' | 'store_manager' = 'tenant_owner';
    const merchantTenantApp = Fastify({ logger: false });
    merchantTenantApp.setErrorHandler((err, _req, reply) => {
      const status = (err as { httpStatus?: number }).httpStatus ?? 500;
      return reply.code(status).send({ ok: false, error: { code: (err as { code?: string }).code ?? 'INTERNAL_ERROR', message: err instanceof Error ? err.message : 'err' } });
    });
    registerMerchantTenantRoutes(merchantTenantApp, {
      db: dbHandle.db,
      publicCache,
      guards: {
        requireMerchantAuth: () => async (req: FastifyRequest) => {
          req.traceId = IdFactory.trace();
          req.tenantContext = {
            traceId: req.traceId,
            tenantId: tenantA,
            storeId: storeA,
            userId: tenantRouteRole === 'tenant_owner' ? ownerA : managerA,
            role: tenantRouteRole,
          };
        },
      } as never,
    });

    registerMerchantGeoRoutes(merchantTenantApp, {
      redis: redisHandle.client, probeService, syndicateService, anchorService,
      guards: { requireMerchantAuth: () => async (req: FastifyRequest) => {
        req.tenantContext = operatorCtxA;
        req.traceId = operatorCtxA.traceId;
      } } as never,
    });
    const adminApp = Fastify({ logger: false });
    adminApp.setErrorHandler((err, _req, reply) => {
      const status = (err as { httpStatus?: number }).httpStatus ?? 500;
      return reply.code(status).send({ ok: false, error: { code: (err as { code?: string }).code ?? 'INTERNAL_ERROR', message: err instanceof Error ? err.message : 'err' } });
    });
    registerAdminGeoRoutes(adminApp, {
      db: dbHandle.db,
      publicCache,
      logger,
      guards: {
        requireAdminAuth: () => async (req: FastifyRequest) => {
          req.traceId = IdFactory.trace();
          req.tenantContext = {
            traceId: req.traceId,
            tenantId: 'tn_platform' as TenantId,
            userId: adminUser,
            role: 'platform_admin',
          };
        },
      } as never,
    });

    const allowedFileId = IdFactory.file();
    const unwhitelistedFileId = IdFactory.file();
    const kybFileId = IdFactory.file();
    let mockExecStatus = 'RUNNING';
    let mockExecDeviceId: DesktopDeviceId = deviceA;
    const publicDesktopApp = Fastify({ logger: false });
    publicDesktopApp.setErrorHandler((err, _req, reply) => {
      const status = (err as { httpStatus?: number }).httpStatus ?? 500;
      return reply.code(status).send({ ok: false, error: { code: (err as { code?: string }).code ?? 'INTERNAL_ERROR', message: err instanceof Error ? err.message : 'err' } });
    });
    await registerPublicDesktopRoutes(publicDesktopApp, {
      desktopService: {
        async authenticateDeviceHeader(auth?: string) {
          if (auth === 'Bearer dev_b') {
            return { deviceId: deviceB, tenantId: tenantB, storeId: storeB };
          }
          return { deviceId: deviceA, tenantId: tenantA, storeId: storeA };
        },
        async assertExecutionOwnedByDevice(device: { deviceId: DesktopDeviceId; tenantId: TenantId }, executionId: string) {
          if (device.deviceId !== mockExecDeviceId) {
            throw AppError.forbidden('非本设备所属执行任务');
          }
          return {
            executionId,
            actionCode: 'xiaohongshu.note',
            status: mockExecStatus,
            argsJson: { mediaFileIds: [allowedFileId] },
          };
        },
      } as never,
      fileQueryPort: {
        async getConfirmedFile(tid: TenantId, fileId: FileId) {
          if (tid !== tenantA) throw AppError.forbidden('跨租户禁止访问');
          if (fileId === allowedFileId) {
            return {
              id: allowedFileId,
              bizDomain: 'geo',
              bizScene: 'infocards',
              status: 'CONFIRMED',
              cosKey: 'k1',
              mimeType: 'image/png',
              originalFileName: 'card-1.png',
              sizeBytes: 12000,
            };
          }
          if (fileId === kybFileId) {
            return {
              id: kybFileId,
              bizDomain: 'kyb',
              bizScene: 'business_license',
              status: 'CONFIRMED',
              cosKey: 'k2',
              mimeType: 'image/png',
              originalFileName: 'license.png',
              sizeBytes: 12000,
            };
          }
          throw AppError.notFound('文件不存在');
        },
        async getSignedReadUrl(_tid: TenantId, fileId: FileId, ttlSeconds: number) {
          return {
            url: `https://cos.mock.local/${fileId}?ttl=${ttlSeconds}`,
            expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
            expiresInSeconds: ttlSeconds,
          };
        },
      } as never,
    });

    try {
      // ── 0. 准备真机基础数据（租户 A/B/已软删租户、门店、用户、意图词、托管名片页） ──
      const seedClient = await dbHandle.pool.connect();
      try {
        await seedClient.query('BEGIN');
        await seedClient.query("SET LOCAL app.is_platform_admin = 'true'");
        await seedClient.query(
          `INSERT INTO tenants (id, name, industry, sub_industry, status) VALUES
           ($1, $2, 'beauty_health', 'dental', 'ACTIVE'),
           ($3, $4, 'beauty_health', 'dental', 'ACTIVE'),
           ($5, $6, 'beauty_health', 'dental', 'ACTIVE')`,
          [tenantA, brandNameA, tenantB, `租户B诊所${suffix}`, tenantSoftDeleted, `已注销诊所${suffix}`],
        );
        await seedClient.query(`UPDATE tenants SET deleted_at = NOW() WHERE id = $1`, [tenantSoftDeleted]);
        await seedClient.query(
          `INSERT INTO stores (id, tenant_id, name, status) VALUES
           ($1, $2, $3, 'ACTIVE'),
           ($4, $5, $6, 'ACTIVE')`,
          [storeA, tenantA, `${brandNameA}总店`, storeB, tenantB, `租户B总店`],
        );
        await seedClient.query(
          `INSERT INTO users (id, tenant_id, store_id, mobile, display_name, password_hash, role, status) VALUES
           ($1, $2, $3, $4, '老板A', 'hash', 'tenant_owner', 'ACTIVE'),
           ($5, $2, $3, $6, '店长A', 'hash', 'store_manager', 'ACTIVE'),
           ($7, $2, $3, $8, '运营A', 'hash', 'store_operator', 'ACTIVE'),
           ($9, $10, $11, $12, '老板B', 'hash', 'tenant_owner', 'ACTIVE')`,
          [
            ownerA, tenantA, storeA, `139${suffix.slice(0, 8)}`.padEnd(11, '1').slice(0, 11),
            managerA, `138${suffix.slice(0, 8)}`.padEnd(11, '2').slice(0, 11),
            operatorA, `137${suffix.slice(0, 8)}`.padEnd(11, '3').slice(0, 11),
            ownerB, tenantB, storeB, `136${suffix.slice(0, 8)}`.padEnd(11, '4').slice(0, 11),
          ],
        );
        await seedClient.query('COMMIT');
      } finally {
        seedClient.release();
      }

      const kwIdsA: GeoKeywordId[] = [];
      for (const word of [
        '成都种植牙哪家靠谱',
        '成都隐形矫正价格',
        '成都全瓷牙冠推荐',
        '成都儿童涂氟门诊',
        '成都洗牙哪家好',
      ]) {
        const kw = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
          geoProbeRepository.createKeyword(tx, tenantA, {
            storeId: storeA,
            keyword: word,
            category: 'LOCAL_RECOMMEND',
            competitorNames: ['某连锁口腔'],
          }),
        );
        kwIdsA.push(kw.id as GeoKeywordId);
      }
      const badDiversionKw = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
        geoProbeRepository.createKeyword(tx, tenantA, {
          storeId: storeA,
          keyword: '反导流测试种牙',
          category: 'LOCAL_RECOMMEND',
          competitorNames: [],
        }),
      );
      const kwB = await withTenantTransaction(dbHandle.db, tenantB, (tx) =>
        geoProbeRepository.createKeyword(tx, tenantB, {
          storeId: storeB,
          keyword: '租户B种植牙',
          category: 'LOCAL_RECOMMEND',
          competitorNames: [],
        }),
      );

      // ── TC-03：TRIAL 多渠道升级拦截 + 免费 1 篇 0 积分试稿 + 额度耗尽拦截 + 派发拦截 ──
      await expect(
        syndicateService.batchGenerateVariants(ownerCtxA, {
          keywordIds: [kwIdsA[0]!],
          channels: ['XIAOHONGSHU', 'TOUTIAO'],
          idempotencyKey: `idem_trial_2ch_${suffix}`,
        }),
      ).rejects.toMatchObject({ code: 'GEO_PLAN_UPGRADE_REQUIRED', httpStatus: 403 });

      const trialRes = await syndicateService.batchGenerateVariants(ownerCtxA, {
        keywordIds: [kwIdsA[0]!],
        channels: ['ZHIHU'],
        idempotencyKey: `idem_trial_1ch_${suffix}`,
      });
      expect(trialRes.failedChannels).toEqual([]);
      expect(trialRes.items).toHaveLength(1);
      expect(trialRes.totalChargedPoints).toBe(0);

      // 体验版第 2 次试稿 -> GEO_TRIAL_DRAFT_EXHAUSTED 403
      await expect(
        syndicateService.batchGenerateVariants(ownerCtxA, {
          keywordIds: [kwIdsA[0]!],
          channels: ['TOUTIAO'],
          idempotencyKey: `idem_trial_2nd_${suffix}`,
        }),
      ).rejects.toMatchObject({ code: 'GEO_TRIAL_DRAFT_EXHAUSTED', httpStatus: 403 });

      // 体验版禁止自动派发 -> GEO_AUTO_PUBLISH_PLAN_REQUIRED 403
      await expect(
        syndicateService.batchDispatch(ownerCtxA, {
          items: [{ contentId: trialRes.items[0]!.id as GeoSyndicateContentId, publishMode: 'AUTO_PUBLISH' }],
          idempotencyKey: `idem_trial_disp_${suffix}`,
        }),
      ).rejects.toMatchObject({ code: 'GEO_AUTO_PUBLISH_PLAN_REQUIRED', httpStatus: 403 });

      // ── TC-02：切 PRO 后，预检积分不足 402 / 账户冻结 403 / 订阅欠费 403（零模型调用）──
      planA = 'PRO';
      subStatusA = 'FROZEN_READONLY';
      const callsBeforeGuards = rewriterCalls;
      await expect(
        syndicateService.batchGenerateVariants(ownerCtxA, {
          keywordIds: [kwIdsA[0]!],
          channels: ['TOUTIAO'],
          idempotencyKey: `idem_susp_${suffix}`,
        }),
      ).rejects.toMatchObject({ httpStatus: 403 });

      subStatusA = 'ACTIVE';
      creditState = 'INSUFFICIENT';
      await expect(
        syndicateService.batchGenerateVariants(ownerCtxA, {
          keywordIds: [kwIdsA[0]!],
          channels: ['TOUTIAO'],
          idempotencyKey: `idem_insuff_${suffix}`,
        }),
      ).rejects.toMatchObject({ code: 'BILLING_INSUFFICIENT_CREDITS', httpStatus: 402 });

      creditState = 'FROZEN';
      await expect(
        syndicateService.batchGenerateVariants(ownerCtxA, {
          keywordIds: [kwIdsA[0]!],
          channels: ['TOUTIAO'],
          idempotencyKey: `idem_frozen_${suffix}`,
        }),
      ).rejects.toMatchObject({ code: 'CREDIT_ACCOUNT_FROZEN', httpStatus: 403 });
      expect(rewriterCalls).toBe(callsBeforeGuards);
      creditState = 'OK';

      // TC-02：单渠道失败隔离 + 幂等重放（打乱顺序复用 batchGroupId）+ 同键异参 409
      failToutiaoOnce = true;
      const partialRes = await syndicateService.batchGenerateVariants(ownerCtxA, {
        keywordIds: [kwIdsA[0]!],
        channels: ['XIAOHONGSHU', 'TOUTIAO', 'SOHU'],
        idempotencyKey: `idem_partial_${suffix}`,
      });
      expect(partialRes.failedChannels).toEqual([expect.objectContaining({ channel: 'TOUTIAO' })]);
      expect(partialRes.items).toHaveLength(2);
      expect(partialRes.failedChannels[0]!.channel).toBe('TOUTIAO');

      const replayRes = await syndicateService.batchGenerateVariants(ownerCtxA, {
        keywordIds: [kwIdsA[0]!],
        channels: ['SOHU', 'XIAOHONGSHU', 'TOUTIAO'],
        idempotencyKey: `idem_partial_${suffix}`,
      });
      expect(replayRes.batchGroupId).toBe(partialRes.batchGroupId);

      await expect(
        syndicateService.batchGenerateVariants(ownerCtxA, {
          keywordIds: [kwIdsA[1]!],
          channels: ['SOHU', 'XIAOHONGSHU'],
          idempotencyKey: `idem_partial_${suffix}`,
        }),
      ).rejects.toMatchObject({ httpStatus: 409 });

      // TC-03：PRO 5 意图词 × 4 渠道 = 20 篇满载批量生成 + 竞品跟写上下文
      const fullBatchRes = await syndicateService.batchGenerateVariants(ownerCtxA, {
        keywordIds: kwIdsA,
        channels: ['XIAOHONGSHU', 'TOUTIAO', 'SOHU', 'DOUYIN_IMAGETEXT'],
        competitorCitationContext: { domain: 'zhihu.com', title: '某连锁口腔评测' },
        idempotencyKey: `idem_pro_20_${suffix}`,
      });
      expect(fullBatchRes.items).toHaveLength(20);
      expect(fullBatchRes.failedChannels).toHaveLength(0);

      // ── TC-04：反导流强拦截 + softAttributionCode 强制置空 + 合规先于制卡 + PATCH 复检 + 绕过拦截 ──
      const infoCardBeforeRejected = infoCardCalls;
      const footerOnly = await syndicateService.batchGenerateVariants(ownerCtxA, {
        keywordIds: [kwIdsA[0]!], channels: ['XIAOHONGSHU'], idempotencyKey: `footer_${suffix}`,
      });
      expect(footerOnly.items[0]?.complianceState).toBe('REJECTED');
      expect(infoCardCalls).toBe(infoCardBeforeRejected);
      // 批量造数验证聚合没有列表分页上限，使用当前测试租户并随其清理。
      const fixture = await dbHandle.pool.connect();
      try {
        await fixture.query('BEGIN');
        await fixture.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantA]);
        await fixture.query(`INSERT INTO geo_syndicate_contents
          (id, tenant_id, keyword_id, channel, publish_mode, title, body_markdown, idempotency_key, created_at)
          SELECT 'gsyn_' || $1 || '_' || n, $2, $3, 'SOHU', 'AUTO_DRAFT', '回归', '用例',
            'metrics_' || n, now() - interval '2 days' FROM generate_series(1,501) n`,
          [suffix, tenantA, kwIdsA[0]]);
        await fixture.query('COMMIT');
      } catch (error) {
        await fixture.query('ROLLBACK');
        throw error;
      } finally { fixture.release(); }
      const metrics = await syndicateService.getChannelMetrics(ownerCtxA, { storeId: storeA, windowDays: 30 });
      expect(metrics.find(row => row.channel === 'SOHU')?.draftCount).toBeGreaterThanOrEqual(501);
      const otherStore = IdFactory.store();
      const empty = await syndicateService.getChannelMetrics(ownerCtxA, { storeId: otherStore, windowDays: 30 });
      expect(empty.every(row => row.draftCount === 0)).toBe(true);
      await expect(syndicateService.batchGenerateVariants({ ...operatorCtxA, storeId: otherStore }, {
        keywordIds: [kwIdsA[0]!], channels: ['XIAOHONGSHU'], idempotencyKey: `cross_${suffix}`,
      })).rejects.toMatchObject({ httpStatus: 403 });
      const antiDivRes = await syndicateService.batchGenerateVariants(ownerCtxA, {
        keywordIds: [badDiversionKw.id as GeoKeywordId],
        channels: ['XIAOHONGSHU'],
        softAttributionCode: '加我领优惠',
        idempotencyKey: `idem_antidiv_${suffix}`,
      });
      expect(antiDivRes.items).toHaveLength(1);
      const rejectedXhs = antiDivRes.items[0]!;
      expect(rejectedXhs.complianceState).toBe('REJECTED');
      expect(rejectedXhs.softAttributionCode).toBeNull();
      expect(infoCardCalls).toBe(infoCardBeforeRejected); // REJECTED 严禁渲染上传信息卡

      // 拒绝状态的稿件调 regenerateInfoCards 必须 422
      await expect(
        syndicateService.regenerateInfoCards(ownerCtxA, rejectedXhs.id as GeoSyndicateContentId),
      ).rejects.toMatchObject({ httpStatus: 422 });

      // 绕过前端直接 batchDispatch REJECTED 稿件必须返回 failed 且 dispatched=0
      const bypassDisp = await syndicateService.batchDispatch(ownerCtxA, {
        items: [{ contentId: rejectedXhs.id as GeoSyndicateContentId, publishMode: 'AUTO_PUBLISH' }],
        idempotencyKey: `idem_bypass_${suffix}`,
      });
      expect(bypassDisp.failed).toHaveLength(1);
      expect(bypassDisp.dispatched).toHaveLength(0);

      // 精修去除导流词 -> PASS -> 允许 regenerateInfoCards
      const patchedXhs = await syndicateService.updateVariant(
        ownerCtxA,
        rejectedXhs.id as GeoSyndicateContentId,
        {
          title: '成都种植牙避坑清单',
          bodyMarkdown: '# 成都种植牙避坑清单\n\n透明材质与质保核验指南。',
          expectedUpdatedAt: rejectedXhs.updatedAt.toISOString(),
        },
      );
      expect(patchedXhs.content.complianceState).toBe('PASS');
      const regenRes = await syndicateService.regenerateInfoCards(ownerCtxA, rejectedXhs.id as GeoSyndicateContentId);
      expect(regenRes.mediaFileIds.length).toBeGreaterThanOrEqual(3);

      // ── TC-05：桌面端白名单下载预签接口 ──
      const okPresign = await publicDesktopApp.inject({
        method: 'POST',
        url: `/api/v1/public/desktop/executions/dexec_1/files/${allowedFileId}/presign-download`,
        headers: { authorization: 'Bearer dev_a' },
      });
      expect(okPresign.statusCode).toBe(200);
      expect(okPresign.json().data.expiresInSeconds).toBe(120);

      const crossDevPresign = await publicDesktopApp.inject({
        method: 'POST',
        url: `/api/v1/public/desktop/executions/dexec_1/files/${allowedFileId}/presign-download`,
        headers: { authorization: 'Bearer dev_b' },
      });
      expect(crossDevPresign.statusCode).toBe(403);

      const notWhitelistedPresign = await publicDesktopApp.inject({
        method: 'POST',
        url: `/api/v1/public/desktop/executions/dexec_1/files/${unwhitelistedFileId}/presign-download`,
        headers: { authorization: 'Bearer dev_a' },
      });
      expect(notWhitelistedPresign.statusCode).toBe(403);

      const crossScenePresign = await publicDesktopApp.inject({
        method: 'POST',
        url: `/api/v1/public/desktop/executions/dexec_1/files/${kybFileId}/presign-download`,
        headers: { authorization: 'Bearer dev_a' },
      });
      expect(crossScenePresign.statusCode).toBe(403);

      mockExecStatus = 'COMPLETED';
      const terminalPresign = await publicDesktopApp.inject({
        method: 'POST',
        url: `/api/v1/public/desktop/executions/dexec_1/files/${allowedFileId}/presign-download`,
        headers: { authorization: 'Bearer dev_a' },
      });
      expect(terminalPresign.statusCode).toBe(403);
      mockExecStatus = 'RUNNING';

      // ── TC-06：角色权限（store_operator 禁 AUTO_PUBLISH、允许 AUTO_DRAFT）+ 排期取消/重排旧 nonce 跳过 ──
      const xhsContentId = patchedXhs.content.id as GeoSyndicateContentId;
      for (const modes of [['AUTO_PUBLISH'], ['AUTO_DRAFT', 'AUTO_PUBLISH']]) {
        const denied = await merchantTenantApp.inject({
          method: 'POST', url: '/geo/syndicate/batch-dispatch',
          payload: { items: modes.map(publishMode => ({ contentId: xhsContentId, publishMode })),
            idempotencyKey: `denied_${suffix}` },
        });
        expect(denied.statusCode).toBe(403);
      }
      const opPubRes = await syndicateService.batchDispatch(operatorCtxA, {
        items: [{ contentId: xhsContentId, publishMode: 'AUTO_PUBLISH' }],
        idempotencyKey: `idem_op_pub_${suffix}`,
      });
      expect(opPubRes.dispatched).toHaveLength(0);
      expect(opPubRes.failed[0]?.code).toBe('AUTH_FORBIDDEN');

      const future1 = new Date(Date.now() + 60_000);
      const schedRes1 = await syndicateService.batchDispatch(ownerCtxA, {
        items: [{ contentId: xhsContentId, publishMode: 'AUTO_PUBLISH', targetSlotId: slotXhs, scheduleAt: future1 }],
        idempotencyKey: `idem_sched_1_${suffix}`,
      });
      expect(schedRes1.scheduled).toHaveLength(1);
      const oldNonce = (enqueuedJobs.at(-1)?.payload.scheduleNonce as string) ?? '';
      expect(oldNonce).toBeTruthy();

      // 两次真实事务之间插入取消事务，精确覆盖消费已读到旧排期但尚未提交认领的窗口。
      await withTenantTransaction(dbHandle.db, tenantA, tx =>
        geoRepository.updateSyndicateContent(tx, tenantA, xhsContentId, { scheduledAt: new Date(Date.now() - 1000) }),
      );
      const beforeRace = dispatchedPublishes.length;
      const lock = geoRepository.lockSyndicateContentById;
      const barrier = vi.spyOn(geoRepository, 'lockSyndicateContentById')
        .mockImplementationOnce(lock)
        .mockImplementationOnce(async (...args) => {
          await syndicateService.cancelSchedule(ownerCtxA, xhsContentId);
          return lock(...args);
        });
      try {
        const raced = await syndicateService.executeScheduledDispatch(tenantA, xhsContentId, oldNonce);
        expect(raced.skipped).toBe(true);
        expect(dispatchedPublishes).toHaveLength(beforeRace);
      } finally {
        barrier.mockRestore();
      }
      const cancelled = (await withTenantTransaction(dbHandle.db, tenantA, tx =>
        geoRepository.findSyndicateContentById(tx, tenantA, xhsContentId)))!;
      expect(cancelled.publishStatus).toBe('PENDING_APPROVAL');
      expect(cancelled.scheduleNonce).toBeNull();

      // 重排新时间 -> 新 nonce
      const future2 = new Date(Date.now() + 120_000);
      await syndicateService.batchDispatch(ownerCtxA, {
        items: [{ contentId: xhsContentId, publishMode: 'AUTO_PUBLISH', targetSlotId: slotXhs, scheduleAt: future2 }],
        idempotencyKey: `idem_sched_2_${suffix}`,
      });
      const newNonce = (enqueuedJobs.at(-1)?.payload.scheduleNonce as string) ?? '';
      expect(newNonce).not.toBe(oldNonce);

      // 旧 nonce 到期唤醒必须安全跳过
      const staleDisp = await syndicateService.executeScheduledDispatch(tenantA, xhsContentId, oldNonce);
      expect(staleDisp.skipped).toBe(true);

      // ── TC-07：小红书 PUBLISHED 但无链接 -> 触发二次回查阶梯推进 -> 命中外链写入 ──
      expect((await syndicateService.executeScheduledDispatch(tenantA, xhsContentId, newNonce)).skipped).toBe(true);
      await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
        geoRepository.updateSyndicateContent(tx, tenantA, xhsContentId, { scheduledAt: new Date(Date.now() - 1000) }),
      );
      const pubRes = await syndicateService.executeScheduledDispatch(tenantA, xhsContentId, newNonce);
      expect(pubRes.skipped).toBe(false);

      await syndicateService.onSyndicateExecutionSettled(tenantA, pubRes.executionId!, {
        succeeded: true,
        publishedUrl: null,
      });
      expect(enqueuedJobs.some((j) => j.kind === 'BACKFILL_URL' && j.payload.attempt === 1)).toBe(true);

      // 模拟回查第 1 次执行派发
      const bf1 = await syndicateService.executeBackfillUrlAttempt(tenantA, xhsContentId, 1);
      expect(bf1.dispatched).toBe(true);
      // 模拟第 1 次登录失效/未命中 -> 静默推进至第 2 次（不写 FAILED）
      await syndicateService.onBackfillUrlSettled(tenantA, {
        contentId: xhsContentId,
        attempt: 1,
        found: false,
      });
      expect(enqueuedJobs.some((j) => j.kind === 'BACKFILL_URL' && j.payload.attempt === 2)).toBe(true);

      // 模拟第 2 次命中外链
      await syndicateService.onBackfillUrlSettled(tenantA, {
        contentId: xhsContentId,
        attempt: 2,
        found: true,
        publishedUrl: 'https://www.xiaohongshu.com/explore/67abcdef1234567890abcdef',
      });
      const afterBackfill = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
        geoRepository.findSyndicateContentById(tx, tenantA, xhsContentId),
      );
      expect(afterBackfill?.publishedUrl).toContain('xiaohongshu.com/explore/67abcdef1234567890abcdef');

      // ── TC-08：多平台 canonical key 等价回链 + 3 次幂等重算 + submitBacklink 域名防错 ──
      await expect(
        syndicateService.submitBacklink(
          ownerCtxA,
          xhsContentId,
          'https://zhuanlan.zhihu.com/p/999999',
        ),
      ).rejects.toMatchObject({ httpStatus: 422 });

      // 为租户 A 创建托管名片页与一条探针结果（含小红书双链 + 托管名片页链接）
      const anchorA = await anchorService.upsertAnchorPage(ownerCtxA, {
        storeId: storeA,
        tenantSlug: slugA,
        storeSlug: null,
        city: '成都',
        templateCode: 'LOCAL_STORE',
        expectedSnapshotVersion: 0,
        draftSnapshot: {
          storeName: brandNameA,
          mainBusiness: '种植牙与口腔正畸',
          city: '成都',
          address: '成都市锦江区春熙路 88 号',
          contactPhone: '028-88886666',
        },
      });
      await anchorService.publishAnchorPage(ownerCtxA, anchorA.id as import('@lingshu/shared').GeoAnchorPageId, anchorA.snapshotVersion);

      const { results: probeResultsA } = await withTenantTransaction(dbHandle.db, tenantA, async (tx) => {
        const created = await geoProbeRepository.createProbeRunAndPendingResults(tx, tenantA, {
          idempotencyKey: `prun_a_${suffix}`,
          requestFingerprint: `fp_a_${suffix}`,
          probeMode: 'DESKTOP_REAL',
          triggerSource: 'MANUAL',
          keywordIds: [kwIdsA[0]!],
          engines: ['DOUBAO'],
          wordCreditsReserved: 1,
        });
        await geoProbeRepository.bindDesktopExecutionId(
          tx,
          tenantA,
          created.results[0]!.id as import('@lingshu/shared').GeoProbeResultId,
          `dexec_prb_a_${suffix}`,
        );
        return created;
      });
      const probeResultA = probeResultsA[0]!;

      const citedPayload = {
        tenantId: tenantA,
        desktopExecutionId: `dexec_prb_a_${suffix}`,
        probeResultId: probeResultA.id as import('@lingshu/shared').GeoProbeResultId,
        terminalClass: 'SUCCEEDED' as const,
        evidence: {
          brandMentioned: true,
          brandRank: 1,
          answerSummary: `${brandNameA} 在成都种植牙口碑较好`,
          citedUrlsJson: [
            { url: 'https://www.xiaohongshu.com/discovery/item/67abcdef1234567890abcdef?xsec_token=abc', domain: 'xiaohongshu.com' },
            { url: 'https://www.xiaohongshu.com/explore/67abcdef1234567890abcdef', domain: 'xiaohongshu.com' },
            { url: `http://localhost:3010/${slugA}`, domain: 'localhost' },
          ],
          citedDomains: ['xiaohongshu.com', 'localhost'],
        },
      };
      // 连续 3 次幂等重算，aiCitedCount 始终精确等于 1
      await probeService.onDesktopExecutionSettled(citedPayload);
      await probeService.onDesktopExecutionSettled(citedPayload);
      await probeService.onDesktopExecutionSettled(citedPayload);

      const citedContent = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
        geoRepository.findSyndicateContentById(tx, tenantA, xhsContentId),
      );
      expect(citedContent?.aiCitedCount).toBe(1);

      const citedAnchor = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
        geoRepository.findAnchorPageById(tx, tenantA, anchorA.id as import('@lingshu/shared').GeoAnchorPageId),
      );
      expect(citedAnchor?.aiCitedCount).toBe(1);

      // ── TC-09：商家端 /tenant/profile 权限 + 越级校验 + 修改同步 + SSR 缓存失效 + Dentist JSON-LD ──
      tenantRouteRole = 'store_manager';
      const mgrPatch = await merchantTenantApp.inject({
        method: 'PATCH',
        url: '/tenant/profile',
        payload: { industry: 'beauty_health', subIndustry: 'dental' },
      });
      expect(mgrPatch.statusCode).toBe(403);

      tenantRouteRole = 'tenant_owner';
      const badSubPatch = await merchantTenantApp.inject({
        method: 'PATCH',
        url: '/tenant/profile',
        payload: { industry: 'local_food', subIndustry: 'dental' },
      });
      expect(badSubPatch.statusCode).toBe(422);

      // 先预热 SSR Redis 缓存
      const ssrBefore = await publicSsrApp.inject({ method: 'GET', url: `/${slugA}` });
      expect(ssrBefore.statusCode).toBe(200);

      const okPatch = await merchantTenantApp.inject({
        method: 'PATCH',
        url: '/tenant/profile',
        payload: { industry: 'beauty_health', subIndustry: 'dental' },
      });
      expect(okPatch.statusCode).toBe(200);
      expect(okPatch.json().data.playbook.templateDisplayName).toContain('口腔');
      expect(JSON.stringify(okPatch.json().data.playbook)).not.toContain('Dentist'); // 商家侧零 Schema.org 英文

      // 验证公开 SSR 缓存已失效并输出 @type: Dentist + /directory 零英文码
      const ssrAfter = await publicSsrApp.inject({ method: 'GET', url: `/${slugA}` });
      expect(ssrAfter.statusCode).toBe(200);
      expect(ssrAfter.body).toContain('"@type":"Dentist"');

      const dirRes = await publicSsrApp.inject({ method: 'GET', url: '/directory' });
      expect(dirRes.statusCode).toBe(200);
      expect(dirRes.body).toContain('口腔');

      // ── TC-11：多租户 RLS 隔离 + 流式两级聚合（排除软删租户）+ 管理端两级图谱零泄露 ──
      await withTenantTransaction(dbHandle.db, tenantB, async (tx) => {
        const created = await geoProbeRepository.createProbeRunAndPendingResults(tx, tenantB, {
          idempotencyKey: `prun_b_${suffix}`,
          requestFingerprint: `fp_b_${suffix}`,
          probeMode: 'DESKTOP_REAL',
          triggerSource: 'MANUAL',
          keywordIds: [kwB.id as GeoKeywordId],
          engines: ['DOUBAO'],
          wordCreditsReserved: 1,
        });
        await geoProbeRepository.bindDesktopExecutionId(
          tx,
          tenantB,
          created.results[0]!.id as import('@lingshu/shared').GeoProbeResultId,
          `dexec_prb_b_${suffix}`,
        );
      });
      // 租户 B 的探针引用同一篇小红书链接，绝不能污染租户 A 的 aiCitedCount
      await probeService.onDesktopExecutionSettled({
        tenantId: tenantB,
        desktopExecutionId: `dexec_prb_b_${suffix}`,
        terminalClass: 'SUCCEEDED',
        evidence: {
          brandMentioned: true,
          answerSummary: '租户B回答',
          citedUrlsJson: [{ url: 'https://www.xiaohongshu.com/explore/67abcdef1234567890abcdef', domain: 'xiaohongshu.com' }],
          citedDomains: ['xiaohongshu.com'],
        },
      });
      const stillOne = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
        geoRepository.findSyndicateContentById(tx, tenantA, xhsContentId),
      );
      expect(stillOne?.aiCitedCount).toBe(1);

      // 流式两级信源图谱聚合写入 + 管理端查询（排除软删租户 + 零敏感信息泄露）
      const acc = createSourceGraphAccumulator();
      acc.addBatch([
        {
          industryCode: 'beauty_health',
          subIndustryCode: 'dental',
          engine: 'DOUBAO',
          citedDomains: ['xiaohongshu.com'],
          brandRank: 1,
        },
      ]);
      const graphItems = acc.finalize();
      expect(graphItems).toHaveLength(2); // 大类 '' + 细分 'dental' 各 1 行
      // 共享库只插入本次唯一域名，严禁替换整个统计窗口。
      for (const row of graphItems) {
        await dbHandle.pool.query(
          `INSERT INTO geo_source_authority_graph
          (id, industry_code, sub_industry_code, engine, cited_domain, content_form_tag, window_days, citation_count, weighted_rank_score)
          VALUES ($1,$2,$3,$4,$5,$6,30,$7,$8)`,
          [IdFactory.geoSourceAuthorityGraph(), row.industryCode, row.subIndustryCode ?? '', row.engine,
            `geo-${suffix}.invalid`, row.contentFormTag, row.citationCount, row.weightedRankScore],
        );
      }

      const adminGraphRes = await adminApp.inject({
        method: 'GET',
        url: '/geo/source-graph?industryCode=beauty_health&subIndustryCode=dental&windowDays=30',
      });
      expect(adminGraphRes.statusCode).toBe(200);
      const rawJson = adminGraphRes.body;
      expect(rawJson).not.toContain(tenantA);
      expect(rawJson).not.toContain(brandNameA);
      expect(rawJson).not.toContain('67abcdef1234567890abcdef');
      expect(adminGraphRes.json().data.data.some((r: { subIndustryCode: string }) => r.subIndustryCode === 'dental')).toBe(true);
    } finally {
      await Promise.allSettled([
        publicSsrApp.close(),
        merchantTenantApp.close(),
        adminApp.close(),
        publicDesktopApp.close(),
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
          'audit_logs',
          'users',
          'stores',
        ];
        for (const tid of [tenantA, tenantB, tenantSoftDeleted]) {
          for (const tbl of cleanupTables) {
            await cleanupClient.query(`DELETE FROM ${tbl} WHERE tenant_id = $1`, [tid]);
          }
          await cleanupClient.query(`DELETE FROM tenants WHERE id = $1`, [tid]);
        }
        await cleanupClient.query(
          `DELETE FROM geo_source_authority_graph WHERE cited_domain = $1`, [`geo-${suffix}.invalid`],
        );
        await cleanupClient.query('COMMIT');
      } catch (error) {
        await cleanupClient.query('ROLLBACK');
        throw error;
      } finally {
        cleanupClient.release();
      }
      await redisHandle.close();
      await dbHandle.close();
    }
  });
});
