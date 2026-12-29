import {ArrowRight, Sparkles} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';
import {useNavigate} from 'react-router';
import type {
  BillingCycle,
  MerchantSubscriptionViewDto,
  OrderSummaryDto,
  PublicCatalogSkuDto,
} from '@lingshu/shared';
import {microsToYuanString} from '@lingshu/shared/money';
import {AgentMechaAvatar, BillingOfferCard, BillingOffersGrid, BillingShopTitle, Button, Icon, InlineCallout, Modal, SegmentedControl, Skeleton, Surface, Tag, Text, toast, type AgentMechaRole, } from '@lingshu/ui';
import {canStartPlan} from './subscription-routing';
import {YearlyRefundNotice} from './YearlyRefundNotice';
import {MerchantApiError} from '../../api-client';
import {merchantSubscriptionApi, type PurchaseQuoteDto} from '../../api/subscription-api';

export interface PricingCatalogModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly view: MerchantSubscriptionViewDto | null;
  readonly onOrderCreated: (order: OrderSummaryDto) => void;
  readonly onOpenAdvisor: () => void;
}

const CYCLE_OPTIONS = [
  { value: 'MONTHLY', label: '按月付费' },
  { value: 'QUARTERLY', label: '按季 · 9 折' },
  { value: 'YEARLY', label: '年付 · 8 折赠 1 月积分' },
];

