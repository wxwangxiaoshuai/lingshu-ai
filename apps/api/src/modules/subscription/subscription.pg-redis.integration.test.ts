import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  authRepository,
  createDbPool,
  deleteCapabilityTestFixtures as deleteTestFixtures,
  storeRepository,
  tenantRepository,
  userRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  createPgSubscriptionStore,
  createSubscriptionLifecycleJobs,
  type SubscriptionLifecycleJobs,
} from '@lingshu/core-domains/subscription';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  type OrderId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { buildApp } from '../../app.js';
import { loadEnv, type ApiEnv } from '../../config/env.js';
import { seedCatalogAndPricing } from '../catalog-pricing/catalog-pricing.seed.js';
import { createPgStoreDataStore } from '../store/store.store.js';
import { createTenantQueryPort } from '../tenant/tenant-query.port.js';
import { createPgTenantStore } from '../tenant/tenant.store.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, type BatchWalkSerialLock } from '../../../test/helpers/batch-walk-serial-lock.js';

requireTestEnv({ database: true, redis: true });

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;

const PG_INT_ENV: ApiEnv = loadEnv({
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

function makeOwnerCtx(tenantId: TenantId, userId: UserId): TenantContext {
  return {
    traceId: IdFactory.trace(),
    tenantId,
    userId,
    role: 'tenant_owner',
  };
}

function makeAdminCtx(adminUserId: UserId): TenantContext {
  return {
    traceId: IdFactory.trace(),
    tenantId: 'tn_platform' as TenantId,
    userId: adminUserId,
    role: 'platform_admin',
  };
}

describe('984/982 架构边界与 SQL 迁移静态约束验收 (AC-01, BR-11)', () => {
  const moduleDir = resolve(import.meta.dirname);
  const migration0011Path = resolve(
    import.meta.dirname,
    '../../../../../packages/db/migrations/0011_commercial_model_v2.sql',
  );

  it('0011 迁移脚本零物理外键 DDL、清理 subscription_addons、全表中文 COMMENT 且开启 FORCE RLS', () => {
    const sql = readFileSync(migration0011Path, 'utf8');
    expect(sql).not.toMatch(/\bFOREIGN\s+KEY\b/i);
    expect(sql).not.toMatch(/\bREFERENCES\b/i);
    expect(sql).toMatch(/DROP TABLE IF EXISTS subscription_addons/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS subscription_credit_carryovers/i);
    expect(sql).toMatch(/COMMENT ON TABLE subscription_credit_carryovers/i);
    expect(sql).toMatch(/FORCE ROW LEVEL SECURITY/i);
    expect(sql).toMatch(/idx_credit_buckets_source_expires/i);
    expect(sql).toMatch(/TRIAL_PACK_990/);
  });

  it('modules/subscription 生产源码零 console.log、零冻结死代码且严禁跨表直查非订阅表', () => {
    const files = readdirSync(moduleDir, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    expect(files.length).toBeGreaterThanOrEqual(6);
    for (const rel of files) {
      const content = readFileSync(join(moduleDir, rel), 'utf8');
      expect(content, `${rel} 禁止使用 console.log`).not.toMatch(/\bconsole\.log\b/);
      expect(content, `${rel} 禁止直接查询底层非订阅表`).not.toMatch(
        /\b(tenantRepository|storeRepository|userRepository|orderRepository)\b/,
      );
      expect(content, `${rel} 禁止残留冻结门店或禁用子账号调用`).not.toMatch(
        /\b(freezeExcessStoresDesc|disableExcessSubAccountsDesc)\b/,
      );
    }
  });
});

describe('982 商业模式 v2 订阅生命周期、防套利、85折、50%结转与降级无损 PG + Redis 真库全链路验收 (AC-01 ~ AC-07)',
  () => {
    let dbHandle: DbPoolHandle;
    let redisHandle: RedisHandle;
    let app: FastifyInstance;
    let quoteDb: DbPoolHandle;
    let quoteApp: FastifyInstance;
    let serial: BatchWalkSerialLock;
    async function standardQuote(tenantId: TenantId, orderId: OrderId) {
      const result = await quoteApp.subscriptionCenter!.refundService.quoteRefund(makeAdminCtx(adminUserId), {
        tenantId, orderId, refundMode: 'STANDARD_REVOKE', idempotencyKey: IdFactory.trace(),
      });
      return { tenantId, quoteId: result.quoteId, amountMicros: result.maxRefundableMicros };
    }
    let lifecycleJobs: SubscriptionLifecycleJobs;
    // 直接构造服务上下文，避免覆盖共享环境里已有的管理员账号。
    const adminUserId = IdFactory.user();
    const created = new Set<TenantId>();
    let mobileSeq = Math.floor(Date.now() % 1_000_000);

    function nextMobile(): string {
      mobileSeq += 1;
      return `139${String(mobileSeq).padStart(8, '0')}`;
    }

    async function createFreshMerchant(tag: string) {
      const reg = await authRepository.registerMerchantAtomic(dbHandle.db, {
        mobile: nextMobile(),
        passwordHash: 'test_hash_only',
        companyName: `982测试企业_${tag}_${IdFactory.trace().slice(-6)}`,
        displayName: '测试老板',
        industry: 'retail',
      });
      created.add(reg.tenant.id as TenantId);
      return {
        tenantId: reg.tenant.id as TenantId,
        ownerId: reg.user.id as UserId,
        primaryStoreId: reg.store.id,
        ownerCtx: makeOwnerCtx(reg.tenant.id as TenantId, reg.user.id as UserId),
      };
    }

    async function payOrderViaMockWechat(ownerCtx: TenantContext, orderId: OrderId) {
      const existing = await app.orderCenter.orderQueryPort.getOrderById(ownerCtx.tenantId, orderId);
      if (existing && existing.paymentStatus === 'PAID') {
        return { order: existing, transactions: [] };
      }
      const init = await app.orderCenter.orderService.initiatePayment(ownerCtx, {
        orderId,
        channelCode: 'WECHAT_NATIVE',
        idempotencyKey: `pay_${orderId}_${IdFactory.trace()}`,
      });
      const outTradeNo = init.transaction.outTradeNo;
      const amountMicros = init.transaction.amountMicros;
      app.orderCenter.mockWechatState!.transactions.set(outTradeNo, {
        outTradeNo,
        channelCode: 'WECHAT_NATIVE',
        amountMicros,
        tradeState: 'PAID',
        providerTransactionId: `wx_tx_${outTradeNo}`,
        paidAt: new Date(),
      });
      return app.orderCenter.orderService.syncOrderStatus(ownerCtx, orderId);
    }

    const ensureSuiteReady = runSuiteSetupOnce(async () => {
      const logger = createLogger('test-982', 'silent');
      serial = await acquireBatchWalkSerialLock(testRedisUrl!);
      dbHandle = createDbPool({ connectionString: testDbUrl!, applicationName: 'test-982', logger });
      await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
      redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
      await assertTestPing(await redisHandle.ping(), 'Redis');
      app = await buildApp({ env: PG_INT_ENV, db: dbHandle, redis: redisHandle });
      await app.ready();
      // 会话临时表与真实业务表共用同一数据库，专用连接关闭时自动清理。
      quoteDb = createDbPool({ connectionString: testDbUrl!, max: 1, idleTimeoutMillis: 0 });
      await assertTestPing(await quoteDb.ping(), 'PostgreSQL');
      const ddl = readFileSync(new URL('../../../../../packages/db/migrations/0032_refund_quotes.sql', import.meta.url), 'utf8');
      await quoteDb.pool.query(ddl.replace('CREATE TABLE ', 'CREATE TEMP TABLE '));
      quoteApp = await buildApp({ env: PG_INT_ENV, db: quoteDb, redis: redisHandle });
      quoteApp.orderCenter.mockWechatState!.syncRefundTerminal = true;
      lifecycleJobs = createSubscriptionLifecycleJobs({
        subStore: createPgSubscriptionStore(dbHandle.db),
        creditService: app.creditCenter.creditService,
        creditQueryPort: app.creditCenter.creditQueryPort,
        entitlementSync: app.subscriptionCenter!.entitlementSync,
        lock: createRedisLock(redisHandle.client, logger),
        logger,
      });
      app.orderCenter.mockWechatState!.syncRefundTerminal = true;

      await seedCatalogAndPricing(dbHandle.db, logger);
    });
    beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

    afterAll(async () => {
      try {
        if (!created.size) return;
        // 仅按本轮注册返回的 ID 清理，避免按企业名称或手机号误删。
        const tables = [
          'segment_events', 'segment_sources', 'refund_plans', 'subscription_segments',
          'subscription_credit_carryovers', 'subscription_credit_schedules', 'subscription_refund_records',
          'subscriptions', 'credit_ledger_allocations', 'credit_ledger', 'credit_buckets', 'credit_accounts',
          'refund_orders', 'payment_transactions', 'orders', 'audit_logs', 'users', 'stores', 'tenants',
        ];
        const ids = [...created];
        await deleteTestFixtures(dbHandle.db, ids.flatMap(value => tables.map(table => ({
          table, column: table === 'tenants' ? 'id' : 'tenant_id', value,
        }))));
        await redisHandle.client.del(...ids.map(id => RedisKeys.creditAvail(id)));
      } finally {
        await quoteApp?.close();
        await quoteDb?.close();
        await app?.close();
        await serial?.release();
        await redisHandle?.close();
        await dbHandle?.close();
      }
    }, 30_000);

    it('报价重放、主体隔离、确认精度、单次受理及过期拒绝', async () => {
      const m = await createFreshMerchant('quote');
      const { order } = await app.subscriptionCenter!.orderService.createPurchaseOrder(m.ownerCtx, {
        skuCode: 'PLAN_LITE', billingCycle: 'MONTHLY', idempotencyKey: IdFactory.trace(),
      });
      await payOrderViaMockWechat(m.ownerCtx, order.id);
      const admin = makeAdminCtx(adminUserId);
      const service = quoteApp.subscriptionCenter!.refundService;
      const request = { tenantId: m.tenantId, orderId: order.id, refundMode: 'STANDARD_REVOKE' as const,
        idempotencyKey: IdFactory.trace() };
      const quote = await service.quoteRefund(admin, request);
      expect(await service.quoteRefund(admin, request)).toEqual(quote);
      await expect(service.quoteRefund(admin, { ...request, refundMode: 'GOODWILL_ALLOWANCE' })).rejects.toThrow('其他请求');
      const cmd = { tenantId: m.tenantId, quoteId: quote.quoteId, reason: '原单撤销',
        idempotencyKey: IdFactory.trace(), amountMicros: quote.maxRefundableMicros };
      await expect(service.confirmRefund(makeAdminCtx(IdFactory.user()), cmd)).rejects.toThrow('未找到报价');
      await expect(service.confirmRefund(admin, { ...cmd, amountMicros: '10000' })).rejects.toThrow();
      const expired = await standardQuote(m.tenantId, order.id);
      const client = await quoteDb.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [m.tenantId]);
        await client.query(`UPDATE pg_temp.subscription_refund_quotes SET evidence =
          jsonb_set(evidence, '{result,expiresAt}', to_jsonb(clock_timestamp() - interval '1 second'))
          WHERE tenant_id = $1 AND id = $2`, [m.tenantId, expired.quoteId]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
      await expect(service.confirmRefund(admin, { ...cmd, ...expired })).rejects.toThrow('失效');
      const first = await service.confirmRefund(admin, cmd);
      expect(first.refund.status).toBe('SUCCEEDED');
      expect((await service.confirmRefund(admin, cmd)).refund.id).toBe(first.refund.id);
      await expect(service.confirmRefund(admin, { ...cmd, idempotencyKey: IdFactory.trace() })).rejects.toThrow('已使用');
    }, 20000);

    it('试算后发生消费则整笔回滚，全额折让仍保留认证资格', async () => {
      const m = await createFreshMerchant('allowance');
      const { order } = await app.subscriptionCenter!.orderService.createPurchaseOrder(m.ownerCtx, {
        skuCode: 'PLAN_LITE', billingCycle: 'MONTHLY', idempotencyKey: IdFactory.trace(),
      });
      await payOrderViaMockWechat(m.ownerCtx, order.id);
      const service = quoteApp.subscriptionCenter!.refundService;
      const admin = makeAdminCtx(adminUserId);
      const old = await standardQuote(m.tenantId, order.id);
      await app.creditCenter.creditService.consumeDirect(m.ownerCtx, {
        points: 100, costCnyMicros: 0, meterKey: 'test.quote', idempotencyKey: IdFactory.trace(),
      });
      const originalCalls = quoteApp.orderCenter.mockWechatState!.calls.createRefund;
      await expect(service.confirmRefund(admin, { ...old, idempotencyKey: IdFactory.trace(), reason: '旧报价' }))
        .rejects.toThrow('变化');
      expect(quoteApp.orderCenter.mockWechatState!.calls.createRefund).toBe(originalCalls);
      expect(await createPgSubscriptionStore(dbHandle.db).listRefundRecordsByOrder(m.tenantId, order.id)).toEqual([]);
      const quote = await service.quoteRefund(admin, { tenantId: m.tenantId, orderId: order.id,
        refundMode: 'GOODWILL_ALLOWANCE', idempotencyKey: IdFactory.trace() });
      const result = await service.confirmRefund(admin, { tenantId: m.tenantId, quoteId: quote.quoteId,
        amountMicros: quote.maxRefundableMicros, idempotencyKey: IdFactory.trace(), reason: '全额折让保留服务' });
      expect(result.order.paymentStatus).toBe('REFUNDED');
      const state = await app.kybCenter!.kybService.getMerchantStatus(m.ownerCtx, { status: 'ACTIVE', isFrozen: false });
      expect(state.eligibility.eligible).toBe(true);
    });

    it('AC-01: 新注册商家直购 PRO 年付，即时发第 1 期(55k)+年付赠分(55k)并生成 11 期计划，freeStorageGb=100', async () => {
      const m = await createFreshMerchant('ac01_pro_yearly');
      const { order } = await app.subscriptionCenter!.orderService.createPurchaseOrder(m.ownerCtx, {
        skuCode: 'PLAN_PRO',
        billingCycle: 'YEARLY',
        idempotencyKey: `ac01_pro_y_${IdFactory.trace()}`,
      });
      expect(order.bizSnapshot).toMatchObject({
        lineItems: [expect.objectContaining({
          purchasePrices: { standardMonthlyMicros: expect.any(Number), standardQuarterlyMicros: expect.any(Number) },
        })],
      });
      await payOrderViaMockWechat(m.ownerCtx, order.id);

      const view = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId);
      expect(view.subscription.status).toBe('ACTIVE');
      expect(view.subscription.planCode).toBe('PRO');
      expect(view.quota.freeStorageGb).toBe(100);
      expect(view.quota.creditPackDiscountBps).toBe(8_500);
      expect(view.quota.carryoverRateBps).toBe(5_000);
      expect(view.pendingCreditScheduleCount).toBe(11);

      const credit = await app.creditCenter.creditQueryPort.getAccountSummary(m.ownerCtx);
      expect(credit.availablePoints).toBe(110_000); // 55,000 + 55,000
    });

    it('AC-02: ENTERPRISE 内部指导价脱敏、合约受控、管理端人工定制覆写开通及自助 8 折买加油包', async () => {
      const m = await createFreshMerchant('ac02_enterprise');
      const adminCtx = makeAdminCtx(adminUserId);
      const { catalogService } = app.catalogPricingCenter!;

      // 1. 商家端目录脱敏且禁止自助新购
      const pubEnt = await catalogService.getPublicActiveSkuByCode('PLAN_ENTERPRISE');
      expect(pubEnt.purchaseChannel).toBe('CONTACT_SALES');
      expect(pubEnt.basePriceMicros).toBeNull();
      expect(JSON.stringify(pubEnt)).not.toContain('1999000000');

      await expect(
        app.subscriptionCenter!.orderService.previewPurchase(m.ownerCtx, {
          skuCode: 'PLAN_ENTERPRISE',
          billingCycle: 'MONTHLY',
        }),
      ).rejects.toMatchObject({ code: 'CATALOG_CONTACT_SALES_ONLY', httpStatus: 403 });

      // 2. 管理端可见内部指导价
      const adminEnt = await catalogService.getSkuAdmin('PLAN_ENTERPRISE');
      expect(adminEnt.basePriceMicros).toBe(1_999_000_000);

      // 3. 管理端人工定制覆写开通 ENTERPRISE
      const actRes = await app.subscriptionCenter!.manualService.manualActivate(adminCtx, m.tenantId, {
        skuCode: 'PLAN_ENTERPRISE',
        billingCycle: 'MONTHLY',
        customContractAmountMicros: 2_500_000_000,
        customEntitlementsOverride: {
          monthlyGrantPoints: 300_000,
          freeStorageGb: 1000,
          creditPackDiscountBps: 8_000,
          maxDesktopNodes: 500,
        },
        offlinePaymentRef: `CONTRACT_${Date.now()}`,
        reason: '大客户定制签约',
        idempotencyKey: `ac02_ent_act_${IdFactory.trace()}`,
      });
      expect(actRes.subscription.status).toBe('ACTIVE');
      expect(actRes.subscription.planCode).toBe('ENTERPRISE');
      expect(actRes.subscription.currentPeriodPaidMicros).toBe(2_500_000_000);

      // 首月按覆写值发放 300,000 点
      const credit = await app.creditCenter.creditQueryPort.getAccountSummary(m.ownerCtx);
      expect(credit.availablePoints).toBe(300_000);

      // tenants.entitlements_snapshot 精确反映覆写配额，且全局目录基线未被污染
      const view = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId);
      expect(view.quota.freeStorageGb).toBe(1000);
      expect(view.quota.creditPackDiscountBps).toBe(8_000);
      expect(view.quota.maxDesktopNodes).toBe(500);
      const globalEntAfter = await catalogService.getSkuAdmin('PLAN_ENTERPRISE');
      expect(globalEntAfter.payload.monthlyGrantPoints).toBe(200_000);

      // 4. 在期大客户禁止商家端自助续费与预约降级
      await expect(
        app.subscriptionCenter!.orderService.previewRenewal(m.ownerCtx, { billingCycle: 'MONTHLY' }),
      ).rejects.toMatchObject({ code: 'CATALOG_CONTACT_SALES_ONLY', httpStatus: 403 });
      await expect(
        app.subscriptionCenter!.orderService.scheduleDowngrade(m.ownerCtx, { targetPlanCode: 'PRO' }),
      ).rejects.toMatchObject({ code: 'CATALOG_CONTACT_SALES_ONLY', httpStatus: 403 });

      // 5. 在期大客户允许自助购买加油包并享定制 8 折（¥80）
      const packQuote = await app.subscriptionCenter!.orderService.previewPurchase(m.ownerCtx, {
        skuCode: 'CREDIT_PACK_100',
        quantity: 1,
      });
      expect(packQuote.payableAmountMicros).toBe(80_000_000);
      expect(packQuote.creditPackDiscountBps).toBe(8_000);
    });

    it('AC-02 补充(P1): 在役 PRO 年付租户经管理端 manualActivate 线下升档 ENTERPRISE 并作废旧 PENDING 发分计划，且支持在役大客户续签', async () => {
      const m = await createFreshMerchant('ac02_pro_to_ent');
      const adminCtx = makeAdminCtx(adminUserId);

      // 1. 先直购 PRO 年付（生成 11 期 PENDING 发分计划，即时发放 55k+55k=110k 点）
      const { order: proOrd } = await app.subscriptionCenter!.orderService.createPurchaseOrder(m.ownerCtx, {
        skuCode: 'PLAN_PRO',
        billingCycle: 'YEARLY',
        idempotencyKey: `ac02_pro_y_${IdFactory.trace()}`,
      });
      await payOrderViaMockWechat(m.ownerCtx, proOrd.id);

      const viewBefore = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId);
      expect(viewBefore.subscription.status).toBe('ACTIVE');
      expect(viewBefore.subscription.planCode).toBe('PRO');
      expect(viewBefore.pendingCreditScheduleCount).toBe(11);

      // 2. 在役 PRO 经管理端 manualActivate 升档为 ENTERPRISE 季付（带定制合同额与权益覆写）
      const upgradeRes = await app.subscriptionCenter!.manualService.manualActivate(adminCtx, m.tenantId, {
        skuCode: 'PLAN_ENTERPRISE',
        billingCycle: 'QUARTERLY',
        customContractAmountMicros: 5_400_000_000,
        customEntitlementsOverride: {
          monthlyGrantPoints: 250_000,
          freeStorageGb: 800,
          creditPackDiscountBps: 8_200,
          maxDesktopNodes: 300,
        },
        offlinePaymentRef: `CONTRACT_UPG_${Date.now()}`,
        reason: '在役 PRO 线下签约升档大客户',
        idempotencyKey: `ac02_upg_ent_${IdFactory.trace()}`,
      });
      expect(upgradeRes.idempotentHit).toBe(false);
      expect(upgradeRes.subscription.status).toBe('ACTIVE');
      expect(upgradeRes.subscription.planCode).toBe('ENTERPRISE');
      expect(upgradeRes.subscription.billingCycle).toBe('QUARTERLY');
      expect(upgradeRes.subscription.pendingPlanCode).toBeNull();
      expect(upgradeRes.subscription.currentPeriodPaidMicros).toBe(5_400_000_000);

      // 原 11 期 PRO PENDING 发分计划必须已全部作废，当前仅剩新 ENTERPRISE 季付的 2 期 PENDING 计划
      const viewAfterUpgrade = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId);
      expect(viewAfterUpgrade.pendingCreditScheduleCount).toBe(2);
      expect(viewAfterUpgrade.quota.freeStorageGb).toBe(800);
      expect(viewAfterUpgrade.quota.creditPackDiscountBps).toBe(8_200);
      expect(viewAfterUpgrade.quota.maxDesktopNodes).toBe(300);

      // 首月按覆写值立即发放 250,000 点（叠加原 PRO 110,000 点 = 360,000 点）
      const creditAfterUpgrade = await app.creditCenter.creditQueryPort.getAccountSummary(m.ownerCtx);
      expect(creditAfterUpgrade.availablePoints).toBe(360_000);

      // 3. 在役 ENTERPRISE 再次通过 manualActivate 续签新月付合同，验证无状态冲突且旧 2 期计划作废
      const renewRes = await app.subscriptionCenter!.manualService.manualActivate(adminCtx, m.tenantId, {
        skuCode: 'PLAN_ENTERPRISE',
        billingCycle: 'MONTHLY',
        customContractAmountMicros: 2_000_000_000,
        customEntitlementsOverride: {
          monthlyGrantPoints: 220_000,
        },
        offlinePaymentRef: `CONTRACT_RENEW_${Date.now()}`,
        reason: '在役大客户续签新合同周期',
        idempotencyKey: `ac02_renew_ent_${IdFactory.trace()}`,
      });
      expect(renewRes.subscription.status).toBe('ACTIVE');
      expect(renewRes.subscription.planCode).toBe('ENTERPRISE');
      expect(renewRes.subscription.billingCycle).toBe('MONTHLY');
      expect(renewRes.subscription.currentPeriodPaidMicros).toBe(2_000_000_000);

      const viewAfterRenew = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId);
      expect(viewAfterRenew.pendingCreditScheduleCount).toBe(0);
    });

    it('AC-03: LITE 首月特惠 ¥99、并发待支付单拦截、升档 PRO/短升长按实付折算残值、退款不恢复特惠资格', async () => {
      // 场景 A：新商家（先买 ¥9.9 体验包仍可享首月 ¥99）
      const mA = await createFreshMerchant('ac03_promo_a');
      const { order: trialOrd } = await app.subscriptionCenter!.orderService.createPurchaseOrder(mA.ownerCtx, {
        skuCode: 'TRIAL_PACK_990',
        idempotencyKey: `ac03_trial_${IdFactory.trace()}`,
      });
      await payOrderViaMockWechat(mA.ownerCtx, trialOrd.id);

      // 创建第 1 笔首月特惠 UNPAID 订单
      const { order: promo1 } = await app.subscriptionCenter!.orderService.createPurchaseOrder(mA.ownerCtx, {
        skuCode: 'PLAN_LITE',
        billingCycle: 'MONTHLY',
        idempotencyKey: `ac03_promo1_${IdFactory.trace()}`,
      });
      expect(promo1.payableAmountMicros).toBe(99_000_000);

      // 并发尝试创建第 2 笔不同幂等键的首月特惠单 -> 409 SUBSCRIPTION_PROMO_ORDER_EXISTS
      await expect(
        app.subscriptionCenter!.orderService.createPurchaseOrder(mA.ownerCtx, {
          skuCode: 'PLAN_LITE',
          billingCycle: 'MONTHLY',
          idempotencyKey: `ac03_promo2_${IdFactory.trace()}`,
        }),
      ).rejects.toMatchObject({ code: 'SUBSCRIPTION_PROMO_ORDER_EXISTS', httpStatus: 409 });

      // 完成第 1 笔支付
      await payOrderViaMockWechat(mA.ownerCtx, promo1.id);

      const adminCtx = makeAdminCtx(adminUserId);
      const trialRefund = quoteApp.subscriptionCenter!.refundService;
      await expect(trialRefund.quoteRefund(adminCtx, { tenantId: mA.tenantId, idempotencyKey: IdFactory.trace(),
        orderId: trialOrd.id, refundMode: 'STANDARD_REVOKE', targetLineItemIds: ['unknown'],
      })).rejects.toThrow();
      const trialResult = trialRefund.confirmRefund(adminCtx, {
        ...await standardQuote(mA.tenantId, trialOrd.id),
        reason: '正式开通后撤销体验包', idempotencyKey: 'trial_' + IdFactory.trace(),
      });
      // 本地目录允许零元体验，零元单不可创建资金退款。
      if (trialOrd.payableAmountMicros === 0) {
        await expect(trialResult).rejects.toThrow();
      } else {
        expect((await trialResult).refund.status).toBe('SUCCEEDED');
      }
      const formal = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(mA.tenantId);
      expect(formal.subscription).toMatchObject({ status: 'ACTIVE', planCode: 'LITE' });

      // 推进时间将当期设为剩余约一半天数，验证升档 PRO 与同档转 LITE 年付均按实付 ¥99 折算残值（≤ ¥99）
      const upgradeProPreview = await app.subscriptionCenter!.orderService.previewUpgrade(mA.ownerCtx, {
        targetSkuCode: 'PLAN_PRO',
        targetBillingCycle: 'MONTHLY',
      });
      expect(upgradeProPreview.oldResidualMicros).toBeLessThanOrEqual(99_000_000);

      const shortToLongPreview = await app.subscriptionCenter!.orderService.previewUpgrade(mA.ownerCtx, {
        targetSkuCode: 'PLAN_LITE',
        targetBillingCycle: 'YEARLY',
      });
      expect(shortToLongPreview.upgradeMode).toBe('SHORT_TO_LONG');
      expect(shortToLongPreview.oldResidualMicros).toBeLessThanOrEqual(99_000_000);

      // 续费不触发首月特惠，按标准价 ¥199
      const renewPreview = await app.subscriptionCenter!.orderService.previewRenewal(mA.ownerCtx, {
        billingCycle: 'MONTHLY',
      });
      expect(renewPreview.totalPayMicros).toBe(199_000_000);

      // 场景 B：首月特惠 ¥99 全额撤销退款后，再次购买 LITE 月付按标准价 ¥199（不恢复特惠）
      const mB = await createFreshMerchant('ac03_promo_b');
      const { order: promoB } = await app.subscriptionCenter!.orderService.createPurchaseOrder(mB.ownerCtx, {
        skuCode: 'PLAN_LITE',
        billingCycle: 'MONTHLY',
        idempotencyKey: `ac03_promob_${IdFactory.trace()}`,
      });
      expect(promoB.payableAmountMicros).toBe(99_000_000);
      await payOrderViaMockWechat(mB.ownerCtx, promoB.id);

      const refundRequest = {
        ...await standardQuote(mB.tenantId, promoB.id),
        reason: 'AC-03 首月特惠退款防套利验证',
        idempotencyKey: `ac03_rfd_${IdFactory.trace()}`,
      } as const;

      const service = quoteApp.subscriptionCenter!.refundService;
      // 模拟渠道成功后权益写入故障，独立补办不得再次触发渠道。
      const revoke = vi.spyOn(quoteApp.creditCenter.creditService, 'revokeBySource')
        .mockRejectedValueOnce(new Error('模拟回收失败'));
      const original = await service.confirmRefund(adminCtx, refundRequest).finally(() => revoke.mockRestore());
      expect(original.refund.status).toBe('SUCCEEDED');
      const readRecords = () => createPgSubscriptionStore(dbHandle.db).listRefundRecordsByOrder(mB.tenantId, promoB.id);
      expect((await readRecords())[0]?.rollbackStatus).toBe('PENDING');
      const recovery = { tenantId: mB.tenantId, orderId: promoB.id, refundId: original.refund.id,
        recordId: original.refundRecordId, idempotencyKey: refundRequest.idempotencyKey };
      await expect(service.recoverEntitlements(adminCtx, { ...recovery, tenantId: IdFactory.tenant() }))
        .rejects.toThrow('退款单不存在');
      const results = await Promise.all([service.recoverEntitlements(adminCtx, recovery),
        service.recoverEntitlements(adminCtx, recovery)]);
      expect(results[0]).toEqual(results[1]);
      expect((await readRecords())[0]?.rollbackStatus).toBe('ROLLED_BACK');
      const replay = await service.confirmRefund(adminCtx, refundRequest);
      expect(replay.refund.id).toBe(original.refund.id);
      await expect(service.confirmRefund(adminCtx, { ...refundRequest, reason: '改动原因' })).rejects.toThrow('不同请求');
      await expect(service.confirmRefund(adminCtx, { ...refundRequest, amountMicros: '10000' })).rejects.toThrow();

      const quoteAfterRefund = await app.subscriptionCenter!.orderService.previewPurchase(mB.ownerCtx, {
        skuCode: 'PLAN_LITE',
        billingCycle: 'MONTHLY',
      });
      expect(quoteAfterRefund.isFirstMonthPromo).toBe(false);
      expect(quoteAfterRefund.payableAmountMicros).toBe(199_000_000);
    });

    it('AC-04: 算力加油包档位折扣（LITE ¥100、PRO ¥85、TRIAL 403 拒绝）', async () => {
      const mLite = await createFreshMerchant('ac04_lite');
      const mPro = await createFreshMerchant('ac04_pro');
      const mTrial = await createFreshMerchant('ac04_trial');

      const { order: oLite } = await app.subscriptionCenter!.orderService.createPurchaseOrder(mLite.ownerCtx, {
        skuCode: 'PLAN_LITE',
        billingCycle: 'MONTHLY',
        idempotencyKey: `ac04_lite_${IdFactory.trace()}`,
      });
      await payOrderViaMockWechat(mLite.ownerCtx, oLite.id);

      const { order: oPro } = await app.subscriptionCenter!.orderService.createPurchaseOrder(mPro.ownerCtx, {
        skuCode: 'PLAN_PRO',
        billingCycle: 'MONTHLY',
        idempotencyKey: `ac04_pro_${IdFactory.trace()}`,
      });
      await payOrderViaMockWechat(mPro.ownerCtx, oPro.id);

      const { order: oTrial } = await app.subscriptionCenter!.orderService.createPurchaseOrder(mTrial.ownerCtx, {
        skuCode: 'TRIAL_PACK_990',
        idempotencyKey: `ac04_trial_${IdFactory.trace()}`,
      });
      await payOrderViaMockWechat(mTrial.ownerCtx, oTrial.id);

      const qLite = await app.subscriptionCenter!.orderService.previewPurchase(mLite.ownerCtx, {
        skuCode: 'CREDIT_PACK_100',
        quantity: 1,
      });
      expect(qLite.payableAmountMicros).toBe(100_000_000);

      const qPro = await app.subscriptionCenter!.orderService.previewPurchase(mPro.ownerCtx, {
        skuCode: 'CREDIT_PACK_100',
        quantity: 1,
      });
      expect(qPro.payableAmountMicros).toBe(85_000_000);
      expect(qPro.creditPackDiscountBps).toBe(8_500);

      await expect(
        app.subscriptionCenter!.orderService.previewPurchase(mTrial.ownerCtx, {
          skuCode: 'CREDIT_PACK_100',
          quantity: 1,
        }),
      ).rejects.toMatchObject({ code: 'SUBSCRIPTION_NOT_ACTIVE', httpStatus: 403 });
    });

    it('AC-05: 月赠 50% 单周期结转、防 995 惰性过期竞态、优先消耗结转桶、禁二次滚存与退款连带回收', async () => {
      const mActive = await createFreshMerchant('ac05_active');
      const mGrace = await createFreshMerchant('ac05_grace');
      const adminCtx = makeAdminCtx(adminUserId);

      // 1. mActive 购 LITE 季付（首月 15,000 点），消耗 9,999 点余 5,001 点
      const { order: ordActive } = await app.subscriptionCenter!.orderService.createPurchaseOrder(mActive.ownerCtx, {
        skuCode: 'PLAN_LITE',
        billingCycle: 'QUARTERLY',
        idempotencyKey: `ac05_act_${IdFactory.trace()}`,
      });
      await payOrderViaMockWechat(mActive.ownerCtx, ordActive.id);
      await app.creditCenter.creditService.consumeDirect(mActive.ownerCtx, {
        points: 9_999,
        costCnyMicros: 0,
        meterKey: 'test.ac05.consume',
        idempotencyKey: `ac05_c1_${IdFactory.trace()}`,
      });

      // 2. mGrace 购 LITE 月付（15,000 点），消耗 11,000 余 4,000，进入 GRACE_PERIOD
      const { order: ordGrace } = await app.subscriptionCenter!.orderService.createPurchaseOrder(mGrace.ownerCtx, {
        skuCode: 'PLAN_LITE',
        billingCycle: 'MONTHLY',
        idempotencyKey: `ac05_grc_${IdFactory.trace()}`,
      });
      await payOrderViaMockWechat(mGrace.ownerCtx, ordGrace.id);
      await app.creditCenter.creditService.consumeDirect(mGrace.ownerCtx, {
        points: 11_000,
        costCnyMicros: 0,
        meterKey: 'test.ac05.consume',
        idempotencyKey: `ac05_c2_${IdFactory.trace()}`,
      });

      // 推进时间至第 1 个月过期后（+32 天）
      const tenantIds = [mActive.tenantId, mGrace.tenantId];
      const tMonth2 = new Date(Date.now() + 32 * 86_400_000);
      // 关键竞态验证：先显式执行 995 expireTenantBuckets 将原桶核销为 EXPIRED（模拟 995 惰性过期抢先执行）
      const expiredActive = await app.creditCenter.creditService.expireTenantBuckets(
        mActive.tenantId,
        IdFactory.trace(),
        tMonth2,
      );
      expect(expiredActive).toBe(5_001);
      await app.creditCenter.creditService.expireTenantBuckets(mGrace.tenantId, IdFactory.trace(), tMonth2);

      // 再跑生命周期到期使 mGrace 进入 GRACE_PERIOD，并跑月度发分给 mActive 发第 2 月 15,000 点
      // 同期到期但不在本次任务范围的商家必须保持有效。
      await lifecycleJobs.runLifecycleExpiryJob({ now: tMonth2, tenantIds: [mActive.tenantId] });
      const outside = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(mGrace.tenantId);
      expect(outside.subscription.status).toBe('ACTIVE');
      await lifecycleJobs.runLifecycleExpiryJob({ now: tMonth2, tenantIds });
      await lifecycleJobs.runMonthlyGrantJob({ now: tMonth2, tenantIds });

      // 再跑 984 runCreditCarryoverJob（并幂等重跑 1 次）
      const carryRes1 = await lifecycleJobs.runCreditCarryoverJob({ now: tMonth2, tenantIds });
      expect(carryRes1.skipped).toBe(false);
      expect(carryRes1.grantedCount).toBeGreaterThanOrEqual(1);
      const redisAfterCarry = await app.creditCenter.creditGate.getSnapshot(mActive.tenantId);
      expect(redisAfterCarry?.available ?? 0).toBeGreaterThanOrEqual(2_500);
      const carryRes2 = await lifecycleJobs.runCreditCarryoverJob({ now: tMonth2, tenantIds });
      expect(carryRes2.grantedCount).toBe(0);

      // 校验 mActive 精确收到 floor(5001 * 50%) = 2500 点结转桶，且 mGrace 为 0
      const activeBucketsPage = await app.creditCenter.creditQueryPort.listBuckets(mActive.ownerCtx, {
        status: 'ACTIVE',
        page: 1,
        pageSize: 20,
      });
      const carryBucket = activeBucketsPage.items.find((b) => b.sourceType === 'PLAN_MONTHLY_CARRYOVER');
      expect(carryBucket).toBeDefined();
      expect(carryBucket!.totalPoints).toBe(2_500);
      expect(carryBucket!.sourceRefId).toBe(ordActive.id);
      expect(carryBucket!.meta.isCarryover).toBe(true);

      const graceBucketsPage = await app.creditCenter.creditQueryPort.listBuckets(mGrace.ownerCtx, {
        status: 'ACTIVE',
        page: 1,
        pageSize: 20,
      });
      expect(graceBucketsPage.items.find((b) => b.sourceType === 'PLAN_MONTHLY_CARRYOVER')).toBeUndefined();

      // 下一周期消耗 1,000 点 -> 必须优先扣减结转桶（余 1,500），第 2 月新月赠桶满额 15,000 未动
      await app.creditCenter.creditService.consumeDirect(mActive.ownerCtx, {
        points: 1_000,
        costCnyMicros: 0,
        meterKey: 'test.ac05.priority',
        idempotencyKey: `ac05_c3_${IdFactory.trace()}`,
      });
      const afterConsumeBuckets = await app.creditCenter.creditQueryPort.listBuckets(mActive.ownerCtx, {
        status: 'ACTIVE',
        page: 1,
        pageSize: 20,
      });
      const carryAfterConsume = afterConsumeBuckets.items.find((b) => b.id === carryBucket!.id);
      expect(carryAfterConsume!.remainingPoints).toBe(1_500);

      // 原订单发起 STANDARD_REVOKE 退款 -> 结转桶因继承 sourceRefId 一并被回收
      await quoteApp.subscriptionCenter!.refundService.confirmRefund(adminCtx, {
        ...await standardQuote(mActive.tenantId, ordActive.id),
        reason: 'AC-05 退款连带回收结转桶',
        idempotencyKey: `ac05_rfd_${IdFactory.trace()}`,
      });
      const afterRefundBuckets = await app.creditCenter.creditQueryPort.listBuckets(mActive.ownerCtx, {
        page: 1,
        pageSize: 20,
      });
      const carryAfterRefund = afterRefundBuckets.items.find((b) => b.id === carryBucket!.id);
      expect(carryAfterRefund!.status).toBe('REVOKED');
      expect(carryAfterRefund!.remainingPoints).toBe(0);

      // 3. 补充(P2)：验证 TRIAL 体验包到期不结转，以及 LITE 结转桶在 T+63d 到期后绝不二次结转
      const mTrialNoCarry = await createFreshMerchant('ac05_trial_nocarry');
      const { order: ordTrial } = await app.subscriptionCenter!.orderService.createPurchaseOrder(
        mTrialNoCarry.ownerCtx,
        {
          skuCode: 'TRIAL_PACK_990',
          idempotencyKey: `ac05_trial_${IdFactory.trace()}`,
        },
      );
      await payOrderViaMockWechat(mTrialNoCarry.ownerCtx, ordTrial.id);

      const mNoDoubleCarry = await createFreshMerchant('ac05_no_double_carry');
      const { order: ordDouble } = await app.subscriptionCenter!.orderService.createPurchaseOrder(
        mNoDoubleCarry.ownerCtx,
        {
          skuCode: 'PLAN_LITE',
          billingCycle: 'QUARTERLY',
          idempotencyKey: `ac05_dbl_${IdFactory.trace()}`,
        },
      );
      await payOrderViaMockWechat(mNoDoubleCarry.ownerCtx, ordDouble.id);
      // 第 1 月消耗 10,000 余 5,000 -> T+32d 结转 2,500 点
      await app.creditCenter.creditService.consumeDirect(mNoDoubleCarry.ownerCtx, {
        points: 10_000,
        costCnyMicros: 0,
        meterKey: 'test.ac05.double_carry',
        idempotencyKey: `ac05_dc1_${IdFactory.trace()}`,
      });

      // T+32d：TRIAL 过期、mNoDoubleCarry 第 1 月过期并发放第 2 月 15,000 点 + 结转 2,500 点
      tenantIds.push(mTrialNoCarry.tenantId, mNoDoubleCarry.tenantId);
      await app.creditCenter.creditService.expireTenantBuckets(mTrialNoCarry.tenantId, IdFactory.trace(), tMonth2);
      await app.creditCenter.creditService.expireTenantBuckets(mNoDoubleCarry.tenantId, IdFactory.trace(), tMonth2);
      await lifecycleJobs.runLifecycleExpiryJob({ now: tMonth2, tenantIds });
      await lifecycleJobs.runMonthlyGrantJob({ now: tMonth2, tenantIds });
      await lifecycleJobs.runCreditCarryoverJob({ now: tMonth2, tenantIds });

      // TRIAL 绝不产生结转桶
      const trialBuckets = await app.creditCenter.creditQueryPort.listBuckets(mTrialNoCarry.ownerCtx, {
        page: 1,
        pageSize: 20,
      });
      expect(trialBuckets.items.find((b) => b.sourceType === 'PLAN_MONTHLY_CARRYOVER')).toBeUndefined();

      // T+63d：第 1 次结转桶（2,500 点未消耗）与第 2 月月赠桶（15,000 点未消耗）均到期
      const tMonth3 = new Date(Date.now() + 63 * 86_400_000);
      await app.creditCenter.creditService.expireTenantBuckets(mNoDoubleCarry.tenantId, IdFactory.trace(), tMonth3);
      await lifecycleJobs.runMonthlyGrantJob({ now: tMonth3, tenantIds });
      await lifecycleJobs.runCreditCarryoverJob({ now: tMonth3, tenantIds });

      const doubleCarryBuckets = await app.creditCenter.creditQueryPort.listBuckets(mNoDoubleCarry.ownerCtx, {
        page: 1,
        pageSize: 30,
      });
      const allCarryovers = doubleCarryBuckets.items.filter((b) => b.sourceType === 'PLAN_MONTHLY_CARRYOVER');
      // 只有 2 个结转桶：第 1 个 2,500 点已 EXPIRED（未触发二次结转 1,250 点），第 2 个 7,500 点来自第 2 月原始月赠桶
      expect(allCarryovers).toHaveLength(2);
      const expiredCarry = allCarryovers.find((b) => b.totalPoints === 2_500);
      const activeCarry = allCarryovers.find((b) => b.totalPoints === 7_500);
      expect(expiredCarry?.status).toBe('EXPIRED');
      expect(activeCarry?.status).toBe('ACTIVE');
      expect(allCarryovers.find((b) => b.totalPoints === 1_250)).toBeUndefined();
    });

    it('AC-06: PRO 拥有 5 店 12 子账号降级至 LITE 全无损不冻结，TRIAL 门店不限量', async () => {
      const mPro = await createFreshMerchant('ac06_pro_downgrade');
      const { order: oPro } = await app.subscriptionCenter!.orderService.createPurchaseOrder(mPro.ownerCtx, {
        skuCode: 'PLAN_PRO',
        billingCycle: 'MONTHLY',
        idempotencyKey: `ac06_pro_${IdFactory.trace()}`,
      });
      await payOrderViaMockWechat(mPro.ownerCtx, oPro.id);

      // 创建额外 4 家门店（共 5 家）与 12 名子账号
      await withTenantTransaction(dbHandle.db, mPro.tenantId, async (tx) => {
        for (let i = 2; i <= 5; i++) {
          await storeRepository.create(tx, {
            id: IdFactory.store(),
            tenantId: mPro.tenantId,
            name: `测试门店${i}`,
          });
        }
        for (let i = 1; i <= 12; i++) {
          await userRepository.createSubAccount(tx, {
            id: IdFactory.user(),
            tenantId: mPro.tenantId,
            storeId: mPro.primaryStoreId as import('@lingshu/shared').StoreId,
            mobile: nextMobile(),
            displayName: `员工${i}`,
            passwordHash: 'hash',
            role: 'store_operator',
          });
        }
      });

      // 预约降级至 LITE 并提前续费 LITE 月付锁定生效切换
      await app.subscriptionCenter!.orderService.scheduleDowngrade(mPro.ownerCtx, {
        targetPlanCode: 'LITE',
      });
      const { order: oRenewLite } = await app.subscriptionCenter!.orderService.createRenewalOrder(mPro.ownerCtx, {
        targetPlanCode: 'LITE',
        billingCycle: 'MONTHLY',
        idempotencyKey: `ac06_renew_lite_${IdFactory.trace()}`,
      });
      await payOrderViaMockWechat(mPro.ownerCtx, oRenewLite.id);

      // 推进时间至生效日，触发 downgrade_switch
      const tSwitch = new Date(Date.now() + 35 * 86_400_000);
      await lifecycleJobs.runDowngradeSwitchJob({ now: tSwitch, tenantIds: [mPro.tenantId] });

      const viewAfter = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(mPro.tenantId);
      expect(viewAfter.subscription.planCode).toBe('LITE');
      expect(viewAfter.subscription.status).toBe('ACTIVE');
      expect(viewAfter.quota.freeStorageGb).toBe(20);
      expect(viewAfter.quota.cloudConcurrencyLimit).toBe(3);
      expect(viewAfter.quota.creditPackDiscountBps).toBe(10_000);
      // 降级无损：5 家门店与 12 名子账号全部保持 ACTIVE
      expect(viewAfter.usage.activeStores).toBe(5);
      expect(viewAfter.usage.activeSubAccounts).toBe(12);

      // TRIAL 可创建第 4 家店
      const mTrial = await createFreshMerchant('ac06_trial_unlimited');
      const { order: oTrial } = await app.subscriptionCenter!.orderService.createPurchaseOrder(mTrial.ownerCtx, {
        skuCode: 'TRIAL_PACK_990',
        idempotencyKey: `ac06_trial_${IdFactory.trace()}`,
      });
      await payOrderViaMockWechat(mTrial.ownerCtx, oTrial.id);

      // 已有 1 家总店，再建 3 家成功
      const tenantQuery = createTenantQueryPort(createPgTenantStore(dbHandle.db));
      const pgStoreDataStore = createPgStoreDataStore(dbHandle.db, {
        tenantQuery,
        storeMember: {
          countNonOwnerByStore: async () => 0,
          listNonOwnerIdsByStore: async () => [],
          reassignOwnerStoreIfMatched: async () => undefined,
          countStoreMembersMap: async () => new Map(),
        },
      });
      await pgStoreDataStore.createStoreAtomic(mTrial.tenantId, { name: '体验分店2' });
      await pgStoreDataStore.createStoreAtomic(mTrial.tenantId, { name: '体验分店3' });
      await expect(pgStoreDataStore.createStoreAtomic(mTrial.tenantId, { name: '体验分店4' })).resolves.toMatchObject({ status: 'ACTIVE' });
    });

    it('AC-01 补充：校验 tenants 表快照与 telecom_ledger 物理隔离存在', async () => {
      const m = await createFreshMerchant('ac07_isolation');
      const tenant = await withTenantTransaction(dbHandle.db, m.tenantId, (tx) =>
        tenantRepository.findById(tx, m.tenantId),
      );
      expect(tenant).not.toBeNull();
      const snap = tenant!.entitlementsSnapshot as Record<string, unknown>;
      expect(snap.freeStorageGb).toBe(2);
      expect('maxStorageGb' in snap).toBe(false);

      const tables = await dbHandle.pool.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('subscription_addons', 'subscription_credit_carryovers', 'telecom_ledger')`,
      );
      const names = tables.rows.map((r: { table_name: string }) => r.table_name);
      expect(names).not.toContain('subscription_addons');
      expect(names).toContain('subscription_credit_carryovers');
      expect(names).toContain('telecom_ledger');
    });
  },
);
