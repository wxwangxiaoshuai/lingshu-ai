import { useEffect, useState } from 'react';
import {
  formatMicrosCurrency,
  formatMicrosToYuan,
  parseNonNegativeYuanToMicros,
  type OrderSummaryDto,
} from '@lingshu/shared/orders';
import {
  Button,
  FormField,
  InlineCallout,
  Modal,
  Surface,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { adminOrderApi } from '../../api/order-api';

export interface AdminAdjustOrderPriceModalProps {
  readonly open: boolean;
  readonly order: OrderSummaryDto;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSucceeded: () => void;
}

/** 管理端待支付订单改价弹窗（FR-16 / AC-09：支持 0 元单、0.01 元小额测试单与商务议价降价） */
export function AdminAdjustOrderPriceModal(props: AdminAdjustOrderPriceModalProps) {
  const [amountYuan, setAmountYuan] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    setAmountYuan(formatMicrosToYuan(props.order.payableAmountMicros));
    setReason('');
    setError(null);
  }, [props.open, props.order.id, props.order.payableAmountMicros]);

  function applyQuickPreset(yuanText: string, defaultReason: string) {
    setAmountYuan(yuanText);
    if (!reason.trim()) {
      setReason(defaultReason);
    }
    setError(null);
  }

  async function handleConfirm() {
    if (submitting) return;
    setError(null);
    const parsedMicros = parseNonNegativeYuanToMicros(amountYuan);
    if (parsedMicros === null) {
      setError('请输入合法的非负金额，最多保留两位小数（如 0.00、0.01 或 99.00）');
      return;
    }
    if (parsedMicros > props.order.originalAmountMicros) {
      setError(`调整后应付金额不能高于订单原价 ${formatMicrosCurrency(props.order.originalAmountMicros)}`);
      return;
    }
    if (reason.trim().length < 2) {
      setError('请填写改价原因（至少 2 个字符）');
      return;
    }

    setSubmitting(true);
    try {
      const res = await adminOrderApi.adjustOrderPrice(props.order.id, {
        payableAmountMicros: parsedMicros,
        reason: reason.trim(),
      });
      toast.success(
        res.closedPendingTxId
          ? `应付金额已调整为 ${formatMicrosCurrency(parsedMicros)}，旧微信二维码已自动作废`
          : `应付金额已调整为 ${formatMicrosCurrency(parsedMicros)}`,
      );
      props.onOpenChange(false);
      props.onSucceeded();
    } catch (err) {
      setError(err instanceof Error ? err.message : '调整应付金额失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="调整待支付订单应付金额"
      description={`订单：${props.order.subject}（${props.order.id}）`}
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleConfirm()}>
            确认调整价格
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Surface tone="plain" border="hairline" radius="md" padding="md" className="grid grid-cols-2 gap-3">
          <div>
            <Text size="label" tone="muted">订单原价（上限）</Text>
            <Text as="div" size="body" weight="semibold" mono>
              {formatMicrosCurrency(props.order.originalAmountMicros)}
            </Text>
          </div>
          <div>
            <Text size="label" tone="muted">当前应付金额</Text>
            <Text as="div" size="body" weight="semibold" mono>
              {formatMicrosCurrency(props.order.payableAmountMicros)}
            </Text>
          </div>
        </Surface>

        <InlineCallout tone="info">
          改价后将自动作废该订单尚未付款的旧微信二维码，并同步更新订阅升档残值与商业退款上限基数；若距过期不足 10 分钟将自动顺延至 30 分钟。
        </InlineCallout>

        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        <div className="space-y-2">
          <Text size="label" weight="medium">快捷测试预设</Text>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => applyQuickPreset('0.00', '测试环境免单验证（0元单直通）')}
            >
              ¥0.00（测试免单）
            </Button>
            {props.order.originalAmountMicros >= 10_000 ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => applyQuickPreset('0.01', '测试环境小额实付验证（¥0.01）')}
              >
                ¥0.01（小额测试）
              </Button>
            ) : null}
          </div>
        </div>

        <FormField label="调整后应付金额（元）" id="adjust-order-yuan">
          {(c) => (
            <TextInput
              {...c}
              name="payableAmountYuan"
              autoComplete="off"
              value={amountYuan}
              onChange={(e) => setAmountYuan(e.target.value)}
              placeholder="精确到分，如 0.00、0.01 或 299.00…"
            />
          )}
        </FormField>

        <FormField label="改价原因" id="adjust-order-reason">
          {(c) => (
            <Textarea
              {...c}
              name="adjustPriceReason"
              autoComplete="off"
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="请填写商务议价依据或测试验收说明…"
            />
          )}
        </FormField>
      </div>
    </Modal>
  );
}
