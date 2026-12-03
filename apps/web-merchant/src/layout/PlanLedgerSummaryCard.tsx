import { Link } from 'react-router';
import { hasPermission } from '@lingshu/shared/permissions';
import { StatusBadge, Surface, Text } from '@lingshu/ui';
import { useMerchantSession } from '../session/merchant-session';

/** 套餐与双账本摘要：位于头像弹层内；无账本权限的角色仅展示套餐版本 */
export function PlanLedgerSummaryCard() {
  const { user, tenant } = useMerchantSession();
  if (!user || !tenant) return null;

  const canViewBilling = hasPermission(user.role, 'billing.view');
  const telecomYuan = (tenant.telecomBalanceMicros / 1_000_000).toFixed(2);

  const body = (
    <Surface tone="subtle" radius="md" padding="sm" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Text size="label" weight="semibold" truncate>{tenant.planName}</Text>
        <StatusBadge tone="blue">{tenant.planCode}</StatusBadge>
      </div>
      {canViewBilling ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <Text size="label" tone="muted">算力积分</Text>
            <Text size="label" weight="medium" mono>{tenant.creditBalance.toLocaleString()} 点</Text>
          </div>
          <div className="flex items-center justify-between">
            <Text size="label" tone="muted">通讯余额</Text>
            <Text size="label" weight="medium" mono>¥{telecomYuan}</Text>
          </div>
        </div>
      ) : (
        <Text as="div" size="label" tone="subtle">当前角色仅展示套餐版本</Text>
      )}
    </Surface>
  );

  return canViewBilling ? (
    <Link to="/settings/billing" className="block" aria-label="前往订阅与账本">
      {body}
    </Link>
  ) : (
    body
  );
}
