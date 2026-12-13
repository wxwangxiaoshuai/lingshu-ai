import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ChevronRight } from 'lucide-react';
import { hasPermission } from '@lingshu/shared/permissions';
import { Icon, Surface, Text } from '@lingshu/ui';
import { merchantCreditApi } from '../api/credit-api';
import { useMerchantSession } from '../session/merchant-session';
import { PLAN_DISPLAY_NAMES } from './subscription-banner';

/** 套餐与双账本摘要：对齐 merchant-shell.css .planLink 渐变卡，直达订阅与账本 */
export function PlanLedgerSummaryCard(props: { onNavigate?: () => void }) {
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

  const body = (
    <Surface tone="plan" radius="md" padding="sm" className="flex items-center justify-between gap-2">
      <div className="min-w-0 space-y-1">
        <Text as="div" weight="semibold" truncate>{livePlanName}</Text>
        {canViewBilling ? (
          <div className="space-y-0.5">
            <div className="flex items-baseline gap-1.5">
              <Text size="label" tone="muted">剩余积分</Text>
              <Text size="section" weight="semibold" mono tone={displayPoints < 0 ? 'danger' : 'brand'}>
                {`${displayPoints.toLocaleString()} 点`}
              </Text>
            </div>
            <div className="flex items-baseline gap-1.5">
              <Text size="label" tone="muted">通讯余额</Text>
              <Text size="label" weight="medium" mono>{`¥${telecomYuan}`}</Text>
            </div>
          </div>
        ) : (
          <Text as="div" size="label" tone="muted">当前角色仅展示套餐版本</Text>
        )}
      </div>
      {canViewBilling ? (
        <Icon tone="muted"><ChevronRight className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" /></Icon>
      ) : null}
    </Surface>
  );

  return canViewBilling ? (
    <Link
      to="/settings/billing"
      className="block"
      aria-label="前往订阅与账本"
      onClick={props.onNavigate}
    >
      {body}
    </Link>
  ) : (
    body
  );
}
