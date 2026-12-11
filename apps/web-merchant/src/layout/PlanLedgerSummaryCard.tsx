import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { hasPermission } from '@lingshu/shared/permissions';
import { StatusBadge, Surface, Text } from '@lingshu/ui';
import { merchantCreditApi } from '../api/credit-api';
import { useMerchantSession } from '../session/merchant-session';
import { PLAN_DISPLAY_NAMES, SUBSCRIPTION_STATUS_META } from './subscription-banner';

/** 套餐与双账本摘要：位于头像弹层内；无账本权限的角色仅展示套餐版本 */
export function PlanLedgerSummaryCard() {
  const { user, tenant, subscriptionView } = useMerchantSession();
  const canViewBilling = Boolean(user && hasPermission(user.role, 'billing.view'));
  const [liveNetPoints, setLiveNetPoints] = useState<number | null>(null);

  useEffect(() => {
    if (!canViewBilling || !tenant) return;
    let cancelled = false;
    void merchantCreditApi
      .getSummary()
      .then((res) => {
        if (!cancelled) setLiveNetPoints(res.signedNetAvailablePoints);
      })
      .catch(() => {
        // 离线或单测无 mock 时平滑回退会话快照余额
      });
    return () => {
      cancelled = true;
    };
  }, [canViewBilling, tenant?.id]);

  if (!user || !tenant) return null;

  const displayPoints = liveNetPoints ?? tenant.creditBalance ?? 0;
  const telecomYuan = (tenant.telecomBalanceMicros / 1_000_000).toFixed(2);
  const livePlanCode = subscriptionView?.subscription.planCode ?? tenant.planCode;
  const livePlanName = PLAN_DISPLAY_NAMES[livePlanCode] ?? tenant.planName;
  const statusMeta = subscriptionView
    ? SUBSCRIPTION_STATUS_META[subscriptionView.subscription.status]
    : null;

  const body = (
    <Surface tone="subtle" radius="md" padding="sm" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Text size="label" weight="semibold" truncate>{livePlanName}</Text>
        <StatusBadge tone={statusMeta?.tone ?? 'blue'}>
          {statusMeta?.label ?? livePlanName}
        </StatusBadge>
      </div>
      {canViewBilling ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <Text size="label" tone="muted">算力积分</Text>
            <Text size="label" weight="medium" mono tone={displayPoints < 0 ? 'danger' : 'default'}>
              {displayPoints.toLocaleString()} 点
            </Text>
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
