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

const SCHEDULED_NOTICE = '到期金额低于约定或权益范围变化时，将保留服务并重新核对。';
const MODE_OPTIONS = [
  { value: 'STANDARD_REVOKE', label: '标准撤销退款' },
  { value: 'GOODWILL_ALLOWANCE', label: '客诉折让（不回滚权益）' },
  { value: 'SCHEDULED', label: '预约退款' },
];

/** 管理端 /orders 商业订单退款向导 Modal（FR-14 / COPY-09） */
export function AdminSubscriptionRefundModal(props: AdminSubscriptionRefundModalProps) {
  const [refundMode, setRefundMode] = useState<SubscriptionRefundMode | 'SCHEDULED'>('STANDARD_REVOKE');
  const [preview, setPreview] = useState<SubscriptionRefundPreviewDto | null>(null);
  const [revision, refresh] = useState(0);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [amountYuan, setAmountYuan] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [amountError, setAmountError] = useState<string | null>(null);
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [segments, setSegments] = useState<{ id: string; planCode: string; startAt: string; endAt: string }[]>([]);
  const [monthIndex, setMonthIndex] = useState('1');
  const [selectedSegmentIds, setSelectedSegmentIds] = useState<string[]>([]);
  const amountRef = useRef<HTMLInputElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const monthRef = useRef<HTMLInputElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const idemKeyRef = useRef(`sub_rfd_${Date.now()}`);

  useEffect(() => {
    if (!props.open) return;
    setRefundMode('STANDARD_REVOKE');
    setReason('');
    setError(null);
    setAmountError(null);
    setReasonError(null);
  }, [props.open, props.order.id]);

  useEffect(() => {
    if (!props.open || refundMode === 'SCHEDULED') return;
    idemKeyRef.current = `sub_rfd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setLoadingPreview(true);
    setPreview(null);
    setError(null);
    let cancelled = false;
    void adminBillingApi
      .previewSubscriptionRefund({ orderId: props.order.id as OrderId, tenantId: props.order.tenantId,
        idempotencyKey: crypto.randomUUID(), refundMode })
      .then((res) => {
        if (cancelled) return;
        setPreview(res);
        setAmountYuan(Number(res.maxRefundableMicros) > 0 ? microsToYuanString(Number(res.maxRefundableMicros)) : '');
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
  }, [props.open, props.order.id, props.order.tenantId, refundMode, revision]);

  useEffect(() => {
    if (!props.open || refundMode !== 'SCHEDULED') return;
    let cancelled = false;
    void adminBillingApi.listOrderSegments(props.order.tenantId, props.order.id).then((rows) => {
      if (cancelled) return;
      setSegments(rows);
      setSelectedSegmentIds(rows.map((row) => row.id));
    }).catch(() => { if (!cancelled) setSegments([]); });
    return () => { cancelled = true; };
  }, [props.open, props.order.id, props.order.tenantId, refundMode]);

  async function submitScheduled() {
    const month = Number(monthIndex);
    const monthMsg = Number.isInteger(month) && month >= 1 && month <= 12 ? null : '请填写 1 到 12 的服务月序号';
    const reasonMsg = reason.trim().length < 2 ? '请填写退款原因（至少 2 个字符）' : null;
    if (!selectedSegmentIds.length) {
      setError('当前订单没有可预约的服务段');
      return;
    }
    if (monthMsg || reasonMsg) {
      setAmountError(monthMsg);
      setReasonError(reasonMsg);
      (monthMsg ? monthRef : reasonRef).current?.focus();
      return;
    }
    setSubmitting(true);
    try {
      await adminBillingApi.createScheduledRefund({
        tenantId: props.order.tenantId,
        orderId: props.order.id,
        targetSegmentIds: selectedSegmentIds,
        cutoffMonthIndex: month,
        reason: reason.trim(),
        idempotencyKey: idemKeyRef.current,
      });
      toast.success('已提交预约退款');
      props.onOpenChange(false);
      props.onSucceeded();
    } catch (err) {
      setError(err instanceof Error ? err.message : '预约退款提交失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirm() {
    if (refundMode === 'SCHEDULED') return submitScheduled();
    if (!preview || !preview.allowed || submitting) return;
    setError(null);
    setAmountError(null);
    setReasonError(null);
    let amountMicros = 0;
    let amountMsg: string | null = null;
    try {
      amountMicros = yuanStringToMicros(amountYuan.trim());
    } catch {
      amountMsg = '退款金额格式不正确';
    }
    if (!amountMsg && (amountMicros <= 0 || amountMicros > Number(preview.maxRefundableMicros))) {
      amountMsg = `退款金额必须在 ¥0.01 至 ¥${microsToYuanString(Number(preview.maxRefundableMicros))} 之间`;
    }
    const reasonMsg = reason.trim().length < 2 ? '请填写退款原因（至少 2 个字符）' : null;
    // AC-54：行内展示字段错误并聚焦首个出错字段
    if (amountMsg || reasonMsg) {
      setAmountError(amountMsg);
      setReasonError(reasonMsg);
      (amountMsg ? amountRef : reasonRef).current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      await adminBillingApi.createSubscriptionRefund({
        tenantId: props.order.tenantId,
        quoteId: preview.quoteId,
        amountMicros: String(amountMicros),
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
      onOpenChange={(next) => { if (!submitting) props.onOpenChange(next); }}
      title="发起商业订单退款"
      description={`订单：${props.order.subject}（${props.order.id}）`}
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" variant="ghost" disabled={submitting || loadingPreview}
            onClick={() => refresh(v => v + 1)}>重新试算</Button>
          <Button type="button" variant="secondary" disabled={submitting} onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            variant="danger"
            loading={submitting}
            disabled={refundMode === 'SCHEDULED' ? submitting || !selectedSegmentIds.length : !preview || !preview.allowed || loadingPreview}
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
          onValueChange={(v) => setRefundMode(v as SubscriptionRefundMode | 'SCHEDULED')}
          options={MODE_OPTIONS}
        />

        {refundMode === 'SCHEDULED' ? (
          <InlineCallout tone="info">{SCHEDULED_NOTICE}</InlineCallout>
        ) : null}
        {refundMode === 'GOODWILL_ALLOWANCE' ? (
          <InlineCallout tone="warn">
            客诉折让仅向原支付渠道退还指定金额，不会回收已生效的套餐周期、已发放能量点与结转余额。
          </InlineCallout>
        ) : null}

        {refundMode !== 'SCHEDULED' && loadingPreview ? (
          <Skeleton className="h-28 w-full" />
        ) : refundMode !== 'SCHEDULED' && preview ? (
          <Surface tone="plain" border="hairline" radius="md" padding="md" className="space-y-2">
            <div className="flex items-center justify-between">
              <Text size="label" tone="muted">订单实付 / 已退金额</Text>
              <Text size="label" mono>
                ¥{microsToYuanString(props.order.payableAmountMicros)} / ¥{microsToYuanString(props.order.refundedAmountMicros)}
              </Text>
            </div>
            <div className="flex items-center justify-between">
              <Text size="label" tone="muted">本次最大可退上限</Text>
              <Text size="body" weight="semibold" mono tone={preview.allowed ? 'default' : 'danger'}>
                ¥{microsToYuanString(Number(preview.maxRefundableMicros))}
              </Text>
            </div>
            <Text size="label" tone="muted" mono>试算截止 {new Date(preview.cutoff).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}
              {' · '}有效至 {new Date(preview.expiresAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}</Text>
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

        {refundMode === 'SCHEDULED' ? (
          <Surface tone="plain" border="hairline" radius="md" padding="md" className="space-y-2">
            {segments.length ? segments.map((seg) => (
              <Text key={seg.id} size="label" mono>
                {seg.planCode} · {new Date(seg.startAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}
                {' 至 '}
                {new Date(seg.endAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}
              </Text>
            )) : <Text size="label" tone="muted">暂无可预约的服务段</Text>}
          </Surface>
        ) : null}

        <FormField label={refundMode === 'SCHEDULED' ? '截止服务月序号' : '本次退款金额（元）'} id="sub-rfd-yuan" error={amountError}>
          {(c) => (
            <TextInput
              {...c}
              ref={refundMode === 'SCHEDULED' ? monthRef : amountRef}
              inputMode={refundMode === 'SCHEDULED' ? 'numeric' : 'decimal'}
              spellCheck={false}
              name={refundMode === 'SCHEDULED' ? 'cutoffMonthIndex' : 'refundAmountYuan'}
              autoComplete="off"
              disabled={refundMode === 'SCHEDULED' ? submitting : !preview?.allowed || submitting}
              readOnly={refundMode === 'STANDARD_REVOKE'}
              value={refundMode === 'SCHEDULED' ? monthIndex : amountYuan}
              onChange={(e) => {
                if (refundMode === 'SCHEDULED') setMonthIndex(e.target.value);
                else setAmountYuan(e.target.value);
                setError(null);
                setAmountError(null);
              }}
              placeholder={refundMode === 'SCHEDULED' ? '请输入 1 到 12 的服务月序号…' : '请输入不超过上限的退款金额…'}
            />
          )}
        </FormField>

        <FormField label="退款原因" id="sub-rfd-reason" error={reasonError}>
          {(c) => (
            <Textarea
              {...c}
              ref={reasonRef}
              disabled={submitting}
              name="refundReason"
              autoComplete="off"
              rows={2}
              value={reason}
              onChange={(e) => { setReason(e.target.value); setReasonError(null); }}
              placeholder="请填写退款原因或客诉工单号…"
            />
          )}
        </FormField>
      </div>
    </Modal>
  );
}
