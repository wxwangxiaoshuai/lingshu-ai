import { useEffect, useRef, useState } from 'react';
import {
  formatMicrosCurrency,
  formatMicrosToYuan,
  parsePositiveYuanToMicros,
  PAYMENT_CHANNEL_LABELS,
  type OrderSummaryDto,
  type PaymentTransactionDto,
} from '@lingshu/shared/orders';
import {
  Button,
  FormField,
  InlineCallout,
  Modal,
  StatusBadge,
  Surface,
  Text,
  TextInput,
  Textarea,
  toast,
} from '@lingshu/ui';
import { handleAdminApiError } from '../../api-client';
import { adminOrderApi } from '../../api/order-api';

/** 退款目标均显式绑定具体支付流水与原渠道（避免渠道错配或退错流水） */
export type RefundModalTarget = {
  readonly mode: 'regular' | 'duplicate';
  readonly tx: PaymentTransactionDto;
  readonly remainingMicros: number;
};

export function RetryFulfillmentModal(props: {
  readonly open: boolean;
  readonly order: OrderSummaryDto;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSucceeded: () => void;
}) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open) {
      setReason('');
      setError(null);
    }
  }, [props.open]);

  async function handleSubmit() {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await adminOrderApi.retryFulfillment(props.order.id, reason.trim() || undefined);
      toast.success('已重新触发订单履约');
      props.onOpenChange(false);
      props.onSucceeded();
    } catch (err) {
      handleAdminApiError(err, { onFallback: (msg) => setError(msg) });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="重试订单履约"
      description="将重新触发该已支付订单的业务履约处理器，仅适用于 PAID + FAILED 异常单。"
      footer={
        <>
          <Button variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button variant="primary" loading={submitting} onClick={() => void handleSubmit()}>
            确认重试履约
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}
        <FormField label="重试原因（选填）" description="最多 200 字，将记入平台审计日志">
          {(c) => (
            <Textarea
              {...c}
              rows={3}
              maxLength={200}
              placeholder="例如：上游依赖恢复，手动重试补发权益"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          )}
        </FormField>
      </div>
    </Modal>
  );
}

export function ResolveConflictModal(props: {
  readonly open: boolean;
  readonly order: OrderSummaryDto;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSucceeded: () => void;
}) {
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open) {
      setNote('');
      setError(null);
    }
  }, [props.open]);

  const trimmed = note.trim();
  const isNoteValid = trimmed.length >= 2 && trimmed.length <= 500;

  async function handleSubmit() {
    if (submitting) return;
    if (!isNoteValid) {
      setError('处置说明需为 2~500 字');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await adminOrderApi.resolveConflict(props.order.id, trimmed);
      toast.success('已标记为人工已处置');
      props.onOpenChange(false);
      props.onSucceeded();
    } catch (err) {
      handleAdminApiError(err, { onFallback: (msg) => setError(msg) });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="标记人工已处置"
      description="标记后该订单将不再自动触发履约，请确认已完成线下核实或补偿处理。"
      footer={
        <>
          <Button variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button variant="primary" loading={submitting} onClick={() => void handleSubmit()}>
            确认标记已处置
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <InlineCallout tone="warn">
          标记后该订单将不再自动触发履约，请确认已完成线下核实或补偿处理。
        </InlineCallout>
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}
        <FormField label="处置说明 *" description="请填写 2~500 字线下核实与处置依据">
          {(c) => (
            <Textarea
              {...c}
              rows={4}
              maxLength={500}
              placeholder="例如：已与客户核实，线下完成套餐补差并留档"
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                if (error) setError(null);
              }}
            />
          )}
        </FormField>
      </div>
    </Modal>
  );
}

