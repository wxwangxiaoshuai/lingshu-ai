import type { ReactNode } from 'react';
import type { BillingCycle, MerchantSubscriptionViewDto } from '@lingshu/shared';
import {
  BillingHero,
  Button,
  InlineCallout,
  Skeleton,
  Tag,
  Text,
} from '@lingshu/ui';
import {
  canBuyCreditPackStatus,
  PLAN_DISPLAY_NAMES,
  SUBSCRIPTION_STATUS_META,
} from '../../layout/subscription-banner';
import { formatDateOnly } from './credit-labels';

export interface SubscriptionOverviewCardProps {
  readonly view: MerchantSubscriptionViewDto | null;
  readonly loading?: boolean;
  readonly canManage: boolean;
  readonly onOpenPricing: () => void;
  readonly onOpenUpgrade: () => void;
  readonly onOpenRenewal: () => void;
  readonly onOpenCreditPack: () => void;
  readonly onOpenDowngrade: () => void;
  readonly onCancelDowngrade: () => void;
  readonly onOpenAdvisor: () => void;
}

const CYCLE_LABELS: Readonly<Record<BillingCycle, string>> = {
  MONTHLY: '按月付费',
  QUARTERLY: '按季付费',
  YEARLY: '按年付费',
};

function formatDiscountLabel(bps: number): string {
  if (bps >= 10000) return '标准价';
  if (bps % 100 === 0) return `${bps / 100} 折`;
  return `${(bps / 1000).toFixed(1)} 折`;
}

function calcRemainingDays(endIso: string | null): number | null {
  if (!endIso) return null;
  const diff = Date.parse(endIso) - Date.now();
  if (Number.isNaN(diff)) return null;
  return Math.max(0, Math.ceil(diff / 86_400_000));
}

