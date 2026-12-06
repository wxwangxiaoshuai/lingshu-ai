import { useEffect, useRef, useState } from 'react';
import type {
  OrderDetailDto,
  OrderId,
  OrderSummaryDto,
  SubscriptionRefundMode,
} from '@lingshu/shared';
import { microsToYuanString, yuanStringToMicros } from '@lingshu/shared/money';
import { SUBSCRIPTION_BIZ_DOMAIN_KEY } from '@lingshu/shared/subscription-views';
import {
  Button,
  Divider,
  FormField,
  InlineCallout,
  Modal,
  SegmentedControl,
  Skeleton,
  Surface,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { adminBillingApi, type SubscriptionRefundPreviewDto } from '../../api/billing-api';

/**
 * 判断单条支付流水是否应走 984 商业退款向导（FR-14 / FR-C02）：
 * 仅商业订阅单的主支付流水（SUCCEEDED 且为 paidTxId 且非零元流水）走商业退款向导；
 * DUPLICATE_PAID 多付款退还与非商业订单均继续走 994 原通道，零误回滚。
 */
export function shouldUseSubscriptionRefundWizard(
  order: OrderSummaryDto,
  tx: OrderDetailDto['transactions'][number],
): boolean {
  return (
    order.bizDomain === SUBSCRIPTION_BIZ_DOMAIN_KEY &&
    tx.status === 'SUCCEEDED' &&
    tx.id === order.paidTxId &&
    tx.channelCode !== 'ZERO_AMOUNT'
  );
}

export interface AdminSubscriptionRefundModalProps {
  readonly open: boolean;
  readonly order: OrderSummaryDto;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSucceeded: () => void;
}

const MODE_OPTIONS = [
  { value: 'STANDARD_REVOKE', label: '标准撤销退款' },
  { value: 'GOODWILL_ALLOWANCE', label: '客诉折让（不回滚权益）' },
];

/** 管理端 /orders 商业订单退款向导 Modal（FR-14 / COPY-09） */
export function AdminSubscriptionRefundModal(props: AdminSubscriptionRefundModalProps) {
  const [refundMode, setRefundMode] = useState<SubscriptionRefundMode>('STANDARD_REVOKE');
  const [preview, setPreview] = useState<SubscriptionRefundPreviewDto | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [amountYuan, setAmountYuan] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const idemKeyRef = useRef(`sub_rfd_${Date.now()}`);

  useEffect(() => {
    if (!props.open) return;
    setRefundMode('STANDARD_REVOKE');
    setReason('');
    setError(null);
  }, [props.open, props.order.id]);

  useEffect(() => {
    if (!props.open) return;
    idemKeyRef.current = `sub_rfd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setLoadingPreview(true);
    setError(null);
    let cancelled = false;
    void adminBillingApi
      .previewSubscriptionRefund({ orderId: props.order.id as OrderId, refundMode })
      .then((res) => {
        if (cancelled) return;
        setPreview(res);
        setAmountYuan(res.maxRefundableMicros > 0 ? microsToYuanString(res.maxRefundableMicros) : '');
      })
      .catch((err) => {
        if (!cancelled) {
          setPreview(null);
          setError(err instanceof Error ? err.message : '商业退款试算失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPreview(false);
      });
    return () => {
      cancelled = true;
    };
  }, [props.open, props.order.id, refundMode]);

  async function handleConfirm() {
    if (!preview || !preview.allowed || submitting) return;
    setError(null);
    let amountMicros: number;
    try {
      amountMicros = yuanStringToMicros(amountYuan.trim());
    } catch {
      setError('退款金额格式不正确');
      return;
    }
    if (amountMicros <= 0 || amountMicros > preview.maxRefundableMicros) {
      setError(`退款金额必须在 ¥0.01 至 ¥${microsToYuanString(preview.maxRefundableMicros)} 之间`);
      return;
    }
    if (reason.trim().length < 2) {
      setError('请填写退款原因（至少 2 个字符）');
      return;
    }

    setSubmitting(true);
    try {
      await adminBillingApi.createSubscriptionRefund({
        orderId: props.order.id as OrderId,
        refundMode,
        amountMicros,
        reason: reason.trim(),
        idempotencyKey: idemKeyRef.current,
      });
      toast.success('商业退款已提交，系统将按所选策略执行原路退还与权益处理');
      props.onOpenChange(false);
      props.onSucceeded();
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交商业退款失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="发起商业订单退款"
      description={`订单：${props.order.subject}（${props.order.id}）`}
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            variant="danger"
            loading={submitting}
            disabled={!preview || !preview.allowed || loadingPreview}
            onClick={() => void handleConfirm()}
          >
            确认发起退款
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <SegmentedControl
          aria-label="选择商业退款模式"
          value={refundMode}
          onValueChange={(v) => setRefundMode(v as SubscriptionRefundMode)}
          options={MODE_OPTIONS}
        />

        {refundMode === 'GOODWILL_ALLOWANCE' ? (
          <InlineCallout tone="warn">
            客诉折让仅向原支付渠道退还指定金额，不会回收已生效的套餐周期、已发放能量点与结转余额。
          </InlineCallout>
        ) : null}

        {loadingPreview ? (
          <Skeleton className="h-28 w-full" />
        ) : preview ? (
          <Surface tone="subtle" radius="md" padding="md" className="space-y-2">
            <div className="flex items-center justify-between">
              <Text size="label" tone="muted">订单实付 / 已退金额</Text>
              <Text size="label" mono>
                ¥{microsToYuanString(props.order.payableAmountMicros)} / ¥{microsToYuanString(props.order.refundedAmountMicros)}
              </Text>
            </div>
            <div className="flex items-center justify-between">
              <Text size="label" tone="muted">本次最大可退上限</Text>
              <Text size="body" weight="semibold" mono tone={preview.allowed ? 'default' : 'danger'}>
                ¥{microsToYuanString(preview.maxRefundableMicros)}
              </Text>
            </div>
            <Divider />
            <Text as="p" size="label" tone="muted">
              {refundMode === 'STANDARD_REVOKE'
                ? '标准撤销将同步回滚对应订阅周期权益，并连带回收原单未用月赠能量点与衍生结转桶（不恢复首月特惠资格）。'
                : '客诉折让不触发任何订阅降级或能量点回收。'}
            </Text>
            {!preview.allowed ? (
              <InlineCallout tone="error">
                服务期已满或能量点已耗尽，当前标准可退上限为 ¥0.00；如属客诉场景，请切换上方「客诉折让（不回滚权益）」。
              </InlineCallout>
            ) : null}
          </Surface>
        ) : null}

        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        <FormField label="本次退款金额（元）" id="sub-rfd-yuan">
          {(c) => (
            <TextInput
              {...c}
              name="refundAmountYuan"
              autoComplete="off"
              disabled={!preview?.allowed}
              value={amountYuan}
              onChange={(e) => setAmountYuan(e.target.value)}
              placeholder="请输入不超过上限的退款金额…"
            />
          )}
        </FormField>

        <FormField label="退款原因" id="sub-rfd-reason">
          {(c) => (
            <Textarea
              {...c}
              name="refundReason"
              autoComplete="off"
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="请填写退款原因或客诉工单号…"
            />
          )}
        </FormField>
      </div>
    </Modal>
  );
}
