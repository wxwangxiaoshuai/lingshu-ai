import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  OrderDetailDto,
  OrderId,
  OrderSummaryDto,
  PaymentTransactionId,
  TenantId,
  UserId,
} from '@lingshu/shared';
import QRCode from 'qrcode';
import { App } from '../../App';
import { merchantOrderApi } from '../../api/order-api';
import {
  MerchantSessionProvider,
  type MerchantSessionOverride,
} from '../../session/merchant-session';

function makeOrder(patch: Partial<OrderSummaryDto> = {}): OrderSummaryDto {
  return {
    id: 'ord_01testorder0000000000001' as OrderId,
    tenantId: 'tn_01test' as TenantId,
    idempotencyKey: 'idem_1',
    bizDomain: 'subscription',
    bizType: 'PLAN_UPGRADE',
    bizRefId: null,
    exclusiveGroup: null,
    subject: '成长版季付套餐',
    currency: 'CNY',
    originalAmountMicros: 299_000_000,
    discountAmountMicros: 0,
    payableAmountMicros: 299_000_000,
    refundedAmountMicros: 0,
    paymentStatus: 'UNPAID',
    fulfillmentStatus: 'PENDING',
    paidTxId: null,
    itemsSnapshot: [
      {
        skuCode: 'PLAN_PRO',
        name: '成长版季付套餐',
        quantity: 1,
        unitPriceMicros: 299_000_000,
        subtotalMicros: 299_000_000,
      },
    ],
    bizPayload: {},
    bizSnapshot: null,
    fulfillmentError: null,
    resolutionNote: null,
    resolvedBy: null,
    resolvedAt: null,
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    paidAt: null,
    closedAt: null,
    closeReason: null,
    createdBy: 'usr_owner' as UserId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...patch,
  };
}

