import {useEffect, useState} from 'react';
import type {BillingCycle, OrderSummaryDto, PublicCatalogSkuDto} from '@lingshu/shared';
import {microsToYuanString} from '@lingshu/shared/money';
import {MerchantApiError} from '../../api-client';
import {merchantSubscriptionApi as api} from '../../api/subscription-api';
import {formatDateOnly} from './credit-labels';

const yuan = (amount: number) => '¥' + microsToYuanString(amount);

async function preview(sku: PublicCatalogSkuDto, cycle: BillingCycle, upgrade: boolean) {
  const idempotencyKey = 'sub_' + crypto.randomUUID();
  if (upgrade) {
    const input = {targetSkuCode: sku.skuCode, targetBillingCycle: cycle};
    const q = await api.previewUpgrade(input);
    const points = q.immediateMonthlyGrantPoints + q.immediateYearlyBonusPoints;
    return {
      total: yuan(q.totalPayDeltaMicros),
      detail: '原套餐剩余价值 ' + yuan(q.oldResidualMicros) + ' · 已计入补差',
      note: '支付后立即补发 ' + points.toLocaleString() + ' 积分，有效期至 ' + formatDateOnly(q.servicePeriodEnd),
      submit: () => api.createUpgradeOrder({...input, idempotencyKey}),
    };
  }
  if (sku.planCode !== 'LITE' && sku.planCode !== 'PRO') throw new Error('非自助续费方案');
  const input = {targetPlanCode: sku.planCode, billingCycle: cycle};
  const q = await api.previewRenewal(input);
  const savings = q.totalListMicros - q.totalPayMicros;
  const bonus = q.lineItems.reduce((sum, item) => sum + item.bonusGrantPoints, 0);
  return {
    total: yuan(q.totalPayMicros),
    detail: ['原价 ' + yuan(q.totalListMicros), savings > 0 && '优惠 ' + yuan(savings),
      bonus > 0 && '赠 ' + bonus.toLocaleString() + ' 积分'].filter(Boolean).join(' · '),
    note: '续费服务期 ' + formatDateOnly(q.newPeriodStart) + ' 至 ' + formatDateOnly(q.newPeriodEnd),
    submit: () => api.createRenewalOrder({...input, idempotencyKey}),
  };
}

type Result = {key: string; quote?: Awaited<ReturnType<typeof preview>>; error?: string};

// 报价、下单参数和幂等键随同一次选择保存。切换后立即隔离旧结果，迟到的响应也不能覆盖新报价。
export function usePlanQuote(sku: PublicCatalogSkuDto | undefined, cycle: BillingCycle, upgrade: boolean,
  onOrderCreated: (order: OrderSummaryDto) => void) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const key = [sku?.skuCode, cycle, upgrade, attempt].join('/');
  const current = result?.key === key ? result : undefined;
  useEffect(() => {
    if (!sku || sku.purchaseChannel !== 'SELF_SERVE') return;
    setResult(undefined);
    let active = true;
    void preview(sku, cycle, upgrade).then(quote => {
      if (active) setResult({key, quote});
    }).catch(err => {
      if (active) setResult({key, error: err instanceof MerchantApiError ? err.message : '暂时无法获取报价'});
    });
    return () => { active = false; };
  }, [sku, cycle, upgrade, key]);
  async function confirm() {
    if (!current?.quote || busy) return;
    setBusy(true);
    try {
      onOrderCreated((await current.quote.submit()).order);
    } catch (err) {
      setResult({...current, error: err instanceof MerchantApiError ? err.message : '下单失败，请重试'});
    } finally {
      setBusy(false);
    }
  }
  return {quote: current?.quote, error: current?.error, busy, confirm, retry: () => retry(n => n + 1)};
}
