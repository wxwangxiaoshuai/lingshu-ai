import { AdminOrderSnapshot } from './AdminOrderSummary';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  OrderDetailDto,
  OrderId,
  OrderSummaryDto,
  PaymentTransactionDto,
  PaymentTransactionId,
  RefundOrderDto,
  RefundOrderId,
  TenantId,
  UserId,
} from '@lingshu/shared';
import { App } from '../../App';
import { adminOrderApi } from '../../api/order-api';
import { AdminSessionProvider, type AdminSessionOverride } from '../../session/admin-session';

function makeOrder(patch: Partial<OrderSummaryDto> = {}): OrderSummaryDto {
  return {
    id: 'ord_01admin00000000000000001' as OrderId,
    tenantId: 'tn_01merchant' as TenantId,
    idempotencyKey: 'idem_admin_1',
    bizDomain: 'subscription',
    bizType: 'PLAN_UPGRADE',
    bizRefId: null,
    exclusiveGroup: null,
    subject: '旗舰版年付套餐',
    currency: 'CNY',
    originalAmountMicros: 199_990_000,
    discountAmountMicros: 0,
    payableAmountMicros: 199_990_000,
    refundedAmountMicros: 0,
    paymentStatus: 'PAID',
    fulfillmentStatus: 'FAILED',
    paidTxId: 'pay_01main0000000000000001' as PaymentTransactionId,
    itemsSnapshot: [],
    bizPayload: { planCode: 'ENTERPRISE' },
    bizSnapshot: null,
    fulfillmentError: '上游权益服务超时',
    resolutionNote: null,
    resolvedBy: null,
    resolvedAt: null,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    paidAt: new Date().toISOString(),
    closedAt: null,
    closeReason: null,
    createdBy: 'usr_owner' as UserId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    hasDuplicatePaid: true,
    ...patch,
  };
}

function makeTx(patch: Partial<PaymentTransactionDto> = {}): PaymentTransactionDto {
  return {
    id: 'pay_01main0000000000000001' as PaymentTransactionId,
    tenantId: 'tn_01merchant' as TenantId,
    orderId: 'ord_01admin00000000000000001' as OrderId,
    idempotencyKey: 'tx_idem',
    channelCode: 'WECHAT_NATIVE',
    outTradeNo: 'pay_01main0000000000000001',
    providerTransactionId: 'wx_001',
    amountMicros: 199_990_000,
    status: 'SUCCEEDED',
    payParamsSnapshot: null,
    channelMeta: {},
    failReason: null,
    paidAt: new Date().toISOString(),
    closedAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...patch,
  };
}

function makeRefund(patch: Partial<RefundOrderDto> = {}): RefundOrderDto {
  return {
    id: 'rfd_01pending0000000000001' as RefundOrderId,
    tenantId: 'tn_01merchant' as TenantId,
    orderId: 'ord_01admin00000000000000001' as OrderId,
    paymentTransactionId: 'pay_01main0000000000000001' as PaymentTransactionId,
    isDuplicatePaymentRefund: false,
    idempotencyKey: 'rfd_idem_1',
    channelCode: 'WECHAT_NATIVE',
    outRefundNo: 'rfd_01pending0000000000001',
    providerRefundId: null,
    amountMicros: 50_000_000,
    status: 'PENDING',
    reason: '部分退款处理中',
    failReason: null,
    operatorUserId: 'usr_admin' as UserId,
    refundedAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...patch,
  };
}

