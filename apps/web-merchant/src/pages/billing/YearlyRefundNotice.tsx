import { useState } from 'react';
import { Button, InlineCallout, Text } from '@lingshu/ui';

/** PRD C14：年付购买前必须展示的退款与额外赠分折价说明（BR-01 / BR-06 / AC-04） */
export const YEARLY_REFUND_NOTICE =
  '提前退订按购买时月价累计，每个服务季度以季付价为上限。当月按时间和基础积分使用比例较高者计算。已用额外赠分按购买时月价乘以已用赠分占一个月基础积分的比例抵扣。';

export function YearlyRefundNotice() {
  const [open, setOpen] = useState(false);
  return (
    <InlineCallout tone="info">
      <div className="space-y-2" aria-live="polite">
        <Text as="p" size="label">{YEARLY_REFUND_NOTICE}</Text>
        <Button type="button" size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(v => !v)}>
          查看退款规则
        </Button>
        {open ? (
          <Text as="p" size="label" tone="muted">
            已满一个服务月后退订，系统先扣除已用服务月费用，再扣除已用额外赠分折价；
            未用部分按原支付路径退回，退款金额以确认前的试算为准。
          </Text>
        ) : null}
      </div>
    </InlineCallout>
  );
}
