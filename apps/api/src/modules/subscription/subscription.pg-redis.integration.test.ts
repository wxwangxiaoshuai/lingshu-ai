import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  authRepository,
  createDbPool,
  storeRepository,
  tenantRepository,
  userRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { buildApp } from '../../app.js';
import { loadEnv, type ApiEnv } from '../../config/env.js';
import { seedCatalogAndPricing } from '../catalog-pricing/catalog-pricing.seed.js';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL ?? process.env.REDIS_URL;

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
  ORDER_TIMEOUT_SWEEP_INTERVAL_MS: '0',
  SUBSCRIPTION_LIFECYCLE_SWEEP_INTERVAL_MS: '0',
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

describe('984 架构边界与 SQL 迁移静态约束验收 (AC-10, BR-13)', () => {
  const moduleDir = resolve(import.meta.dirname);
  const migrationPath = resolve(
    import.meta.dirname,
    '../../../../../packages/db/migrations/0010_subscription_lifecycle_and_entitlements.sql',
  );

  it('0010 迁移脚本零物理外键 DDL、全表中文 COMMENT 且开启 FORCE RLS', () => {
    const sql = readFileSync(migrationPath, 'utf8');
    expect(sql).not.toMatch(/\bFOREIGN\s+KEY\b/i);
    expect(sql).not.toMatch(/\bREFERENCES\b/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS subscription_credit_schedules/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS subscription_refund_records/i);
    expect(sql).toMatch(/COMMENT ON TABLE subscription_credit_schedules/i);
    expect(sql).toMatch(/COMMENT ON TABLE subscription_refund_records/i);
    expect(sql).toMatch(/FORCE ROW LEVEL SECURITY/i);
    expect(sql).toMatch(/TRIAL_PACK_990/);
  });

  it('modules/subscription 生产源码零 console.log 且严禁跨表直查 tenants/stores/users/orders', () => {
    const files = readdirSync(moduleDir, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const rel of files) {
      const content = readFileSync(join(moduleDir, rel), 'utf8');
      expect(content, `${rel} 禁止使用 console.log`).not.toMatch(/\bconsole\.log\b/);
      expect(content, `${rel} 禁止直接查询底层非订阅表`).not.toMatch(/\b(tenantRepository|storeRepository|userRepository|orderRepository)\b/);
    }
  });
});

