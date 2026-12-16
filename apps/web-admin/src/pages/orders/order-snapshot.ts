import type { SubscriptionOrderBizType } from '@lingshu/shared';
import { formatMicrosCurrency, type OrderSummaryDto } from '@lingshu/shared/orders';
import type { KeyValueItem } from '@lingshu/ui';
import { ADMIN_CYCLE_LABELS, ADMIN_PLAN_NAMES, SKU_TYPE_META, formatAdminDateTime } from '../billing/billing-labels';

const actions: Record<SubscriptionOrderBizType, string> = {
  PLAN_PURCHASE: '开通套餐',
  PLAN_RENEWAL: '套餐续费',
  PLAN_UPGRADE: '套餐升级',
  TRIAL_PACK_PURCHASE: '购买体验包',
  CREDIT_PACK_PURCHASE: '购买积分加油包',
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function lookup<T>(map: Readonly<Record<string, T>>, key: unknown): T | undefined {
  return typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : undefined;
}

function date(value: unknown) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? formatAdminDateTime(value) : undefined;
}

// 只解释订单当时保存的数值，不能用今天的商品目录推算历史价格和权益。
export function snapshotSummary(order: OrderSummaryDto): KeyValueItem[] {
  const snapshot = record(order.bizSnapshot);
  const payload = record(order.bizPayload);
  const line = Array.isArray(snapshot.lineItems) && snapshot.lineItems.length === 1 ? record(snapshot.lineItems[0]) : {};
  const upgrade = record(snapshot.upgradeContext);
  const previous = record(upgrade.previousSnapshot);
  const entries: KeyValueItem[] = [];
  function add(label: string, value?: string) {
    if (value) entries.push({ key: label, label, value });
  }
  add('业务域', order.bizDomain === 'subscription' ? '订阅与积分' : '其他业务');
  add('业务类型', lookup(actions, order.bizType) ?? order.subject);
  add('原套餐', lookup(ADMIN_PLAN_NAMES, previous.planCode));
  add('目标套餐', lookup(ADMIN_PLAN_NAMES, payload.targetPlanCode ?? payload.planCode ?? line.planCode));
  add('计费周期', lookup(ADMIN_CYCLE_LABELS, payload.billingCycle ?? payload.targetBillingCycle ?? line.billingCycle));
  add('服务开始', date(snapshot.servicePeriodStart));
  add('服务结束', date(snapshot.servicePeriodEnd));
  if (snapshot.isFirstMonthPromo === true) add('优惠', '首月特惠');
  if (typeof upgrade.oldResidualMicros === 'number') add('原套餐剩余价值', formatMicrosCurrency(upgrade.oldResidualMicros));
  if (typeof upgrade.immediateMonthlyGrantPoints === 'number') add('本次补发积分', upgrade.immediateMonthlyGrantPoints.toLocaleString() + ' 点');
  if (typeof upgrade.immediateYearlyBonusPoints === 'number') add('年付补赠积分', upgrade.immediateYearlyBonusPoints.toLocaleString() + ' 点');
  return entries;
}

export function snapshotBenefits(order: OrderSummaryDto): KeyValueItem[][] {
  const lines = record(order.bizSnapshot).lineItems;
  if (!Array.isArray(lines)) return [];
  const summary = snapshotSummary(order);
  const target = summary.find((item) => item.key === '目标套餐')?.value;
  const cycle = summary.find((item) => item.key === '计费周期')?.value;
  return lines.map((value: unknown) => {
    const line = record(value);
    const quota = record(line.quotaSnapshot);
    const entries: KeyValueItem[] = [];
    function add(label: string, value?: string) {
      if (value) entries.push({ key: label, label, value });
    }
    function amount(label: string, number: unknown, unit: string) {
      if (typeof number === 'number' && number > 0) add(label, number.toLocaleString() + ' ' + unit);
    }
    const product = lookup(ADMIN_PLAN_NAMES, line.planCode) ?? lookup(SKU_TYPE_META, line.skuType)?.label;
    const billing = lookup(ADMIN_CYCLE_LABELS, line.billingCycle);
    if (lines.length > 1 || product !== target) add('商品', product);
    if (lines.length > 1 || billing !== cycle) add('付费方式', billing);
    amount(line.skuType === 'PLAN' ? '每月赠送' : '所含积分', line.monthlyGrantPoints, '点');
    amount('额外赠送', line.bonusGrantPoints, '点');
    amount('有效期', line.validDays, '天');
    amount('门店上限', quota.maxStores, '家');
    amount('子账号上限', quota.maxSubAccounts, '个');
    amount('存储空间', quota.freeStorageGb, 'GB');
    amount('云端并发', quota.cloudConcurrencyLimit, '路');
    return entries;
  }).filter((entries) => entries.length > 0);
}
