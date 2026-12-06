import { describe, expect, it } from 'vitest';
import { IdFactory, type BucketId } from '@lingshu/shared';
import {
  assertValidSubscriptionTransition,
  calculateUpgradeProration,
  computeSignedNetAvailable,
  createInMemoryCreditGateAdapter,
  planBucketDeductions,
  planConsumptionRefund,
  planSourceRevoke,
  verifyAccountInvariants,
  type CreditBucketForPlan,
} from './index.js';

function makeBucket(overrides: Partial<CreditBucketForPlan> & { id?: BucketId }): CreditBucketForPlan {
  const total = overrides.totalPoints ?? 100;
  return {
    id: overrides.id ?? IdFactory.bucket(),
    bucketCategory: overrides.bucketCategory ?? 'SUBSCRIPTION',
    priority: overrides.priority ?? 2,
    totalPoints: total,
    remainingPoints: overrides.remainingPoints ?? total,
    status: overrides.status ?? 'ACTIVE',
    expiresAt: overrides.expiresAt === undefined ? null : overrides.expiresAt,
    refundable: overrides.refundable ?? true,
    unitValueMicros: overrides.unitValueMicros ?? 1000,
    createdAt: overrides.createdAt ?? new Date('2026-12-01T00:00:00Z'),
  };
}

