import type {
  BenefitAllocationMode,
  BillingCycle,
  CatalogPurchaseChannel,
  CatalogSkuType,
  CatalogStatus,
  ChargingStrategy,
  PlanCode,
  PricingMeterMode,
  PricingMeterStatus,
  SubscriptionLifecycleJob,
  SubscriptionStatus,
} from '@lingshu/shared';
import type { SelectOption, TagTone } from '@lingshu/ui';

export const SKU_TYPE_META: Readonly<Record<CatalogSkuType, { readonly label: string; readonly tone: TagTone }>> = {
  PLAN: { label: '订阅套餐', tone: 'blue' },
  TRIAL_PACK: { label: '面试体验礼包', tone: 'turquoise' },
  CREDIT_PACK: { label: '能量点加油包', tone: 'wathet' },
};

export const PURCHASE_CHANNEL_META: Readonly<
  Record<CatalogPurchaseChannel, { readonly label: string; readonly tone: TagTone }>
> = {
  SELF_SERVE: { label: '自助购买', tone: 'green' },
  CONTACT_SALES: { label: '联系销售', tone: 'orange' },
};

export const CATALOG_STATUS_META: Readonly<
  Record<CatalogStatus | PricingMeterStatus, { readonly label: string; readonly tone: TagTone }>
> = {
  DRAFT: { label: '草稿', tone: 'gray' },
  ACTIVE: { label: '已上架', tone: 'green' },
  ARCHIVED: { label: '已归档', tone: 'orange' },
};

/** 管理端运营列表文案：对齐原型「已启用 / 已停用」 */
export const ADMIN_OPS_STATUS_LABEL: Readonly<
  Record<CatalogStatus | PricingMeterStatus, string>
> = {
  DRAFT: '草稿',
  ACTIVE: '已启用',
  ARCHIVED: '已停用',
};

export function catalogOpsTone(
  status: CatalogStatus | PricingMeterStatus,
): 'ok' | 'wait' | 'bad' | 'dim' {
  if (status === 'ACTIVE') return 'ok';
  if (status === 'DRAFT') return 'wait';
  return 'dim';
}

export const METER_MODE_META: Readonly<Record<PricingMeterMode, { readonly label: string; readonly tone: TagTone }>> = {
  LLM_TOKEN: { label: '大模型 Token', tone: 'blue' },
  FLAT_UNIT: { label: '通用按量工具', tone: 'turquoise' },
};

export const CHARGING_STRATEGY_LABELS: Readonly<Record<ChargingStrategy, string>> = {
  COST_MARKUP: '成本加价倍率',
  FIXED_POINTS: '固定积分单价',
  PLATFORM_ABSORBED: '平台承担（不扣分）',
};

export const BENEFIT_ALLOCATION_LABELS: Readonly<Record<BenefitAllocationMode, string>> = {
  PASS_THROUGH: '红利让渡商家',
  PLATFORM_ARBITRAGE: '红利平台留存',
};

export const ADMIN_PLAN_NAMES: Readonly<Record<PlanCode, string>> = {
  TRIAL: '面试体验版',
  LITE: '轻量获客组',
  PRO: '全能增长小队',
  ENTERPRISE: '企业定制版',
};

export const ADMIN_CYCLE_LABELS: Readonly<Record<BillingCycle, string>> = {
  MONTHLY: '按月付费',
  QUARTERLY: '按季付费',
  YEARLY: '按年付费',
};

export const ADMIN_SUBSCRIPTION_STATUS_META: Readonly<
  Record<SubscriptionStatus, { readonly label: string; readonly tone: TagTone }>
> = {
  INACTIVE: { label: '未订阅', tone: 'gray' },
  TRIAL: { label: '体验中', tone: 'blue' },
  ACTIVE: { label: '生效中', tone: 'green' },
  PENDING_DOWNGRADE: { label: '已预约切换', tone: 'blue' },
  GRACE_PERIOD: { label: '宽限保护', tone: 'orange' },
  FROZEN_READONLY: { label: '只读冻结', tone: 'red' },
  ARCHIVED: { label: '已归档', tone: 'gray' },
};

export const LIFECYCLE_JOB_META: Readonly<
  Record<SubscriptionLifecycleJob, { readonly label: string; readonly description: string }>
> = {
  monthly_grant: {
    label: '按月发放赠分',
    description: '扫描已到期的按月发分排期，幂等发放对应周期的月赠能量点。',
  },
  credit_carryover: {
    label: '月赠能量点 50% 结转',
    description: '扫描已到期的月赠积分桶，按档位结转比例（默认 50%）生成单周期结转桶。',
  },
  downgrade_switch: {
    label: '预约降级无损切换',
    description: '对已到期的预约切换租户执行档位切换与权益同步，零数据冻结。',
  },
  lifecycle_expiry: {
    label: '到期与宽限流转',
    description: '推进到期订阅进入宽限期、只读冻结或归档态，并同步租户权益快照。',
  },
};

export const SKU_TYPE_OPTIONS: readonly SelectOption[] = [
  { value: 'all', label: '全部分类' },
  { value: 'PLAN', label: '订阅套餐' },
  { value: 'TRIAL_PACK', label: '面试体验礼包' },
  { value: 'CREDIT_PACK', label: '能量点加油包' },
];

export const CATALOG_STATUS_OPTIONS: readonly SelectOption[] = [
  { value: 'all', label: '全部状态' },
  { value: 'ACTIVE', label: '已上架' },
  { value: 'DRAFT', label: '草稿' },
  { value: 'ARCHIVED', label: '已归档' },
];

export const METER_MODE_OPTIONS: readonly SelectOption[] = [
  { value: 'all', label: '全部计费模式' },
  { value: 'LLM_TOKEN', label: '大模型 Token' },
  { value: 'FLAT_UNIT', label: '通用按量工具' },
];

export function formatAdminDateTime(iso: string | Date | null | undefined): string {
  if (!iso) return '—';
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}
