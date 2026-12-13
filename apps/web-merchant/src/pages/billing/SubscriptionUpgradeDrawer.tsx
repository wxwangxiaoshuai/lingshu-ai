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

const CYCLE_DISPLAY_NAMES: Readonly<Record<BillingCycle, string>> = {
  MONTHLY: '按月付费',
  QUARTERLY: '按季付费',
  YEARLY: '按年付费',
};

const ALL_CYCLE_OPTIONS: readonly { readonly value: BillingCycle; readonly label: string }[] = [
  { value: 'MONTHLY', label: '按月付费' },
  { value: 'QUARTERLY', label: '按季 · 9 折' },
  { value: 'YEARLY', label: '按年 · 8 折赠 1 月' },
];

/** 商家端途中升档补差抽屉（FR-04：按当期实付残值抵扣 + 立即补发能量点差额） */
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

  const eligiblePlanSkus = useMemo(
    () =>
      skus.filter(
        (s) =>
          s.skuType === 'PLAN' &&
          s.purchaseChannel === 'SELF_SERVE' &&
          s.planCode !== null &&
          PLAN_CODE_RANKS[s.planCode] >= currentRank,
      ),
    [skus, currentRank],
  );

  const cycleOptions = useMemo(
    () => ALL_CYCLE_OPTIONS.filter((o) => CYCLE_RANK[o.value] >= CYCLE_RANK[currentCycle]),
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
      if (higher) {
        setTargetSkuCode(higher.skuCode);
      } else {
        const same = list.find((s) => s.planCode === sub.planCode);
        if (same) setTargetSkuCode(same.skuCode);
        const longer = ALL_CYCLE_OPTIONS.find((o) => CYCLE_RANK[o.value] > CYCLE_RANK[sub.billingCycle]);
        if (longer) setTargetCycle(longer.value);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [props.open, sub]);

  const selectedSku = eligiblePlanSkus.find((s) => s.skuCode === targetSkuCode) ?? null;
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

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="lg"
      title="升级 AI 增长小队"
      description="按当前周期实付残值透明抵扣，支付后立即解锁全部高阶 AI 员工与差额能量点"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <div>
            <Text size="label" tone="muted">应付补差</Text>
            <Text as="div" size="heading" weight="semibold" tone="brand" mono>
              {quote ? `¥${microsToYuanString(quote.totalPayDeltaMicros)}` : '—'}
            </Text>
          </div>
          <Button
            type="button"
            variant="primary"
            size="lg"
            loading={submitting}
            disabled={!quote || loading || isNoopSelection}
            onClick={() => void handleConfirm()}
          >
            确认升级并去支付
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <div className="space-y-2">
          <Text size="label" weight="medium">选择目标方案</Text>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {eligiblePlanSkus.map((sku) => {
              const selected = sku.skuCode === targetSkuCode;
              return (
                <Surface
                  key={sku.skuCode}
                  tone={selected ? 'selected' : 'plain'}
                  border="outline"
                  radius="md"
                  padding="md"
                  className="space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Text weight="semibold">{sku.displayName}</Text>
                    <div className="flex items-center gap-1.5">
                      {sub?.planCode === sku.planCode ? <Tag tone="gray">当前在用</Tag> : null}
                      {sku.planCode === 'PRO' ? <Tag tone="blue">全员 AI 员工</Tag> : null}
                    </div>
                  </div>
                  <Text as="p" size="label" tone="muted">
                    月赠 {(sku.payload.monthlyGrantPoints ?? 0).toLocaleString()} 点 · 免费空间 {sku.payload.freeStorageGb ?? 0} GB
                  </Text>
                  <Button
                    type="button"
                    size="sm"
                    variant={selected ? 'primary' : 'secondary'}
                    onClick={() => setTargetSkuCode(sku.skuCode)}
                  >
                    {selected ? '已选择' : '选择此方案'}
                  </Button>
                </Surface>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <Text size="label" weight="medium">选择目标周期（仅支持同周期或短升长）</Text>
          <SegmentedControl
            aria-label="选择目标周期"
            value={targetCycle}
            onValueChange={(v) => setTargetCycle(v as BillingCycle)}
            options={cycleOptions}
          />
        </div>

        {isNoopSelection && sub ? (
          <InlineCallout tone="warn">
            <Text weight="semibold">
              您当前已处于「{PLAN_DISPLAY_NAMES[sub.planCode]} · {CYCLE_DISPLAY_NAMES[sub.billingCycle]}」，无需重复升级。
            </Text>
            <Text as="p" size="label" tone="muted" className="mt-1">
              请切换至更高的 AI 小队档位或更长的计费周期（按季 9 折 / 按年 8 折赠 1 月）计算补差；若只需延长当前周期，请返回使用「续费套餐」。
            </Text>
          </InlineCallout>
        ) : loading ? (
          <Skeleton className="h-32 w-full" />
        ) : error ? (
          <InlineCallout tone="error">{error}</InlineCallout>
        ) : quote ? (
          <Surface tone="subtle" radius="lg" padding="md" className="space-y-2.5">
            <div className="flex items-center justify-between">
              <Text size="label" tone="muted">目标方案</Text>
              <Text size="label" weight="semibold">{PLAN_DISPLAY_NAMES[quote.toPlanCode]}</Text>
            </div>
            <div className="flex items-center justify-between">
              <Text size="label" tone="muted">新方案折算价</Text>
              <Text size="label" mono>¥{microsToYuanString(quote.newPlanCyclePriceMicros)}</Text>
            </div>
            <div className="flex items-center justify-between">
              <Text size="label" tone="muted">当前周期实付残值抵扣</Text>
              <Text size="label" mono tone="success">
                -¥{microsToYuanString(quote.oldResidualMicros)}
              </Text>
            </div>
            <Divider />
            <div className="flex items-center justify-between">
              <Text size="body" weight="semibold">本次应付补差</Text>
              <Text size="section" weight="semibold" mono>
                ¥{microsToYuanString(quote.totalPayDeltaMicros)}
              </Text>
            </div>
            <Text as="p" size="label" tone="muted">
              支付后立即补发 {(quote.immediateMonthlyGrantPoints + quote.immediateYearlyBonusPoints).toLocaleString()} 能量点，新周期有效期至 {formatDateOnly(quote.servicePeriodEnd)}。
            </Text>
          </Surface>
        ) : null}
      </div>
    </Modal>
  );
}
