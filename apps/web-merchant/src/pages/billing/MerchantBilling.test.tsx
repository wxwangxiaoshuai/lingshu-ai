import { MemoryRouter } from 'react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BucketId, LedgerAllocationId, LedgerId, StoreId, TenantId, UserId } from '@lingshu/shared';
import { merchantCreditApi } from '../../api/credit-api';
import { MerchantSessionProvider } from '../../session/merchant-session';
import { MerchantBillingPage } from './MerchantBillingPage';

vi.mock('../../api/credit-api', () => ({
  merchantCreditApi: {
    getSummary: vi.fn(),
    getUsageTrend: vi.fn(),
    listBuckets: vi.fn(),
    listLedger: vi.fn(),
  },
}));

const mockedApi = vi.mocked(merchantCreditApi);

function renderBilling(multiStore = false) {
  const stores = multiStore
    ? [
        { id: 'str_01' as StoreId, name: '静安旗舰店' },
        { id: 'str_02' as StoreId, name: '徐汇滨江店' },
      ]
    : [{ id: 'str_01' as StoreId, name: '静安旗舰店' }];

  return render(
    <MemoryRouter initialEntries={['/settings/billing']}>
      <MerchantSessionProvider
        initialOverride={{
          status: 'authenticated',
          user: { id: 'usr_01' as UserId, name: '林老板', role: 'tenant_owner' },
          tenant: {
            id: 'ten_01' as TenantId,
            name: '星澜咖啡',
            status: 'ACTIVE',
            isFrozen: false,
            frozenAt: null,
            frozenReason: null,
            planCode: 'PRO',
            planName: '全域增长版',
            creditBalance: 18450,
            telecomBalanceMicros: 286_400_000,
            entitlementKeys: [],
          },
          stores,
          currentStoreId: 'str_01' as StoreId,
        }}
      >
        <MerchantBillingPage />
      </MerchantSessionProvider>
    </MemoryRouter>,
  );
}

