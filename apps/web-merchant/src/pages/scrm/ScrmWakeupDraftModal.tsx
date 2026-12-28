import { useEffect, useState } from 'react';
import type { WecomWakeupTier } from '@lingshu/shared';
import { Button, Checkbox, Modal, Text, toast } from '@lingshu/ui';

export interface ScrmWakeupDraftModalProps {
  readonly open: boolean;
  readonly eligibleCount: number;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onConfirm: (tiers: WecomWakeupTier[]) => void;
}

const TIER_OPTIONS: ReadonlyArray<{ readonly value: WecomWakeupTier; readonly label: string; readonly hint: string }> = [
  { value: 'D3', label: '3 天未回聊（近期温客）', hint: '刚咨询不久，适合轻跟进与答疑' },
  { value: 'D7', label: '7 天未回聊（比价观望）', hint: '适合发实拍案例或周末档期提醒' },
  { value: 'D15', label: '15 天未回聊（沉睡唤醒）', hint: '适合结合到店福利做二次激活' },
];

/** 沉默唤醒梯队勾选弹窗：告别写死全选 3/7/15 天 */
export function ScrmWakeupDraftModal({ open, eligibleCount, busy, onClose, onConfirm }: ScrmWakeupDraftModalProps) {
  const [tiers, setTiers] = useState<WecomWakeupTier[]>(['D3', 'D7', 'D15']);

  useEffect(() => {
    if (open) setTiers(['D3', 'D7', 'D15']);
  }, [open]);

  const toggle = (val: WecomWakeupTier, checked: boolean) => {
    setTiers((prev) => (checked ? [...new Set([...prev, val])] : prev.filter((t) => t !== val)));
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title="选择沉默唤醒梯队"
      size="md"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() => {
              if (tiers.length === 0) {
                toast.error('请至少勾选 1 个静默梯队');
                return;
              }
              onConfirm(tiers);
            }}
          >
            AI 生成唤醒方案
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <Text size="label" tone="muted">
          当前可唤醒客户约 <Text mono weight="semibold">{eligibleCount}</Text> 人。系统将自动避开日 1 / 月 4 次与 3 天冷却窗。
        </Text>
        <div className="flex flex-col gap-2">
          {TIER_OPTIONS.map((item) => (
            <div key={item.value} className="flex flex-col gap-0.5">
              <Checkbox
                name={`tier_${item.value}`}
                checked={tiers.includes(item.value)}
                onCheckedChange={(checked) => toggle(item.value, checked)}
                label={item.label}
              />
              <Text size="label" tone="muted" className="pl-6">{item.hint}</Text>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}