function createIdempotencyKey(prefix: string): string {
  const rand = typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID().slice(0, 12)
    : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}_${rand}`;
}

/** 商家端定价选购弹窗（FR-02 / FR-03：默认月付 + 年付 8 折引导 + 首月 ¥99 + ¥9.9 体验包 + 大客脱敏） */
export function PricingCatalogModal(props: PricingCatalogModalProps) {
  const navigate = useNavigate();
  const [skus, setSkus] = useState<readonly PublicCatalogSkuDto[]>([]);
  const [loadingSkus, setLoadingSkus] = useState(false);
  const [cycle, setCycle] = useState<BillingCycle>('MONTHLY');
  const [selectedSkuCode, setSelectedSkuCode] = useState<string>('');
  const [quote, setQuote] = useState<PurchaseQuoteDto | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [quoteRetryTick, setQuoteRetryTick] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [submitConflict, setSubmitConflict] = useState(false);
  const idemKeyRef = useRef<string>(createIdempotencyKey('sub_buy'));

  const sub = props.view?.subscription;
  const canPurchase = !!sub && canStartPlan(sub);
  const isFirstTimeFormal = !sub?.hasEverSubscribedFormal;
  const showTrialPack = (sub?.status === 'INACTIVE') && isFirstTimeFormal;

  const trialSku = useMemo(() => skus.find((s) => s.skuType === 'TRIAL_PACK') ?? null, [skus]);
  const planSkus = useMemo(
    () => skus.filter((s) => s.skuType === 'PLAN').sort((a, b) => a.sortOrder - b.sortOrder),
    [skus],
  );
  const liteSku = useMemo(() => planSkus.find((s) => s.planCode === 'LITE') ?? null, [planSkus]);

  useEffect(() => {
    if (!props.open) return;
    setSelectedSkuCode('');
    setSkus([]);
    setCycle(canPurchase ? 'MONTHLY' : sub?.billingCycle ?? 'MONTHLY');
    setSubmitConflict(false);
    setQuoteError(null);
    setLoadingSkus(true);
    let cancelled = false;
    void merchantSubscriptionApi
      .listCatalogSkus()
      .then((list) => {
        if (cancelled) return;
        setSkus(list);
        const defaultPlan =
          list.find((s) => s.skuType === 'PLAN' && s.planCode === 'LITE') ??
          list.find((s) => s.skuType === 'PLAN' && s.purchaseChannel === 'SELF_SERVE');
        if (canPurchase && defaultPlan) setSelectedSkuCode(defaultPlan.skuCode);
      })
      .catch((err) => {
        if (!cancelled) {
          setQuoteError(err instanceof MerchantApiError ? err.message : '加载方案目录失败，请稍后重试');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingSkus(false);
      });
    return () => {
      cancelled = true;
    };
  }, [props.open, canPurchase, sub?.billingCycle, catalogAttempt]);

  const selectedSku = useMemo(
    () => skus.find((s) => s.skuCode === selectedSkuCode) ?? null,
    [skus, selectedSkuCode],
  );

  useEffect(() => {
    if (!props.open || !canPurchase || !selectedSku || selectedSku.purchaseChannel === 'CONTACT_SALES') {
      setQuote(null);
      return;
    }
    idemKeyRef.current = createIdempotencyKey('sub_buy');
    setSubmitConflict(false);
    setQuote(null);
    setQuoteLoading(true);
    setQuoteError(null);
    let cancelled = false;
    void merchantSubscriptionApi
      .previewPurchase({
        skuCode: selectedSku.skuCode,
        billingCycle: selectedSku.skuType === 'PLAN' ? cycle : undefined,
      })
      .then((res) => {
        if (!cancelled) setQuote(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setQuote(null);
          setQuoteError(err instanceof MerchantApiError ? err.message : '实时算价失败，请稍后重试');
        }
      })
      .finally(() => {
        if (!cancelled) setQuoteLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [props.open, canPurchase, selectedSku, cycle, quoteRetryTick]);

  async function handleSubmit() {
    if (!canPurchase || !quote || quoteLoading || !selectedSku || selectedSku.purchaseChannel === 'CONTACT_SALES' || submitting) return;
    setSubmitting(true);
    setSubmitConflict(false);
    setQuoteError(null);
    try {
      const res = await merchantSubscriptionApi.createPurchaseOrder({
        skuCode: selectedSku.skuCode,
        billingCycle: selectedSku.skuType === 'PLAN' ? cycle : undefined,
        idempotencyKey: idemKeyRef.current,
      });
      props.onOrderCreated(res.order);
    } catch (err) {
      if (err instanceof MerchantApiError && err.code === 'SUBSCRIPTION_PROMO_ORDER_EXISTS') {
        setSubmitConflict(true);
        setQuoteError(err.message);
      } else {
        const msg = err instanceof MerchantApiError ? err.message : '下单失败，请稍后重试';
        setQuoteError(msg);
        toast.error(msg);
      }
    } finally {
      setSubmitting(false);
    }
  }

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

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="xl"
      appearance="shop"
      title="雇佣 AI 增长小队"
      description="所有门店、员工账号、桌面端与社媒绑定永久免费，按需选择最适合的 AI 小队"
      footer={
        <div className="billing-shop-buy w-full">
          <div>
            <b>{quote ? '确认选购' : '请选择方案'}</b>
            <small>
              {quoteLoading
                ? '正在核算报价…'
                : quote
                  ? `${quote.isFirstMonthPromo ? '首月特惠 · ' : ''}预计到账 ${(quote.grantPoints + quote.bonusGrantPoints).toLocaleString()} 点${quote.discountAmountMicros > 0 ? ` · 已省 ¥${microsToYuanString(quote.discountAmountMicros)}` : ''}`
                  : '门店与团队成员不额外计费'}
            </small>
          </div>
          <div>
            <small>应付总额</small>
            <strong>
              {quote ? `¥${microsToYuanString(quote.payableAmountMicros)}` : '—'}
            </strong>
          </div>
          <Button
            type="button"
            variant="primary"
            size="lg"
            loading={submitting}
            disabled={!quote || quoteLoading || Boolean(quoteError)}
            onClick={() => void handleSubmit()}
          >
            {quote
              ? quote.payableAmountMicros === 0
                ? '免费开通 · 立即启用'
                : '确认并去支付'
              : '确认并去支付'}
            <ArrowRight className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <BillingShopTitle
          title="选择适合门店的 AI 团队"
          description="门店与团队成员不额外计费 · 未用月赠积分可结转 50%"
          cycleControl={
            <SegmentedControl
              aria-label="选择计费周期"
              value={cycle}
              onValueChange={(v) => { if (!submitting) setCycle(v as BillingCycle); }}
              options={CYCLE_OPTIONS}
            />
          }
        />

        {cycle === 'YEARLY' ? <YearlyRefundNotice /> : null}

        {showTrialPack && trialSku ? (
          <Surface
            tone={selectedSkuCode === trialSku.skuCode ? 'selected' : 'subtle'}
            border="outline"
            radius="lg"
            padding="md"
            className="flex flex-wrap items-center justify-between gap-3"
          >
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Icon tone="brand">
                  <Sparkles className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                </Icon>
                <Text weight="semibold">{trialSku.displayName}</Text>
                <Tag tone="turquoise">立得 {(trialSku.payload.grantPoints ?? 5000).toLocaleString()} 积分</Tag>
              </div>
              <Text size="label" tone="muted">
                新客 ¥9.9 体验完整 AI 获客流程 · {trialSku.payload.validDays ?? 30} 天有效，全员 8 位专业数字员工随时待命，先跑通首条线索再决定转正
              </Text>
            </div>
            <div className="flex items-center gap-3">
              <Text size="heading" weight="semibold" tone="brand" mono>
                ¥{trialSku.basePriceMicros !== null ? microsToYuanString(trialSku.basePriceMicros) : '9.90'}
              </Text>
              <Button
                type="button"
                size="sm"
                variant={selectedSkuCode === trialSku.skuCode ? 'primary' : 'text'}
                disabled={submitting}
                onClick={() => setSelectedSkuCode(trialSku.skuCode)}
              >
                {selectedSkuCode === trialSku.skuCode ? '已选择体验礼包' : '选择体验礼包'}
              </Button>
            </div>
          </Surface>
        ) : null}

        {loadingSkus ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <Skeleton className="h-64 w-full" />
            <Skeleton className="h-64 w-full" />
            <Skeleton className="h-64 w-full" />
          </div>
        ) : (
          <BillingOffersGrid cols={3}>
            {planSkus.map((sku) => {
              const isContactSales = sku.purchaseChannel === 'CONTACT_SALES';
              const isSelected = selectedSkuCode === sku.skuCode;
              const isPromoLite =
                !isContactSales &&
                sku.planCode === 'LITE' &&
                cycle === 'MONTHLY' &&
                isFirstTimeFormal &&
                sku.cycleDiscounts.firstMonthPromoPriceMicros !== undefined;
              const displayMicros = isPromoLite
                ? sku.cycleDiscounts.firstMonthPromoPriceMicros!
                : sku.basePriceMicros;
              const planCode = sku.planCode ?? 'LITE';
              const perks = [
                '全员 8 位专业数字员工随时待命',
                `每月 ${(sku.payload.monthlyGrantPoints ?? 0).toLocaleString()} 积分`,
                `${sku.payload.freeStorageGb ?? 0} GB 素材空间`,
                `${sku.payload.cloudConcurrencyLimit ?? 1} 路云端并发`,
                (sku.payload.creditPackDiscountBps ?? 10000) < 10000
                  ? `加油包 ${(sku.payload.creditPackDiscountBps! / 1000)} 折`
                  : '加油包标准价',
              ];

              return (
                <BillingOfferCard
                  key={sku.skuCode}
                  name={sku.displayName}
                  description={isContactSales ? '多店与专属部署' : planCode === 'PRO' ? '多渠道协同经营' : '日常内容与获客'}
                  tint={PLAN_TINT[planCode] ?? 'blue'}
                  disabled={submitting}
                  selected={isSelected}
                  bust={
                    <AgentMechaAvatar
                      roleCode={PLAN_MECHA[planCode] ?? 'orchestrator'}
                      size="lg"
                      decorative
                    />
                  }
                  priceLabel={
                    isContactSales ? (
                      <>定制报价</>
                    ) : (
                      <>
                        ¥{displayMicros !== null ? microsToYuanString(displayMicros) : '—'}
                        <small> / 月</small>
                      </>
                    )
                  }
                  perks={perks}
                  chooseLabel={isContactSales ? '联系顾问' : isSelected ? '已选择' : '选择该方案'}
                  onSelect={() => {
                    if (isContactSales) {
                      props.onOpenAdvisor();
                      return;
                    }
                    setSelectedSkuCode(sku.skuCode);
                  }}
                />
              );
            })}
          </BillingOffersGrid>
        )}

        {quoteError ? (
          <InlineCallout tone="error">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{quoteError}</span>
              <div className="flex items-center gap-2">
                {submitConflict ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    onClick={() => {
                      props.onOpenChange(false);
                      void navigate('/settings/orders');
                    }}
                  >
                    前往订单中心继续支付
                  </Button>
                ) : selectedSku?.skuType === 'TRIAL_PACK' && liteSku ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    onClick={() => {
                      setCycle('MONTHLY');
                      setSelectedSkuCode(liteSku.skuCode);
                    }}
                  >
                    一键切换轻量获客组（首月 ¥99）
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => selectedSku ? setQuoteRetryTick(n => n + 1) : setCatalogAttempt(n => n + 1)}
                  >
                    重试
                  </Button>
                )}
              </div>
            </div>
          </InlineCallout>
        ) : null}
      </div>
    </Modal>
  );
}
