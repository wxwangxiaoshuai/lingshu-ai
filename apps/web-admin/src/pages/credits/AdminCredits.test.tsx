import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TenantId } from '@lingshu/shared';
import { adminCreditApi, yuanStringToMicros } from '../../api/credit-api';
import { AdminTenantCreditPanel } from './AdminTenantCreditPanel';

vi.mock('../../api/credit-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/credit-api')>();
  return {
    ...actual,
    adminCreditApi: {
      getAccountSummary: vi.fn(),
      listBuckets: vi.fn(),
      listLedger: vi.fn(),
      listHolds: vi.fn(),
      adjustCredits: vi.fn(),
      updateAccountStatus: vi.fn(),
      reconcileAccount: vi.fn(),
    },
  };
});

const mockedApi = vi.mocked(adminCreditApi);

describe('AdminTenantCreditPanel（991 方案 A 收拢至租户详情）', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.getAccountSummary.mockResolvedValue({
      tenantId: 'ten_01' as TenantId,
      status: 'ACTIVE',
      availablePoints: 19050,
      signedNetAvailablePoints: 18450,
      heldPoints: 600,
      overdraftPoints: 0,
      expiringWithin7DaysPoints: 0,
      frozenReason: null,
      frozenAt: null,
      updatedAt: '2026-12-04T03:00:00.000Z',
    });
    mockedApi.listBuckets.mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 30, total: 0, totalPages: 0, hasMore: false },
    });
    mockedApi.listLedger.mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 30, total: 0, totalPages: 0, hasMore: false },
    });
    mockedApi.listHolds.mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 30, total: 0, totalPages: 0, hasMore: false },
    });
    mockedApi.adjustCredits.mockResolvedValue({ deltaPoints: 500 });
  });

  it('yuanStringToMicros 精确整数换算无浮点误差', () => {
    expect(yuanStringToMicros('')).toBe(0);
    expect(yuanStringToMicros('0.001')).toBe(1000);
    expect(yuanStringToMicros('1.234567')).toBe(1_234_567);
    expect(yuanStringToMicros('-1')).toBeNull();
    expect(yuanStringToMicros('0.1234567')).toBeNull();
  });

  it('租户详情算力积分面板支持静默幂等人工调账，只读权限隐藏写按钮（AC-06 / AC-07 / AC-10）', async () => {
    const { rerender } = render(
      <AdminTenantCreditPanel
        tenantId={'ten_01' as TenantId}
        tenantName="星澜咖啡餐饮有限公司"
        canAdjust={false}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('18,450')).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: '人工调账' })).toBeNull();

    rerender(
      <AdminTenantCreditPanel
        tenantId={'ten_01' as TenantId}
        tenantName="星澜咖啡餐饮有限公司"
        canAdjust
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '人工调账' }));
    await waitFor(() => {
      expect(screen.getByText('人工积分调账 · 星澜咖啡餐饮有限公司')).toBeTruthy();
    });
    expect(screen.queryByText(/幂等键/)).toBeNull();

    fireEvent.change(screen.getByPlaceholderText('例如：500…'), { target: { value: '500' } });
    fireEvent.change(screen.getByPlaceholderText('请输入财务/客诉工单号及调账说明'), {
      target: { value: '工单补发测试' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认提交调账' }));

    await waitFor(() => {
      expect(mockedApi.adjustCredits).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: 'ten_01',
          deltaPoints: 500,
          reason: '工单补发测试',
          idempotencyKey: expect.stringMatching(/^adj_/),
        }),
      );
    });
  });
});
