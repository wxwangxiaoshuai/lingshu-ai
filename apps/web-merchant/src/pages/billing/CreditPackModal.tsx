import {useEffect, useRef, useState} from 'react';
import type {
  MerchantSubscriptionViewDto,
  OrderSummaryDto,
  PublicCatalogSkuDto,
} from '@lingshu/shared';
import {microsToYuanString} from '@lingshu/shared/money';
import {BillingCoinStack, BillingOfferCard, BillingOffersGrid, BillingShopTitle, Button, Divider, FormField, InlineCallout, Modal, Skeleton, Surface, Tag, Text, TextInput, toast, } from '@lingshu/ui';
import {MerchantApiError} from '../../api-client';
import {merchantSubscriptionApi, type PurchaseQuoteDto} from '../../api/subscription-api';
import {PLAN_DISPLAY_NAMES} from '../../layout/subscription-banner';

export interface CreditPackModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly view: MerchantSubscriptionViewDto | null;
  readonly onOrderCreated: (order: OrderSummaryDto) => void;
}

/** 商家端积分加油包选购弹窗（FR-03：阶梯包 + PRO 8.5 折/大客定制折扣 + 百积分单价） */
export function CreditPackModal(props: CreditPackModalProps) {
  const [packs, setPacks] = useState<readonly PublicCatalogSkuDto[]>([]);
  const [loadingPacks, setLoadingPacks] = useState(false);
  const [selectedSkuCode, setSelectedSkuCode] = useState('');
  const [quantityText, setQuantityText] = useState('1');
  const [quote, setQuote] = useState<PurchaseQuoteDto | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const idemKeyRef = useRef(`sub_pack_${Date.now()}`);

  const parsedQty = Number(quantityText);
  const validQty = Number.isInteger(parsedQty) && parsedQty >= 1 && parsedQty <= 100;
  const discountBps = props.view?.quota.creditPackDiscountBps ?? 10000;
  const hasDiscount = discountBps < 10000;
  const planName = props.view ? PLAN_DISPLAY_NAMES[props.view.subscription.planCode] : '当前方案';

  useEffect(() => {
    if (!props.open) return;
    setQuantityText('1');
    setError(null);
    setLoadingPacks(true);
    let cancelled = false;
    void merchantSubscriptionApi
      .listCatalogSkus('CREDIT_PACK')
      .then((list) => {
        if (cancelled) return;
        const sorted = [...list].sort((a, b) => a.sortOrder - b.sortOrder);
        setPacks(sorted);
        if (sorted[0]) setSelectedSkuCode(sorted[0].skuCode);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof MerchantApiError ? err.message : '加载加油包目录失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPacks(false);
      });
    return () => {
      cancelled = true;
    };
  }, [props.open]);

  useEffect(() => {
    if (!props.open || !selectedSkuCode || !validQty) {
      setQuoteLoading(false);
      setQuote(null);
      return;
    }
    idemKeyRef.current = `sub_pack_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setQuote(null);
    setQuoteLoading(true);
    setError(null);
    let cancelled = false;
    void merchantSubscriptionApi
      .previewPurchase({ skuCode: selectedSkuCode, quantity: parsedQty })
      .then((res) => {
        if (!cancelled) setQuote(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setQuote(null);
          setError(err instanceof MerchantApiError ? err.message : '加油包算价失败');
        }
      })
      .finally(() => {
        if (!cancelled) setQuoteLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [props.open, selectedSkuCode, parsedQty, validQty]);

  async function handleConfirm() {
    if (!selectedSkuCode || !validQty || !quote || quoteLoading || submitting) return;
    setSubmitting(true);
    try {
      const res = await merchantSubscriptionApi.createPurchaseOrder({
        skuCode: selectedSkuCode,
        quantity: parsedQty,
        idempotencyKey: idemKeyRef.current,
      });
      props.onOrderCreated(res.order);
    } catch (err) {
      const msg = err instanceof MerchantApiError ? err.message : '加油包下单失败，请稍后重试';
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
      size="xl"
      appearance="shop"
      title="购买积分加油包"
      description="支付后立即到账，有效期 12 个月，全门店与全部数字员工通用"
      footer={
        <div className="billing-shop-buy w-full">
          <div>
            <b>{quote ? `到账 ${quote.grantPoints.toLocaleString()} 积分` : '请选择加油包'}</b>
            <small>
              {quote
                ? `原价 ¥${microsToYuanString(quote.listAmountMicros)}${quote.discountAmountMicros > 0 ? ` · 优惠 ¥${microsToYuanString(quote.discountAmountMicros)}` : ''}`
                : hasDiscount
                  ? `${planName}享专属礼遇折扣`
                  : '一次购买，按需使用'}
            </small>
          </div>
          <div>
            <small>应付总额</small>
            <strong>{quote ? `¥${microsToYuanString(quote.payableAmountMicros)}` : '—'}</strong>
          </div>
          <Button
            type="button"
            variant="primary"
            size="lg"
            loading={submitting}
            disabled={!quote || !validQty || quoteLoading || submitting}
            onClick={() => void handleConfirm()}
          >
            确认并去支付
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <BillingShopTitle
          title="为数字员工补充积分"
          description={`全门店共享 · 有效期 12 个月 · ${hasDiscount ? `当前套餐享 ${discountBps / 1000} 折` : '一次购买，按需使用'}`}
        />

        {loadingPacks ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Skeleton className="h-48 w-full" />
            <Skeleton className="h-48 w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
        ) : (
          <BillingOffersGrid cols={3} packs>
            {packs.map((sku, index) => {
              const selected = sku.skuCode === selectedSkuCode;
              const points = sku.payload.grantPoints ?? 0;
              const listMicros = sku.basePriceMicros ?? 0;
              const discountedMicros = hasDiscount
                ? Number((BigInt(listMicros) * BigInt(discountBps) + 9999n) / 10000n)
                : listMicros;
              const per100PointsMicros = points > 0 ? Math.round((discountedMicros * 100) / points) : 0;
              const coinCount = (Math.min(3, Math.max(1, index + 1)) as 1 | 2 | 3);

              return (
                <BillingOfferCard
                  key={sku.skuCode}
                  packs
                  disabled={submitting}
                  name={`${points.toLocaleString()} 积分`}
                  description={per100PointsMicros > 0 ? `每 100 积分约 ¥${microsToYuanString(per100PointsMicros)}` : sku.description}
                  tint={index === 0 ? 'blue' : index === 1 ? 'teal' : 'gold'}
                  selected={selected}
                  leading={<BillingCoinStack count={coinCount} />}
                  priceLabel={<>¥{microsToYuanString(discountedMicros)}</>}
                  perks={sku.badgeText ? [sku.badgeText] : ['有效期 12 个月', '全门店共享']}
                  chooseLabel={selected ? '已选择' : '选择此包'}
                  onSelect={() => setSelectedSkuCode(sku.skuCode)}
                />
              );
            })}
          </BillingOffersGrid>
        )}

        <FormField label="购买份数（1–100）" id="credit-pack-qty">
          {(control) => (
            <div className="w-36">
              <TextInput
                {...control}
                name="creditPackQuantity"
                autoComplete="off"
                inputMode="numeric"
                disabled={submitting}
                type="number"
                min={1}
                max={100}
                value={quantityText}
                onChange={(e) => setQuantityText(e.target.value)}
              />
            </div>
          )}
        </FormField>

        {!validQty ? (
          <Text tone="muted" role="status">请输入 1 至 100 之间的整数</Text>
        ) : quoteLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : error ? (
          <InlineCallout tone="error">{error}</InlineCallout>
        ) : quote ? (
          <Surface tone="subtle" radius="lg" padding="md" className="space-y-2">
            <div className="flex items-center justify-between">
              <Text size="label" tone="muted">到账积分</Text>
              <Text size="label" weight="semibold" mono>{quote.grantPoints.toLocaleString()} 积分</Text>
            </div>
            <div className="flex items-center justify-between">
              <Text size="label" tone="muted">原价小计</Text>
              <Text size="label" mono>¥{microsToYuanString(quote.listAmountMicros)}</Text>
            </div>
            {quote.discountAmountMicros > 0 ? (
              <div className="flex items-center justify-between">
                <Text size="label" tone="muted">方案礼遇立减</Text>
                <Text size="label" mono tone="success">-¥{microsToYuanString(quote.discountAmountMicros)}</Text>
              </div>
            ) : null}
            <Divider />
            <div className="flex items-center justify-between">
              <Text size="body" weight="semibold">实付金额</Text>
              <Text size="section" weight="semibold" mono>¥{microsToYuanString(quote.payableAmountMicros)}</Text>
            </div>
          </Surface>
        ) : null}
      </div>
    </Modal>
  );
}
