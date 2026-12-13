import { useEffect, useRef, useState } from 'react';
import type {
  BillingCycle,
  MerchantSubscriptionViewDto,
  OrderSummaryDto,
  PlanCode,
} from '@lingshu/shared';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  Button,
  Divider,
  InlineCallout,
  Modal,
  SegmentedControl,
  Skeleton,
  Surface,
  Tag,
  Text,
  toast,
} from '@lingshu/ui';
import { MerchantApiError } from '../../api-client';
import { merchantSubscriptionApi, type RenewalQuoteDto } from '../../api/subscription-api';
import { PLAN_DISPLAY_NAMES } from '../../layout/subscription-banner';
import { formatDateOnly } from './credit-labels';

export interface SubscriptionRenewalDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly view: MerchantSubscriptionViewDto | null;
  readonly onOrderCreated: (order: OrderSummaryDto) => void;
}

const CYCLE_OPTIONS = [
  { value: 'MONTHLY', label: '按月续费' },
  { value: 'QUARTERLY', label: '按季 · 9 折' },
  { value: 'YEARLY', label: '按年 · 省 20% 赠 1 月' },
];

const RENEWAL_PLAN_OPTIONS: readonly { readonly value: PlanCode; readonly label: string }[] = [
  { value: 'LITE', label: '轻量获客组' },
  { value: 'PRO', label: '全能增长小队' },
];

/** 商家端主套餐续费抽屉（FR-05：极简无 Add-on，支持周期与可选目标方案切换） */
export function SubscriptionRenewalDrawer(props: SubscriptionRenewalDrawerProps) {
  const sub = props.view?.subscription;
  const [cycle, setCycle] = useState<BillingCycle>('MONTHLY');
  const [targetPlan, setTargetPlan] = useState<PlanCode>('PRO');
  const [quote, setQuote] = useState<RenewalQuoteDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const idemKeyRef = useRef(`sub_ren_${Date.now()}`);

  const isInActivePeriod = sub?.status === 'ACTIVE' || sub?.status === 'PENDING_DOWNGRADE';
  const selectablePlans =
    isInActivePeriod && sub?.planCode === 'LITE'
      ? RENEWAL_PLAN_OPTIONS.filter((p) => p.value === 'LITE')
      : RENEWAL_PLAN_OPTIONS;

  useEffect(() => {
    if (!props.open || !sub) return;
    setCycle(sub.billingCycle);
    const defaultPlan = sub.pendingPlanCode ?? (sub.planCode === 'LITE' || sub.planCode === 'PRO' ? sub.planCode : 'LITE');
    setTargetPlan(defaultPlan);
  }, [props.open, sub]);

  useEffect(() => {
    if (!props.open || !sub) return;
    idemKeyRef.current = `sub_ren_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setLoading(true);
    setError(null);
    let cancelled = false;
    void merchantSubscriptionApi
      .previewRenewal({ billingCycle: cycle, targetPlanCode: targetPlan })
      .then((res) => {
        if (!cancelled) setQuote(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setQuote(null);
          setError(err instanceof MerchantApiError ? err.message : '续费算价失败，请稍后重试');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [props.open, sub, cycle, targetPlan]);

  async function handleConfirm() {
    if (!quote || submitting) return;
    setSubmitting(true);
    try {
      const res = await merchantSubscriptionApi.createRenewalOrder({
        billingCycle: cycle,
        targetPlanCode: targetPlan,
        idempotencyKey: idemKeyRef.current,
      });
      props.onOrderCreated(res.order);
    } catch (err) {
      const msg = err instanceof MerchantApiError ? err.message : '续费建单失败，请稍后重试';
      setError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  }

  const savingsMicros = quote ? Math.max(0, quote.totalListMicros - quote.totalPayMicros) : 0;
  const firstLine = quote?.lineItems[0];

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="lg"
      title={sub?.status === 'FROZEN_READONLY' ? '续费并恢复服务' : '续费 AI 增长小队'}
      description="续费后服务期顺延，门店与员工账号零中断"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <div>
            <Text size="label" tone="muted">应付总额</Text>
            <div className="flex items-center gap-2">
              <Text size="heading" weight="semibold" tone="brand" mono>
                {quote ? `¥${microsToYuanString(quote.totalPayMicros)}` : '—'}
              </Text>
              {savingsMicros > 0 ? (
                <Tag tone="turquoise">已省 ¥{microsToYuanString(savingsMicros)}</Tag>
              ) : null}
            </div>
          </div>
          <Button
            type="button"
            variant="primary"
            size="lg"
            loading={submitting}
            disabled={!quote || loading}
            onClick={() => void handleConfirm()}
          >
            确认续费并去支付
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        {selectablePlans.length > 1 ? (
          <div className="space-y-2">
            <Text size="label" weight="medium">选择续费目标方案</Text>
            <SegmentedControl
              aria-label="选择续费目标方案"
              value={targetPlan}
              onValueChange={(v) => setTargetPlan(v as PlanCode)}
              options={selectablePlans}
            />
          </div>
        ) : null}

        <div className="space-y-2">
          <Text size="label" weight="medium">选择续费周期</Text>
          <SegmentedControl
            aria-label="选择续费周期"
            value={cycle}
            onValueChange={(v) => setCycle(v as BillingCycle)}
            options={CYCLE_OPTIONS}
          />
          {cycle !== 'YEARLY' ? (
            <Text as="p" size="label" tone="muted">
              建议选择按年续费：立享 8 折优惠并额外加赠 1 个月能量点。
            </Text>
          ) : null}
        </div>

        {loading ? (
          <Skeleton className="h-36 w-full" />
        ) : error ? (
          <InlineCallout tone="error">{error}</InlineCallout>
        ) : quote ? (
          <Surface tone="subtle" radius="lg" padding="md" className="space-y-2.5">
            <div className="flex items-center justify-between">
              <Text size="label" tone="muted">续费方案</Text>
              <Text size="label" weight="semibold">{PLAN_DISPLAY_NAMES[quote.targetPlanCode]}</Text>
            </div>
            <div className="flex items-center justify-between">
              <Text size="label" tone="muted">续费后有效期</Text>
              <Text size="label" mono>
                {formatDateOnly(quote.newPeriodStart)} 至 {formatDateOnly(quote.newPeriodEnd)}
              </Text>
            </div>
            {firstLine ? (
              <div className="flex items-center justify-between">
                <Text size="label" tone="muted">月赠能量点</Text>
                <Text size="label" mono>
                  {firstLine.monthlyGrantPoints.toLocaleString()} 点/月
                  {firstLine.bonusGrantPoints > 0 ? `（另赠 ${firstLine.bonusGrantPoints.toLocaleString()} 点）` : ''}
                </Text>
              </div>
            ) : null}
            <Divider />
            <div className="flex items-center justify-between">
              <Text size="label" tone="muted">周期原价</Text>
              <Text size="label" mono>¥{microsToYuanString(quote.totalListMicros)}</Text>
            </div>
            {savingsMicros > 0 ? (
              <div className="flex items-center justify-between">
                <Text size="label" tone="muted">周期优惠</Text>
                <Text size="label" mono tone="success">-¥{microsToYuanString(savingsMicros)}</Text>
              </div>
            ) : null}
            <div className="flex items-center justify-between">
              <Text size="body" weight="semibold">实付总额</Text>
              <Text size="section" weight="semibold" mono>¥{microsToYuanString(quote.totalPayMicros)}</Text>
            </div>
          </Surface>
        ) : null}
      </div>
    </Modal>
  );
}