describe.skipIf(!testDbUrl || !testRedisUrl)(
  '984 订阅生命周期、商业履约与权益中心 PG + Redis 真库全链路验收 (AC-01 ~ AC-10)',
  () => {
    let dbHandle: DbPoolHandle;
    let redisHandle: RedisHandle;
    let app: FastifyInstance;
    let adminUserId: UserId;
    let mobileSeq = Math.floor(Date.now() % 1_000_000);

    function nextMobile(): string {
      mobileSeq += 1;
      return `139${String(mobileSeq).padStart(8, '0')}`;
    }

    async function createFreshMerchant(tag: string) {
      const reg = await authRepository.registerMerchantAtomic(dbHandle.db, {
        mobile: nextMobile(),
        passwordHash: 'test_hash_only',
        companyName: `984测试企业_${tag}_${IdFactory.trace().slice(-6)}`,
        displayName: '测试老板',
        industry: 'retail',
      });
      return {
        tenantId: reg.tenant.id as TenantId,
        ownerId: reg.user.id as UserId,
        primaryStoreId: reg.store.id,
        ownerCtx: makeOwnerCtx(reg.tenant.id as TenantId, reg.user.id as UserId),
      };
    }

    /** 走真实 994 发起微信 Mock 支付并触发已支付回调完成履约（若 0 元单已直通 PAID 则直接返回） */
    async function payOrderViaMockWechat(
      ownerCtx: TenantContext,
      orderId: import('@lingshu/shared').OrderId,
    ) {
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
      return app.orderCenter.orderService.syncOrderStatus(ownerCtx, orderId, { force: true });
    }

    beforeAll(async () => {
      const logger = createLogger('test-984', 'silent');
      dbHandle = createDbPool({ connectionString: testDbUrl!, applicationName: 'test-984', logger });
      redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
      app = await buildApp({ env: PG_INT_ENV, db: dbHandle, redis: redisHandle });
      await app.ready();
      app.orderCenter.mockWechatState!.syncRefundTerminal = true;

      const admin = await authRepository.upsertPlatformAdmin(dbHandle.db, {
        mobile: '18800009840',
        displayName: '984平台管理员',
        passwordHash: 'test_admin_hash',
      });
      adminUserId = admin.id as UserId;

      await seedCatalogAndPricing(dbHandle.db, logger);
    }, 30_000);

    afterAll(async () => {
      await app?.close();
      await redisHandle?.close();
      await dbHandle?.close();
    });

    it('AC-01: 新注册商家跳过 9.9 元直购 GROWTH 年付，即时发第 1 期+年付赠分并生成 11 期计划，重放幂等', async () => {
      const m = await createFreshMerchant('ac01');
      const { order } = await app.subscriptionCenter!.orderService.createPurchaseOrder(m.ownerCtx, {
        skuCode: 'PLAN_GROWTH',
        billingCycle: 'YEARLY',
        idempotencyKey: `ac01_buy_${m.tenantId}`,
      });
      expect(order.bizType).toBe('PLAN_PURCHASE');

      const settled = await payOrderViaMockWechat(m.ownerCtx, order.id);
      expect(settled.order.paymentStatus).toBe('PAID');
      expect(settled.order.fulfillmentStatus).toBe('SUCCEEDED');

      // 验证订阅态、租户快照与 11 条待发月度计划
      const view = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId);
      expect(view.subscription.status).toBe('ACTIVE');
      expect(view.subscription.planCode).toBe('GROWTH');
      expect(view.subscription.billingCycle).toBe('YEARLY');
      expect(view.quota.maxStores).toBe(3);
      expect(view.quota.maxSubAccounts).toBe(10);
      expect(view.quota.maxStorageGb).toBe(100);
      expect(view.pendingCreditScheduleCount).toBe(11);

      // 验证 tenants.status 与 entitlements_snapshot 同步落库且 kybStatus 仍 UNSUBMITTED
      const tenantRow = await withTenantTransaction(dbHandle.db, m.tenantId, (tx) =>
        tenantRepository.findById(tx, m.tenantId),
      );
      expect(tenantRow?.status).toBe('ACTIVE');
      expect(tenantRow?.kybStatus).toBe('UNSUBMITTED');
      expect(tenantRow?.entitlementsSnapshot).toMatchObject({
        planCode: 'GROWTH',
        maxStores: 3,
        maxSubAccounts: 10,
        canExecuteActiveAiTasks: true,
      });

      // 验证 995 即时入账 45,000（第1期）+ 45,000（年付赠分）= 90,000
      const creditSummary = await app.creditCenter.creditQueryPort.getAccountSummary(m.ownerCtx);
      expect(creditSummary.availablePoints).toBe(90_000);
    });

    it('AC-02: INACTIVE/TRIAL 禁止买加油包与 Add-on；9.9 元体验包免 KYB 开通且 30 天到期直转冻结', async () => {
      const m = await createFreshMerchant('ac02');

      // 1. INACTIVE 态买加油包与 Add-on 被 403 SUBSCRIPTION_NOT_ACTIVE 拦截
      await expect(
        app.subscriptionCenter!.orderService.createPurchaseOrder(m.ownerCtx, {
          skuCode: 'CREDIT_PACK_100',
          idempotencyKey: `ac02_cp1_${m.tenantId}`,
        }),
      ).rejects.toMatchObject({ code: 'SUBSCRIPTION_NOT_ACTIVE', httpStatus: 403 });

      await expect(
        app.subscriptionCenter!.orderService.createAddonOrder(m.ownerCtx, {
          addonSkuCode: 'ADDON_EXTRA_STORE',
          quantity: 1,
          idempotencyKey: `ac02_add1_${m.tenantId}`,
        }),
      ).rejects.toMatchObject({ code: 'SUBSCRIPTION_NOT_ACTIVE', httpStatus: 403 });

      // 2. 免 KYB 购买 TRIAL_PACK_990
      const { order: trialOrder } = await app.subscriptionCenter!.orderService.createPurchaseOrder(m.ownerCtx, {
        skuCode: 'TRIAL_PACK_990',
        idempotencyKey: `ac02_trial_${m.tenantId}`,
      });
      await payOrderViaMockWechat(m.ownerCtx, trialOrder.id);

      const view = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId);
      expect(view.subscription.status).toBe('TRIAL');
      expect(view.subscription.planCode).toBe('TRIAL');
      const creditSummary = await app.creditCenter.creditQueryPort.getAccountSummary(m.ownerCtx);
      expect(creditSummary.availablePoints).toBe(5_000);

      // 3. TRIAL 态仍禁止买加油包与 Add-on
      await expect(
        app.subscriptionCenter!.orderService.createPurchaseOrder(m.ownerCtx, {
          skuCode: 'CREDIT_PACK_100',
          idempotencyKey: `ac02_cp2_${m.tenantId}`,
        }),
      ).rejects.toMatchObject({ code: 'SUBSCRIPTION_NOT_ACTIVE', httpStatus: 403 });

      // 4. 推进至 31 天后执行到期守护任务：不进 GRACE_PERIOD，直转 FROZEN_READONLY
      const after31Days = new Date(Date.now() + 31 * 86_400_000);
      await app.subscriptionCenter!.lifecycleJobs.runLifecycleExpiryJob(after31Days);
      const frozenView = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(
        m.tenantId,
        after31Days,
      );
      expect(frozenView.subscription.status).toBe('FROZEN_READONLY');
    });

    it('AC-03: 途中升级支持同周期年付赠分差额、短升长周期（同步顺延 Add-on）及拦截长变短', async () => {
      // 场景 A：STARTER 年付同周期升级 GROWTH 年付
      const mA = await createFreshMerchant('ac03a');
      const { order: buyA } = await app.subscriptionCenter!.orderService.createPurchaseOrder(mA.ownerCtx, {
        skuCode: 'PLAN_STARTER',
        billingCycle: 'YEARLY',
        idempotencyKey: `ac03a_buy_${mA.tenantId}`,
      });
      await payOrderViaMockWechat(mA.ownerCtx, buyA.id);
      const beforeViewA = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(mA.tenantId);
      const beforeCreditA = await app.creditCenter.creditQueryPort.getAccountSummary(mA.ownerCtx);
      expect(beforeCreditA.availablePoints).toBe(30_000); // 15k + 15k

      const { order: upgOrderA } = await app.subscriptionCenter!.orderService.createUpgradeOrder(mA.ownerCtx, {
        targetSkuCode: 'PLAN_GROWTH',
        targetBillingCycle: 'YEARLY',
        idempotencyKey: `ac03a_upg_${mA.tenantId}`,
      });
      await payOrderViaMockWechat(mA.ownerCtx, upgOrderA.id);
      const afterViewA = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(mA.tenantId);
      expect(afterViewA.subscription.planCode).toBe('GROWTH');
      expect(afterViewA.subscription.currentPeriodEnd).toBe(beforeViewA.subscription.currentPeriodEnd);
      const afterCreditA = await app.creditCenter.creditQueryPort.getAccountSummary(mA.ownerCtx);
      // 补发了当月差额 + 年付额外赠分差额
      expect(afterCreditA.availablePoints).toBeGreaterThan(beforeCreditA.availablePoints + 30_000);

      // 场景 C：长周期变短周期被 409 拒绝
      await expect(
        app.subscriptionCenter!.orderService.previewUpgrade(mA.ownerCtx, {
          targetSkuCode: 'PLAN_GROWTH',
          targetBillingCycle: 'MONTHLY',
        }),
      ).rejects.toMatchObject({ code: 'SUBSCRIPTION_UPGRADE_NOT_ALLOWED', httpStatus: 409 });

      // 场景 B：STARTER 月付 + 1 份 Add-on 短升长至 GROWTH 年付
      const mB = await createFreshMerchant('ac03b');
      const { order: buyB } = await app.subscriptionCenter!.orderService.createPurchaseOrder(mB.ownerCtx, {
        skuCode: 'PLAN_STARTER',
        billingCycle: 'MONTHLY',
        idempotencyKey: `ac03b_buy_${mB.tenantId}`,
      });
      await payOrderViaMockWechat(mB.ownerCtx, buyB.id);
      const { order: addB } = await app.subscriptionCenter!.orderService.createAddonOrder(mB.ownerCtx, {
        addonSkuCode: 'ADDON_EXTRA_STORE',
        quantity: 1,
        idempotencyKey: `ac03b_add_${mB.tenantId}`,
      });
      await payOrderViaMockWechat(mB.ownerCtx, addB.id);

      const { order: upgOrderB } = await app.subscriptionCenter!.orderService.createUpgradeOrder(mB.ownerCtx, {
        targetSkuCode: 'PLAN_GROWTH',
        targetBillingCycle: 'YEARLY',
        idempotencyKey: `ac03b_upg_${mB.tenantId}`,
      });
      await payOrderViaMockWechat(mB.ownerCtx, upgOrderB.id);

      const afterViewB = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(mB.tenantId);
      expect(afterViewB.subscription.planCode).toBe('GROWTH');
      expect(afterViewB.subscription.billingCycle).toBe('YEARLY');
      expect(afterViewB.pendingCreditScheduleCount).toBe(11);
      // Co-termination：Add-on 到期日同步顺延至新 12 个月到期日
      expect(afterViewB.activeAddons[0]!.expiresAt).toBe(afterViewB.subscription.currentPeriodEnd);
    });

    it('AC-04 & AC-05 & P0-3/P0-4: Add-on 合单续费与移除预警 + 预约降级提前续费到期自动倒序冻结超额门店与非老板子账号', async () => {
      const m = await createFreshMerchant('ac0405');
      // 开通 GROWTH 月付（3 门店 / 10 非老板子账号）
      const { order: buy } = await app.subscriptionCenter!.orderService.createPurchaseOrder(m.ownerCtx, {
        skuCode: 'PLAN_GROWTH',
        billingCycle: 'MONTHLY',
        idempotencyKey: `ac04_buy_${m.tenantId}`,
      });
      await payOrderViaMockWechat(m.ownerCtx, buy.id);

      // 增购 1 份 ADDON_EXTRA_STORE（+1 门店 / +2 子账号 -> 4 门店 / 12 子账号）
      const { order: addOrder } = await app.subscriptionCenter!.orderService.createAddonOrder(m.ownerCtx, {
        addonSkuCode: 'ADDON_EXTRA_STORE',
        quantity: 1,
        idempotencyKey: `ac04_add_${m.tenantId}`,
      });
      await payOrderViaMockWechat(m.ownerCtx, addOrder.id);

      const viewAfterAdd = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId);
      expect(viewAfterAdd.quota.maxStores).toBe(4);
      expect(viewAfterAdd.quota.maxSubAccounts).toBe(12);
      expect(viewAfterAdd.activeAddons[0]!.expiresAt).toBe(viewAfterAdd.subscription.currentPeriodEnd);

      // 创建 2 家分店（共 3 家活跃门店 S1/S2/S3）与 4 名非老板子账号（U1~U4）
      await withTenantTransaction(dbHandle.db, m.tenantId, async (tx) => {
        const s2 = await storeRepository.create(tx, {
          id: IdFactory.store(),
          tenantId: m.tenantId,
          name: '分店S2',
          status: 'ACTIVE',
        });
        await new Promise((r) => setTimeout(r, 15));
        await storeRepository.create(tx, {
          id: IdFactory.store(),
          tenantId: m.tenantId,
          name: '分店S3',
          status: 'ACTIVE',
        });
        for (let i = 1; i <= 4; i++) {
          await new Promise((r) => setTimeout(r, 10));
          await userRepository.createSubAccount(tx, {
            id: IdFactory.user(),
            tenantId: m.tenantId,
            storeId: s2.id as import('@lingshu/shared').StoreId,
            mobile: nextMobile(),
            displayName: `子账号U${i}`,
            passwordHash: 'hash',
            role: 'store_operator',
          });
        }
      });

      // 预约降级至 STARTER（1 门店 / 3 非老板子账号）
      const dgRes = await app.subscriptionCenter!.orderService.scheduleDowngrade(m.ownerCtx, {
        targetPlanCode: 'STARTER',
      });
      expect(dgRes.status).toBe('PENDING_DOWNGRADE');
      expect(dgRes.pendingPlanCode).toBe('STARTER');

      // 提前续费 STARTER 且移除 Add-on：报价返回超额预警（3 门店 > 1, 4 子账号 > 3），但不阻断下单
      const renewPreview = await app.subscriptionCenter!.orderService.previewRenewal(m.ownerCtx, {
        targetPlanCode: 'STARTER',
        billingCycle: 'MONTHLY',
        retainedAddonIds: [],
      });
      expect(renewPreview.warning.excessStores).toBe(2);
      expect(renewPreview.warning.excessSubAccounts).toBe(1); // 4 非老板子账号 - 3 = 1（不含老板！）

      const { order: renewOrder } = await app.subscriptionCenter!.orderService.createRenewalOrder(m.ownerCtx, {
        targetPlanCode: 'STARTER',
        billingCycle: 'MONTHLY',
        retainedAddonIds: [],
        idempotencyKey: `ac05_renew_${m.tenantId}`,
      });
      await payOrderViaMockWechat(m.ownerCtx, renewOrder.id);

      // P0-4：提前续费低配当下保持 GROWTH 高配不变，且写入 pendingEffectiveAt = oldPeriodEnd
      const midView = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId);
      expect(midView.subscription.status).toBe('PENDING_DOWNGRADE');
      expect(midView.subscription.planCode).toBe('GROWTH');
      expect(midView.subscription.pendingEffectiveAt).toBe(viewAfterAdd.subscription.currentPeriodEnd);

      // 推进至原周期到期日 + 1 秒：先到期 Add-on，再触发预约降级切换
      const switchTime = new Date(new Date(viewAfterAdd.subscription.currentPeriodEnd!).getTime() + 1000);
      await app.subscriptionCenter!.lifecycleJobs.runLifecycleExpiryJob(switchTime);
      const swRes = await app.subscriptionCenter!.lifecycleJobs.runDowngradeSwitchJob(switchTime);
      expect(swRes.switchedCount).toBeGreaterThanOrEqual(1);

      const finalView = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(
        m.tenantId,
        switchTime,
      );
      expect(finalView.subscription.status).toBe('ACTIVE');
      expect(finalView.subscription.planCode).toBe('STARTER');
      expect(finalView.usage.activeStores).toBe(1); // 仅保留最早总店 S1
      expect(finalView.usage.activeSubAccounts).toBe(3); // 保留最早 3 名非老板子账号，老板不受影响
    });

    it('AC-06 & AC-07 & P0-1 & P1-1: 策略试算、裸退款拦截、退款后 Redis 立即生效、Add-on 超限硬阻断与客诉折让旁路', async () => {
      const m = await createFreshMerchant('ac0607');
      const adminCtx = makeAdminCtx(adminUserId);

      // 先开通 STARTER 月付
      const { order: planOrder } = await app.subscriptionCenter!.orderService.createPurchaseOrder(m.ownerCtx, {
        skuCode: 'PLAN_STARTER',
        billingCycle: 'MONTHLY',
        idempotencyKey: `ac06_plan_${m.tenantId}`,
      });
      await payOrderViaMockWechat(m.ownerCtx, planOrder.id);

      // P1-1：绕过 984 直调 994 裸退款接口必须被 beforeRefundCreate 拦截
      await expect(
        app.orderCenter.refundService.createRefund(adminCtx, {
          orderId: planOrder.id,
          amountMicros: 10_000_000,
          reason: '绕过门禁测试',
          idempotencyKey: `bypass_${m.tenantId}`,
        }),
      ).rejects.toMatchObject({ code: 'REFUND_NOT_ALLOWED', httpStatus: 400 });

      // ① 购买加油包 10,000 点，消费 4,000 点（先消耗低 priority，这里直接消费 15,000 + 4,000 = 19,000 消耗到加油包 4,000）
      const { order: packOrder } = await app.subscriptionCenter!.orderService.createPurchaseOrder(m.ownerCtx, {
        skuCode: 'CREDIT_PACK_100',
        idempotencyKey: `ac06_pack_${m.tenantId}`,
      });
      await payOrderViaMockWechat(m.ownerCtx, packOrder.id);

      await app.creditCenter.creditService.consumeDirect(m.ownerCtx, {
        points: 19_000,
        meterKey: 'geo.probe',
        idempotencyKey: `ac06_consume_${m.tenantId}`,
        costCnyMicros: 1_000,
      });

      // 加油包剩余 6,000/10,000 -> 最大可退 60% = 60,000,000 微元
      const packPreview = await app.subscriptionCenter!.refundService.previewRefund(adminCtx, {
        orderId: packOrder.id,
        refundMode: 'STANDARD_REVOKE',
      });
      expect(packPreview.allowed).toBe(true);
      expect(packPreview.maxRefundableMicros).toBe(60_000_000);

      // 发起加油包退款（Mock 微信退款默认同步 SUCCEEDED）
      const packRefund = await app.subscriptionCenter!.refundService.createRefund(adminCtx, {
        orderId: packOrder.id,
        refundMode: 'STANDARD_REVOKE',
        amountMicros: 60_000_000,
        reason: '客户申请退回剩余加油包',
        idempotencyKey: `ac06_ref_pack_${m.tenantId}`,
      });
      expect(packRefund.refund.status).toBe('SUCCEEDED');

      // P0-1：PG 与 Redis 积分余额同时立即归零，绝不穿仓
      const creditAfterPackRefund = await app.creditCenter.creditQueryPort.getAccountSummary(m.ownerCtx);
      expect(creditAfterPackRefund.availablePoints).toBe(0);
      const redisSnap = await app.creditCenter.creditGate.getSnapshot(m.tenantId);
      expect(redisSnap?.available).toBe(0);

      // ③ Add-on 超限前置硬阻断
      const { order: addOrder } = await app.subscriptionCenter!.orderService.createAddonOrder(m.ownerCtx, {
        addonSkuCode: 'ADDON_EXTRA_STORE',
        quantity: 1,
        idempotencyKey: `ac06_add_${m.tenantId}`,
      });
      await payOrderViaMockWechat(m.ownerCtx, addOrder.id);
      await withTenantTransaction(dbHandle.db, m.tenantId, (tx) =>
        storeRepository.create(tx, {
          id: IdFactory.store(),
          tenantId: m.tenantId,
          name: '第二家门店',
          status: 'ACTIVE',
        }),
      );

      const addPreview = await app.subscriptionCenter!.refundService.previewRefund(adminCtx, {
        orderId: addOrder.id,
        refundMode: 'STANDARD_REVOKE',
      });
      expect(addPreview.blocked).toBe(true);
      expect(addPreview.blockReasons[0]).toMatchObject({ resource: 'stores', excessCount: 1 });

      await expect(
        app.subscriptionCenter!.refundService.createRefund(adminCtx, {
          orderId: addOrder.id,
          refundMode: 'STANDARD_REVOKE',
          amountMicros: 10_000_000,
          reason: '强退Add-on测试',
          idempotencyKey: `ac06_ref_add_${m.tenantId}`,
        }),
      ).rejects.toMatchObject({ code: 'SUBSCRIPTION_REFUND_BLOCKED', httpStatus: 409 });

      // AC-07：GOODWILL_ALLOWANCE 客诉折让只退钱不回滚任何权益
      const gwRefund = await app.subscriptionCenter!.refundService.createRefund(adminCtx, {
        orderId: planOrder.id,
        refundMode: 'GOODWILL_ALLOWANCE',
        amountMicros: 20_000_000,
        reason: '客诉安抚折让20元',
        idempotencyKey: `ac07_gw_${m.tenantId}`,
      });
      expect(gwRefund.refund.status).toBe('SUCCEEDED');
      const viewAfterGw = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId);
      expect(viewAfterGw.subscription.status).toBe('ACTIVE');
      expect(viewAfterGw.activeAddons).toHaveLength(1);
    });

    it('AC-08 & AC-09: 管理端 B2B 线下开通/延期幂等 + 按月发分与宽限/冻结/冷归档守护任务幂等', async () => {
      const m = await createFreshMerchant('ac0809');
      const adminCtx = makeAdminCtx(adminUserId);

      // AC-09：线下对公开通 FLAGSHIP 季付 + 重复提交相同幂等键
      const act1 = await app.subscriptionCenter!.manualService.manualActivate(adminCtx, m.tenantId, {
        skuCode: 'PLAN_FLAGSHIP',
        billingCycle: 'QUARTERLY',
        addons: [{ skuCode: 'ADDON_EXTRA_STORE', quantity: 1 }],
        offlinePaymentRef: 'BANK_SLIP_20261205_01',
        reason: '大客户对公转账首开',
        idempotencyKey: `ac09_act_${m.tenantId}`,
      });
      expect(act1.idempotentHit).toBe(false);
      expect(act1.subscription.status).toBe('ACTIVE');
      expect(act1.subscription.planCode).toBe('FLAGSHIP');

      const act2 = await app.subscriptionCenter!.manualService.manualActivate(adminCtx, m.tenantId, {
        skuCode: 'PLAN_FLAGSHIP',
        billingCycle: 'QUARTERLY',
        addons: [{ skuCode: 'ADDON_EXTRA_STORE', quantity: 1 }],
        offlinePaymentRef: 'BANK_SLIP_20261205_01',
        reason: '大客户对公转账首开',
        idempotencyKey: `ac09_act_${m.tenantId}`,
      });
      expect(act2.idempotentHit).toBe(true);

      // 仅发了 1 次第 1 期 150,000 积分
      const credit1 = await app.creditCenter.creditQueryPort.getAccountSummary(m.ownerCtx);
      expect(credit1.availablePoints).toBe(150_000);

      // AC-08：推进 35 天连续两次执行按月发分守护任务 -> 仅发放第 2 期 150,000，重放零双发
      const month2Time = new Date(Date.now() + 35 * 86_400_000);
      await app.subscriptionCenter!.lifecycleJobs.runMonthlyGrantJob(month2Time);
      await app.subscriptionCenter!.lifecycleJobs.runMonthlyGrantJob(month2Time);
      const credit2 = await app.creditCenter.creditQueryPort.getAccountSummary(m.ownerCtx);
      expect(credit2.availablePoints).toBe(300_000);

      // AC-09：人工延期 30 天（同步顺延 Add-on）
      const beforeExt = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId);
      const ext = await app.subscriptionCenter!.manualService.manualExtend(adminCtx, m.tenantId, {
        extendDays: 30,
        reason: '活动赠期30天',
        idempotencyKey: `ac09_ext_${m.tenantId}`,
      });
      expect(ext.idempotentHit).toBe(false);
      const afterExt = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId);
      expect(new Date(afterExt.subscription.currentPeriodEnd!).getTime()).toBe(
        new Date(beforeExt.subscription.currentPeriodEnd!).getTime() + 30 * 86_400_000,
      );
      expect(afterExt.activeAddons[0]!.expiresAt).toBe(afterExt.subscription.currentPeriodEnd);

      // AC-08：宽限 -> 冻结 -> 90 天冷归档全流转 + 幂等
      const afterEnd = new Date(new Date(afterExt.subscription.currentPeriodEnd!).getTime() + 1000);
      await app.subscriptionCenter!.lifecycleJobs.runLifecycleExpiryJob(afterEnd);
      const graceView = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId, afterEnd);
      expect(graceView.subscription.status).toBe('GRACE_PERIOD');

      const afterGrace = new Date(afterEnd.getTime() + 8 * 86_400_000);
      await app.subscriptionCenter!.lifecycleJobs.runLifecycleExpiryJob(afterGrace);
      const frozenView = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId, afterGrace);
      expect(frozenView.subscription.status).toBe('FROZEN_READONLY');

      const after90Days = new Date(afterGrace.getTime() + 91 * 86_400_000);
      await app.subscriptionCenter!.lifecycleJobs.runLifecycleExpiryJob(after90Days);
      await app.subscriptionCenter!.lifecycleJobs.runLifecycleExpiryJob(after90Days);
      const archivedView = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId, after90Days);
      expect(archivedView.subscription.status).toBe('ARCHIVED');

      // 清理避免影响后续平台统计
      await withPlatformAdminTransaction(dbHandle.db, async () => undefined);
    });

    it('代码评审复核回归 (P1-1, P1-2, P2-2): Add-on 保留月标价防续费资损、提前续费禁升档、同周期升级退款还原未发计划基数', async () => {
      const m = await createFreshMerchant('cr_fix');
      const adminCtx = makeAdminCtx(adminUserId);

      // 开通 STARTER 年付
      const { order: buyOrder } = await app.subscriptionCenter!.orderService.createPurchaseOrder(m.ownerCtx, {
        skuCode: 'PLAN_STARTER',
        billingCycle: 'YEARLY',
        idempotencyKey: `cr_buy_${m.tenantId}`,
      });
      await payOrderViaMockWechat(m.ownerCtx, buyOrder.id);

      // P1-2：提前续费传更高档位 GROWTH 必须返回 409 SUBSCRIPTION_UPGRADE_NOT_ALLOWED
      await expect(
        app.subscriptionCenter!.orderService.previewRenewal(m.ownerCtx, {
          targetPlanCode: 'GROWTH',
          billingCycle: 'MONTHLY',
        }),
      ).rejects.toMatchObject({ code: 'SUBSCRIPTION_UPGRADE_NOT_ALLOWED', httpStatus: 409 });

      // P1-1：增购 Add-on 后 unitPriceMicros 必须固化为商品月标价 99_000_000（而非首期折算价），且续费 1 个月 Add-on 实付为 99_000_000
      const { order: addOrder } = await app.subscriptionCenter!.orderService.createAddonOrder(m.ownerCtx, {
        addonSkuCode: 'ADDON_EXTRA_STORE',
        quantity: 1,
        idempotencyKey: `cr_add_${m.tenantId}`,
      });
      await payOrderViaMockWechat(m.ownerCtx, addOrder.id);
      const viewWithAddon = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId);
      expect(viewWithAddon.activeAddons[0]!.unitPriceMicros).toBe(99_000_000);

      const renewPreview = await app.subscriptionCenter!.orderService.previewRenewal(m.ownerCtx, {
        targetPlanCode: 'STARTER',
        billingCycle: 'MONTHLY',
      });
      const renewAddonLine = renewPreview.lineItems.find((l) => l.skuType === 'ADDON');
      expect(renewAddonLine?.payAmountMicros).toBe(99_000_000);

      // P2-2：同周期年付升级至 GROWTH 后再执行 STANDARD_REVOKE 退款，应还原为 STARTER 且下月计划基数恢复为 15,000
      const { order: upgOrder } = await app.subscriptionCenter!.orderService.createUpgradeOrder(m.ownerCtx, {
        targetSkuCode: 'PLAN_GROWTH',
        targetBillingCycle: 'YEARLY',
        idempotencyKey: `cr_upg_${m.tenantId}`,
      });
      await payOrderViaMockWechat(m.ownerCtx, upgOrder.id);

      const upgPreview = await app.subscriptionCenter!.refundService.previewRefund(adminCtx, {
        orderId: upgOrder.id,
        refundMode: 'STANDARD_REVOKE',
      });
      expect(upgPreview.allowed).toBe(true);
      await app.subscriptionCenter!.refundService.createRefund(adminCtx, {
        orderId: upgOrder.id,
        refundMode: 'STANDARD_REVOKE',
        amountMicros: Math.min(10_000_000, upgPreview.maxRefundableMicros),
        reason: '同周期升级退款回滚验证',
        idempotencyKey: `cr_ref_upg_${m.tenantId}`,
      });

      const afterRefundView = await app.subscriptionCenter!.entitlementSync.getCurrentSubscriptionView(m.tenantId);
      expect(afterRefundView.subscription.planCode).toBe('STARTER');

      // 推进 35 天执行按月发分，验证第 2 期发放的是还原后的 STARTER 15,000 点而非 GROWTH 45,000 点
      const creditBeforeMonth2 = await app.creditCenter.creditQueryPort.getAccountSummary(m.ownerCtx);
      const month2Time = new Date(Date.now() + 35 * 86_400_000);
      await app.subscriptionCenter!.lifecycleJobs.runMonthlyGrantJob(month2Time);
      const creditAfterMonth2 = await app.creditCenter.creditQueryPort.getAccountSummary(m.ownerCtx);
      expect(creditAfterMonth2.availablePoints - creditBeforeMonth2.availablePoints).toBe(15_000);
    });
  },
);
