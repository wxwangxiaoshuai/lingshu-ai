import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  BillingCycle,
  MerchantSubscriptionViewDto,
  OrderSummaryDto,
  PublicCatalogSkuDto,
} from '@lingshu/shared';
import { PLAN_CODE_RANKS } from '@lingshu/shared/enums';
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
import { merchantSubscriptionApi, type UpgradeQuoteDto } from '../../api/subscription-api';
import { PLAN_DISPLAY_NAMES } from '../../layout/subscription-banner';
import { formatDateOnly } from './credit-labels';

export interface SubscriptionUpgradeDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly view: MerchantSubscriptionViewDto | null;
  readonly onOrderCreated: (order: OrderSummaryDto) => void;
}

const CYCLE_RANK: Readonly<Record<BillingCycle, number>> = {
  MONTHLY: 1,
  QUARTERLY: 2,
  YEARLY: 3,
};

const CYCLE_OPTIONS: readonly { readonly value: BillingCycle; readonly label: string }[] = [
  { value: 'MONTHLY', label: '月付' },
  { value: 'QUARTERLY', label: '季付 · 9折' },
  { value: 'YEARLY', label: '年付 · 8折赠1月' },
];

const PLAN_MECHA: Readonly<Record<string, AgentMechaRole>> = {
  LITE: 'acquisition',
  PRO: 'orchestrator',
  ENTERPRISE: 'legal',
};

