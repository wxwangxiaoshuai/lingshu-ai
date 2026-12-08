import { describe, expect, it, vi } from 'vitest';
import {
  createLogger,
  IdFactory,
  type HoldId,
  type LedgerId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import { createCreditService, type CreditServiceDeps } from '@lingshu/core-domains/credit';
import { createInMemoryDatabaseState } from '../../../test/fixtures/in-memory-db.js';
import { createInMemoryCreditStore } from '../../../test/fixtures/stores/credit.in-memory.store.js';
import { createMeteringService, type PricingService } from '@lingshu/core-domains/catalog-pricing';

const ctx: TenantContext = {
  traceId: IdFactory.trace() as TraceId,
  tenantId: 'tn_rollup_978' as TenantId,
  userId: 'usr_owner_978' as UserId,
  role: 'tenant_owner',
  entitlements: { planCode: 'PRO' },
};

function createTestCreditAndMetering() {
  const state = createInMemoryDatabaseState();
  const store = createInMemoryCreditStore(state);
  const gate = {
    tryHold: vi.fn(async () => ({ status: 'OK' as const, gateVersion: 1, availableAfterHold: 1000 })),
    syncAvailable: vi.fn(async () => true),
    adjustDeltaIfVersion: vi.fn(async () => true),
    deleteCache: vi.fn(async () => {}),
  } as unknown as CreditServiceDeps['gate'];
  const lock = {
    withLock: async <T,>(_key: string, _ttl: number, fn: () => Promise<T>) => fn(),
  } as unknown as CreditServiceDeps['lock'];
  const creditService = createCreditService({
    store,
    gate,
    lock,
    logger: createLogger('test:credit-978'),
    config: {
      redisAvailTtlSeconds: 300,
      maxActiveHoldsPerTenant: 20,
      maxSingleHoldPoints: 100_000,
      lowBalanceThresholdPoints: 100,
    },
  });

  const pricingService = {
    getActiveMeterByKey: vi.fn(async () => ({
      id: 'pm_kb',
      meterKey: 'kb.ingest',
      displayName: '知识库入库',
      mode: 'FLAT_UNIT' as const,
      status: 'ACTIVE' as const,
      version: 1,
      costConfig: { mode: 'FLAT_UNIT' as const, unitName: '页', unitStep: 1, roundingMode: 'CEIL' as const, unitCostMicros: 5_000 },
      chargeConfig: { strategy: 'FIXED_POINTS' as const, pointsPerUnit: 3 },
      freeOnFailure: true,
      planDiscountBps: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
  } as unknown as PricingService;

  const creditQueryPort = {
    getHoldById: vi.fn(async (_c: TenantContext, holdId: HoldId) => state.creditHolds.get(holdId) ?? null),
  } as unknown as Parameters<typeof createMeteringService>[0]['creditQueryPort'];

  const meteringService = createMeteringService({
    pricingService,
    creditService,
    creditQueryPort,
    tenantAccessGuard: {
      async getTenantAccessState(tenantId) {
        return { tenantId, status: 'ACTIVE', isFrozen: false };
      },
    },
    logger: createLogger('test:metering-978'),
  });

  return { creditService, meteringService, state };
}

describe('Feature 978: 995 renewHold 与 985 settleAggregatedCommit 契约验证', () => {
  it('AC-05 / BR-10: renewHold 校验参数范围、单调续约、超生存上限拒绝、非 HELD 态幂等返回', async () => {
    const { creditService, state } = createTestCreditAndMetering();
    await creditService.grantCredits(ctx, {
      points: 500,
      bucketCategory: 'TOPUP',
      priority: 10,
      unitValueMicros: 10_000,
      sourceDomain: 'order',
      sourceType: 'pack',
      sourceRefId: 'ord_1',
      idempotencyKey: 'grant_978_1',
    });
    const held = await creditService.holdCredits(ctx, {
      estimatedPoints: 30,
      meterKey: 'kb.ingest',
      idempotencyKey: 'hold_978_1',
      ttlSeconds: 60,
    });

    // 参数校验
    await expect(creditService.renewHold(ctx, { holdId: held.holdId, extendSeconds: 10 })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    await expect(
      creditService.renewHold(ctx, { holdId: held.holdId, extendSeconds: 120, maxLifetimeSeconds: 10 }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    // 正常顺延
    const r1 = await creditService.renewHold(ctx, { holdId: held.holdId, extendSeconds: 180 });
    expect(r1.renewed).toBe(true);
    expect(r1.status).toBe('HELD');
    expect(r1.expiresAt.getTime()).toBeGreaterThan(held.expiresAt.getTime());

    // 超过 maxLifetimeSeconds 拒绝续约但不抛错
    const existing = state.creditHolds.get(held.holdId)!;
    state.creditHolds.set(held.holdId, {
      ...existing,
      createdAt: new Date(Date.now() - 8_000_000),
    });
    const rCap = await creditService.renewHold(ctx, {
      holdId: held.holdId,
      extendSeconds: 120,
      maxLifetimeSeconds: 7200,
    });
    expect(rCap.renewed).toBe(false);
    expect(rCap.reason).toBe('MAX_LIFETIME_REACHED');

    // 非 HELD 态幂等返回
    await creditService.releaseHold(ctx, { holdId: held.holdId, reason: 'DONE' });
    const rDone = await creditService.renewHold(ctx, { holdId: held.holdId, extendSeconds: 120 });
    expect(rDone.renewed).toBe(false);
    expect(rDone.status).toBe('RELEASED');
    expect(rDone.reason).toBe('NON_HELD_STATUS');
  });

  it('AC-05: settleAggregatedCommit 强校验 breakdown 汇总一致性、防正成本零积分释放、单笔多退少补', async () => {
    const { creditService, meteringService } = createTestCreditAndMetering();
    await creditService.grantCredits(ctx, {
      points: 500,
      bucketCategory: 'TOPUP',
      priority: 10,
      unitValueMicros: 10_000,
      sourceDomain: 'order',
      sourceType: 'pack',
      sourceRefId: 'ord_2',
      idempotencyKey: 'grant_978_2',
    });

    const held = await meteringService.estimateAndHold(ctx, {
      meterKey: 'kb.ingest',
      idempotencyKey: 'parent_hold_978_1',
      estimatedUsage: { mode: 'FLAT_UNIT', quantity: 10 },
      ttlSeconds: 180,
    });
    expect(held.estimatedPoints).toBe(30);

    // 1. breakdown 汇总不一致 → 422
    await expect(
      meteringService.settleAggregatedCommit(ctx, {
        holdId: held.holdId,
        actualPoints: 25,
        costCnyMicros: 8_000,
        breakdown: [
          { invocationId: 'minv_1', modelKey: 'ocr.local.mineru', capabilityFamily: 'ocr.parse', points: 10, costCnyMicros: 4_000 },
          { invocationId: 'minv_2', modelKey: 'emb.aliyun.v3', capabilityFamily: 'embedding.embedBatch', points: 10, costCnyMicros: 4_000 },
        ],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    // 2. 正成本但 0 积分 → 422
    await expect(
      meteringService.settleAggregatedCommit(ctx, {
        holdId: held.holdId,
        actualPoints: 0,
        costCnyMicros: 1_000,
        breakdown: [],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    // 3. 合法聚合结算（20 点 < 30 预冻结，单笔多退少补）
    const res = await meteringService.settleAggregatedCommit(ctx, {
      holdId: held.holdId,
      actualPoints: 20,
      costCnyMicros: 8_000,
      breakdown: [
        { invocationId: 'minv_1', modelKey: 'ocr.local.mineru', capabilityFamily: 'ocr.parse', points: 12, costCnyMicros: 5_000 },
        { invocationId: 'minv_2', modelKey: 'emb.aliyun.v3', capabilityFamily: 'embedding.embedBatch', points: 8, costCnyMicros: 3_000 },
      ],
    });
    expect(res.settledMode).toBe('COMMITTED');
    expect(res.actualPoints).toBe(20);
    expect(res.costCnyMicros).toBe(8_000);
    expect(res.ledgerId as LedgerId).toBeTruthy();

    // 4. 全零消耗转 RELEASED_ZERO_USAGE
    const heldZero = await meteringService.estimateAndHold(ctx, {
      meterKey: 'kb.ingest',
      idempotencyKey: 'parent_hold_978_zero',
      estimatedUsage: { mode: 'FLAT_UNIT', quantity: 2 },
      ttlSeconds: 180,
    });
    const zeroRes = await meteringService.settleAggregatedCommit(ctx, {
      holdId: heldZero.holdId,
      actualPoints: 0,
      costCnyMicros: 0,
      breakdown: [],
    });
    expect(zeroRes.settledMode).toBe('RELEASED_ZERO_USAGE');
  });

  it('CHG-04: 冻结态/非活跃订阅拦截 estimateAndHold 与 meterAndConsume，但放行在途 settleAggregatedCommit 与 PENDING_DOWNGRADE', async () => {
    let currentState: { status: 'ACTIVE' | 'PENDING_DOWNGRADE' | 'FROZEN_READONLY' | 'INACTIVE'; isFrozen: boolean } = {
      status: 'PENDING_DOWNGRADE',
      isFrozen: false,
    };
    const { creditService, state } = createTestCreditAndMetering();
    await creditService.grantCredits(ctx, {
      points: 500,
      bucketCategory: 'TOPUP',
      priority: 10,
      unitValueMicros: 10_000,
      sourceDomain: 'order',
      sourceType: 'pack',
      sourceRefId: 'ord_chg04',
      idempotencyKey: 'grant_chg04',
    });
    const pricingService = {
      getActiveMeterByKey: vi.fn(async () => ({
        id: 'mtr_kb',
        meterKey: 'kb.ingest',
        displayName: '知识库入库',
        mode: 'FLAT_UNIT',
        status: 'ACTIVE',
        version: 1,
        costConfig: { mode: 'FLAT_UNIT' as const, unitName: '页', unitStep: 1, roundingMode: 'CEIL' as const, unitCostMicros: 5_000 },
        chargeConfig: { strategy: 'FIXED_POINTS' as const, pointsPerUnit: 3 },
        freeOnFailure: true,
        planDiscountBps: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    } as unknown as PricingService;
    const creditQueryPort = {
      getHoldById: vi.fn(async (_c: TenantContext, holdId: HoldId) => state.creditHolds.get(holdId) ?? null),
    } as unknown as Parameters<typeof createMeteringService>[0]['creditQueryPort'];
    const metering = createMeteringService({
      pricingService,
      creditService,
      creditQueryPort,
      tenantAccessGuard: {
        async getTenantAccessState(tenantId) {
          return { tenantId, status: currentState.status, isFrozen: currentState.isFrozen };
        },
      },
      logger: createLogger('test:metering-chg04'),
    });

    const hold = await metering.estimateAndHold(ctx, {
      meterKey: 'kb.ingest',
      estimatedUsage: { mode: 'FLAT_UNIT', quantity: 2 },
      idempotencyKey: 'chg04_hold_1',
    });

    currentState = { status: 'ACTIVE', isFrozen: true };
    await expect(
      metering.estimateAndHold(ctx, {
        meterKey: 'kb.ingest',
        estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 },
        idempotencyKey: 'chg04_hold_blocked',
      }),
    ).rejects.toMatchObject({ code: 'TENANT_FROZEN_READONLY', httpStatus: 403 });

    await expect(
      metering.meterAndConsume(ctx, {
        meterKey: 'kb.ingest',
        actualUsage: { mode: 'FLAT_UNIT', quantity: 1 },
        idempotencyKey: 'chg04_direct_blocked',
      }),
    ).rejects.toMatchObject({ code: 'TENANT_FROZEN_READONLY', httpStatus: 403 });

    const settled = await metering.settleAggregatedCommit(ctx, {
      holdId: hold.holdId,
      actualPoints: 4,
      costCnyMicros: 1200,
      breakdown: [{ invocationId: 'inv_1', modelKey: 'ocr.zhipu.glm', capabilityFamily: 'ocr.parse', points: 4, costCnyMicros: 1200 }],
    });
    expect(settled.settledMode).toBe('COMMITTED');
    expect(settled.actualPoints).toBe(4);
  });
});
