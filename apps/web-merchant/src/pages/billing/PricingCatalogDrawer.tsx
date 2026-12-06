import { ArrowRight, Check, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type {
  BillingCycle,
  MerchantSubscriptionViewDto,
  OrderSummaryDto,
  PublicCatalogSkuDto,
} from '@lingshu/shared';
import { microsToYuanString } from '@lingshu/shared/money';
import { getAiAgentDisplay } from '@lingshu/shared/subscription-views';
import {
  Button,
  Divider,
  Icon,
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
import { merchantSubscriptionApi, type PurchaseQuoteDto } from '../../api/subscription-api';

export interface PricingCatalogDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly view: MerchantSubscriptionViewDto | null;
  readonly onOrderCreated: (order: OrderSummaryDto) => void;
  readonly onOpenAdvisor: () => void;
}

const CYCLE_OPTIONS = [
  { value: 'MONTHLY', label: '按月付费' },
  { value: 'QUARTERLY', label: '按季 · 9 折' },
  { value: 'YEARLY', label: '按年 · 省 20% 赠 1 月' },
];

function createIdempotencyKey(prefix: string): string {
  const rand = typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID().slice(0, 12)
    : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}_${rand}`;
}

/** 商家端定价选购抽屉（FR-02 / FR-03：默认月付 + 年付 8 折引导 + 首月 ¥99 + ¥9.9 体验包 + 大客脱敏） */
export function PricingCatalogDrawer(props: PricingCatalogDrawerProps) {
  const navigate = useNavigate();
  const [skus, setSkus] = useState<readonly PublicCatalogSkuDto[]>([]);
  const [loadingSkus, setLoadingSkus] = useState(false);
  const [cycle, setCycle] = useState<BillingCycle>('MONTHLY');
  const [selectedSkuCode, setSelectedSkuCode] = useState<string>('');
  const [quote, setQuote] = useState<PurchaseQuoteDto | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoteRetryTick, setQuoteRetryTick] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [submitConflict, setSubmitConflict] = useState(false);
  const idemKeyRef = useRef<string>(createIdempotencyKey('sub_buy'));

  const sub = props.view?.subscription;
  const isFirstTimeFormal = !sub?.hasEverSubscribedFormal;
  const showTrialPack = (!sub || sub.status === 'INACTIVE') && isFirstTimeFormal;

  const trialSku = useMemo(() => skus.find((s) => s.skuType === 'TRIAL_PACK') ?? null, [skus]);
  const planSkus = useMemo(
    () => skus.filter((s) => s.skuType === 'PLAN').sort((a, b) => a.sortOrder - b.sortOrder),
    [skus],
  );
  const liteSku = useMemo(() => planSkus.find((s) => s.planCode === 'LITE') ?? null, [planSkus]);

  useEffect(() => {
    if (!props.open) return;
    setCycle('MONTHLY');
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
        if (defaultPlan) setSelectedSkuCode(defaultPlan.skuCode);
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
  }, [props.open]);

  const selectedSku = useMemo(
    () => skus.find((s) => s.skuCode === selectedSkuCode) ?? null,
    [skus, selectedSkuCode],
  );

  useEffect(() => {
    if (!props.open || !selectedSku || selectedSku.purchaseChannel === 'CONTACT_SALES') {
      setQuote(null);
      return;
    }
    idemKeyRef.current = createIdempotencyKey('sub_buy');
    setSubmitConflict(false);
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
  }, [props.open, selectedSku, cycle, quoteRetryTick]);

  async function handleSubmit() {
    if (!selectedSku || selectedSku.purchaseChannel === 'CONTACT_SALES' || submitting) return;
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

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="xl"
      title="雇佣 AI 增长小队"
      description="所有门店、员工账号、桌面端与社媒绑定永久免费，按需选择最适合的 AI 小队"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-4">
          <div className="space-y-0.5">
            {quoteLoading ? (
              <Skeleton className="h-5 w-44" />
            ) : quote ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <Text size="label" tone="muted">实付总额</Text>
                  <Text size="heading" weight="semibold" tone="brand" mono>
                    ¥{microsToYuanString(quote.payableAmountMicros)}
                  </Text>
                  {quote.discountAmountMicros > 0 ? (
                    <Tag tone="turquoise">
                      已为您省 ¥{microsToYuanString(quote.discountAmountMicros)}
                    </Tag>
                  ) : null}
                </div>
                <Text size="label" tone="subtle">
                  {quote.isFirstMonthPromo ? '命中首月转正特惠 · ' : ''}
                  预计到账 {(quote.grantPoints + quote.bonusGrantPoints).toLocaleString()} 能量点
                </Text>
              </>
            ) : (
              <Text size="label" tone="muted">请选择上方方案查看实时报价</Text>
            )}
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
                : `立即支付 ¥${microsToYuanString(quote.payableAmountMicros)} · 马上启用`
              : '确认并去支付'}
            <ArrowRight className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl
            aria-label="选择计费周期"
            value={cycle}
            onValueChange={(v) => setCycle(v as BillingCycle)}
            options={CYCLE_OPTIONS}
          />
          {cycle !== 'YEARLY' ? (
            <Tag tone="turquoise">切换按年付费立享 8 折，额外再赠 1 个月能量点</Tag>
          ) : (
            <Tag tone="blue">当前已享年付 8 折 + 额外加赠 1 个月能量点</Tag>
          )}
        </div>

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
                <Tag tone="turquoise">立得 {(trialSku.payload.grantPoints ?? 5000).toLocaleString()} 能量点</Tag>
              </div>
              <Text size="label" tone="muted">
                {trialSku.payload.validDays ?? 30} 天有效 · 先面试 1 名 AI 员工，跑通首条线索再决定转正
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
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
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
              const agents: readonly string[] = Array.isArray(sku.payload.enabledAgents)
                ? sku.payload.enabledAgents.filter((x): x is string => typeof x === 'string').slice(0, 6)
                : [];

              return (
                <Surface
                  key={sku.skuCode}
                  tone={isSelected ? 'selected' : 'plain'}
                  border="outline"
                  radius="lg"
                  padding="md"
                  className="flex flex-col justify-between gap-4"
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-0.5">
                        <Text size="section" weight="semibold">{sku.displayName}</Text>
                        <Text as="p" size="label" tone="muted">{sku.description}</Text>
                      </div>
                      {sku.badgeText ? (
                        <Tag tone={sku.highlight ? 'blue' : 'turquoise'}>{sku.badgeText}</Tag>
                      ) : null}
                    </div>

                    <div className="space-y-1">
                      {isContactSales ? (
                        <Text as="div" size="heading" weight="semibold">定制报价</Text>
                      ) : (
                        <div className="flex flex-wrap items-baseline gap-2">
                          <Text size="heading" weight="semibold" mono>
                            ¥{displayMicros !== null ? microsToYuanString(displayMicros) : '—'}
                          </Text>
                          <Text size="label" tone="muted">/月起</Text>
                          {isPromoLite && sku.basePriceMicros !== null ? (
                            <Tag tone="turquoise">
                              首月特惠 · 原价 ¥{microsToYuanString(sku.basePriceMicros)}
                            </Tag>
                          ) : null}
                        </div>
                      )}
                      {isPromoLite && sku.basePriceMicros !== null ? (
                        <Text size="label" tone="subtle">
                          次月按 ¥{microsToYuanString(sku.basePriceMicros)}/月 续费 · 每企业限享 1 次
                        </Text>
                      ) : null}
                    </div>

                    <Divider />

                    <div className="space-y-1.5">
                      <Text size="label" weight="medium">
                        月赠 {(sku.payload.monthlyGrantPoints ?? 0).toLocaleString()} 能量点 · 享 50% 结转
                      </Text>
                      <Text as="div" size="label" tone="muted">
                        免费素材空间 {sku.payload.freeStorageGb ?? 0} GB · 云端并发 {sku.payload.cloudConcurrencyLimit ?? 1} 路
                      </Text>
                      {(sku.payload.creditPackDiscountBps ?? 10000) < 10000 ? (
                        <Tag tone="turquoise">
                          能量点加油包享 {sku.payload.creditPackDiscountBps! % 100 === 0 ? sku.payload.creditPackDiscountBps! / 100 : (sku.payload.creditPackDiscountBps! / 1000).toFixed(1)} 折
                        </Tag>
                      ) : null}
                    </div>

                    {agents.length > 0 ? (
                      <div className="space-y-1">
                        {agents.map((code) => (
                          <div key={code} className="flex items-center gap-1.5">
                            <Icon tone="success">
                              <Check className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                            </Icon>
                            <Text size="label" tone="muted">{getAiAgentDisplay(code).name}</Text>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  {isContactSales ? (
                    <Button type="button" variant="secondary" onClick={props.onOpenAdvisor}>
                      联系专属顾问
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant={isSelected ? 'primary' : 'secondary'}
                      onClick={() => setSelectedSkuCode(sku.skuCode)}
                    >
                      {isSelected ? '已选该方案' : `选择${sku.displayName}`}
                    </Button>
                  )}
                </Surface>
              );
            })}
          </div>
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
                    onClick={() => setQuoteRetryTick((n) => n + 1)}
                  >
                    重新算价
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