function renderAdmin(path: string, override: AdminSessionOverride = {}) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AdminSessionProvider initialOverride={override}>
        <App />
      </AdminSessionProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('管理端跨租户订单与退款运维工作台（AC-07 ~ AC-10）', () => {
  it('AC-07 & AC-08: 快捷视图联动筛选、双付预警徽章、重试履约与冲突处置校验', async () => {
    const failedOrder = makeOrder();
    const conflictOrder = makeOrder({
      id: 'ord_01conflict000000000002' as OrderId,
      subject: '冲突订单示例',
      fulfillmentStatus: 'CONFLICT',
      hasDuplicatePaid: false,
    });

    const listSpy = vi.spyOn(adminOrderApi, 'listOrders').mockResolvedValue({
      items: [failedOrder, conflictOrder],
      pagination: { page: 1, pageSize: 20, total: 2, totalPages: 1, hasMore: false },
    });
    vi.spyOn(adminOrderApi, 'getOrderDetail').mockImplementation(async (id) => ({
      order: id === conflictOrder.id ? conflictOrder : failedOrder,
      transactions: [makeTx()],
      refunds: [],
    }));
    const resolveSpy = vi.spyOn(adminOrderApi, 'resolveConflict').mockResolvedValue({
      order: { ...conflictOrder, fulfillmentStatus: 'MANUAL_RESOLVED' },
    });

    renderAdmin('/orders');
    expect(await screen.findByText('旗舰版年付套餐')).toBeTruthy();
    // 快捷筛选 radio 与异常类型列均展示「重复支付」
    expect(screen.getAllByText('重复支付').length).toBeGreaterThanOrEqual(2);

    // 切换快捷视图「重复支付」
    fireEvent.click(screen.getByRole('radio', { name: '重复支付' }));
    await waitFor(() =>
      expect(listSpy).toHaveBeenCalledWith(expect.objectContaining({ hasDuplicatePaid: true })),
    );

    // 打开冲突订单弹窗 -> 标记人工已处置 -> 校验 2 字下限 -> 合法提交
    const actionBtns = screen.getAllByRole('button', { name: '查看与处置' });
    fireEvent.click(actionBtns[1]!);
    fireEvent.click(await screen.findByRole('button', { name: '标记人工已处置' }));

    const noteInput = await screen.findByPlaceholderText(/线下完成套餐补差/);
    fireEvent.change(noteInput, { target: { value: 'a' } });
    fireEvent.click(screen.getByRole('button', { name: '确认标记已处置' }));
    expect(await screen.findByText('处置说明需为 2~500 字')).toBeTruthy();
    expect(resolveSpy).not.toHaveBeenCalled();

    fireEvent.change(noteInput, { target: { value: '已线下核实并完成手工补发' } });
    fireEvent.click(screen.getByRole('button', { name: '确认标记已处置' }));
    await waitFor(() =>
      expect(resolveSpy).toHaveBeenCalledWith(conflictOrder.id, '已线下核实并完成手工补发'),
    );
  });

  it('AC-09: 常规退款整数微元校验、双付专属退款与 PENDING 退款状态同步', async () => {
    const order = makeOrder();
    const dupTx = makeTx({
      id: 'pay_01dup00000000000000002' as PaymentTransactionId,
      outTradeNo: 'pay_01dup00000000000000002',
      status: 'DUPLICATE_PAID',
      amountMicros: 19_990_000,
    });
    const pendingRfd = makeRefund();

    vi.spyOn(adminOrderApi, 'listOrders').mockResolvedValue({
      items: [order],
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false },
    });
    const detail: OrderDetailDto = {
      order,
      transactions: [makeTx(), dupTx],
      refunds: [pendingRfd],
    };
    vi.spyOn(adminOrderApi, 'getOrderDetail').mockResolvedValue(detail);
    const refundSpy = vi.spyOn(adminOrderApi, 'createRefund').mockResolvedValue({
      refund: pendingRfd,
      order,
    });
    const syncSpy = vi.spyOn(adminOrderApi, 'syncRefundStatus').mockResolvedValue({
      refund: { ...pendingRfd, status: 'SUCCEEDED' },
      order,
    });

    renderAdmin('/orders');
    fireEvent.click(await screen.findByRole('button', { name: '查看与处置' }));

    // 1. 同步 PENDING 退款单状态
    fireEvent.click(await screen.findByRole('button', { name: '同步状态' }));
    await waitFor(() => expect(syncSpy).toHaveBeenCalledWith(order.id, pendingRfd.id));

    // 2. 双付专属退款：锁定 paymentTransactionId，默认填入 19.99，整数微元 19_990_000 提交
    fireEvent.click(screen.getByRole('button', { name: '退还多付款' }));
    const amountInput = (await screen.findByPlaceholderText('例如 99.00')) as HTMLInputElement;
    expect(amountInput.value).toBe('19.99');

    // 先验证三位小数被前端拦截
    fireEvent.change(amountInput, { target: { value: '19.991' } });
    fireEvent.click(screen.getByRole('button', { name: '确认发起原路退款' }));
    expect(await screen.findByText(/最多两位小数/)).toBeTruthy();
    expect(refundSpy).not.toHaveBeenCalled();

    // 填入合法 19.99 并提交
    fireEvent.change(amountInput, { target: { value: '19.99' } });
    fireEvent.click(screen.getByRole('button', { name: '确认发起原路退款' }));
    await waitFor(() =>
      expect(refundSpy).toHaveBeenCalledWith(
        order.id,
        expect.objectContaining({
          paymentTransactionId: dupTx.id,
          amountMicros: 19_990_000,
        }),
      ),
    );
  });

  it('AC-10: 仅具 admin.overview.read 的只读角色隐藏全部写操作按钮', async () => {
    const order = makeOrder();
    const dupTx = makeTx({
      id: 'pay_01dup00000000000000002' as PaymentTransactionId,
      status: 'DUPLICATE_PAID',
    });
    vi.spyOn(adminOrderApi, 'listOrders').mockResolvedValue({
      items: [order],
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false },
    });
    vi.spyOn(adminOrderApi, 'getOrderDetail').mockResolvedValue({
      order,
      transactions: [makeTx(), dupTx],
      refunds: [makeRefund()],
    });

    renderAdmin('/orders', { permissions: ['admin.overview.read'] });
    fireEvent.click(await screen.findByRole('button', { name: '查看与处置' }));
    expect(await screen.findByText(/上游权益服务超时/)).toBeTruthy();

    expect(screen.queryByRole('button', { name: '重试履约' })).toBeNull();
    expect(screen.queryByRole('button', { name: '发起退款' })).toBeNull();
    expect(screen.queryByRole('button', { name: '退还多付款' })).toBeNull();
    expect(screen.queryByRole('button', { name: '同步状态' })).toBeNull();
  });

  it('CR-01 & CR-02: 文本检索仅在点击查询后发请求并透传 bizDomain/bizType', async () => {
    const listSpy = vi.spyOn(adminOrderApi, 'listOrders').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1, hasMore: false },
    });

    renderAdmin('/orders');
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1));

    // 输入未完整 ID 与业务域/类型时不立即发请求（CR-01）
    fireEvent.change(screen.getByLabelText('按订单号检索'), { target: { value: 'ord_partial' } });
    fireEvent.click(screen.getByRole('button', { name: '更多筛选' }));
    fireEvent.change(screen.getByLabelText('按业务域筛选'), { target: { value: 'subscription' } });
    fireEvent.change(screen.getByLabelText('按业务类型筛选'), { target: { value: 'PLAN_UPGRADE' } });
    expect(listSpy).toHaveBeenCalledTimes(1);

    // 点击「查询」提交后才携带完整参数请求（CR-02）
    fireEvent.click(screen.getByRole('button', { name: '查询' }));
    await waitFor(() =>
      expect(listSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          orderId: 'ord_partial',
          bizDomain: 'subscription',
          bizType: 'PLAN_UPGRADE',
        }),
      ),
    );
  });

  it('CR-03: 双付流水已全额退款后隐藏「退还多付款」按钮与顶部待退告警', async () => {
    const order = makeOrder();
    const dupTx = makeTx({
      id: 'pay_01dupdone0000000000003' as PaymentTransactionId,
      outTradeNo: 'pay_01dupdone0000000000003',
      status: 'DUPLICATE_PAID',
      amountMicros: 19_990_000,
    });
    const dupRefunded = makeRefund({
      id: 'rfd_01dupdone0000000000003' as RefundOrderId,
      paymentTransactionId: dupTx.id,
      isDuplicatePaymentRefund: true,
      amountMicros: 19_990_000,
      status: 'SUCCEEDED',
    });

    vi.spyOn(adminOrderApi, 'listOrders').mockResolvedValue({
      items: [order],
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false },
    });
    vi.spyOn(adminOrderApi, 'getOrderDetail').mockResolvedValue({
      order,
      transactions: [makeTx(), dupTx],
      refunds: [dupRefunded],
    });

    renderAdmin('/orders');
    fireEvent.click(await screen.findByRole('button', { name: '查看与处置' }));
    expect(await screen.findByText('多付款已退/处理中')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '退还多付款' })).toBeNull();
    expect(screen.queryByText(/检测到 .* 笔待退还的重复支付流水/)).toBeNull();
    fireEvent.mouseDown(screen.getByRole('tab', { name: '商品与业务快照' }));
    expect(screen.getByText('业务域')).toBeTruthy();
    expect(screen.getByText('套餐升级')).toBeTruthy();
    expect(screen.queryByText('PLAN_UPGRADE')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '查看排障字段' }));
    expect(screen.getByText('PLAN_UPGRADE')).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: '支付与退款' }));
    expect(screen.getByText('多付款已退/处理中')).toBeTruthy();
  });
});

it('套餐续费快照只显示一次周期和套餐，并区分权益与技术字段', () => {
  const order = makeOrder({
    bizType: 'PLAN_RENEWAL',
    bizPayload: { billingCycle: 'MONTHLY', targetPlanCode: 'PRO' },
    bizSnapshot: { lineItems: [{
      skuType: 'PLAN', planCode: 'PRO', billingCycle: 'MONTHLY', monthlyGrantPoints: 5000,
      quotaSnapshot: { freeStorageGb: 20 },
    }] },
  });
  render(<AdminOrderSnapshot order={order} />);
  expect(screen.getByText('套餐续费')).toBeTruthy();
  expect(screen.getByText('按月付费')).toBeTruthy();
  expect(screen.getByText('全能增长小队')).toBeTruthy();
  expect(screen.getByText('20 GB')).toBeTruthy();
  expect(screen.queryByText('门店上限')).toBeNull();
  expect(screen.queryByText('子账号上限')).toBeNull();
  expect(screen.queryByText(/lineItems|PLAN_RENEWAL|MONTHLY/)).toBeNull();
});
