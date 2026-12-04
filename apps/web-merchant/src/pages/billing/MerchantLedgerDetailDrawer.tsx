import { Drawer, EmptyState, ScrollArea, StatusBadge, Surface, Text } from '@lingshu/ui';
import type { MerchantCreditLedgerDto } from '../../api/credit-api';
import {
  formatDateTime,
  formatMeterKeyForMerchant,
  LEDGER_ENTRY_META,
} from './credit-labels';

export interface MerchantLedgerDetailDrawerProps {
  readonly entry: MerchantCreditLedgerDto | null;
  readonly open: boolean;
  readonly storeName?: string;
  readonly showStore: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** 商家端变动流水详情抽屉：展示积分桶扣减明细，严格屏蔽成本/收入/单价等平台财务字段（BR-03） */
export function MerchantLedgerDetailDrawer({
  entry,
  open,
  storeName,
  showStore,
  onOpenChange,
}: MerchantLedgerDetailDrawerProps) {
  if (!entry) return null;

  const entryMeta = LEDGER_ENTRY_META[entry.entryType];
  const deltaText = entry.deltaPoints > 0 ? `+${entry.deltaPoints.toLocaleString()}` : entry.deltaPoints.toLocaleString();

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title="积分变动与扣减明细"
      description={formatDateTime(entry.createdAt)}
    >
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3">
          <Surface tone="subtle" radius="md" padding="md" className="space-y-1">
            <Text size="label" tone="muted">本次变动</Text>
            <Text
              as="div"
              size="heading"
              weight="semibold"
              mono
              tone={entry.deltaPoints > 0 ? 'success' : 'default'}
            >
              {deltaText} 点
            </Text>
          </Surface>
          <Surface tone="subtle" radius="md" padding="md" className="space-y-1">
            <Text size="label" tone="muted">变动后桶内余额</Text>
            <Text as="div" size="heading" weight="semibold" mono>
              {entry.balanceAfterPoints.toLocaleString()} 点
            </Text>
          </Surface>
        </div>

        <Surface border="hairline" radius="md" padding="md" className="space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <Text size="label" tone="muted">变动类型</Text>
            <StatusBadge tone={entryMeta.tone}>{entryMeta.label}</StatusBadge>
          </div>
          <div className="flex items-center justify-between gap-3">
            <Text size="label" tone="muted">业务动作</Text>
            <Text size="body">{formatMeterKeyForMerchant(entry.meterKey)}</Text>
          </div>
          {showStore ? (
            <div className="flex items-center justify-between gap-3">
              <Text size="label" tone="muted">归属门店</Text>
              <Text size="body">{storeName ?? '全门店共享'}</Text>
            </div>
          ) : null}
          {entry.sourceRefId ? (
            <div className="flex items-center justify-between gap-3">
              <Text size="label" tone="muted">关联单号</Text>
              <Text size="label" mono>{entry.sourceRefId}</Text>
            </div>
          ) : null}
          {entry.overdraftDelta !== 0 ? (
            <div className="flex items-center justify-between gap-3">
              <Text size="label" tone="muted">待补扣额度变动</Text>
              <Text size="body" mono tone={entry.overdraftDelta > 0 ? 'danger' : 'success'}>
                {entry.overdraftDelta > 0 ? `+${entry.overdraftDelta.toLocaleString()}` : entry.overdraftDelta.toLocaleString()} 点
              </Text>
            </div>
          ) : null}
        </Surface>

        <div className="space-y-2">
          <Text as="h3" size="body" weight="semibold">积分桶扣减明细</Text>
          {entry.allocations.length === 0 ? (
            <EmptyState
              title="无跨桶拆分记录"
              description="该笔变动未涉及具体积分桶拆分（例如透支抵扣或纯状态记录）。"
            />
          ) : (
            <ScrollArea ariaLabel="积分桶扣减明细列表" maxHeight={260}>
              <div className="space-y-2">
                {entry.allocations.map((alloc, idx) => (
                  <Surface
                    key={alloc.id}
                    border="hairline"
                    radius="md"
                    padding="sm"
                    className="flex items-center justify-between gap-3"
                  >
                    <div className="space-y-0.5">
                      <Text size="body" weight="medium">第 {idx + 1} 批积分</Text>
                      <Text as="div" size="label" tone="muted" mono>{alloc.bucketId}</Text>
                    </div>
                    <Text
                      size="body"
                      weight="semibold"
                      mono
                      tone={alloc.deltaPoints > 0 ? 'success' : 'default'}
                    >
                      {alloc.deltaPoints > 0 ? `+${alloc.deltaPoints.toLocaleString()}` : alloc.deltaPoints.toLocaleString()} 点
                    </Text>
                  </Surface>
                ))}
              </div>
            </ScrollArea>
          )}
          <Text as="p" size="label" tone="subtle">
            系统默认优先消耗即将到期的积分批次，不足部分自动顺延至下一顺位积分。
          </Text>
        </div>
      </div>
    </Drawer>
  );
}
