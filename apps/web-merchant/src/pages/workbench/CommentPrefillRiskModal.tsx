import { useState } from 'react';
import { Button, InlineCallout, Modal, Text, toast } from '@lingshu/ui';
import { merchantFetch } from '../../api-client';

export interface CommentPrefillRiskModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onConfirmed?: () => void;
}

/**
 * 924 桌面端辅助定位预填风险确认弹窗（居中 Modal · 零抽屉 · BR-08）
 * 首次开启 DESKTOP_PREFILL 模式前必须由老板或店长阅读风险提示并主动确认。
 */
export function CommentPrefillRiskModal({
  open,
  onClose,
  onConfirmed,
}: CommentPrefillRiskModalProps) {
  const [submitting, setSubmitting] = useState(false);

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      await merchantFetch('/api/v1/merchant/comment-mining/preferences/reply-mode', {
        method: 'PUT',
        body: JSON.stringify({
          replyMode: 'DESKTOP_PREFILL',
          riskAcknowledged: true,
        }),
      });
      toast.success('已开启桌面端辅助定位预填（仅填草稿，绝不自动发送）');
      onConfirmed?.();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '开启失败，请确认权限或套餐状态');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="开启桌面端辅助定位预填（风险知情确认）"
      description="仅在您本机已登录浏览器中定位评论并填入草稿框，绝不自动点击发送。"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={submitting}>
            继续使用轻路径复制
          </Button>
          <Button type="button" variant="primary" onClick={() => void handleConfirm()} disabled={submitting}>
            {submitting ? '开启中…' : '我已知晓，确认开启'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <InlineCallout tone="warn">
          <Text size="label" tone="default">
            平台可能对高频页面定位或跨页回复触发安全校验。如遇到页面改版、电脑离线或 15 秒超时，系统会自动回退为「复制话术 + 直达评论页」，不会中断您的跟进。
          </Text>
        </InlineCallout>
        <div className="flex flex-col gap-1.5">
          <Text size="body" tone="default">
            1. 严格守住不封号红线：系统物理上不包含任何自动发送按钮或批量群发逻辑，每条回复都需您肉眼核对后人工点击发送。
          </Text>
          <Text size="body" tone="default">
            2. 随时可切回轻路径：开启后可在任意评论雷达卡底部一键切回「轻路径复制」。
          </Text>
          <Text size="body" tone="muted">
            3. 权限说明：仅老板或店长可开启此模式，开启后授权运营专员可在工作台使用辅助定位预填。
          </Text>
        </div>
      </div>
    </Modal>
  );
}
