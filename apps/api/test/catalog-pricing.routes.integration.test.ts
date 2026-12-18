import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  authRepository,
  createDbPool,
  userRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  type StoreId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { buildApp } from '../src/app.js';
import { loadEnv, type ApiEnv } from '../src/config/env.js';
import { createRedisSessionStore } from '../src/infra/session/session.store.js';
import { seedCatalogAndPricing } from '../src/modules/catalog-pricing/catalog-pricing.seed.js';
import { SESSION_COOKIE_NAME } from '../src/plugins/auth-guard.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;

const ROUTE_TEST_ENV: ApiEnv = loadEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  API_HOST: '127.0.0.1',
  API_PORT: '3000',
  COOKIE_SECRET: 'test-cookie-secret-123456',
  SMS_PROVIDER: 'dev',
  SMS_DEV_FIXED_CODE: '123456',
  WECHAT_PAY_MODE: 'mock',
  ORDER_SYNC_THROTTLE_MS: '5000',
});

describe('985 双端 HTTP 路由权限、脱敏、毛利试算与只读试算集成验收 (AC-02, AC-06, AC-12, F-04)',
  () => {
    let dbHandle: DbPoolHandle;
    let redisHandle: RedisHandle;
    let app: FastifyInstance;
    let ownerTenantId: TenantId;
    let ownerCookie: string;
    let operatorCookie: string;
    let adminCookie: string;

    const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
      const logger = createLogger('catalog-routes-test', 'silent');
      dbHandle = createDbPool({ connectionString: testDbUrl!, applicationName: 'catalog-routes-test', logger });
      await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
      redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
      await assertTestPing(await redisHandle.ping(), 'Redis');
      await seedCatalogAndPricing(dbHandle.db, logger);
      app = await buildApp({ env: ROUTE_TEST_ENV, db: dbHandle, redis: redisHandle });

      const sessionStore = createRedisSessionStore(redisHandle.client);
      const ts = String(Date.now()).slice(-7);
      const reg = await authRepository.registerMerchantAtomic(dbHandle.db, {
        mobile: `1381${ts}`,
        passwordHash: 'test-hash',
        companyName: `985路由测试商家_${Date.now()}`,
        industry: 'general',
        displayName: '测试老板',
      });
      const tenantId = reg.tenant.id as TenantId;
      ownerTenantId = tenantId;
      const storeId = reg.store.id as StoreId;

      const ownerSess = await sessionStore.createSession({
        scope: 'merchant',
        userId: reg.user.id as UserId,
        tenantId,
        role: 'tenant_owner',
        storeId,
      });
      ownerCookie = `${SESSION_COOKIE_NAME}=${ownerSess.sid}`;

      const opUser = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        userRepository.createSubAccount(tx, {
          id: IdFactory.user(),
          tenantId,
          storeId,
          mobile: `1382${ts}`,
          displayName: '测试专员',
          role: 'store_operator',
          passwordHash: 'test-hash',
        }),
      );
      const opSess = await sessionStore.createSession({
        scope: 'merchant',
        userId: opUser.id as UserId,
        tenantId,
        role: 'store_operator',
        storeId,
      });
      operatorCookie = `${SESSION_COOKIE_NAME}=${opSess.sid}`;

      const adminUser = await authRepository.upsertPlatformAdmin(dbHandle.db, {
        mobile: `1383${ts}`,
        displayName: '985测试管理员',
        passwordHash: 'test-hash',
      });
      const adminSess = await sessionStore.createSession({
        scope: 'admin',
        userId: adminUser.id as UserId,
        tenantId: adminUser.tenantId as TenantId,
        role: 'platform_admin',
      });
      adminCookie = `${SESSION_COOKIE_NAME}=${adminSess.sid}`;
    });
    beforeEach(ensureSuiteReady);

    afterAll(async () => {
      await app?.close();
      await redisHandle?.close();
      await dbHandle?.close();
    });

    it('AC-02: 双端权限严格隔离，商家访问管理端与无 billing.view 角色返回 403，商家端仅返 ACTIVE 脱敏 DTO', async () => {
      const adminDenied = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/catalog/skus',
        headers: { cookie: ownerCookie },
      });
      expect([401, 403]).toContain(adminDenied.statusCode);

      const operatorDenied = await app.inject({
        method: 'GET',
        url: '/api/v1/merchant/catalog/skus',
        headers: { cookie: operatorCookie },
      });
      expect(operatorDenied.statusCode).toBe(403);

      const merchantOk = await app.inject({
        method: 'GET',
        url: '/api/v1/merchant/catalog/skus?skuType=CREDIT_PACK',
        headers: { cookie: ownerCookie },
      });
      expect(merchantOk.statusCode).toBe(200);
      const body = merchantOk.json() as { data: Array<Record<string, unknown>> };
      expect(body.data.length).toBeGreaterThanOrEqual(3);
      // 严禁泄露内部审计与进价字段
      expect(body.data[0]).not.toHaveProperty('updatedBy');
      expect(body.data[0]).not.toHaveProperty('changeNote');
      expect(body.data[0]).not.toHaveProperty('costConfig');
    });

    it('AC-06: 管理端改价前毛利试算接口返回高峰/低谷对比与红线预警', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/pricing/simulate-margin',
        headers: { cookie: adminCookie },
        payload: {
          draftRule: {
            meterKey: 'llm.deepseek.deepseek-chat',
            mode: 'LLM_TOKEN',
            costConfig: {
              mode: 'LLM_TOKEN',
              inputUncachedPricePerMillionMicros: 2_000_000,
              inputCachedPricePerMillionMicros: 40_000,
              cacheWritePricePerMillionMicros: 0,
              outputPricePerMillionMicros: 8_000_000,
            },
            chargeConfig: {
              strategy: 'COST_MARKUP',
              markupBps: 11_000,
              pointFaceValueMicros: 10_000,
              offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
              cacheBenefitMode: 'PASS_THROUGH',
            },
            freeOnFailure: true,
            planDiscountBps: {},
          },
          sampleUsage: { mode: 'LLM_TOKEN', inputUncachedTokens: 1_000_000, outputTokens: 1_000_000 },
        },
      });
      expect(res.statusCode).toBe(200);
      const json = res.json() as { data: { belowThreshold: boolean; warnings: string[] } };
      expect(json.data.belowThreshold).toBe(true);
      expect(json.data.warnings.length).toBeGreaterThan(0);
    });

    it('AC-12 & F-04: 超 8 字角标校验失败；商家端 POST /catalog/quote 返回精确整数试算', async () => {
      const badBadge = await app.inject({
        method: 'PUT',
        url: '/api/v1/admin/catalog/skus/PLAN_GROWTH',
        headers: { cookie: adminCookie },
        payload: { badgeText: '超过八个字的角标文案', changeNote: '非法角标测试' },
      });
      expect(badBadge.statusCode).toBe(422);

      const quoteRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/catalog/quote',
        headers: { cookie: ownerCookie },
        payload: { quoteType: 'CYCLE', skuCode: 'CREDIT_PACK_500', cycle: 'MONTHLY' },
      });
      expect(quoteRes.statusCode).toBe(200);
      const quoteJson = quoteRes.json() as { data: { effectiveUnitValueMicros: number } };
      expect(quoteJson.data.effectiveUnitValueMicros).toBe(9_090);

      // P2-5：remainingDays > totalDays 返回 422
      const badProration = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/catalog/quote',
        headers: { cookie: ownerCookie },
        payload: {
          quoteType: 'UPGRADE_PRORATION',
          fromSkuCode: 'PLAN_LITE',
          toSkuCode: 'PLAN_PRO',
          cycle: 'MONTHLY',
          remainingDays: 40,
          totalDays: 30,
        },
      });
      expect(badProration.statusCode).toBe(422);

      // P1-2 / P1-3 / P1-4：非法时区、空配 FIXED_POINTS、非套餐 SKU 绑 planCode 均返回 422
      const badTz = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/pricing/meters',
        headers: { cookie: adminCookie },
        payload: {
          meterKey: `llm.bad_tz_${Date.now()}`,
          displayName: '非法时区',
          mode: 'LLM_TOKEN',
          costConfig: {
            mode: 'LLM_TOKEN',
            inputUncachedPricePerMillionMicros: 1_000,
            inputCachedPricePerMillionMicros: 0,
            cacheWritePricePerMillionMicros: 0,
            outputPricePerMillionMicros: 1_000,
            offPeakSchedule: {
              enabled: true,
              timezone: 'Asia/Shangha',
              peakWindows: [{ weekdays: [1], startTime: '09:00', endTime: '12:00' }],
              offPeakDiscountBps: 5_000,
            },
          },
          chargeConfig: {
            strategy: 'COST_MARKUP',
            markupBps: 20_000,
            pointFaceValueMicros: 10_000,
            offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
            cacheBenefitMode: 'PASS_THROUGH',
          },
        },
      });
      expect(badTz.statusCode).toBe(422);

      const badFixed = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/pricing/meters',
        headers: { cookie: adminCookie },
        payload: {
          meterKey: `flat.bad_fixed_${Date.now()}`,
          displayName: '空配固定点数',
          mode: 'FLAT_UNIT',
          costConfig: { mode: 'FLAT_UNIT', unitName: '次', unitStep: 1, roundingMode: 'CEIL', unitCostMicros: 1_000 },
          chargeConfig: { strategy: 'FIXED_POINTS' },
        },
      });
      expect(badFixed.statusCode).toBe(422);

      const badPlanBind = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/catalog/skus',
        headers: { cookie: adminCookie },
        payload: {
          skuCode: `PACK_BAD_PLAN_${Date.now()}`,
          skuType: 'CREDIT_PACK',
          planCode: 'GROWTH',
          displayName: '非法绑定套餐的加油包',
          basePriceMicros: 100_000_000,
        },
      });
      expect(badPlanBind.statusCode).toBe(422);

      // AC-02：商家端访问 DRAFT SKU 详情与试算均返回 404
      const draftCode = `DRAFT_SKU_${Date.now()}`;
      const createDraft = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/catalog/skus',
        headers: { cookie: adminCookie },
        payload: {
          skuCode: draftCode,
          skuType: 'CREDIT_PACK',
          displayName: '草稿加油包',
          status: 'DRAFT',
          basePriceMicros: 10_000_000,
          payload: { grantPoints: 1_000 },
        },
      });
      expect(createDraft.statusCode).toBe(200);
      const draftDetail = await app.inject({
        method: 'GET',
        url: `/api/v1/merchant/catalog/skus/${draftCode}`,
        headers: { cookie: ownerCookie },
      });
      expect(draftDetail.statusCode).toBe(404);
      const draftQuote = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/catalog/quote',
        headers: { cookie: ownerCookie },
        payload: { quoteType: 'CYCLE', skuCode: draftCode, cycle: 'MONTHLY' },
      });
      expect(draftQuote.statusCode).toBe(404);
      await dbHandle.pool.query('DELETE FROM catalog_sku_versions WHERE sku_code = $1', [draftCode]);
      await dbHandle.pool.query('DELETE FROM catalog_skus WHERE sku_code = $1', [draftCode]);

      // F-04：租户处于 FROZEN_READONLY 欠费只读态时仍可正常调用 POST /catalog/quote 试算续费
      await dbHandle.pool.query(
        "UPDATE tenants SET status = 'FROZEN_READONLY' WHERE id = $1",
        [ownerTenantId],
      );
      const frozenQuote = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/catalog/quote',
        headers: { cookie: ownerCookie },
        payload: { quoteType: 'CYCLE', skuCode: 'PLAN_LITE', cycle: 'YEARLY' },
      });
      expect(frozenQuote.statusCode).toBe(200);
    });
  },
);