const PLAN_TINT: Readonly<Record<string, 'blue' | 'teal' | 'gold'>> = {
  LITE: 'blue',
  PRO: 'teal',
  ENTERPRISE: 'gold',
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

/** 升级补差选购窗：对齐 billing.html `#upgrade` shopWindow（当前方案卡 + 目标卡 + 残值抵扣） */
export function SubscriptionUpgradeDrawer(props: SubscriptionUpgradeDrawerProps) {
  const sub = props.view?.subscription;
  const [skus, setSkus] = useState<readonly PublicCatalogSkuDto[]>([]);
  const [targetSkuCode, setTargetSkuCode] = useState('');
  const [targetCycle, setTargetCycle] = useState<BillingCycle>('MONTHLY');
  const [quote, setQuote] = useState<UpgradeQuoteDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const idemKeyRef = useRef(`sub_upg_${Date.now()}`);

  const currentCycle = sub?.billingCycle ?? 'MONTHLY';
  const currentRank = sub ? PLAN_CODE_RANKS[sub.planCode] : 0;

  const planSkus = useMemo(
    () =>
      skus
        .filter(
          (s) =>
            s.skuType === 'PLAN' &&
            s.purchaseChannel === 'SELF_SERVE' &&
            s.planCode !== null &&
            PLAN_CODE_RANKS[s.planCode] >= currentRank,
        )
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [skus, currentRank],
  );

  const cycleOptions = useMemo(
    () => CYCLE_OPTIONS.filter((o) => CYCLE_RANK[o.value] >= CYCLE_RANK[currentCycle]),
    [currentCycle],
  );

  useEffect(() => {
    if (!props.open || !sub) return;
    setTargetCycle(sub.billingCycle);
    setError(null);
    let cancelled = false;
    void merchantSubscriptionApi.listCatalogSkus('PLAN').then((list) => {
      if (cancelled) return;
      setSkus(list);
      const higher = list.find(
        (s) =>
          s.purchaseChannel === 'SELF_SERVE' &&
          s.planCode !== null &&
          PLAN_CODE_RANKS[s.planCode] > PLAN_CODE_RANKS[sub.planCode],
      );
      if (higher) setTargetSkuCode(higher.skuCode);
      else {
        const same = list.find((s) => s.planCode === sub.planCode);
        if (same) setTargetSkuCode(same.skuCode);
        const longer = CYCLE_OPTIONS.find((o) => CYCLE_RANK[o.value] > CYCLE_RANK[sub.billingCycle]);
        if (longer) setTargetCycle(longer.value);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [props.open, sub]);

  const selectedSku = planSkus.find((s) => s.skuCode === targetSkuCode) ?? null;
  const isNoopSelection = Boolean(
    sub && selectedSku && selectedSku.planCode === sub.planCode && targetCycle === sub.billingCycle,
  );

  useEffect(() => {
    if (!props.open || !targetSkuCode || isNoopSelection) {
      setQuote(null);
      return;
    }
    idemKeyRef.current = `sub_upg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setLoading(true);
    setError(null);
    let cancelled = false;
    void merchantSubscriptionApi
      .previewUpgrade({ targetSkuCode, targetBillingCycle: targetCycle })
      .then((res) => {
        if (!cancelled) setQuote(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setQuote(null);
          setError(err instanceof MerchantApiError ? err.message : '升档算价失败，请稍后重试');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [props.open, targetSkuCode, targetCycle, isNoopSelection]);

  async function handleConfirm() {
    if (!targetSkuCode || !quote || submitting) return;
    setSubmitting(true);
    try {
      const res = await merchantSubscriptionApi.createUpgradeOrder({
        targetSkuCode,
        targetBillingCycle: targetCycle,
        idempotencyKey: idemKeyRef.current,
      });
      props.onOrderCreated(res.order);
    } catch (err) {
      const msg = err instanceof MerchantApiError ? err.message : '升级建单失败，请稍后重试';
      setError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  }

  const months =
    targetCycle === 'YEARLY' ? 12 : targetCycle === 'QUARTERLY' ? 3 : 1;
  const buyTitle = selectedSku
    ? `${selectedSku.displayName} · ${months}个月`
    : '请选择升级目标';
  const buyDetail = quote
    ? `折算价 ¥${microsToYuanString(quote.newPlanCyclePriceMicros)} · 残值抵扣 ¥${microsToYuanString(quote.oldResidualMicros)}`
    : loading
      ? '正在核算补差…'
      : '当前周期剩余价值可抵扣升级费用';

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      appearance="shop"
      title="升级补差"
      description="当前周期剩余价值可抵扣升级费用"
      footer={
        <div className="billing-shop-buy w-full">
          <div>
            <b>{buyTitle}</b>
            <small>{buyDetail}</small>
          </div>
          <div>
            <small>应付补差</small>
            <strong>{quote ? `¥${microsToYuanString(quote.totalPayDeltaMicros)}` : '—'}</strong>
          </div>
          <Button
            type="button"
            variant="primary"
            size="lg"
            loading={submitting}
            disabled={!quote || loading || isNoopSelection}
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
          title="升级你的 AI 增长小队"
          description="当前周期剩余价值可抵扣升级费用"
          cycleControl={
            <SegmentedControl
              aria-label="选择目标周期"
              value={targetCycle}
              onValueChange={(v) => setTargetCycle(v as BillingCycle)}
              options={cycleOptions}
            />
          }
        />

        {planSkus.length === 0 ? (
          <Skeleton className="h-64 w-full" />
        ) : (
          <BillingOffersGrid cols={2}>
            {planSkus.map((sku) => {
              const isCurrent = sub?.planCode === sku.planCode;
              const selected = sku.skuCode === targetSkuCode && !isCurrent;
              const planCode = sku.planCode ?? 'LITE';
              return (
                <BillingOfferCard
                  key={sku.skuCode}
                  name={sku.displayName}
                  description={sku.description}
                  tint={PLAN_TINT[planCode] ?? 'blue'}
                  selected={selected}
                  disabled={isCurrent}
                  chooseLabel={isCurrent ? '当前方案' : selected ? '已选择' : '选择该方案'}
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
                  onSelect={() => {
                    if (!isCurrent) setTargetSkuCode(sku.skuCode);
                  }}
                />
              );
            })}
          </BillingOffersGrid>
        )}

        {isNoopSelection && sub ? (
          <InlineCallout tone="warn">
            <Text weight="semibold">
              您当前已处于「{PLAN_DISPLAY_NAMES[sub.planCode]}」，请选择更高档位或更长周期计算补差。
            </Text>
          </InlineCallout>
        ) : null}
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}
        {quote ? (
          <Text as="p" size="label" tone="muted">
            支付后立即补发 {(quote.immediateMonthlyGrantPoints + quote.immediateYearlyBonusPoints).toLocaleString()} 能量点，新周期至 {formatDateOnly(quote.servicePeriodEnd)}。
          </Text>
        ) : null}
      </div>
    </Modal>
  );
}
