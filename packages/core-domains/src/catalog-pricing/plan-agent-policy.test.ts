import { describe, expect, it, vi } from 'vitest';
import type { CatalogSkuEntity, CatalogSkuId } from '@lingshu/shared';
import type { LingShuDb } from '@lingshu/db';
import { loadPlanAgentAccessPolicy } from './plan-agent-policy.js';

function makeSku(overrides: Partial<CatalogSkuEntity>): CatalogSkuEntity {
  const now = new Date('2026-12-20T00:00:00.000Z');
  return {
    id: 'sku_test_1' as CatalogSkuId,
    skuCode: 'PLAN_LITE',
    skuType: 'PLAN',
    planCode: 'LITE',
    purchaseChannel: 'SELF_SERVE',
    displayName: '入门版',
    description: '',
    badgeText: null,
    highlight: false,
    sortOrder: 1,
    status: 'ACTIVE',
    version: 1,
    basePriceMicros: 199000000,
    cycleDiscounts: {},
    payload: {},
    eligibilityRule: null,
    updatedBy: 'sys',
    changeNote: '',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('loadPlanAgentAccessPolicy (D2 单源与防缓存污染)', () => {
  it('命中 Redis 热缓存时直接返回并保留显式空数组 tempHireableAgents: []', async () => {
    const getActiveSkus = vi.fn().mockResolvedValue([
      makeSku({
        planCode: 'LITE',
        payload: { enabledAgents: ['orchestrator'], tempHireableAgents: [] },
      }),
    ]);
    const setActiveSkus = vi.fn();

    const policy = await loadPlanAgentAccessPolicy({
      db: {} as LingShuDb,
      cache: { getActiveSkus, setActiveSkus },
      planCode: 'LITE',
    });

    expect(policy.enabledAgents).toEqual(['orchestrator']);
    expect(policy.tempHireableAgents).toEqual([]);
    expect(getActiveSkus).toHaveBeenCalledTimes(1);
    expect(setActiveSkus).not.toHaveBeenCalled();
  });

  it('未配置 tempHireableAgents 时返回 undefined 属性语义（不含显式空数组）', async () => {
    const policy = await loadPlanAgentAccessPolicy({
      db: {} as LingShuDb,
      cache: {
        getActiveSkus: vi.fn().mockResolvedValue([
          makeSku({ planCode: 'LITE', payload: { enabledAgents: ['orchestrator'] } }),
        ]),
        setActiveSkus: vi.fn(),
      },
      planCode: 'LITE',
    });

    expect(policy.enabledAgents).toEqual(['orchestrator']);
    expect('tempHireableAgents' in policy).toBe(false);
  });

  it('回源 DB 失败时 fail-closed 抛 503 PLAN_POLICY_UNAVAILABLE（不回落默认池）', async () => {
    const brokenDb = {
      transaction: vi.fn().mockRejectedValue(new Error('PG connection reset')),
    } as unknown as LingShuDb;

    await expect(
      loadPlanAgentAccessPolicy({
        db: brokenDb,
        cache: { getActiveSkus: vi.fn().mockResolvedValue(null), setActiveSkus: vi.fn() },
        planCode: 'LITE',
      }),
    ).rejects.toMatchObject({
      code: 'PLAN_POLICY_UNAVAILABLE',
      httpStatus: 503,
    });
  });

  it('缓存未命中回源时按全量 SKU 回填缓存，不污染 CREDIT_PACK / TRIAL_PACK 目录', async () => {
    const now = new Date('2026-12-20T00:00:00.000Z');
    const dbRows = [
      {
        id: 'sku_plan_lite',
        skuCode: 'PLAN_LITE',
        skuType: 'PLAN',
        planCode: 'LITE',
        purchaseChannel: 'SELF_SERVE',
        displayName: '入门版',
        description: '',
        badgeText: null,
        highlight: false,
        sortOrder: 1,
        status: 'ACTIVE',
        version: 1,
        basePriceMicros: 199000000,
        cycleDiscounts: {},
        payload: { enabledAgents: ['orchestrator'], tempHireableAgents: ['copywriter'] },
        eligibilityRule: null,
        updatedBy: 'sys',
        changeNote: '',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'sku_credit_pack',
        skuCode: 'CREDIT_PACK_1000',
        skuType: 'CREDIT_PACK',
        planCode: null,
        purchaseChannel: 'SELF_SERVE',
        displayName: '加油包',
        description: '',
        badgeText: null,
        highlight: false,
        sortOrder: 2,
        status: 'ACTIVE',
        version: 1,
        basePriceMicros: 50000000,
        cycleDiscounts: {},
        payload: { creditPoints: 1000 },
        eligibilityRule: null,
        updatedBy: 'sys',
        changeNote: '',
        createdAt: now,
        updatedAt: now,
      },
    ];
    const mockTx = {
      execute: vi.fn().mockResolvedValue(undefined),
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            orderBy: vi.fn().mockResolvedValue(dbRows),
          }),
        }),
      }),
    };
    const fakeDb = {
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(mockTx)),
    } as unknown as LingShuDb;
    const setActiveSkus = vi.fn().mockResolvedValue(undefined);

    const policy = await loadPlanAgentAccessPolicy({
      db: fakeDb,
      cache: { getActiveSkus: vi.fn().mockResolvedValue(null), setActiveSkus },
      planCode: 'LITE',
    });

    expect(policy.enabledAgents).toEqual(['orchestrator']);
    expect(policy.tempHireableAgents).toEqual(['copywriter']);
    expect(setActiveSkus).toHaveBeenCalledTimes(1);
    const cachedArg = setActiveSkus.mock.calls[0]![0] as CatalogSkuEntity[];
    expect(cachedArg.map((s) => s.skuType)).toEqual(['PLAN', 'CREDIT_PACK']);
  });
});
