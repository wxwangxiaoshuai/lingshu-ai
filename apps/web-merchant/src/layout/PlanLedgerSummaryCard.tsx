import { Link } from 'react-router';
import { Wallet } from 'lucide-react';
import { hasPermission } from '@lingshu/shared/permissions';
import { StatusBadge, Tooltip } from '@lingshu/ui';
import { useMerchantSession } from '../session/merchant-session';

export function PlanLedgerSummaryCard(props: { collapsed: boolean }) {
  const { user, tenant } = useMerchantSession();
  if (!user || !tenant) return null;

  const canViewBilling = hasPermission(user.role, 'billing.view');
  const telecomYuan = (tenant.telecomBalanceMicros / 1_000_000).toFixed(2);

  if (props.collapsed) {
    const tooltipText = canViewBilling
      ? `${tenant.planName} · 积分 ${tenant.creditBalance.toLocaleString()} · 通讯 ¥${telecomYuan}`
      : `当前套餐：${tenant.planName}`;

    if (canViewBilling) {
      return (
        <Tooltip content={tooltipText}>
          <Link
            to="/settings/billing"
            aria-label="查看订阅与账本"
            className="flex h-9 w-full items-center justify-center rounded-lg bg-surface-subtle text-brand-action transition-colors hover:bg-surface-hover"
          >
            <Wallet className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </Link>
        </Tooltip>
      );
    }

    return (
      <Tooltip content={tooltipText}>
        <div
          aria-label={tooltipText}
          className="flex h-9 w-full items-center justify-center rounded-lg bg-surface-subtle text-content-muted"
        >
          <Wallet className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
        </div>
      </Tooltip>
    );
  }

  const cardBody = (
    <div className="space-y-2 rounded-xl bg-surface-subtle p-3 transition-colors hover:bg-surface-hover">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-label font-semibold text-content">{tenant.planName}</span>
        <StatusBadge tone="blue">{tenant.planCode}</StatusBadge>
      </div>
      {canViewBilling ? (
        <div className="space-y-1 text-label">
          <div className="flex items-center justify-between text-content-muted">
            <span>算力积分</span>
            <span className="font-mono font-medium text-content">
              {tenant.creditBalance.toLocaleString()} 点
            </span>
          </div>
          <div className="flex items-center justify-between text-content-muted">
            <span>通讯余额</span>
            <span className="font-mono font-medium text-content">¥{telecomYuan}</span>
          </div>
        </div>
      ) : (
        <div className="text-[11px] text-content-muted">当前角色仅展示套餐版本</div>
      )}
    </div>
  );

  if (canViewBilling) {
    return (
      <Link to="/settings/billing" className="block" aria-label="前往订阅与账本">
        {cardBody}
      </Link>
    );
  }

  return cardBody;
}