export function CreateRefundModal(props: {
  readonly open: boolean;
  readonly order: OrderSummaryDto;
  readonly target: RefundModalTarget | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSucceeded: () => void;
}) {
  const [amountYuan, setAmountYuan] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 同一组 (orderId, targetTxId, amountMicros) 重试复用同一 idempotencyKey，防超时双击重复退费（BR-06）
  const idempotencyKeyRef = useRef<{ signature: string; key: string } | null>(null);

  const maxMicros = props.target?.remainingMicros ?? 0;

  useEffect(() => {
    if (props.open && props.target) {
      setAmountYuan(
        props.target.mode === 'duplicate' ? formatMicrosToYuan(props.target.remainingMicros) : '',
      );
      setReason(props.target.mode === 'duplicate' ? '退还重复支付多付款项' : '');
      setError(null);
      idempotencyKeyRef.current = null;
    }
  }, [props.open, props.target]);

  function resolveIdempotencyKey(signature: string): string {
    if (idempotencyKeyRef.current?.signature === signature) {
      return idempotencyKeyRef.current.key;
    }
    const key = `rfd_ui_${props.order.id}_${crypto.randomUUID().slice(0, 12)}`;
    idempotencyKeyRef.current = { signature, key };
    return key;
  }

  async function handleSubmit() {
    if (!props.target || submitting) return;
    const micros = parsePositiveYuanToMicros(amountYuan);
    if (micros === null) {
      setError('请输入大于 0 且最多两位小数的有效退款金额');
      return;
    }
    if (micros > maxMicros) {
      setError(`退款金额不可超过上限 ${formatMicrosCurrency(maxMicros)}`);
      return;
    }
    const trimmedReason = reason.trim();
    if (trimmedReason.length < 2 || trimmedReason.length > 200) {
      setError('退款原因需为 2~200 字');
      return;
    }

    const targetTxId = props.target.tx.id;
    const signature = `${props.order.id}:${targetTxId}:${micros}`;
    const idempotencyKey = resolveIdempotencyKey(signature);

    setSubmitting(true);
    setError(null);
    try {
      await adminOrderApi.createRefund(props.order.id, {
        paymentTransactionId: targetTxId,
        amountMicros: micros,
        reason: trimmedReason,
        idempotencyKey,
      });
      toast.success('原路退款申请已提交');
      props.onOpenChange(false);
      props.onSucceeded();
    } catch (err) {
      handleAdminApiError(err, { onFallback: (msg) => setError(msg) });
    } finally {
      setSubmitting(false);
    }
  }

  const isDuplicate = props.target?.mode === 'duplicate';

  return (
    <Modal
      open={props.open && Boolean(props.target)}
      onOpenChange={props.onOpenChange}
      title={isDuplicate ? '退还重复支付款项' : '发起原路退款'}
      description={
        isDuplicate
          ? '仅对该笔重复支付交易单原路退款，不影响主订单的已支付状态与已开通权益。'
          : '款项将按原支付渠道原路退回，操作不可逆，请核对金额与原因。'
      }
      footer={
        <>
          <Button variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button variant="danger" loading={submitting} onClick={() => void handleSubmit()}>
            确认发起原路退款
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <InlineCallout tone={isDuplicate ? 'info' : 'warn'}>
          {isDuplicate
            ? '仅对该笔重复支付交易单原路退款，不影响主订单的已支付状态与已开通权益。'
            : '原路退款提交后不可撤销；若订单为履约冲突或失败且全额退款，订单将自动收敛为已人工处置。'}
        </InlineCallout>

        {props.target ? (
          <Surface tone="subtle" radius="md" border="hairline" className="space-y-1.5 p-3">
            <div className="flex items-center justify-between gap-2">
              <Text size="label" tone="muted">原路退回渠道</Text>
              <StatusBadge tone="blue">
                {PAYMENT_CHANNEL_LABELS[props.target.tx.channelCode]}
              </StatusBadge>
            </div>
            <div className="flex items-center justify-between gap-2">
              <Text size="label" tone="muted">目标交易单号</Text>
              <Text size="label" mono>{props.target.tx.outTradeNo}</Text>
            </div>
          </Surface>
        ) : null}

        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        <div className="flex items-center justify-between">
          <Text size="label" tone="muted">
            剩余可退 <Text as="span" size="label" weight="semibold" mono>{formatMicrosCurrency(maxMicros)}</Text>
          </Text>
          <Button
            size="sm"
            variant="text"
            onClick={() => {
              setAmountYuan(formatMicrosToYuan(maxMicros));
              if (error) setError(null);
            }}
          >
            填入全额
          </Button>
        </div>

        <FormField label="退款金额（元）*" description="精确到分（0.01 元），内部自动转为整数微元提交">
          {(c) => (
            <TextInput
              {...c}
              name="refundAmountYuan"
              autoComplete="off"
              inputMode="decimal"
              placeholder="例如 99.00"
              value={amountYuan}
              onChange={(e) => {
                setAmountYuan(e.target.value);
                if (error) setError(null);
              }}
            />
          )}
        </FormField>

        <FormField label="退款原因 *" description="2~200 字，将同步至渠道退款单与审计日志">
          {(c) => (
            <Textarea
              {...c}
              rows={3}
              maxLength={200}
              placeholder="请输入退款原因"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (error) setError(null);
              }}
            />
          )}
        </FormField>
      </div>
    </Modal>
  );
}