function makeDetail(order: OrderSummaryDto, withPendingQr = false): OrderDetailDto {
  return {
    order,
    transactions: withPendingQr
      ? [
          {
            id: 'pay_01testtx00000000000001' as PaymentTransactionId,
            tenantId: order.tenantId,
            orderId: order.id,
            idempotencyKey: 'tx_idem_1',
            channelCode: 'WECHAT_NATIVE',
            outTradeNo: 'pay_01testtx00000000000001',
            providerTransactionId: null,
            amountMicros: order.payableAmountMicros,
            status: 'PENDING',
            payParamsSnapshot: { codeUrl: 'weixin://wxpay/bizpayurl?pr=mockreuse' },
            channelMeta: {},
            failReason: null,
            paidAt: null,
            closedAt: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ]
      : [],
    refunds: [],
  };
}

function renderMerchant(path: string, override: MerchantSessionOverride = {}) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <MerchantSessionProvider initialOverride={override}>
        <App />
      </MerchantSessionProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.spyOn(QRCode, 'toDataURL').mockImplementation((async () =>
    'data:image/png;base64,MOCK_QR') as unknown as typeof QRCode.toDataURL);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('商家端订单中心与双形态收银台（AC-03 ~ AC-06）', () => {
  it('已关闭订单显示关闭时间，按需查看支付和退款记录', async () => {
    const order = makeOrder({ paymentStatus: 'CLOSED', closedAt: new Date().toISOString() });
    vi.spyOn(merchantOrderApi, 'listOrders').mockResolvedValue({
      items: [order],
      pagination: { page: 1, pageSize: 10, total: 1, totalPages: 1, hasMore: false },
    });
    vi.spyOn(merchantOrderApi, 'getOrderDetail').mockResolvedValue(makeDetail(order, true));
    renderMerchant('/settings/orders');
    fireEvent.click(await screen.findByRole('button', { name: '查看详情' }));
    expect(await screen.findByText('关闭时间')).toBeTruthy();
    expect(screen.queryByText(/PLAN_UPGRADE|待履约/)).toBeNull();
    fireEvent.mouseDown(screen.getByRole('tab', { name: /支付记录/ }));
    expect(screen.getByText('渠道单号')).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: /退款记录/ }));
    expect(screen.getByText('暂无退款记录')).toBeTruthy();
  });

  it('AC-03 & AC-04: 列表展示微元格式化金额，弹窗收银台复用已有 PENDING 二维码并支持节流查单', async () => {
    const unpaid = makeOrder();
    vi.spyOn(merchantOrderApi, 'listOrders').mockResolvedValue({
      items: [unpaid],
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false },
    });
    vi.spyOn(merchantOrderApi, 'getOrderDetail').mockResolvedValue(makeDetail(unpaid, true));
    const initiateSpy = vi.spyOn(merchantOrderApi, 'initiatePayment');
    const syncSpy = vi.spyOn(merchantOrderApi, 'syncOrderStatus').mockResolvedValue({
      order: unpaid,
      synced: false,
      throttled: true,
    });

    renderMerchant('/settings/orders');

    expect(await screen.findByText(/成长版季付套餐/)).toBeTruthy();
    expect(screen.getByText('¥299.00')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '去支付' }));
    const qrImg = await screen.findByAltText('微信扫码支付二维码');
    expect(qrImg.getAttribute('src')).toBe('data:image/png;base64,MOCK_QR');
    // DR-05：已有未过期 PENDING 交易时直接复用，不重复调 initiatePayment
    expect(initiateSpy).not.toHaveBeenCalled();

    // DR-02：点击主动查单命中 HTTP 200 throttled: true 时进入 5 秒冷却
    fireEvent.click(screen.getByRole('button', { name: '我已支付，刷新状态' }));
    await waitFor(() => expect(syncSpy).toHaveBeenCalledWith(unpaid.id));
    expect(await screen.findByRole('button', { name: /刷新状态 \(5s\)/ })).toBeTruthy();
  });

  it('AC-05: 独立路由 /cashier/:orderId 支持零元单一步直通开通', async () => {
    const zeroOrder = makeOrder({
      originalAmountMicros: 99_000_000,
      discountAmountMicros: 99_000_000,
      payableAmountMicros: 0,
    });
    const paidOrder = makeOrder({
      originalAmountMicros: 99_000_000,
      discountAmountMicros: 99_000_000,
      payableAmountMicros: 0,
      paymentStatus: 'PAID',
      fulfillmentStatus: 'SUCCEEDED',
    });

    const detailSpy = vi
      .spyOn(merchantOrderApi, 'getOrderDetail')
      .mockResolvedValueOnce(makeDetail(zeroOrder))
      .mockResolvedValueOnce(makeDetail(paidOrder));
    const paySpy = vi.spyOn(merchantOrderApi, 'initiatePayment').mockResolvedValue({
      kind: 'ok',
      data: {
        order: paidOrder,
        transaction: makeDetail(paidOrder, true).transactions[0]!,
        payParams: { mode: 'ZERO_AMOUNT' },
      },
    });

    renderMerchant(`/cashier/${zeroOrder.id}`);
    const zeroBtn = await screen.findByRole('button', { name: '确认 0 元开通' });
    fireEvent.click(zeroBtn);

    await waitFor(() =>
      expect(paySpy).toHaveBeenCalledWith(
        zeroOrder.id,
        expect.objectContaining({ channelCode: 'ZERO_AMOUNT' }),
      ),
    );
    expect(await screen.findByText(/已就位|支付已完成/)).toBeTruthy();
    expect(detailSpy).toHaveBeenCalledTimes(2);
  });

  it('人工处置不宣称已开通，刷新只查询原单', async () => {
    const order = makeOrder({ paymentStatus: 'PAID', fulfillmentStatus: 'MANUAL_RESOLVED' });
    const read = vi.spyOn(merchantOrderApi, 'getOrderDetail').mockResolvedValue(makeDetail(order));
    const pay = vi.spyOn(merchantOrderApi, 'initiatePayment');
    renderMerchant('/cashier/' + order.id);
    expect(await screen.findByText(/尚未确认权益开通/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '刷新进度' }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(pay).not.toHaveBeenCalled();
  });

  it('AC-06: store_manager 只读隐藏支付按钮，store_operator 拦截 403，风控冻结禁用写操作', async () => {
    const unpaid = makeOrder();
    vi.spyOn(merchantOrderApi, 'listOrders').mockResolvedValue({
      items: [unpaid],
      pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasMore: false },
    });

    // 1. store_manager 可查列表但不可见「去支付」
    renderMerchant('/settings/orders', {
      user: { id: 'usr_mgr' as UserId, name: '李店长', role: 'store_manager' },
    });
    expect(await screen.findByText(/成长版季付套餐/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '去支付' })).toBeNull();
    cleanup();

    // 2. store_operator 访问 /settings/orders 渲染 403
    renderMerchant('/settings/orders', {
      user: { id: 'usr_op' as UserId, name: '小王', role: 'store_operator' },
    });
    expect(await screen.findByText(/你暂时没有访问权限|无权访问|权限不足/)).toBeTruthy();
    cleanup();

    // 3. 风控冻结 isFrozen=true 的老板隐藏支付按钮并展示冻结提示
    renderMerchant('/settings/orders', {
      user: { id: 'usr_owner' as UserId, name: '王老板', role: 'tenant_owner' },
      tenant: {
        id: 'tn_frozen' as TenantId,
        name: '冻结企业',
        status: 'ACTIVE',
        isFrozen: true,
        planCode: 'PRO',
        planName: '成长版',
        creditBalance: 0,
        telecomBalanceMicros: 0,
        entitlementKeys: ['workbench'],
      },
    });
    expect(await screen.findByText(/当前企业账号已冻结/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '去支付' })).toBeNull();
  });
});
