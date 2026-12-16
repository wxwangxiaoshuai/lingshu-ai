import { useState } from 'react';
import type { MerchantSubscriptionViewDto } from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  Divider,
  InlineCallout,
  Modal,
  Surface,
  Text,
  toast,
} from '@lingshu/ui';
import { MerchantApiError } from '../../api-client';
import { merchantSubscriptionApi } from '../../api/subscription-api';
import { formatDateOnly } from './credit-labels';

export interface DowngradeDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly view: MerchantSubscriptionViewDto | null;
  readonly onSuccess: () => void;
}

/** 商家端无损预约降级弹窗（FR-06 / COPY-06：强调门店、员工与数据零影响） */
export function DowngradeDialog(props: DowngradeDialogProps) {
  const [submitting, setSubmitting] = useState(false);
  const periodEnd = formatDateOnly(props.view?.subscription.currentPeriodEnd ?? null);

  async function handleConfirm() {
    if (submitting) return;
    setSubmitting(true);
    try {
      await merchantSubscriptionApi.scheduleDowngrade('LITE');
      toast.success('已为您预约下周期切换至轻量获客组，随时可取消预约');
      props.onOpenChange(false);
      props.onSuccess();
    } catch (err) {
      toast.error(err instanceof MerchantApiError ? err.message : '预约切换失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="预约下周期切换至轻量获客组"
      description={`当前周期（至 ${periodEnd}）继续完整享受全能增长小队权益`}
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            保持全能增长小队
          </Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleConfirm()}>
            确认预约切换
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <InlineCallout tone="info">
          下周期切换为「轻量获客组」后，您的门店、员工账号、桌面端与全部历史数据均不受任何影响（零冻结、零删除）。仅高阶 AI 员工转为按次临时雇佣，免费素材空间调整为 20 GB（超额部分按天从能量点灵活抵扣，清理即停）。
        </InlineCallout>

        <Surface tone="subtle" radius="md" padding="md" className="space-y-2.5">
          <Text size="label" weight="semibold">下周期权益变化对照</Text>
          <Divider />
          <div className="flex items-center justify-between">
            <Text size="label" tone="muted">高阶 AI 员工（雷达/外呼/法务/直播等）</Text>
            <Text size="label">全员在编 → 按次临时雇佣（20 点/次）</Text>
          </div>
          <div className="flex items-center justify-between">
            <Text size="label" tone="muted">月赠能量点（均享 50% 结转）</Text>
            <Text size="label" mono>55,000 → 15,000 点/月</Text>
          </div>
          <div className="flex items-center justify-between">
            <Text size="label" tone="muted">免费素材空间</Text>
            <Text size="label" mono>100 GB → 20 GB</Text>
          </div>
          <div className="flex items-center justify-between">
            <Text size="label" tone="muted">云端并发上限</Text>
            <Text size="label" mono>10 路 → 3 路</Text>
          </div>
          <div className="flex items-center justify-between">
            <Text size="label" tone="muted">加油包折扣</Text>
            <Text size="label">8.5 折 → 标准阶梯价</Text>
          </div>
        </Surface>
      </div>
    </Modal>
  );
}

export interface CancelDowngradeDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSuccess: () => void;
}

/** 取消预约降级二次确认弹窗 */
export function CancelDowngradeDialog(props: CancelDowngradeDialogProps) {
  const [submitting, setSubmitting] = useState(false);

  async function handleConfirm() {
    if (submitting) return;
    setSubmitting(true);
    try {
      await merchantSubscriptionApi.cancelDowngrade();
      toast.success('已取消预约切换，将继续保留全能增长小队');
      props.onOpenChange(false);
      props.onSuccess();
    } catch (err) {
      toast.error(err instanceof MerchantApiError ? err.message : '取消预约失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AlertDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="确认取消预约切换？"
      description="取消后，您的企业将在下个周期继续保留当前全能增长小队方案。"
      confirmLabel="确认取消预约"
      loading={submitting}
      onConfirm={() => void handleConfirm()}
    />
  );
}