describe('MerchantBillingPage（991 商家端订阅与账本）', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.getSummary.mockResolvedValue({
      tenantId: 'ten_01' as TenantId,
      status: 'ACTIVE',
      availablePoints: 19050,
      signedNetAvailablePoints: 18450,
      heldPoints: 600,
      overdraftPoints: 0,
      expiringWithin7DaysPoints: 1200,
      frozenReason: null,
      frozenAt: null,
      updatedAt: '2026-12-04T03:00:00.000Z',
    });
    mockedApi.getUsageTrend.mockResolvedValue({
      days: 7,
      totalConsumedPoints: 2650,
      totalGrantedPoints: 10000,
      points: [
        { date: '2026-12-03', consumedPoints: 1200, grantedPoints: 0 },
        { date: '2026-12-04', consumedPoints: 1450, grantedPoints: 10000 },
      ],
    });
    mockedApi.listBuckets.mockResolvedValue({
      items: [
        {
          id: 'bkt_01' as BucketId,
          bucketCategory: 'GIFT',
          priority: 1,
          totalPoints: 2000,
          remainingPoints: 1200,
          status: 'ACTIVE',
          expiresAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
          refundable: false,
          sourceDomain: 'campaign',
          sourceType: 'WELCOME',
          sourceRefId: 'CMP-01',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      pagination: { page: 1, pageSize: 15, total: 1, totalPages: 1, hasMore: false },
    });
    mockedApi.listLedger.mockResolvedValue({
      items: [
        {
          id: 'ldg_01' as LedgerId,
          entryType: 'CONSUME',
          meterKey: 'content.generate',
          deltaPoints: -1450,
          overdraftDelta: 0,
          balanceAfterPoints: 19050,
          overdraftAfterPoints: 0,
          sourceDomain: 'content',
          sourceRefId: 'task_982104',
          storeId: 'str_01' as StoreId,
          createdAt: '2026-12-04T03:24:00.000Z',
          allocations: [
            { id: 'alc_01' as LedgerAllocationId, bucketId: 'bkt_01' as BucketId, deltaPoints: -800 },
            { id: 'alc_02' as LedgerAllocationId, bucketId: 'bkt_02' as BucketId, deltaPoints: -650 },
          ],
        },
      ],
      pagination: { page: 1, pageSize: 15, total: 1, totalPages: 1, hasMore: false },
    });
  });

  it('展示双账本物理分区、临期预警并支持一键定位临期桶（AC-01 / AC-03）', async () => {
    renderBilling(false);

    await waitFor(() => {
      expect(screen.getByText('算力积分账本')).toBeTruthy();
    });
    expect(screen.getByText('独立通讯余额')).toBeTruthy();
    expect(screen.getByText('¥286.40')).toBeTruthy();
    expect(screen.getByText('18,450')).toBeTruthy();
    expect(screen.getByText(/未来 7 天有 1,200 点到期/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '查看临期积分' }));
    await waitFor(() => {
      expect(mockedApi.listBuckets).toHaveBeenLastCalledWith(
        expect.objectContaining({ expiringWithinDays: 7, status: 'ACTIVE' }),
      );
    });
    fireEvent.mouseDown(screen.getByRole('tab', { name: '积分趋势' }));
    // P1-03：活跃积分桶构成图不因表格筛选为空而失真（环形占比）
    expect(screen.getByRole('img', { name: /活跃积分桶构成/ })).toBeTruthy();
    expect(screen.getByText('1,200')).toBeTruthy();
  });

  it('单店隐藏门店列，切至变动流水并打开扣减明细弹窗无成本泄漏（AC-04）', async () => {
    renderBilling(false);
    await waitFor(() => {
      expect(screen.getByText('算力积分账本')).toBeTruthy();
    });

    const ledgerTab = screen.getByRole('tab', { name: '变动流水' });
    expect(ledgerTab.getAttribute('aria-selected')).toBe('true');

    await waitFor(() => {
      expect(screen.getByText('AI 图文与脚本生成')).toBeTruthy();
    });
    expect(screen.queryByText('全部门店')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '2 批积分扣减' }));
    await waitFor(() => {
      expect(screen.getByText('积分变动与扣减明细')).toBeTruthy();
    });
    expect(screen.getByText('积分桶扣减明细')).toBeTruthy();
    expect(screen.queryByText(/costCnyMicros|revenueCnyMicros|1:N/)).toBeNull();
  });

  it('983 AC-01: 渲染 AI 增长小队卡、991 结转桶标识，且店长隐藏写按钮并展示只读引导', async () => {
    mockedApi.listBuckets.mockResolvedValue({
      items: [
        {
          id: 'bkt_carry' as BucketId,
          bucketCategory: 'SUBSCRIPTION',
          priority: 1,
          totalPoints: 7500,
          remainingPoints: 5000,
          status: 'ACTIVE',
          expiresAt: '2027-01-01T00:00:00.000Z',
          refundable: false,
          sourceDomain: 'subscription',
          sourceType: 'PLAN_MONTHLY_CARRYOVER',
          sourceRefId: 'sub_01',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
        {
          id: 'bkt_grant' as BucketId,
          bucketCategory: 'SUBSCRIPTION',
          priority: 2,
          totalPoints: 15000,
          remainingPoints: 15000,
          status: 'ACTIVE',
          expiresAt: '2027-01-01T00:00:00.000Z',
          refundable: false,
          sourceDomain: 'subscription',
          sourceType: 'PLAN_MONTHLY_GRANT',
          sourceRefId: 'sub_01',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      pagination: { page: 1, pageSize: 15, total: 2, totalPages: 1, hasMore: false },
    });

    render(
      <MemoryRouter initialEntries={['/settings/billing']}>
        <MerchantSessionProvider
          initialOverride={{
            status: 'authenticated',
            user: { id: 'usr_mgr' as UserId, name: '王店长', role: 'store_manager' },
            tenant: {
              id: 'ten_01' as TenantId,
              name: '星澜咖啡',
              status: 'ACTIVE',
              planCode: 'LITE',
              planName: '轻量获客组',
              creditBalance: 20000,
              telecomBalanceMicros: 0,
              entitlementKeys: [],
            },
            subscriptionView: {
              subscription: {
                id: 'sub_01',
                status: 'ACTIVE',
                planCode: 'LITE',
                billingCycle: 'MONTHLY',
                skuCode: 'PLAN_LITE',
                skuVersion: 1,
                currentPeriodStart: '2026-12-01T00:00:00.000Z',
                currentPeriodEnd: '2027-01-01T00:00:00.000Z',
                gracePeriodEnd: null,
                frozenAt: null,
                pendingPlanCode: null,
                pendingEffectiveAt: null,
                pendingBillingCycle: null,
                hasEverSubscribedFormal: true,
              },
              quota: {
                maxStores: 50,
                maxSubAccounts: 100,
                maxDesktopNodes: 20,
                maxSocialAccounts: 100,
                freeStorageGb: 20,
                cloudConcurrencyLimit: 3,
                creditPackDiscountBps: 10000,
                carryoverRateBps: 5000,
                allowTempHire: true,
              },
              enabledAgents: ['orchestrator', 'acquisition', 'geo'],
              monthlyGrantPoints: 15000,
              usage: { activeStores: 1, activeSubAccounts: 1 },
              nextCreditGrantAt: null,
              pendingCreditScheduleCount: 0,
            },
            stores: [{ id: 'str_01' as StoreId, name: '静安旗舰店' }],
            currentStoreId: 'str_01' as StoreId,
          }}
        >
          <MerchantBillingPage />
        </MerchantSessionProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('轻量获客组')).toBeTruthy();
      expect(screen.getByRole('region', { name: '轻量获客组' })).toBeTruthy();
    });
    fireEvent.mouseDown(screen.getByRole('tab', { name: '积分构成' }));
    await waitFor(() => {
      expect(screen.getByText('上期结转 · 优先消耗')).toBeTruthy();
      expect(screen.getAllByText(/结转 50%/).length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.getByText(/请联系企业主理人调整方案/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '购买加油包' })).toBeNull();
    expect(screen.queryByRole('button', { name: '升级方案' })).toBeNull();
  });
});
