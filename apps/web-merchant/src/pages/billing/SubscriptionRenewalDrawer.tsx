import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  BillingCycle,
  MerchantSubscriptionViewDto,
  OrderSummaryDto,
  PlanCode,
  PublicCatalogSkuDto,
} from '@lingshu/shared';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  AgentMechaAvatar,
  BillingOfferCard,
  BillingOffersGrid,
  BillingShopTitle,
  Button,
  InlineCallout,
  Modal,
  SegmentedControl,
  Skeleton,
  Text,
  toast,
  type AgentMechaRole,
} from '@lingshu/ui';
import { ArrowRight } from 'lucide-react';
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
  { value: 'MONTHLY', label: '月付' },
  { value: 'QUARTERLY', label: '季付 · 9折' },
  { value: 'YEARLY', label: '年付 · 8折赠1月' },
];

const PLAN_MECHA: Readonly<Record<string, AgentMechaRole>> = {
  LITE: 'acquisition',
  PRO: 'orchestrator',
};

const PLAN_TINT: Readonly<Record<string, 'blue' | 'teal'>> = {
  LITE: 'blue',
  PRO: 'teal',
};

function buildPerks(sku: PublicCatalogSkuDto): string[] {
  const packBps = sku.payload.creditPackDiscountBps ?? 10000;
  return [
    sku.planCode === 'PRO' ? '高阶员工在编' : '3 位核心员工',
    `每月 ${(sku.payload.monthlyGrantPoints ?? 0).toLocaleString()} 点`,
    `${sku.payload.freeStorageGb ?? 0} GB 素材空间`,
    `${sku.payload.cloudConcurrencyLimit ?? 1} 路云端并发`,
    packBps < 10000
      ? `加油包 ${(packBps % 1000 === 0 ? packBps / 1000 : (packBps / 1000).toFixed(1))} 折`
      : '加油包标准价',
  ];
}

/** 续费选购窗：对齐 billing.html `#renew` shopWindow（方案卡 + 周期切换 + 应付总额） */
export function SubscriptionRenewalDrawer(props: SubscriptionRenewalDrawerProps) {
  const sub = props.view?.subscription;
  const [skus, setSkus] = useState<readonly PublicCatalogSkuDto[]>([]);
  const [cycle, setCycle] = useState<BillingCycle>('MONTHLY');
  const [targetPlan, setTargetPlan] = useState<PlanCode>('PRO');
  const [quote, setQuote] = useState<RenewalQuoteDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const idemKeyRef = useRef(`sub_ren_${Date.now()}`);

  const isInActivePeriod = sub?.status === 'ACTIVE' || sub?.status === 'PENDING_DOWNGRADE';
  const allowPlanSwitch = !(isInActivePeriod && sub?.planCode === 'LITE');

  const planSkus = useMemo(() => {
    const list = skus
      .filter((s) => s.skuType === 'PLAN' && s.purchaseChannel === 'SELF_SERVE' && (s.planCode === 'LITE' || s.planCode === 'PRO'))
      .sort((a, b) => a.sortOrder - b.sortOrder);
    if (!allowPlanSwitch && sub?.planCode === 'LITE') {
      return list.filter((s) => s.planCode === 'LITE');
    }
    return list;
  }, [skus, allowPlanSwitch, sub?.planCode]);

  useEffect(() => {
    if (!props.open || !sub) return;
    setCycle(sub.billingCycle);
    const defaultPlan =
      sub.pendingPlanCode ?? (sub.planCode === 'LITE' || sub.planCode === 'PRO' ? sub.planCode : 'LITE');
    setTargetPlan(defaultPlan);
    let cancelled = false;
    void merchantSubscriptionApi.listCatalogSkus('PLAN').then((list) => {
      if (!cancelled) setSkus(list);
    });
    return () => {
      cancelled = true;
    };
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
  const months = cycle === 'YEARLY' ? 12 : cycle === 'QUARTERLY' ? 3 : 1;
  const buyTitle = `${PLAN_DISPLAY_NAMES[targetPlan]} · ${months}个月`;
  const buyDetail = quote
    ? `原价 ¥${microsToYuanString(quote.totalListMicros)}${savingsMicros > 0 ? ` · 周期优惠 ¥${microsToYuanString(savingsMicros)}` : ''}${cycle === 'YEARLY' ? ' · 赠 1 个月能量点' : ''}`
    : loading
      ? '正在核算报价…'
      : '门店与团队成员不额外计费 · 未用月赠积分可结转 50%';

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      appearance="shop"
      title={sub?.status === 'FROZEN_READONLY' ? '续费并恢复服务' : '续费套餐'}
      description="续费后服务期顺延，门店与员工账号零中断"
      footer={
        <div className="billing-shop-buy w-full">
          <div>
            <b>{buyTitle}</b>
            <small>{buyDetail}</small>
          </div>
          <div>
            <small>应付总额</small>
            <strong>{quote ? `¥${microsToYuanString(quote.totalPayMicros)}` : '—'}</strong>
          </div>
          <Button
            type="button"
            variant="primary"
            size="lg"
            loading={submitting}
            disabled={!quote || loading}
            onClick={() => void handleConfirm()}
          >
            确认并去支付
            <ArrowRight className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <BillingShopTitle
          title={sub?.status === 'FROZEN_READONLY' ? '续费并恢复服务' : '续费 AI 增长小队'}
          description="门店与团队成员不额外计费 · 未用月赠积分可结转 50%"
          cycleControl={
            <SegmentedControl
              aria-label="选择续费周期"
              value={cycle}
              onValueChange={(v) => setCycle(v as BillingCycle)}
              options={CYCLE_OPTIONS}
            />
          }
        />

        {planSkus.length === 0 ? (
          <Skeleton className="h-64 w-full" />
        ) : (
          <BillingOffersGrid cols={planSkus.length >= 2 ? 2 : 2}>
            {planSkus.map((sku) => {
              const planCode = (sku.planCode ?? 'LITE') as PlanCode;
              const selected = targetPlan === planCode;
              return (
                <BillingOfferCard
                  key={sku.skuCode}
                  name={sku.displayName}
                  description={sku.description}
                  tint={PLAN_TINT[planCode] ?? 'blue'}
                  selected={selected}
                  chooseLabel={selected ? '已选择' : '选择该方案'}
                  bust={
                    <AgentMechaAvatar
                      roleCode={PLAN_MECHA[planCode] ?? 'orchestrator'}
                      size="lg"
                      decorative
                    />
                  }
                  priceLabel={
                    <>
                      ¥{sku.basePriceMicros !== null ? microsToYuanString(sku.basePriceMicros) : '—'}
                      <small> / 月</small>
                    </>
                  }
                  perks={buildPerks(sku)}
                  onSelect={() => setTargetPlan(planCode)}
                />
              );
            })}
          </BillingOffersGrid>
        )}

        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}
        {quote ? (
          <Text as="p" size="label" tone="muted">
            续费后有效期 {formatDateOnly(quote.newPeriodStart)} 至 {formatDateOnly(quote.newPeriodEnd)}。
          </Text>
        ) : null}
      </div>
    </Modal>
  );
}
