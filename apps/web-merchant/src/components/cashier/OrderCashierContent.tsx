import { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  formatMicrosCurrency,
  getFulfillmentStatusMeta,
  ORDER_PAYMENT_STATUS_META,
  type OrderDetailDto,
  type OrderSummaryDto,
} from '@lingshu/shared/orders';
import type { OrderId } from '@lingshu/shared';
import { hasPermission } from '@lingshu/shared/permissions';
import {
  AlertDialog,
  Button,
  CashierChannelSelector,
  CashierHeader,
  CashierQrStage,
  CashierZeroCard,
  Divider,
  InlineCallout,
  Skeleton,
  StatusBadge,
  Surface,
  Text,
  Textarea,
  toast,
  type CashierChannelOption,
} from '@lingshu/ui';
import { CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import { handleMerchantApiError } from '../../api-client';
import { merchantOrderApi } from '../../api/order-api';
import { useMerchantSession } from '../../session/merchant-session';

const POLL_INTERVAL_MS = 3_000;
const SYNC_THROTTLE_SECONDS = 5;

/** 收银台多渠道扩展位配置（当前启用微信扫码，支付宝/对公转账预留标准扩展槽） */
const CASHIER_CHANNEL_SLOTS: readonly CashierChannelOption[] = [
  {
    code: 'WECHAT_NATIVE',
    label: '微信支付',
    desc: '扫码即刻到账',
    badge: '推荐',
    enabled: true,
  },
  {
    code: 'ALIPAY_NATIVE',
    label: '支付宝',
    desc: '扫码快捷支付',
    badge: '即将支持',
    enabled: false,
  },
  {
    code: 'BANK_TRANSFER',
    label: '对公转账',
    desc: '公对公汇款',
    badge: '即将支持',
    enabled: false,
  },
];

function findReusableNativeCodeUrl(detail: OrderDetailDto): string | null {
  const pending = detail.transactions.find(
    (tx) => tx.status === 'PENDING' && tx.channelCode === 'WECHAT_NATIVE',
  );
  const codeUrl = pending?.payParamsSnapshot?.codeUrl;
  return typeof codeUrl === 'string' && codeUrl.length > 0 ? codeUrl : null;
}

function formatCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.floor(remainingMs / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export interface OrderCashierContentProps {
  readonly orderId: OrderId;
  readonly onPaidSuccess?: (order: OrderSummaryDto) => void;
  readonly onOrderClosed?: (order: OrderSummaryDto) => void;
  readonly onViewOrderList?: () => void;
}

/** 商家端通用收银台核心组件（被 OrderCashierModal 与 /cashier/:orderId 共享） */
export function OrderCashierContent({
  orderId,
  onPaidSuccess,
  onOrderClosed,
  onViewOrderList,
}: OrderCashierContentProps) {
  const { user, tenant } = useMerchantSession();
  const canManageBilling = user ? hasPermission(user.role, 'billing.manage') : false;
  const isRiskFrozen = tenant?.isFrozen === true;
  const isFrozenReadonly = tenant?.status === 'FROZEN_READONLY' && !isRiskFrozen;
  const isWriteBlocked = !canManageBilling || isRiskFrozen;

  const [detail, setDetail] = useState<OrderDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncCooldown, setSyncCooldown] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  const [closeReason, setCloseReason] = useState('');
  const [closing, setClosing] = useState(false);
  const autoInitiatedRef = useRef<string | null>(null);
  const paidNotifiedRef = useRef(false);

  const renderQrFromUrl = useCallback(async (codeUrl: string) => {
    const dataUrl = await QRCode.toDataURL(codeUrl, { width: 200, margin: 2 });
    setQrDataUrl(dataUrl);
  }, []);

  const refreshDetail = useCallback(async (): Promise<OrderDetailDto | null> => {
    try {
      const next = await merchantOrderApi.getOrderDetail(orderId);
      setDetail(next);
      setLoadError(null);
      if (next.order.paymentStatus === 'PAID' && !paidNotifiedRef.current) {
        paidNotifiedRef.current = true;
        onPaidSuccess?.(next.order);
      }
      return next;
    } catch (err) {
      handleMerchantApiError(err, { onFallback: (msg) => setLoadError(msg) });
      return null;
    }
  }, [orderId, onPaidSuccess]);

  const handleInitiatePay = useCallback(
    async (channelCode: 'WECHAT_NATIVE' | 'ZERO_AMOUNT') => {
      if (isWriteBlocked || submitting) return;
      setSubmitting(true);
      setInlineError(null);
      try {
        const idempotencyKey = `pay_ui_${orderId}_${crypto.randomUUID().slice(0, 12)}`;
        const result = await merchantOrderApi.initiatePayment(orderId, { channelCode, idempotencyKey });
        if (result.kind === 'already_paid') {
          await refreshDetail();
          toast.success(result.message);
          return;
        }
        if (result.kind === 'state_changed') {
          await refreshDetail();
          toast.info(result.message);
          return;
        }
        if (result.data.order.paymentStatus === 'PAID') {
          await refreshDetail();
          return;
        }
        const codeUrl = typeof result.data.payParams.codeUrl === 'string' ? result.data.payParams.codeUrl : '';
        if (!codeUrl) {
          throw new Error('支付二维码参数缺失，请点击重新获取');
        }
        await renderQrFromUrl(codeUrl);
        await refreshDetail();
      } catch (err) {
        handleMerchantApiError(err, { onFallback: (msg) => setInlineError(msg) });
      } finally {
        setSubmitting(false);
      }
    },
    [isWriteBlocked, orderId, refreshDetail, renderQrFromUrl, submitting],
  );

  // 首次加载订单详情，若已有未过期 PENDING 微信 Native 交易直接复用 codeUrl（DR-05）
  useEffect(() => {
    let cancelled = false;
    paidNotifiedRef.current = false;
    autoInitiatedRef.current = null;
    setQrDataUrl(null);
    setInlineError(null);
    setLoading(true);
    void (async () => {
      const next = await refreshDetail();
      if (cancelled) return;
      setLoading(false);
      if (!next) return;
      const { order } = next;
      const expired = Date.now() >= new Date(order.expiresAt).getTime();
      if (order.paymentStatus !== 'UNPAID' || expired || order.payableAmountMicros === 0) return;
      const reusable = findReusableNativeCodeUrl(next);
      if (reusable) {
        try {
          await renderQrFromUrl(reusable);
        } catch {
          setInlineError('二维码渲染失败，请点击重新获取');
        }
      } else if (!isWriteBlocked && autoInitiatedRef.current !== orderId) {
        autoInitiatedRef.current = orderId;
        void handleInitiatePay('WECHAT_NATIVE');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [orderId]); // eslint-disable-line react-hooks/exhaustive-deps

  const order = detail?.order;
  const remainingMs = order ? Math.max(0, new Date(order.expiresAt).getTime() - nowMs) : 0;
  const isExpired = order ? remainingMs <= 0 : false;
  // 零元单也需驱动时钟以实时感知超时失效（CR-05）；仅需线上扫码付款的订单才启动 3s 轮询
  const isActiveUnpaid = Boolean(order && order.paymentStatus === 'UNPAID' && !isExpired);
  const shouldPoll = Boolean(isActiveUnpaid && order && order.payableAmountMicros > 0);

  // 倒计时每秒刷新 + 主动查单冷却每秒递减
  useEffect(() => {
    if (!isActiveUnpaid && syncCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
      setSyncCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isActiveUnpaid, syncCooldown]);

  // 待支付扫码期间每 3 秒轮询，状态变更/超时/卸载立即清理（BR-05）
  useEffect(() => {
    if (!shouldPoll) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (cancelled) return;
      void refreshDetail();
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [shouldPoll, refreshDetail]);

  async function handleSyncStatus() {
    if (syncCooldown > 0 || syncing) return;
    setSyncing(true);
    setInlineError(null);
    try {
      const res = await merchantOrderApi.syncOrderStatus(orderId);
      await refreshDetail();
      if (res.throttled) {
        setSyncCooldown(SYNC_THROTTLE_SECONDS);
        toast.info('刷新过于频繁，请稍候再试');
        return;
      }
      if (res.order.paymentStatus !== 'PAID') {
        toast.info('暂未检测到支付完成，如刚完成付款请稍候再试');
      }
    } catch (err) {
      handleMerchantApiError(err, { onFallback: (msg) => setInlineError(msg) });
    } finally {
      setSyncing(false);
    }
  }

  async function handleConfirmClose() {
    if (closing || isWriteBlocked) return;
    setClosing(true);
    try {
      const res = await merchantOrderApi.closeOrder(orderId, closeReason.trim() || undefined);
      setCloseDialogOpen(false);
      setCloseReason('');
      const latest = await refreshDetail();
      if (res.kind === 'already_paid') {
        toast.success(res.message);
      } else if (res.kind === 'already_closed') {
        toast.info(res.message);
      } else {
        toast.success('订单已取消');
        if (latest) onOrderClosed?.(latest.order);
      }
    } catch (err) {
      handleMerchantApiError(err, { onFallback: (msg) => setInlineError(msg) });
    } finally {
      setClosing(false);
    }
  }

  if (loading && !detail) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-52 w-full" />
      </div>
    );
  }

  if (loadError || !order) {
    return (
      <InlineCallout tone="error">
        <div className="flex items-center justify-between gap-3">
          <span>收银台加载失败：{loadError ?? '未找到订单信息'}</span>
          <Button size="sm" variant="secondary" onClick={() => void refreshDetail()}>
            重新加载
          </Button>
        </div>
      </InlineCallout>
    );
  }

  const isPaidLike =
    order.paymentStatus === 'PAID' ||
    order.paymentStatus === 'PARTIAL_REFUNDED' ||
    order.paymentStatus === 'REFUNDED';
  const fulfillmentMeta = getFulfillmentStatusMeta(order.paymentStatus, order.fulfillmentStatus);

  return (
    <div className="flex flex-col gap-4">
      {isRiskFrozen ? (
        <InlineCallout tone="error">
          当前企业账号已冻结，暂不可发起支付或取消订单，请联系平台客服处理。
        </InlineCallout>
      ) : null}
      {!canManageBilling && !isRiskFrozen ? (
        <InlineCallout tone="info">
          当前账号仅支持查看订单与刷新状态，如需支付或取消订单，请联系企业主理人操作。
        </InlineCallout>
      ) : null}
      {isFrozenReadonly && order.paymentStatus === 'UNPAID' ? (
        <InlineCallout tone="warn">
          完成当前订单支付后，系统将自动为您恢复企业正常经营权限。
        </InlineCallout>
      ) : null}

      <CashierHeader
        subject={order.subject}
        orderId={order.id}
        formattedAmount={formatMicrosCurrency(order.payableAmountMicros)}
        countdownText={
          order.paymentStatus === 'UNPAID' && !isExpired && order.payableAmountMicros > 0
            ? formatCountdown(remainingMs)
            : null
        }
        isUrgent={remainingMs < 180_000}
        onCopyOrderId={() => {
          void navigator.clipboard?.writeText(order.id);
          toast.success('订单号已复制');
        }}
      />

      {inlineError ? <InlineCallout tone="error">{inlineError}</InlineCallout> : null}

      {isPaidLike ? (
        <Surface tone="subtle" radius="lg" border="hairline" className="flex flex-col items-center gap-3 p-6 text-center">
          <CheckCircle2 className="size-10" aria-hidden="true" />
          <Text as="p" size="section" weight="semibold">支付已完成</Text>
          <div className="flex items-center gap-2">
            <StatusBadge tone={ORDER_PAYMENT_STATUS_META[order.paymentStatus].tone}>
              {ORDER_PAYMENT_STATUS_META[order.paymentStatus].label}
            </StatusBadge>
            <StatusBadge tone={fulfillmentMeta.tone}>{fulfillmentMeta.label}</StatusBadge>
          </div>
          <Text as="p" size="label" tone="muted">
            {order.fulfillmentStatus === 'SUCCEEDED' || order.fulfillmentStatus === 'MANUAL_RESOLVED'
              ? '相关权益已开通，可前往订单与账单查看完整记录。'
              : order.fulfillmentStatus === 'PENDING'
                ? '支付已完成，正在为您开通权益，请稍候片刻。'
                : '支付已完成，权益开通异常，请联系客服处理，上方订单号可一键复制。'}
          </Text>
          {onViewOrderList ? (
            <Button size="sm" variant="primary" onClick={onViewOrderList}>
              返回订单与账单
            </Button>
          ) : null}
        </Surface>
      ) : order.paymentStatus === 'CLOSED' ? (
        <Surface tone="subtle" radius="lg" border="hairline" className="flex flex-col items-center gap-2 p-6 text-center">
          <XCircle className="size-9" aria-hidden="true" />
          <Text as="p" size="section" weight="semibold">订单已关闭</Text>
          <Text as="p" size="label" tone="muted">
            {order.closeReason ? `关闭原因：${order.closeReason}` : '该订单已关闭，不可继续支付。'}
          </Text>
        </Surface>
      ) : isExpired ? (
        <Surface tone="subtle" radius="lg" border="hairline" className="flex flex-col items-center gap-3 p-6 text-center">
          <Text as="p" size="section" weight="semibold">订单已超时失效</Text>
          <Text as="p" size="label" tone="muted">
            当前订单已超过支付有效期，如您刚完成扫码付款，请点击下方按钮核验最新状态。
          </Text>
          <Button
            size="sm"
            variant="secondary"
            loading={syncing}
            disabled={syncCooldown > 0}
            onClick={() => void handleSyncStatus()}
          >
            {syncCooldown > 0 ? `刷新状态 (${syncCooldown}s)` : '刷新状态'}
          </Button>
        </Surface>
      ) : order.payableAmountMicros === 0 ? (
        <CashierZeroCard
          originalAmount={formatMicrosCurrency(order.originalAmountMicros)}
          discountAmount={formatMicrosCurrency(order.discountAmountMicros)}
          action={
            <Button
              variant="primary"
              size="lg"
              loading={submitting}
              disabled={isWriteBlocked}
              onClick={() => void handleInitiatePay('ZERO_AMOUNT')}
            >
              确认 0 元开通
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-4">
          <CashierChannelSelector options={CASHIER_CHANNEL_SLOTS} selectedCode="WECHAT_NATIVE" />
          <CashierQrStage
            qrDataUrl={qrDataUrl}
            loading={submitting}
            channelLabel="微信扫码支付"
            fallbackAction={
              <Button
                size="sm"
                variant="primary"
                disabled={isWriteBlocked}
                onClick={() => void handleInitiatePay('WECHAT_NATIVE')}
              >
                获取微信支付二维码
              </Button>
            }
          />

          <Divider />

          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <Button
              size="sm"
              variant="secondary"
              loading={syncing}
              disabled={syncCooldown > 0}
              onClick={() => void handleSyncStatus()}
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {syncCooldown > 0 ? `刷新状态 (${syncCooldown}s)` : '我已支付，刷新状态'}
            </Button>
            <div className="flex items-center gap-2">
              {!isWriteBlocked ? (
                <>
                  <Button
                    size="sm"
                    variant="text"
                    loading={submitting}
                    onClick={() => void handleInitiatePay('WECHAT_NATIVE')}
                  >
                    重新获取二维码
                  </Button>
                  <Button
                    size="sm"
                    variant="danger-outline"
                    onClick={() => setCloseDialogOpen(true)}
                  >
                    取消订单
                  </Button>
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}

      <AlertDialog
        open={closeDialogOpen}
        onOpenChange={setCloseDialogOpen}
        tone="danger"
        title="确认取消该订单？"
        description="取消后订单将关闭且不可继续支付；如您已完成付款，系统将自动核验并保留付款记录。"
        confirmLabel="确认取消订单"
        loading={closing}
        onConfirm={() => void handleConfirmClose()}
      >
        <div className="mt-3">
          <Textarea
            aria-label="取消原因（选填）"
            placeholder="选填取消原因（最多 200 字）"
            maxLength={200}
            rows={2}
            value={closeReason}
            onChange={(e) => setCloseReason(e.target.value)}
          />
        </div>
      </AlertDialog>
    </div>
  );
}