/** 商家端 /settings/billing 顶部「AI 增长小队」英雄区（1:1 对齐 billing.html `.hero`） */
export function SubscriptionOverviewCard(props: SubscriptionOverviewCardProps) {
  const { view, canManage } = props;

  if (props.loading && !view) {
    return (
      <div className="billing-hero space-y-4">
        <Skeleton className="h-6 w-48" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      </div>
    );
  }

  const sub = view?.subscription;

  if (!view || !sub || sub.status === 'INACTIVE') {
    return (
      <BillingHero
        title="尚未雇佣 AI 增长小队"
        subtitle="选择适合门店的数字员工组合"
        actions={
          canManage ? (
            <>
              <Button type="button" size="sm" variant="secondary" onClick={props.onOpenAdvisor}>
                了解企业定制
              </Button>
              <Button type="button" size="sm" variant="primary" onClick={props.onOpenPricing}>
                立即雇佣
              </Button>
            </>
          ) : (
            <Text size="label" tone="muted">请联系企业主理人调整方案</Text>
          )
        }
        benefits={[
          { label: '团队与门店', value: '全免费' },
          { label: '面试体验礼包', value: '¥9.9' },
          { label: '轻量获客组首月', value: '¥99' },
          { label: '年付礼遇', value: '8 折赠 1 月' },
        ]}
      />
    );
  }

  const planName = PLAN_DISPLAY_NAMES[sub.planCode];
  const statusMeta = SUBSCRIPTION_STATUS_META[sub.status];
  const remainingDays = calcRemainingDays(sub.currentPeriodEnd);
  const isEnterprise = sub.planCode === 'ENTERPRISE';
  const isTrial = sub.planCode === 'TRIAL';
  const isPro = sub.planCode === 'PRO';
  const canBuyPack = canBuyCreditPackStatus(sub.status);
  const carryoverPct = Math.round(view.quota.carryoverRateBps / 100);

  const subtitleParts = [
    sub.status === 'FROZEN_READONLY'
      ? '服务已到期 · 当前只读'
      : sub.status === 'PENDING_DOWNGRADE' && sub.pendingPlanCode
        ? `下周期切换至 ${PLAN_DISPLAY_NAMES[sub.pendingPlanCode]}`
        : `本周期至 ${formatDateOnly(sub.currentPeriodEnd)}`,
    !isTrial && view.nextCreditGrantAt ? `下次发放 ${formatDateOnly(view.nextCreditGrantAt)}` : null,
    remainingDays !== null && sub.status !== 'FROZEN_READONLY' ? `剩余 ${remainingDays} 天` : null,
    CYCLE_LABELS[sub.billingCycle],
  ].filter(Boolean);

  let actions: ReactNode = null;
  if (!canManage) {
    actions = <Text size="label" tone="muted">请联系企业主理人调整方案</Text>;
  } else if (isEnterprise) {
    actions = (
      <>
        {canBuyPack ? (
          <Button type="button" size="sm" variant="secondary" onClick={props.onOpenCreditPack}>
            购买加油包
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="primary" onClick={props.onOpenAdvisor}>
          联系专属顾问
        </Button>
      </>
    );
  } else if (isTrial) {
    actions = (
      <Button type="button" size="sm" variant="primary" onClick={props.onOpenPricing}>
        升级正式方案
      </Button>
    );
  } else if (sub.status === 'FROZEN_READONLY') {
    actions = (
      <Button type="button" size="sm" variant="primary" onClick={props.onOpenRenewal}>
        续费并恢复服务
      </Button>
    );
  } else if (isPro) {
    actions = (
      <>
        {sub.status === 'PENDING_DOWNGRADE' ? (
          <Button type="button" size="sm" variant="secondary" onClick={props.onCancelDowngrade}>
            取消预约
          </Button>
        ) : (
          <Button type="button" size="sm" variant="secondary" onClick={props.onOpenDowngrade}>
            预约降级
          </Button>
        )}
        <Button type="button" size="sm" variant="primary" onClick={props.onOpenRenewal}>
          立即续费
        </Button>
      </>
    );
  } else {
    actions = (
      <>
        <Button type="button" size="sm" variant="secondary" onClick={props.onOpenPricing}>
          查看全部方案
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={props.onOpenRenewal}>
          续费套餐
        </Button>
        <Button type="button" size="sm" variant="primary" onClick={props.onOpenUpgrade}>
          升级方案
        </Button>
      </>
    );
  }

  const showBenefits = !isTrial && !isEnterprise;

  return (
    <div className="space-y-3">
      <BillingHero
        title={planName}
        subtitle={subtitleParts.join(' · ')}
        actions={actions}
        benefits={
          showBenefits
            ? [
                {
                  label: '每月赠送',
                  value: `${view.monthlyGrantPoints.toLocaleString()} 点`,
                },
                { label: '免费空间', value: `${view.quota.freeStorageGb} GB` },
                { label: '云端并发', value: `${view.quota.cloudConcurrencyLimit} 路` },
                {
                  label: '加油包',
                  value: formatDiscountLabel(view.quota.creditPackDiscountBps),
                },
              ]
            : undefined
        }
      />

      <div className="flex flex-wrap items-center gap-2 px-1">
        <Tag tone={statusMeta.tone} dot>{statusMeta.label}</Tag>
        {carryoverPct > 0 && showBenefits ? (
          <Text size="label" tone="subtle">未用月赠积分可结转 {carryoverPct}%</Text>
        ) : null}
      </div>

      {sub.status === 'PENDING_DOWNGRADE' && sub.pendingPlanCode ? (
        <InlineCallout tone="info">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              已预约于当前周期结束（{formatDateOnly(sub.currentPeriodEnd)}）后切换为「
              {PLAN_DISPLAY_NAMES[sub.pendingPlanCode]}」，门店与历史数据不受影响。
            </span>
            {canManage ? (
              <Button type="button" size="sm" variant="secondary" onClick={props.onCancelDowngrade}>
                取消预约
              </Button>
            ) : null}
          </div>
        </InlineCallout>
      ) : null}

      {isEnterprise ? (
        <InlineCallout tone="info">
          企业定制方案如需续约、扩容或调整配置，请联系专属顾问办理。
        </InlineCallout>
      ) : null}
    </div>
  );
}
