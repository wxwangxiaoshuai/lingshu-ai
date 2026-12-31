import type {
  CreditBucketCategory,
  CreditBucketStatus,
  CreditLedgerEntryType,
} from '@lingshu/shared';
import type { ChartColorIndex, SelectOption, TagTone } from '@lingshu/ui';

export const BUCKET_CATEGORY_META: Record<
  CreditBucketCategory,
  { readonly label: string; readonly tone: TagTone; readonly colorIndex: ChartColorIndex }
> = {
  GIFT: { label: '赠送积分', tone: 'turquoise', colorIndex: 2 },
  SUBSCRIPTION: { label: '套餐月赠', tone: 'blue', colorIndex: 1 },
  TOPUP: { label: '加油包', tone: 'wathet', colorIndex: 4 },
  COMPENSATION: { label: '故障补偿', tone: 'orange', colorIndex: 3 },
  CUSTOM: { label: '专项额度', tone: 'gray', colorIndex: 5 },
};

export const BUCKET_STATUS_META: Record<
  CreditBucketStatus,
  { readonly label: string; readonly tone: TagTone }
> = {
  ACTIVE: { label: '使用中', tone: 'green' },
  DEPLETED: { label: '已用尽', tone: 'gray' },
  EXPIRED: { label: '已过期', tone: 'gray' },
  REVOKED: { label: '已回收', tone: 'red' },
};

export const LEDGER_ENTRY_META: Record<
  CreditLedgerEntryType,
  { readonly label: string; readonly tone: TagTone }
> = {
  GRANT: { label: '积分发放', tone: 'green' },
  CONSUME: { label: '任务消耗', tone: 'gray' },
  REFUND: { label: '失败退回', tone: 'green' },
  REVOKE: { label: '退款回收', tone: 'red' },
  EXPIRE: { label: '到期清零', tone: 'orange' },
  ADJUST: { label: '平台调账', tone: 'blue' },
  OVERDRAFT_REPAY: { label: '透支抵扣', tone: 'orange' },
};

export const BUCKET_CATEGORY_OPTIONS: readonly SelectOption[] = [
  { value: 'all', label: '全部积分类型' },
  { value: 'GIFT', label: '赠送积分' },
  { value: 'SUBSCRIPTION', label: '套餐月赠' },
  { value: 'TOPUP', label: '加油包' },
  { value: 'COMPENSATION', label: '故障补偿' },
  { value: 'CUSTOM', label: '专项额度' },
];

export const BUCKET_STATUS_OPTIONS: readonly SelectOption[] = [
  { value: 'ACTIVE', label: '使用中' },
  { value: 'all', label: '全部状态' },
  { value: 'DEPLETED', label: '已用尽' },
  { value: 'EXPIRED', label: '已过期' },
  { value: 'REVOKED', label: '已回收' },
];

export const LEDGER_ENTRY_OPTIONS: readonly SelectOption[] = [
  { value: 'all', label: '全部变动类型' },
  { value: 'CONSUME', label: '任务消耗' },
  { value: 'GRANT', label: '积分发放' },
  { value: 'REFUND', label: '失败退回' },
  { value: 'EXPIRE', label: '到期清零' },
  { value: 'ADJUST', label: '平台调账' },
  { value: 'OVERDRAFT_REPAY', label: '透支抵扣' },
  { value: 'REVOKE', label: '退款回收' },
];

/** 常见消费动作中文映射（商家端绝不暴露英文 meterKey） */
const METER_KEY_LABELS: Readonly<Record<string, string>> = {
  'content.generate': 'AI 图文与脚本生成',
  'llm.deepseek.deepseek-chat': 'AI 总管家对话',
  'geo.probe': '全域获客线索监测',
  'geo.desktop_probe': '桌面端 AI 搜店监测',
  'asset.understand': '素材智能理解与体检',
  'viral.deconstruct': '爆款参考拆解',
  'viral.draft_generate': '追爆多平台草稿生成',
  'viral.video_render': '追爆轻量短视频合成',
  'kb.ingest': '知识库文档解析',
  'storage.overage': '素材空间超额抵扣',
  'agent.temp_hire': '临时雇佣高阶 AI 员工',
  'credit.admin_adjust': '平台人工调账',
  'credit.overdraft_repay': '入账自动抵扣透支',
  'credit.bucket_expire': '积分到期自动清零',
};

export const MERCHANT_METER_OPTIONS: readonly SelectOption[] = [
  { value: 'all', label: '全部业务动作' },
  { value: 'content.generate', label: 'AI 图文与脚本生成' },
  { value: 'llm.deepseek.deepseek-chat', label: 'AI 总管家对话' },
  { value: 'geo.probe', label: '全域获客线索监测' },
];

export function formatMeterKeyForMerchant(meterKey: string): string {
  if (METER_KEY_LABELS[meterKey]) return METER_KEY_LABELS[meterKey];
  if (meterKey.startsWith('credit.grant.')) return '套餐或活动积分发放';
  if (meterKey.startsWith('credit.refund')) return '任务失败积分退回';
  if (meterKey.startsWith('credit.revoke')) return '订单退款积分回收';
  return 'AI 经营任务服务';
}

export function formatBucketSourceForMerchant(sourceDomain: string, sourceRefId: string): string {
  const domainMap: Readonly<Record<string, string>> = {
    subscription: '套餐配额发放',
    order: '订单购买',
    campaign: '活动赠送',
    admin_adjust: '平台关怀补发',
    compensation: '任务故障补偿',
  };
  const prefix = domainMap[sourceDomain] ?? '平台发放';
  return sourceRefId ? `${prefix}（${sourceRefId}）` : prefix;
}

/** 991 积分桶 50% 结转标识识别（FR-C01 / COPY-12） */
export function getBucketCarryoverHint(sourceType: string): {
  readonly badge?: string;
  readonly subtext?: string;
} {
  if (sourceType === 'PLAN_MONTHLY_CARRYOVER') {
    return { badge: '上期结转 · 优先消耗', subtext: '到期不二次结转' };
  }
  if (sourceType === 'PLAN_MONTHLY_GRANT') {
    return { subtext: '未用部分到期自动结转 50%' };
  }
  return {};
}

export function isExpiringWithinDays(expiresAt: string | null, days = 7): boolean {
  if (!expiresAt) return false;
  const diff = new Date(expiresAt).getTime() - Date.now();
  return diff > 0 && diff <= days * 86_400_000;
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return '长期有效';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function formatDateOnly(iso: string | null): string {
  if (!iso) return '长期有效';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
