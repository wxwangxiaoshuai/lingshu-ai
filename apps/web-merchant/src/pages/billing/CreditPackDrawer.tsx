import { useEffect, useRef, useState } from 'react';
import type {
  MerchantSubscriptionViewDto,
  OrderSummaryDto,
  PublicCatalogSkuDto,
} from '@lingshu/shared';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  Button,
  Divider,
  FormField,
  InlineCallout,
  Modal,
  Skeleton,
  Surface,
  Tag,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { MerchantApiError } from '../../api-client';
import { merchantSubscriptionApi, type PurchaseQuoteDto } from '../../api/subscription-api';
import { PLAN_DISPLAY_NAMES } from '../../layout/subscription-banner';

export interface CreditPackDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly view: MerchantSubscriptionViewDto | null;
  readonly onOrderCreated: (order: OrderSummaryDto) => void;
}

/** 商家端能量点加油包选购抽屉（FR-03：阶梯包 + PRO 85 折/大客定制折扣 + 百点单价） */
export function CreditPackDrawer(props: CreditPackDrawerProps) {
  const [packs, setPacks] = useState<readonly PublicCatalogSkuDto[]>([]);
  const [loadingPacks, setLoadingPacks] = useState(false);
  const [selectedSkuCode, setSelectedSkuCode] = useState('');
  const [quantityText, setQuantityText] = useState('1');
  const [quote, setQuote] = useState<PurchaseQuoteDto | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const idemKeyRef = useRef(`sub_pack_${Date.now()}`);

  const parsedQty = Math.min(100, Math.max(1, Number.parseInt(quantityText, 10) || 1));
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
    if (!props.open || !selectedSkuCode) {
      setQuote(null);
      return;
    }
    idemKeyRef.current = `sub_pack_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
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
  }, [props.open, selectedSkuCode, parsedQty]);

  async function handleConfirm() {
    if (!selectedSkuCode || !quote || submitting) return;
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
      size="lg"
      title="购买能量点加油包"
      description="支付后立即到账，有效期 12 个月，全门店与全部 AI 员工通用"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <div>
            <Text size="label" tone="muted">折后实付</Text>
            <div className="flex items-center gap-2">
              <Text size="heading" weight="semibold" tone="brand" mono>
                {quote ? `¥${microsToYuanString(quote.payableAmountMicros)}` : '—'}
              </Text>
              {quote && quote.discountAmountMicros > 0 ? (
                <Tag tone="turquoise">已省 ¥{microsToYuanString(quote.discountAmountMicros)}</Tag>
              ) : null}
            </div>
          </div>
          <Button
            type="button"
            variant="primary"
            size="lg"
            loading={submitting}
            disabled={!quote || quoteLoading}
            onClick={() => void handleConfirm()}
          >
            确认购买并去支付
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        {hasDiscount ? (
          <Surface tone="selected" radius="md" padding="sm" className="flex items-center justify-between gap-2">
            <Text size="label" tone="brand-action">
              {planName}专属礼遇：购买任意能量点加油包自动享 {discountBps % 100 === 0 ? discountBps / 100 : (discountBps / 1000).toFixed(1)} 折
            </Text>
            <Tag tone="turquoise">{discountBps % 100 === 0 ? discountBps / 100 : (discountBps / 1000).toFixed(1)} 折</Tag>
          </Surface>
        ) : null}

        {loadingPacks ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {packs.map((sku) => {
              const selected = sku.skuCode === selectedSkuCode;
              const points = sku.payload.grantPoints ?? 0;
              const listMicros = sku.basePriceMicros ?? 0;
              const per100PointsMicros = points > 0 ? Math.round((listMicros * 100) / points) : 0;

              return (
                <Surface
                  key={sku.skuCode}
                  tone={selected ? 'selected' : 'plain'}
                  border="outline"
                  radius="lg"
                  padding="md"
                  className="flex flex-col justify-between gap-3"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-1">
                      <Text weight="semibold">{sku.displayName}</Text>
                      {sku.badgeText ? <Tag tone="turquoise">{sku.badgeText}</Tag> : null}
                    </div>
                    <Text as="div" size="heading" weight="semibold" mono>
                      {points.toLocaleString()} <Text size="label" tone="muted">点</Text>
                    </Text>
                    <Text as="div" size="label" mono tone="muted">
                      原价 ¥{microsToYuanString(listMicros)}
                    </Text>
                    {per100PointsMicros > 0 ? (
                      <Text as="div" size="label" tone="subtle">
                        折合 ¥{microsToYuanString(per100PointsMicros)} / 100 点
                      </Text>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={selected ? 'primary' : 'secondary'}
                    onClick={() => setSelectedSkuCode(sku.skuCode)}
                  >
                    {selected ? '已选择' : '选择此包'}
                  </Button>
                </Surface>
              );
            })}
          </div>
        )}

        <FormField label="购买份数（1–100）" id="credit-pack-qty">
          {(control) => (
            <div className="w-36">
              <TextInput
                {...control}
                type="number"
                min={1}
                max={100}
                value={quantityText}
                onChange={(e) => setQuantityText(e.target.value)}
              />
            </div>
          )}
        </FormField>

        {quoteLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : error ? (
          <InlineCallout tone="error">{error}</InlineCallout>
        ) : quote ? (
          <Surface tone="subtle" radius="lg" padding="md" className="space-y-2">
            <div className="flex items-center justify-between">
              <Text size="label" tone="muted">到账能量点</Text>
              <Text size="label" weight="semibold" mono>{quote.grantPoints.toLocaleString()} 点</Text>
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
