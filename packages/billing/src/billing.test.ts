import { describe, expect, it } from 'vitest';
import { createLogger, IdFactory, type TenantContext } from '@lingshu/shared';
import {
  assertValidSubscriptionTransition,
  calculateCoterminatedAddonPriceMicros,
  calculateCyclePriceMicros,
  calculateUpgradeProration,
  createBillingService,
  createInMemoryHoldAdapter,
  planBucketDeductions,
  type BillingLedgerPort,
} from './index.js';

describe('@lingshu/billing 领域纯函数与防穿仓服务', () => {
  it('四档套餐周期折扣与升级补差应精确无浮点漂移', () => {
    // 启航版年付 8 折：299 * 12 * 0.8 = 2870.4 元 = 2,870,400,000 微元
    expect(calculateCyclePriceMicros('STARTER', 'YEARLY')).toBe(2_870_400_000);

    // 月中剩余 15 天从 STARTER 升 GROWTH
    const proration = calculateUpgradeProration({
      fromPlan: 'STARTER',
      toPlan: 'GROWTH',
      cycle: 'MONTHLY',
      remainingDays: 15,
      totalDays: 30,
    });
    expect(proration.payDeltaMicros).toBe(200_000_000); // (699 - 299) / 2 = 200 元
    expect(proration.bonusGrantPoints).toBe(15_000); // (45000 - 15000) / 2

    // Add-on 同日对齐折算（剩余 10 天 / 30 天）
    expect(
      calculateCoterminatedAddonPriceMicros({
        monthlyUnitPriceMicros: 99_000_000,
        quantity: 2,
        remainingDays: 10,
      }),
    ).toBe(66_000_000);
  });

  it('订阅状态机应拦截非法流转', () => {
    expect(() => assertValidSubscriptionTransition('UNVERIFIED', 'KYB_TRIAL')).not.toThrow();
    expect(() => assertValidSubscriptionTransition('UNVERIFIED', 'ACTIVE')).toThrow('不允许的订阅状态流转');
  });

  it('多 Bucket 扣减应严格按优先级与先到期先扣执行，并支持私域 -50 缓冲', () => {
    const now = new Date('2026-12-01T00:00:00Z');
    const b1 = IdFactory.bucket();
    const b2 = IdFactory.bucket();
    const b3 = IdFactory.bucket();

    const plan = planBucketDeductions({
      now,
      requiredPoints: 120,
      buckets: [
        { id: b3, bucketType: 'TOPUP_PACK', priority: 3, remainingPoints: 500, expiresAt: null },
        { id: b2, bucketType: 'MONTHLY_GRANT', priority: 2, remainingPoints: 80, expiresAt: new Date('2026-12-31T00:00:00Z') },
        { id: b1, bucketType: 'TRIAL_GIFT', priority: 1, remainingPoints: 50, expiresAt: new Date('2026-12-10T00:00:00Z') },
      ],
    });
    expect(plan.deductions).toEqual([
      { bucketId: b1, deductedPoints: 50 },
      { bucketId: b2, deductedPoints: 70 },
    ]);

    // 余额 10 点，私域基础客服允许透支 30 点（<= 50）
    const overdraft = planBucketDeductions({
      now,
      requiredPoints: 40,
      allowOverdraft: true,
      buckets: [{ id: b1, bucketType: 'MONTHLY_GRANT', priority: 2, remainingPoints: 10, expiresAt: null }],
    });
    expect(overdraft.overdraftUsed).toBe(30);
  });

  it('预冻结 Hold / Commit / 幂等重放应防止并发穿仓', async () => {
    const tenantId = IdFactory.tenant();
    const ctx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId,
      userId: IdFactory.user(),
      role: 'tenant_owner',
    };

    const holdPort = createInMemoryHoldAdapter();
    await holdPort.seedAvailableBalance(tenantId, 100);

    const idemSet = new Set<string>();
    const ledgerPort: BillingLedgerPort = {
      async findLedgerByIdempotencyKey(_t, key) {
        return idemSet.has(key) ? { id: `ldg_${key}` } : null;
      },
      async listCreditBuckets() {
        return [];
      },
      async recordCreditLedger(entry) {
        idemSet.add(entry.idempotencyKey);
        return { ledgerId: `ldg_${entry.idempotencyKey}`, balanceAfterPoints: 60 };
      },
      async recordTelecomLedger() {
        return { ledgerId: 't_1', balanceAfterMicros: 0 };
      },
    };

    const billing = createBillingService({ holdPort, ledgerPort, logger: createLogger('test', 'silent') });
    const h1 = await billing.reserveCredits(ctx, { estimatedPoints: 60 });
    expect(h1.availableAfterHold).toBe(40);

    // 并发第二个 50 点请求应被防穿仓拦截
    await expect(billing.reserveCredits(ctx, { estimatedPoints: 50 })).rejects.toThrow('算力积分不足');

    // 实际只用了 40 点，结算应退回 20 点（可用余额变为 60）
    const s1 = await billing.settleCredits(ctx, {
      holdId: h1.holdId,
      meterKey: 'llm.deepseek-chat',
      actualPoints: 40,
      costCnyMicros: 80_000,
      revenueCnyMicros: 400_000,
    });
    expect(s1.skipped).toBe(false);
    expect(await holdPort.getAvailableBalance(tenantId)).toBe(60);

    // 重放同一 holdId 结算应命中幂等跳过
    const s2 = await billing.settleCredits(ctx, {
      holdId: h1.holdId,
      meterKey: 'llm.deepseek-chat',
      actualPoints: 40,
      costCnyMicros: 80_000,
      revenueCnyMicros: 400_000,
    });
    expect(s2.skipped).toBe(true);
  });
});