describe('@lingshu/billing 订阅状态机、补差算价与独立积分中心纯领域引擎', () => {
  it('订阅状态机应拦截非法跃迁并放行合法生命周期流转', () => {
    expect(() => assertValidSubscriptionTransition('INACTIVE', 'TRIAL')).not.toThrow();
    expect(() => assertValidSubscriptionTransition('INACTIVE', 'ACTIVE')).not.toThrow();
    expect(() => assertValidSubscriptionTransition('TRIAL', 'ACTIVE')).not.toThrow();
    expect(() => assertValidSubscriptionTransition('TRIAL', 'GRACE_PERIOD')).toThrow('不允许的订阅状态流转');
    expect(() => assertValidSubscriptionTransition('ARCHIVED', 'ACTIVE')).toThrow('不允许的订阅状态流转');
  });

  it('月付升级补差应严格使用整数微元计算且零浮点误差', () => {
    const proration = calculateUpgradeProration({
      fromPlan: 'LITE',
      toPlan: 'PRO',
      cycle: 'MONTHLY',
      remainingDays: 15,
      totalDays: 30,
    });
    // (599 - 199) * 15 / 30 = 200 元；(55000 - 15000) * 15 / 30 = 20000 点
    expect(proration.payDeltaMicros).toBe(200_000_000);
    expect(proration.bonusGrantPoints).toBe(20_000);
  });

  it('PRIORITY_THEN_FEFO 跨桶扣减与纯整数毛利汇总应准确无误（含 FORCE_COMMIT 超额入透支）', () => {
    const now = new Date('2026-12-02T00:00:00Z');
    const b1 = makeBucket({ priority: 1, remainingPoints: 40, unitValueMicros: 0, expiresAt: new Date('2026-12-05T00:00:00Z') });
    const b2 = makeBucket({ priority: 2, remainingPoints: 100, unitValueMicros: 1000, expiresAt: new Date('2026-12-12T00:00:00Z') });
    const b3 = makeBucket({ priority: 3, remainingPoints: 200, unitValueMicros: 1200, expiresAt: null });
    const expired = makeBucket({ priority: 1, remainingPoints: 999, unitValueMicros: 500, expiresAt: new Date('2026-12-01T00:00:00Z') });

    const plan = planBucketDeductions({
      buckets: [b3, expired, b2, b1],
      requiredPoints: 150,
      now,
      mode: 'STRICT',
      currentOverdraftPoints: 0,
    });
    expect(plan.allocations.map((a) => [a.bucketId, a.deltaPoints, a.nextStatus])).toEqual([
      [b1.id, -40, 'DEPLETED'],
      [b2.id, -100, 'DEPLETED'],
      [b3.id, -10, 'ACTIVE'],
    ]);
    expect(plan.totalRevenueCnyMicros).toBe(112_000);
    expect(plan.overdraftDelta).toBe(0);

    // FORCE_COMMIT 超可用余额时扣尽并记入 overdraftDelta
    const force = planBucketDeductions({
      buckets: [b3],
      requiredPoints: 230,
      now,
      mode: 'FORCE_COMMIT',
      currentOverdraftPoints: 0,
    });
    expect(force.allocations).toHaveLength(1);
    expect(force.overdraftDelta).toBe(30);
  });

  it('带符号净可用额应允许为负且绝不截断为 0', () => {
    const now = new Date('2026-12-02T00:00:00Z');
    const net = computeSignedNetAvailable({
      activeBuckets: [],
      heldPoints: 0,
      overdraftPoints: 40,
      now,
    });
    expect(net).toBe(-40);
  });

  it('planConsumptionRefund 应支持原桶恢复、透支抵扣、7 天补偿桶及连续部分回冲', () => {
    const now = new Date('2026-12-02T00:00:00Z');
    const bExpired = makeBucket({
      totalPoints: 40,
      remainingPoints: 0,
      status: 'EXPIRED',
      expiresAt: new Date('2026-12-01T00:00:00Z'),
    });
    const bValid = makeBucket({
      totalPoints: 60,
      remainingPoints: 0,
      status: 'DEPLETED',
      expiresAt: new Date('2026-12-20T00:00:00Z'),
    });
    const bucketsById = new Map<BucketId, CreditBucketForPlan>([
      [bExpired.id, bExpired],
      [bValid.id, bValid],
    ]);

    const res = planConsumptionRefund({
      originalAllocations: [
        { bucketId: bExpired.id, deductedPoints: 40, unitValueMicros: 0 },
        { bucketId: bValid.id, deductedPoints: 60, unitValueMicros: 1000 },
      ],
      originalOverdraftDelta: 30,
      alreadyRefundedPoints: 0,
      refundPoints: 130,
      bucketsById,
      currentOverdraftPoints: 20,
      now,
    });
    expect(res.originalBucketRestores).toEqual([{ bucketId: bValid.id, restorePoints: 60, unitValueMicros: 1000 }]);
    expect(res.reduceOverdraftPoints).toBe(20);
    expect(res.compensationBucketPoints).toBe(50); // 40(过期桶) + 10(已还清透支)

    // 连续部分回冲超额或 0 点必须报错
    expect(() =>
      planConsumptionRefund({
        originalAllocations: [{ bucketId: bValid.id, deductedPoints: 60, unitValueMicros: 1000 }],
        originalOverdraftDelta: 0,
        alreadyRefundedPoints: 60,
        refundPoints: 0,
        bucketsById,
        currentOverdraftPoints: 0,
        now,
      }),
    ).toThrow('回冲积分必须大于 0');
  });

  it('planSourceRevoke 应区分 STRICT_FULL 与 REVOKE_REMAINING，部分回收保持 ACTIVE 守恒恒等式', () => {
    const now = new Date('2026-12-02T00:00:00Z');
    const b = makeBucket({ totalPoints: 1000, remainingPoints: 1000 });

    // 还过透支债时 STRICT_FULL 必须拒收
    expect(() =>
      planSourceRevoke({
        mode: 'STRICT_FULL',
        batchBuckets: [makeBucket({ totalPoints: 970, remainingPoints: 970 })],
        repaidOverdraftPoints: 30,
        signedNetAvailable: 970,
        now,
      }),
    ).toThrow('无法执行 STRICT_FULL 回收');

    // 在途 HELD 600 -> 净可用仅 400：部分回收 400 点，桶须保持 ACTIVE 剩余 600
    const partial = planSourceRevoke({
      mode: 'REVOKE_REMAINING',
      batchBuckets: [b],
      repaidOverdraftPoints: 0,
      signedNetAvailable: 400,
      now,
    });
    expect(partial.totalRevokePoints).toBe(400);
    expect(partial.unrecoverablePoints).toBe(600);
    expect(partial.bucketsToRevoke).toEqual([
      {
        bucketId: b.id,
        revokePoints: 400,
        unitValueMicros: b.unitValueMicros,
        nextRemainingPoints: 600,
        nextStatus: 'ACTIVE',
      },
    ]);
  });

  it('CreditGatePort { avail, ver } 版本守卫应防冷启动覆写、防乱序 402 误拒与防回补虚高', async () => {
    const gate = createInMemoryCreditGateAdapter();
    const tenantId = IdFactory.tenant();

    // 缺失返回 CACHE_MISS（严禁当 0）
    expect((await gate.tryHold({ tenantId, estimatedPoints: 10, minAllowedBalance: 0, ttlSeconds: 60 })).status).toBe(
      'CACHE_MISS',
    );

    // seedIfAbsent 首次写入成功，二次不覆盖
    expect(await gate.seedIfAbsent(tenantId, 100, 1, 60)).toBe(true);
    expect(await gate.seedIfAbsent(tenantId, 999, 0, 60)).toBe(false);

    // syncAvailable 版本守卫：新版本 5 写入 500 后，迟到旧版本 4 (0) 必须被忽略
    expect(await gate.syncAvailable(tenantId, 500, 5, 60)).toBe(true);
    expect(await gate.syncAvailable(tenantId, 0, 4, 60)).toBe(false);
    expect(await gate.getSnapshot(tenantId)).toEqual({ available: 500, version: 5 });

    // tryHold 扣 100 得 gateVersion=5；期间若有 version=6 覆写，旧版 adjustDeltaIfVersion(5) 必须跳过防虚高
    const h = await gate.tryHold({ tenantId, estimatedPoints: 100, minAllowedBalance: 0, ttlSeconds: 60 });
    expect(h).toEqual({ status: 'OK', availableAfterHold: 400, gateVersion: 5 });
    expect(await gate.syncAvailable(tenantId, 700, 6, 60)).toBe(true);
    expect(await gate.adjustDeltaIfVersion(tenantId, 100, 5, 60)).toBe(false);
    expect(await gate.getSnapshot(tenantId)).toEqual({ available: 700, version: 6 });
  });

  it('verifyAccountInvariants 应准确识别三项会计恒等式正常与异常', () => {
    expect(
      verifyAccountInvariants({
        account: { totalRemainingPoints: 70, heldPoints: 20, overdraftPoints: 0 },
        activeBucketsSum: 70,
        activeHoldsSum: 20,
        ledgerDeltaSum: 70,
      }).ok,
    ).toBe(true);

    const broken = verifyAccountInvariants({
      account: { totalRemainingPoints: 70, heldPoints: 20, overdraftPoints: 10 },
      activeBucketsSum: 50,
      activeHoldsSum: 20,
      ledgerDeltaSum: 60,
    });
    expect(broken.ok).toBe(false);
    expect(broken.anomalies).toHaveLength(1);
  });

  it('planSourceRevoke(STRICT_FULL) 在来源批次不存在且账户透支时应短路返回 0 点而非误报余额不足', () => {
    const res = planSourceRevoke({
      mode: 'STRICT_FULL',
      batchBuckets: [],
      repaidOverdraftPoints: 0,
      signedNetAvailable: -25,
      now: new Date(),
    });
    expect(res).toEqual({
      bucketsToRevoke: [],
      totalRevokePoints: 0,
      unrecoverablePoints: 0,
    });
  });
});
