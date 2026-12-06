import { CheckCircle2, ShieldCheck, Sparkles } from 'lucide-react';
import type { BillingCycle, MerchantSubscriptionViewDto } from '@lingshu/shared';
import { getAiAgentDisplay } from '@lingshu/shared/subscription-views';
import {
  Button,
  Card,
  Divider,
  Heading,
  Icon,
  InlineCallout,
  Skeleton,
  Surface,
  Tag,
  Text,
  Tooltip,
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
  if (bps >= 10000) return '标准阶梯价';
  if (bps % 100 === 0) return `${bps / 100} 折`;
  return `${(bps / 1000).toFixed(1)} 折`;
}

function calcRemainingDays(endIso: string | null): number | null {
  if (!endIso) return null;
  const diff = Date.parse(endIso) - Date.now();
  if (Number.isNaN(diff)) return null;
  return Math.max(0, Math.ceil(diff / 86_400_000));
}

/** 商家端 /settings/billing 顶部去 ERP 化「AI 增长小队与权益卡」（FR-01） */
export function SubscriptionOverviewCard(props: SubscriptionOverviewCardProps) {
  const { view, canManage } = props;

  if (props.loading && !view) {
    return (
      <Card className="space-y-4">
        <Skeleton className="h-6 w-48" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      </Card>
    );
  }

  const sub = view?.subscription;

  // 未订阅态（INACTIVE）：温暖启航欢迎卡
  if (!view || !sub || sub.status === 'INACTIVE') {
    return (
      <Card className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <Icon tone="brand">
                <Sparkles className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
              </Icon>
              <Heading level={2} size="section">尚未雇佣 AI 增长小队</Heading>
              <Tag tone="gray" dot>尚未启航</Tag>
            </div>
            <Text as="p" size="body" tone="muted">
              按需雇佣专属 AI 员工小队，开启全域内容获客与私域承接；门店、员工与设备永久免费。
            </Text>
          </div>
          {canManage ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="secondary" onClick={props.onOpenAdvisor}>
                了解企业定制版
              </Button>
              <Button type="button" variant="ai" onClick={props.onOpenPricing}>
                <Sparkles className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                立即雇佣 AI 小队
              </Button>
            </div>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <Surface tone="subtle" radius="md" padding="sm" className="flex items-start gap-2">
            <Icon tone="success">
              <CheckCircle2 className="mt-0.5 h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </Icon>
            <div className="space-y-0.5">
              <Text size="label" weight="semibold">团队与门店全免费</Text>
              <Text as="p" size="label" tone="muted">不按人头或门店数额外加收任何费用</Text>
            </div>
          </Surface>
          <Surface tone="subtle" radius="md" padding="sm" className="flex items-start gap-2">
            <Icon tone="brand">
              <CheckCircle2 className="mt-0.5 h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </Icon>
            <div className="space-y-0.5">
              <Text size="label" weight="semibold">¥9.9 面试体验礼包</Text>
              <Text as="p" size="label" tone="muted">立得 5,000 能量点，30 天验证真实获客效果</Text>
            </div>
          </Surface>
          <Surface tone="subtle" radius="md" padding="sm" className="flex items-start gap-2">
            <Icon tone="brand">
              <CheckCircle2 className="mt-0.5 h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </Icon>
            <div className="space-y-0.5">
              <Text size="label" weight="semibold">轻量获客组首月 ¥99</Text>
              <Text as="p" size="label" tone="muted">3 位核心 AI 员工即刻上岗，年付更享 8 折赠 1 月</Text>
            </div>
          </Surface>
        </div>

        {!canManage ? (
          <InlineCallout tone="info">如需雇佣或调整 AI 增长小队，请联系企业主理人办理。</InlineCallout>
        ) : null}
      </Card>
    );
  }

  const planName = PLAN_DISPLAY_NAMES[sub.planCode];
  const statusMeta = SUBSCRIPTION_STATUS_META[sub.status];
  const remainingDays = calcRemainingDays(sub.currentPeriodEnd);
  const isEnterprise = sub.planCode === 'ENTERPRISE';
  const isTrial = sub.planCode === 'TRIAL';
  const canBuyPack = canBuyCreditPackStatus(sub.status);
  const carryoverPct = Math.round(view.quota.carryoverRateBps / 100);

  return (
    <Card className="space-y-4">
      {/* 顶部状态栏与动作区 */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Heading level={2} size="section">{planName}</Heading>
            <Tag tone={statusMeta.tone} dot>{statusMeta.label}</Tag>
            {!isTrial ? <Tag tone="gray">{CYCLE_LABELS[sub.billingCycle]}</Tag> : null}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Text size="label" tone="muted">
              当前周期至 <Text size="label" weight="medium" mono>{formatDateOnly(sub.currentPeriodEnd)}</Text>
            </Text>
            {remainingDays !== null && sub.status !== 'FROZEN_READONLY' ? (
              <Text size="label" tone="subtle">
                剩余 <Text size="label" weight="medium" mono>{remainingDays}</Text> 天
              </Text>
            ) : null}
            {view.nextCreditGrantAt ? (
              <Text size="label" tone="subtle">
                下次月赠发放：<Text size="label" mono>{formatDateOnly(view.nextCreditGrantAt)}</Text>
              </Text>
            ) : null}
          </div>
        </div>

        {canManage ? (
          <div className="flex flex-wrap items-center gap-2">
            {isEnterprise ? (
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
            ) : isTrial ? (
              <Button type="button" size="sm" variant="primary" onClick={props.onOpenPricing}>
                升级正式方案
              </Button>
            ) : sub.status === 'FROZEN_READONLY' ? (
              <Button type="button" size="sm" variant="primary" onClick={props.onOpenRenewal}>
                立即续费恢复
              </Button>
            ) : sub.status === 'GRACE_PERIOD' ? (
              <>
                <Button type="button" size="sm" variant="secondary" onClick={props.onOpenCreditPack}>
                  购买加油包
                </Button>
                <Button type="button" size="sm" variant="primary" onClick={props.onOpenRenewal}>
                  立即续费
                </Button>
              </>
            ) : (
              <>
                {sub.planCode === 'PRO' && sub.status === 'ACTIVE' ? (
                  <Button type="button" size="sm" variant="text" onClick={props.onOpenDowngrade}>
                    预约降级
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant={sub.planCode === 'PRO' ? 'primary' : 'secondary'}
                  onClick={props.onOpenCreditPack}
                >
                  购买加油包
                </Button>
                <Button type="button" size="sm" variant="secondary" onClick={props.onOpenRenewal}>
                  续费套餐
                </Button>
                {sub.planCode === 'LITE' ? (
                  <Button type="button" size="sm" variant="primary" onClick={props.onOpenUpgrade}>
                    升级全能增长小队
                  </Button>
                ) : (
                  <Button type="button" size="sm" variant="secondary" onClick={props.onOpenPricing}>
                    查看全部方案
                  </Button>
                )}
              </>
            )}
          </div>
        ) : null}
      </div>

      {/* 在编 AI 员工区 */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Text size="label" weight="medium" tone="muted">
            在编 AI 员工（{view.enabledAgents.length} 位）
          </Text>
          {view.quota.allowTempHire ? (
            <Text size="label" tone="subtle">
              需要评论截流、AI 外呼等高阶能力时，可直接按次临时雇佣（20 点/次），无需升级整套方案。
            </Text>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {view.enabledAgents.map((code) => {
            const info = getAiAgentDisplay(code);
            return info.summary ? (
              <Tooltip key={code} content={info.summary}>
                <span className="inline-flex">
                  <Tag tone="turquoise" dot>{info.name}</Tag>
                </span>
              </Tooltip>
            ) : (
              <Tag key={code} tone="turquoise" dot>{info.name}</Tag>
            );
          })}
        </div>
      </div>

      {/* 4 项核心权益指标（等宽无进度条压迫感） */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Surface tone="subtle" radius="md" padding="md" className="space-y-1">
          <Text size="label" tone="muted">月赠能量点</Text>
          <Text as="div" size="heading" weight="semibold" mono>
            {view.monthlyGrantPoints.toLocaleString()} <Text size="label" tone="muted">点/月</Text>
          </Text>
          <Text size="label" tone="subtle">
            {carryoverPct > 0 ? `未用部分到期自动结转 ${carryoverPct}%` : '按订阅周期自动发放'}
          </Text>
        </Surface>

        <Surface tone="subtle" radius="md" padding="md" className="space-y-1">
          <Text size="label" tone="muted">免费素材空间</Text>
          <Text as="div" size="heading" weight="semibold" mono>
            {view.quota.freeStorageGb} <Text size="label" tone="muted">GB</Text>
          </Text>
          <Text size="label" tone="subtle">超额按天从能量点灵活抵扣</Text>
        </Surface>

        <Surface tone="subtle" radius="md" padding="md" className="space-y-1">
          <Text size="label" tone="muted">云端并发上限</Text>
          <Text as="div" size="heading" weight="semibold" mono>
            {view.quota.cloudConcurrencyLimit} <Text size="label" tone="muted">路并行</Text>
          </Text>
          <Text size="label" tone="subtle">多任务同时稳定执行</Text>
        </Surface>

        <Surface tone="subtle" radius="md" padding="md" className="space-y-1">
          <Text size="label" tone="muted">加油包礼遇折扣</Text>
          <Text
            as="div"
            size="heading"
            weight="semibold"
            mono
            tone={view.quota.creditPackDiscountBps < 10000 ? 'brand' : 'default'}
          >
            {formatDiscountLabel(view.quota.creditPackDiscountBps)}
          </Text>
          <Text size="label" tone="subtle">
            {view.quota.creditPackDiscountBps < 10000 ? '下单自动立减，12 个月有效' : '全能增长小队享 85 折'}
          </Text>
        </Surface>
      </div>

      {/* 预约降级提示条 */}
      {sub.status === 'PENDING_DOWNGRADE' && sub.pendingPlanCode ? (
        <InlineCallout tone="info">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              已预约于当前周期结束（{formatDateOnly(sub.currentPeriodEnd)}）后切换为「
              {PLAN_DISPLAY_NAMES[sub.pendingPlanCode]}」，您的门店、员工账号与全部历史数据不受任何影响。
            </span>
            {canManage && !sub.pendingEffectiveAt ? (
              <Button type="button" size="sm" variant="secondary" onClick={props.onCancelDowngrade}>
                取消预约
              </Button>
            ) : null}
          </div>
        </InlineCallout>
      ) : null}

      {/* 大客户续约/变更轻引导 */}
      {isEnterprise ? (
        <InlineCallout tone="info">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>您当前使用的是企业定制方案，如需续约、扩容或调整专属配置，请联系您的专属顾问办理。</span>
            <Button type="button" size="sm" variant="secondary" onClick={props.onOpenAdvisor}>
              联系专属顾问
            </Button>
          </div>
        </InlineCallout>
      ) : null}

      <Divider />

      {/* 全免费安心底栏 & 非主理人轻提示 */}
      <Surface tone="selected" radius="md" padding="sm" className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Icon tone="brand">
            <ShieldCheck className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </Icon>
          <Text size="label" tone="brand-action">
            您的门店、员工账号、桌面端与社媒绑定全部免费，团队扩张无额外费用。
          </Text>
        </div>
        {!canManage ? (
          <Text size="label" tone="muted">
            如需雇佣或调整 AI 增长小队，请联系企业主理人办理。
          </Text>
        ) : null}
      </Surface>
    </Card>
  );
}
