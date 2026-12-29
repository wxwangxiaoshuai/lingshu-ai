import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { DEFAULT_CATALOG_SKUS, DEFAULT_PRICING_METERS } from '@lingshu/billing';
import {
  authRepository,
  createDbPool,
  tenantRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { buildApp } from '../../app.js';
import { loadEnv, type ApiEnv } from '../../config/env.js';
import { seedCatalogAndPricing } from './catalog-pricing.seed.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, type BatchWalkSerialLock } from '../../../test/helpers/batch-walk-serial-lock.js';
import { withPlatformSql } from '../../../test/helpers/credit-batch-walk-fixture.js';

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

function makeCtx(
  tenantId: TenantId,
  userId?: UserId,
  entitlements?: TenantContext['entitlements'],
): TenantContext {
  return {
    traceId: IdFactory.trace(),
    tenantId,
    userId: userId ?? IdFactory.user(),
    role: 'tenant_owner',
    entitlements,
  };
}

describe('985 架构边界与 SQL 静态约束验收 (AC-10, AC-11, NFR-03, NFR-05)', () => {
  const moduleDir = resolve(import.meta.dirname);
  const migrationPath = resolve(
    import.meta.dirname,
    '../../../../../packages/db/migrations/0009_catalog_pricing_metering.sql',
  );

  it('AC-11 & NFR-05: 985 生产源码零导入 modules/order 与 subscriptions，且零 console.log', () => {
    const coreDomainDir = resolve(import.meta.dirname, '../../../../../packages/core-domains/src/catalog-pricing');
    const scanDirs = [moduleDir, coreDomainDir];
    const allFiles: Array<{ readonly dir: string; readonly rel: string }> = [];
    for (const dir of scanDirs) {
      for (const rel of readdirSync(dir, { recursive: true })
        .map(String)
        .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
        allFiles.push({ dir, rel });
      }
    }

    expect(allFiles.length).toBeGreaterThanOrEqual(8);
    for (const { dir, rel } of allFiles) {
      const content = readFileSync(join(dir, rel), 'utf8');
      expect(content, `${rel} 禁止导入 modules/order`).not.toMatch(/modules\/order|\.\.\/order/);
      expect(content, `${rel} 禁止引用 subscriptions 表`).not.toMatch(/\bsubscriptions\b/);
      expect(content, `${rel} 禁止使用 console.log`).not.toMatch(/\bconsole\.log\b/);
    }
  });

  it('AC-10: 0009 迁移脚本显式清除 pricing_rate_cards，零物理外键 DDL，全表带中文 COMMENT', () => {
    const sql = readFileSync(migrationPath, 'utf8');
    expect(sql).toMatch(/DROP TABLE IF EXISTS pricing_rate_cards/i);
    expect(sql).not.toMatch(/\bFOREIGN\s+KEY\b/i);
    expect(sql).not.toMatch(/\bREFERENCES\b/i);
    expect(sql).toMatch(/uq_catalog_skus_active_plan_code/);
    expect(sql).toMatch(/COMMENT ON TABLE catalog_skus/i);
    expect(sql).toMatch(/COMMENT ON TABLE catalog_sku_versions/i);
    expect(sql).toMatch(/COMMENT ON TABLE pricing_meters/i);
    expect(sql).toMatch(/COMMENT ON TABLE pricing_meter_versions/i);
  });
});

describe('985 商品目录、计价引擎与用量计量中心 PG + Redis 真机全链路验收 (AC-01, AC-06 ~ AC-13)',
  () => {
    let dbHandle: DbPoolHandle;
    let redisHandle: RedisHandle;
    let app: FastifyInstance;
    let serial: BatchWalkSerialLock;
    const createdTenants: TenantId[] = [];
    const adminCtx = { traceId: IdFactory.trace(), actorId: IdFactory.user() };

    async function cleanupCreatedTenants() {
      if (createdTenants.length === 0) return;
      const tables = [
        'credit_ledger_allocations',
        'credit_ledger',
        'credit_holds',
        'credit_buckets',
        'credit_accounts',
        'stores',
        'users',
      ];
      await withPlatformSql(dbHandle, async (query) => {
        for (const tenantId of createdTenants) {
          for (const table of tables) {
            await query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
          }
          await query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
        }
      });
      for (const tenantId of createdTenants) {
        await redisHandle.client.del(RedisKeys.creditAvail(tenantId));
      }
    }

    const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
      serial = await acquireBatchWalkSerialLock(testRedisUrl!);
      const logger = createLogger('catalog-pricing-pg-test', 'silent');
      dbHandle = createDbPool({ connectionString: testDbUrl!, applicationName: 'catalog-985-test', logger });
      await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
      redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
      await assertTestPing(await redisHandle.ping(), 'Redis');
      app = await buildApp({ env: PG_INT_ENV, db: dbHandle, redis: redisHandle });
    });
    beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

    afterAll(async () => {
      try {
        await cleanupCreatedTenants();
      } finally {
        await serial?.release();
        await app?.close();
        await redisHandle?.close();
        await dbHandle?.close();
      }
    });

    it('AC-10 & AC-01 & AC-09: 幂等 Seed、版本化更新与 Redis 缓存主动失效', async () => {
      const logger = createLogger('catalog-seed-test', 'silent');
      const first = await seedCatalogAndPricing(dbHandle.db, logger);
      const second = await seedCatalogAndPricing(dbHandle.db, logger);
      expect(first.insertedSkus + first.upgradedSkus + first.skippedSkus).toBe(DEFAULT_CATALOG_SKUS.length);
      // 使用当前 SSOT 目录校验每个计费项都进入幂等播种。
      expect(first.insertedMeters + first.skippedMeters).toBe(DEFAULT_PRICING_METERS.length);
      expect(second.insertedSkus).toBe(0);
      expect(second.upgradedSkus).toBe(0);
      expect(second.insertedMeters).toBe(0);

      const { catalogService } = app.catalogPricingCenter!;
      // AC-02 / NFR-04：商家端目录查询对 PLAN_ENTERPRISE 严格脱敏，且禁止自助试算
      const pubSkus = await catalogService.listPublicActiveSkus();
      expect(pubSkus).toHaveLength(7);
      expect(JSON.stringify(pubSkus)).not.toContain('1999000000');
      const entPub = pubSkus.find((s) => s.skuCode === 'PLAN_ENTERPRISE');
      expect(entPub?.purchaseChannel).toBe('CONTACT_SALES');
      expect(entPub?.basePriceMicros).toBeNull();
      expect(entPub?.cycleDiscounts).toEqual({});
      await expect(
        catalogService.quotePrice({ quoteType: 'CYCLE', skuCode: 'PLAN_ENTERPRISE', cycle: 'MONTHLY' }),
      ).rejects.toMatchObject({ code: 'CATALOG_CONTACT_SALES_ONLY', httpStatus: 403 });

      // 首次读取回填 Redis 缓存
      const before = await catalogService.getActiveSkuByCode('PLAN_PRO');
      const cachedRaw = await redisHandle.client.get(RedisKeys.catalogSku('PLAN_PRO'));
      expect(cachedRaw).not.toBeNull();
      const ttl = await redisHandle.client.ttl(RedisKeys.catalogSku('PLAN_PRO'));
      expect(ttl).toBeGreaterThan(0);

      // 管理端调价（AC-01 & AC-09）
      const prevVersion = before.version;
      const updated = await catalogService.updateSkuAdmin(adminCtx, 'PLAN_PRO', {
        basePriceMicros: 699_000_000,
        cycleDiscounts: { quarterlyDiscountBps: 8_500, yearlyDiscountBps: 8_000, yearlyBonusMonths: 1 },
        changeNote: 'AC-01 调价测试',
      });
      expect(updated.version).toBe(prevVersion + 1);
      // 写后主动失效 Redis 缓存
      expect(await redisHandle.client.get(RedisKeys.catalogSku('PLAN_PRO'))).toBeNull();
      // 紧随其后查询立即拿到新版本
      const after = await catalogService.getActiveSkuByCode('PLAN_PRO');
      expect(after.version).toBe(prevVersion + 1);
      expect(after.basePriceMicros).toBe(699_000_000);
      // 历史快照不可变追溯
      const oldSnap = await catalogService.getSkuVersionSnapshot('PLAN_PRO', prevVersion);
      expect(oldSnap.snapshot.basePriceMicros).toBe(before.basePriceMicros);

      // 第三次 Seed 严禁覆盖管理端已修改的价格
      const third = await seedCatalogAndPricing(dbHandle.db, logger);
      expect(third.insertedSkus).toBe(0);
      const afterSeed = await catalogService.getActiveSkuByCode('PLAN_PRO');
      expect(afterSeed.basePriceMicros).toBe(699_000_000);
      // 恢复 PLAN_PRO 基准价以免影响后续套件
      await catalogService.updateSkuAdmin(adminCtx, 'PLAN_PRO', {
        basePriceMicros: before.basePriceMicros,
        cycleDiscounts: before.cycleDiscounts,
        changeNote: '恢复测试前基准价',
      });
    });

    it('AC-12 & AC-13: 同 planCode 唯一 ACTIVE 冲突拦截与 0 元体验包/资格规则快照', async () => {
      const { catalogService } = app.catalogPricingCenter!;
      const dupCode = `PLAN_PRO_DUP_${Date.now()}`;
      await expect(
        catalogService.createSkuAdmin(adminCtx, {
          skuCode: dupCode,
          skuType: 'PLAN',
          planCode: 'PRO',
          purchaseChannel: 'SELF_SERVE',
          displayName: '重复全能版',
          description: '',
          highlight: false,
          sortOrder: 99,
          status: 'ACTIVE',
          basePriceMicros: 599_000_000,
          cycleDiscounts: {},
          payload: {},
          changeNote: '冲突测试',
        }),
      ).rejects.toMatchObject({ code: 'CATALOG_PLAN_ACTIVE_CONFLICT', httpStatus: 409 });

      const updatedTrial = await catalogService.updateSkuAdmin(adminCtx, 'TRIAL_PACK_990', {
        basePriceMicros: 0,
        eligibilityRule: { maxDaysSinceRegistration: 15, maxPurchasesPerTenant: 1, requireNeverPaid: true },
        changeNote: 'AC-13 0元体验包',
      });
      expect(updatedTrial.basePriceMicros).toBe(0);
      const quote = await catalogService.quotePrice({
        quoteType: 'CYCLE',
        skuCode: 'TRIAL_PACK_990',
        cycle: 'MONTHLY',
      });
      expect(quote.quoteType === 'CYCLE' && quote.payAmountMicros).toBe(0);

      // 清理临时测试记录（如有）
      await dbHandle.pool.query('DELETE FROM catalog_sku_versions WHERE sku_code = $1', [dupCode]);
      await dbHandle.pool.query('DELETE FROM catalog_skus WHERE sku_code = $1', [dupCode]);
    });

    it('AC-07, AC-08, AC-11, F-02, F-03: MeteringService 两阶段锁费率、零用量转释放、超预估补扣与直扣幂等', async () => {
      const mobile = `139${String(Date.now()).slice(-8)}`;
      const reg = await authRepository.registerMerchantAtomic(dbHandle.db, {
        mobile,
        passwordHash: 'test-hash',
        companyName: `985计量测试租户_${Date.now()}`,
        industry: 'general',
        displayName: '测试老板',
      });
      const tenantId = reg.tenant.id as TenantId;
      createdTenants.push(tenantId);
      const userId = reg.user.id as UserId;
      // 适配 976 CHG-04 全局算力门禁：新注册租户默认 INACTIVE，先置为 ACTIVE 再执行计量测试
      await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        tenantRepository.updateStatusAndEntitlements(tx, tenantId, {
          status: 'ACTIVE',
          entitlementsSnapshot: { planCode: 'ENTERPRISE' },
        }),
      );
      const ctxNoEnt = makeCtx(tenantId, userId);
      const ctxWithEnt = makeCtx(tenantId, userId, { planCode: 'ENTERPRISE' });

      const { creditService } = app.creditCenter;
      const { pricingService, meteringService } = app.catalogPricingCenter!;

      // 给租户充 1,000 点付费桶（单点价值 10,000 微元）
      const grantRes = await creditService.grantCredits(ctxNoEnt, {
        points: 1_000,
        bucketCategory: 'TOPUP',
        priority: 30,
        unitValueMicros: 10_000,
        sourceDomain: 'test_985',
        sourceType: 'TOPUP',
        sourceRefId: `ref_${Date.now()}`,
        idempotencyKey: `grant_${Date.now()}`,
      });
      await grantRes.afterCommit();

      // 1. AC-07：创建独立测试 meter，Hold 锁 v1 -> 涨价至 v2 -> 按 v1 结算
      const meterKey = `llm.test_985_${Date.now()}`;
      await pricingService.createMeterAdmin(adminCtx, {
        meterKey,
        displayName: '985测试模型',
        mode: 'LLM_TOKEN',
        status: 'ACTIVE',
        costConfig: {
          mode: 'LLM_TOKEN',
          inputUncachedPricePerMillionMicros: 2_000_000,
          inputCachedPricePerMillionMicros: 40_000,
          cacheWritePricePerMillionMicros: 0,
          outputPricePerMillionMicros: 8_000_000,
        },
        chargeConfig: {
          strategy: 'COST_MARKUP',
          markupBps: 25_000,
          pointFaceValueMicros: 10_000,
          offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
          cacheBenefitMode: 'PASS_THROUGH',
        },
        freeOnFailure: true,
        planDiscountBps: { ENTERPRISE: 10_000 },
        changeNote: 'v1',
      });

      const holdIdem = `hold_${Date.now()}`;
      const hold1 = await meteringService.estimateAndHold(ctxWithEnt, {
        meterKey,
        estimatedUsage: { mode: 'LLM_TOKEN', inputUncachedTokens: 10_000, outputTokens: 2_000 },
        idempotencyKey: holdIdem,
      });
      // 幂等重放返回同一 holdId
      const hold1Replay = await meteringService.estimateAndHold(ctxWithEnt, {
        meterKey,
        estimatedUsage: { mode: 'LLM_TOKEN', inputUncachedTokens: 10_000, outputTokens: 2_000 },
        idempotencyKey: holdIdem,
      });
      expect(hold1Replay.holdId).toBe(hold1.holdId);
      expect(hold1Replay.replayed).toBe(true);

      // 中途将倍率翻倍至 50_000 bps (5x)
      await pricingService.updateMeterAdmin(adminCtx, meterKey, {
        chargeConfig: {
          strategy: 'COST_MARKUP',
          markupBps: 50_000,
          pointFaceValueMicros: 10_000,
          offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
          cacheBenefitMode: 'PASS_THROUGH',
        },
        changeNote: 'v2 翻倍涨价',
      });

      // settleCommit 严格按 v1 快照结算：10k*2 + 2k*8 = 36_000 微元 -> *2.5 / 10_000 = 9 点
      const committed = await meteringService.settleCommit(ctxWithEnt, {
        holdId: hold1.holdId,
        actualUsage: { mode: 'LLM_TOKEN', inputUncachedTokens: 10_000, outputTokens: 2_000 },
        occurredAt: new Date('2026-01-07T10:00:00+08:00'),
      });
      expect(committed.settledMode).toBe('COMMITTED');
      expect(committed.rateCardVersion).toBe(1);
      expect(committed.actualPoints).toBe(9);
      expect(committed.costCnyMicros).toBe(36_000);
      expect(committed.revenueCnyMicros).toBe(90_000);

      // P1-1：已 COMMITTED 终态 Hold 用全零用量重放 settleCommit 必须抛 409 冲突
      await expect(
        meteringService.settleCommit(ctxWithEnt, {
          holdId: hold1.holdId,
          actualUsage: { mode: 'LLM_TOKEN', inputUncachedTokens: 0, outputTokens: 0 },
        }),
      ).rejects.toMatchObject({ code: 'BILLING_IDEMPOTENCY_CONFLICT', httpStatus: 409 });

      // AC-08 超预估补扣 + F-02 缺省 occurredAt 确定性重放（此时 meterKey 已涨价至 v2=5x）
      const holdOver = await meteringService.estimateAndHold(ctxNoEnt, {
        meterKey,
        estimatedUsage: { mode: 'LLM_TOKEN', inputUncachedTokens: 5_000, outputTokens: 0 }, // v2 预估 5 点
        idempotencyKey: `hold_over_${Date.now()}`,
      });
      const overCommit1 = await meteringService.settleCommit(ctxNoEnt, {
        holdId: holdOver.holdId,
        actualUsage: { mode: 'LLM_TOKEN', inputUncachedTokens: 20_000, outputTokens: 0 }, // v2 实耗 20 点 > 预估 5 点
      });
      expect(overCommit1.settledMode).toBe('COMMITTED');
      expect(overCommit1.actualPoints).toBe(20);
      expect(overCommit1.actualPoints).toBeGreaterThan(holdOver.estimatedPoints);
      // 省略 occurredAt 再次重放，因兜底取 hold.createdAt 保持确定性幂等返回
      const overCommitReplay = await meteringService.settleCommit(ctxNoEnt, {
        holdId: holdOver.holdId,
        actualUsage: { mode: 'LLM_TOKEN', inputUncachedTokens: 20_000, outputTokens: 0 },
      });
      expect(overCommitReplay.replayed).toBe(true);
      expect(overCommitReplay.ledgerId).toBe(overCommit1.ledgerId);

      // 2. AC-08：零用量转释放
      const holdZero = await meteringService.estimateAndHold(ctxNoEnt, {
        meterKey,
        estimatedUsage: { mode: 'LLM_TOKEN', inputUncachedTokens: 5_000, outputTokens: 1_000 },
        idempotencyKey: `hold_zero_${Date.now()}`,
      });
      const zeroSettled = await meteringService.settleCommit(ctxNoEnt, {
        holdId: holdZero.holdId,
        actualUsage: { mode: 'LLM_TOKEN', inputUncachedTokens: 0, outputTokens: 0 },
      });
      expect(zeroSettled.settledMode).toBe('RELEASED_ZERO_USAGE');
      expect(zeroSettled.actualPoints).toBe(0);

      // 3. AC-08：失败免扣释放 & F-03 freeOnFailure=false 拦截 / forceCancel / 终态幂等重放
      const noFreeKey = `flat.no_free_${Date.now()}`;
      await pricingService.createMeterAdmin(adminCtx, {
        meterKey: noFreeKey,
        displayName: '禁止失败免扣测试项',
        mode: 'FLAT_UNIT',
        status: 'ACTIVE',
        costConfig: { mode: 'FLAT_UNIT', unitName: '次', unitStep: 1, roundingMode: 'CEIL', unitCostMicros: 10_000 },
        chargeConfig: { strategy: 'FIXED_POINTS', pointsPerUnit: 4 },
        freeOnFailure: false,
        planDiscountBps: {},
        changeNote: 'F-03 测试',
      });
      const holdNoFree = await meteringService.estimateAndHold(ctxNoEnt, {
        meterKey: noFreeKey,
        estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
        idempotencyKey: `hold_nofree_${Date.now()}`,
      });
      await expect(
        meteringService.releaseHold(ctxNoEnt, { holdId: holdNoFree.holdId, failureReason: 'TIMEOUT' }),
      ).rejects.toMatchObject({ code: 'METERING_HOLD_RELEASE_NOT_ALLOWED', httpStatus: 409 });

      const forceRel = await meteringService.releaseHold(ctxNoEnt, {
        holdId: holdNoFree.holdId,
        failureReason: 'USER_CANCEL',
        forceCancel: true,
      });
      expect(forceRel.status).toBe('RELEASED');
      // 终态后再次不带 forceCancel 重放，透传 995 幂等返回不误拦
      const terminalReplay = await meteringService.releaseHold(ctxNoEnt, {
        holdId: holdNoFree.holdId,
        failureReason: 'TIMEOUT',
      });
      expect(terminalReplay.replayed).toBe(true);
      await dbHandle.pool.query('DELETE FROM pricing_meter_versions WHERE meter_key = $1', [noFreeKey]);
      await dbHandle.pool.query('DELETE FROM pricing_meters WHERE meter_key = $1', [noFreeKey]);

      // 4. AC-08：轻量同步直扣 + 幂等重放
      const directIdem = `direct_${Date.now()}`;
      const d1 = await meteringService.meterAndConsume(ctxNoEnt, {
        meterKey: 'geo.probe',
        actualUsage: { mode: 'FLAT_UNIT', quantity: 1 },
        idempotencyKey: directIdem,
      });
      expect(d1.consumedPoints).toBe(5);
      expect(d1.costCnyMicros).toBe(15_000);
      const d2 = await meteringService.meterAndConsume(ctxNoEnt, {
        meterKey: 'geo.probe',
        actualUsage: { mode: 'FLAT_UNIT', quantity: 1 },
        idempotencyKey: directIdem,
      });
      expect(d2.replayed).toBe(true);
      expect(d2.ledgerId).toBe(d1.ledgerId);

      // 5. AC-07：新增 3 条业务扩展点位计量规则（kb.ingest / storage.overage / agent.temp_hire）Hold + Commit 验证
      for (const [mKey, qty, expectedPts] of [
        ['kb.ingest', 3, 9], // 978 起 kb.ingest 为 3 点/页，3 页应扣 9 点
        ['storage.overage', 2, 20],
        ['agent.temp_hire', 1, 20],
      ] as const) {
        const h = await meteringService.estimateAndHold(ctxNoEnt, {
          meterKey: mKey,
          estimatedUsage: { mode: 'FLAT_UNIT', quantity: qty },
          idempotencyKey: `ext_hold_${mKey}_${Date.now()}`,
        });
        const c = await meteringService.settleCommit(ctxNoEnt, {
          holdId: h.holdId,
          actualUsage: { mode: 'FLAT_UNIT', quantity: qty },
        });
        expect(c.settledMode).toBe('COMMITTED');
        expect(c.actualPoints).toBe(expectedPts);
      }

      // 清理临时测试规则
      await dbHandle.pool.query('DELETE FROM pricing_meter_versions WHERE meter_key = $1', [meterKey]);
      await dbHandle.pool.query('DELETE FROM pricing_meters WHERE meter_key = $1', [meterKey]);
    });

    it('965 AC-01/AC-02/AC-04: 大基数单价（10 元 / 15 万次）与 PLATFORM_ABSORBED 真机全链路及聚合 0 分正成本释放', async () => {
      const mobile = `138${String(Date.now()).slice(-8)}`;
      const reg = await authRepository.registerMerchantAtomic(dbHandle.db, {
        mobile,
        passwordHash: 'test-hash',
        companyName: `965计量测试租户_${Date.now()}`,
        industry: 'general',
        displayName: '测试老板',
      });
      const tenantId = reg.tenant.id as TenantId;
      createdTenants.push(tenantId);
      const userId = reg.user.id as UserId;
      const absorbedKey = `mod.guard_absorbed_${Date.now()}`;
      try {
        await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
          tenantRepository.updateStatusAndEntitlements(tx, tenantId, {
            status: 'ACTIVE',
            entitlementsSnapshot: { planCode: 'ENTERPRISE' },
          }),
        );
        const ctxNoEnt = makeCtx(tenantId, userId);
        const { creditService } = app.creditCenter;
        const { pricingService, meteringService } = app.catalogPricingCenter!;
        const grantRes = await creditService.grantCredits(ctxNoEnt, {
          points: 100,
          bucketCategory: 'TOPUP',
          priority: 30,
          unitValueMicros: 10_000,
          sourceDomain: 'test_965',
          sourceType: 'TOPUP',
          sourceRefId: `ref_965_${Date.now()}`,
          idempotencyKey: `grant_965_${Date.now()}`,
        });
        await grantRes.afterCommit();

        const createdAbsorbed = await pricingService.createMeterAdmin(adminCtx, {
          meterKey: absorbedKey,
          displayName: '敏感词审核（平台承担测试）',
          mode: 'FLAT_UNIT',
          status: 'ACTIVE',
          costConfig: {
            mode: 'FLAT_UNIT',
            unitName: '次',
            unitStep: 1,
            roundingMode: 'CEIL',
            priceBasisUnits: 150_000,
            unitCostMicros: 10_000_000,
          },
          chargeConfig: { strategy: 'PLATFORM_ABSORBED' },
          freeOnFailure: true,
          planDiscountBps: {},
          changeNote: '965 真机集成验证',
        });
        expect(createdAbsorbed.costConfig.mode === 'FLAT_UNIT' && createdAbsorbed.costConfig.priceBasisUnits).toBe(150_000);
        expect(createdAbsorbed.chargeConfig.strategy).toBe('PLATFORM_ABSORBED');

        const loadedAbsorbed = await pricingService.getActiveMeterByKey(absorbedKey);
        expect(loadedAbsorbed.chargeConfig.strategy).toBe('PLATFORM_ABSORBED');

        const simAbsorbed = await pricingService.simulateMarginAdmin({
          meterKey: absorbedKey,
          sampleUsage: { mode: 'FLAT_UNIT', quantity: 1 },
          revenuePerPointMicros: 10_000,
          minGrossMarginBps: 5_000,
        });
        expect(simAbsorbed.isPlatformAbsorbed).toBe(true);
        expect(simAbsorbed.belowThreshold).toBe(false);
        expect(simAbsorbed.peak.points).toBe(0);
        expect(simAbsorbed.peak.costCnyMicros).toBe(67);

        await expect(
          meteringService.estimateAndHold(ctxNoEnt, {
            meterKey: absorbedKey,
            estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
            idempotencyKey: `hold_abs_${Date.now()}`,
          }),
        ).rejects.toMatchObject({ httpStatus: 422 });

        await expect(
          meteringService.meterAndConsume(ctxNoEnt, {
            meterKey: absorbedKey,
            actualUsage: { mode: 'FLAT_UNIT', quantity: 1 },
            idempotencyKey: `direct_abs_${Date.now()}`,
          }),
        ).rejects.toMatchObject({ httpStatus: 422 });

        // 复合聚合业务全子调用均为 PLATFORM_ABSORBED（0 分但有 67 微元成本）时放行零分释放并保留真实 COGS
        const parentHold = await meteringService.estimateAndHold(ctxNoEnt, {
          meterKey: 'kb.ingest',
          estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
          idempotencyKey: `agg_parent_abs_${Date.now()}`,
        });
        const aggSettled = await meteringService.settleAggregatedCommit(ctxNoEnt, {
          holdId: parentHold.holdId,
          actualPoints: 0,
          costCnyMicros: 67,
          breakdown: [
            {
              invocationId: 'minv_965_test',
              modelKey: absorbedKey,
              capabilityFamily: 'moderation.check',
              points: 0,
              costCnyMicros: 67,
            },
          ],
        });
        expect(aggSettled.settledMode).toBe('RELEASED_ZERO_USAGE');
        expect(aggSettled.actualPoints).toBe(0);
        expect(aggSettled.costCnyMicros).toBe(67);
      } finally {
        await dbHandle.pool.query('DELETE FROM pricing_meter_versions WHERE meter_key = $1', [absorbedKey]);
        await dbHandle.pool.query('DELETE FROM pricing_meters WHERE meter_key = $1', [absorbedKey]);
        await dbHandle.pool.query('DELETE FROM credit_ledger_allocations WHERE tenant_id = $1', [tenantId]).catch(() => undefined);
        await dbHandle.pool.query('DELETE FROM credit_ledger_entries WHERE tenant_id = $1', [tenantId]).catch(() => undefined);
        await dbHandle.pool.query('DELETE FROM credit_holds WHERE tenant_id = $1', [tenantId]).catch(() => undefined);
        await dbHandle.pool.query('DELETE FROM credit_buckets WHERE tenant_id = $1', [tenantId]).catch(() => undefined);
        await dbHandle.pool.query('DELETE FROM credit_accounts WHERE tenant_id = $1', [tenantId]).catch(() => undefined);
        await dbHandle.pool.query('DELETE FROM stores WHERE tenant_id = $1', [tenantId]).catch(() => undefined);
        await dbHandle.pool.query('DELETE FROM users WHERE tenant_id = $1', [tenantId]).catch(() => undefined);
        await dbHandle.pool.query('DELETE FROM tenants WHERE id = $1', [tenantId]).catch(() => undefined);
        await redisHandle.client.del(RedisKeys.pricingMeter(absorbedKey)).catch(() => undefined);
        await redisHandle.client.del(RedisKeys.creditAvail(tenantId)).catch(() => undefined);
      }
    });
  },
);
