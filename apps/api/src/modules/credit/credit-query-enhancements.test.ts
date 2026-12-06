import { describe, expect, it, vi } from 'vitest';
import type { TenantContext, TenantId, UserId } from '@lingshu/shared';
import { createAsiaShanghaiDateBoundSchema } from '@lingshu/core-domains/credit';
import { createCreditQueryPort } from '@lingshu/core-domains/credit';
import type { CreditStorePort } from '@lingshu/core-domains/credit';

describe('credit 991 后端只读增量单测（P1-04）', () => {
  it('createAsiaShanghaiDateBoundSchema 将纯日期补齐东八区闭区间起止边界', () => {
    const startSchema = createAsiaShanghaiDateBoundSchema('start');
    const endSchema = createAsiaShanghaiDateBoundSchema('end');

    const start = startSchema.parse('2026-12-04');
    const end = endSchema.parse('2026-12-04');

    expect(start?.toISOString()).toBe('2026-12-03T16:00:00.000Z');
    expect(end?.toISOString()).toBe('2026-12-04T15:59:59.999Z');
    expect(startSchema.parse('')).toBeUndefined();
    expect(endSchema.parse(undefined)).toBeUndefined();
  });

  it('getUsageTrend 按东八区自然日补齐连续 7 天零值并准确汇总总额', async () => {
    const todayShanghai = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    const mockStore = {
      withTenantTx: vi.fn(async (_tenantId: TenantId, fn: (tx: unknown) => Promise<unknown>) => fn({ __inMemoryCreditTx: true })),
      aggregateDailyTrend: vi.fn(async () => [
        { day: todayShanghai, consumedPoints: 1450, grantedPoints: 10000 },
      ]),
    } as unknown as CreditStorePort;

    const port = createCreditQueryPort(mockStore);
    const ctx = {
      tenantId: 'tn_01' as TenantId,
      userId: 'usr_01' as UserId,
      role: 'tenant_owner',
    } as TenantContext;

    const res = await port.getUsageTrend(ctx, 7);
    expect(res.days).toBe(7);
    expect(res.points).toHaveLength(7);
    expect(res.totalConsumedPoints).toBe(1450);
    expect(res.totalGrantedPoints).toBe(10000);
    expect(res.points[6]).toEqual({
      date: todayShanghai,
      consumedPoints: 1450,
      grantedPoints: 10000,
    });
    expect(res.points[0]?.consumedPoints).toBe(0);
  });

  it('listBuckets 默认传 deduction_order，listBucketsAdmin 默认传 created_desc（P2-01）', async () => {
    const listBucketsPaged = vi.fn(async () => ({ items: [], total: 0 }));
    const mockStore = {
      withTenantTx: vi.fn(async (_tid: TenantId, fn: (tx: unknown) => Promise<unknown>) => fn({ __inMemoryCreditTx: true })),
      withAdminTx: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ __inMemoryCreditTx: true })),
      listBucketsPaged,
    } as unknown as CreditStorePort;

    const port = createCreditQueryPort(mockStore);
    await port.listBuckets(
      { tenantId: 'tn_01' as TenantId, userId: 'usr_01' as UserId, role: 'tenant_owner' } as TenantContext,
      { page: 1, pageSize: 10 },
    );
    expect(listBucketsPaged).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ tenantId: 'tn_01', sortBy: 'deduction_order' }),
    );

    await port.listBucketsAdmin({ page: 1, pageSize: 10 });
    expect(listBucketsPaged).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ sortBy: 'created_desc' }),
    );
  });
});
