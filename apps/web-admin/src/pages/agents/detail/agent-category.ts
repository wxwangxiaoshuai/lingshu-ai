import type { AgentPresetVersionDto, AgentPresetVersionStatus, HitlLevel } from '@lingshu/shared';

export const AGENT_CATEGORY_LABELS: Readonly<Record<string, string>> = {
  GENERAL: '通用协同',
  ACQUISITION: '获客增长',
  CONTENT: '内容创作',
  CUSTOMER_SERVICE: '客户服务',
  COMPLIANCE: '合规风控',
  OPERATIONS: '门店运营',
  ANALYTICS: '经营分析',
};

export const AGENT_CATEGORY_OPTIONS = Object.entries(AGENT_CATEGORY_LABELS).map(([value, label]) => ({
  value,
  label,
}));

export const VERSION_STATUS_META: Readonly<
  Record<AgentPresetVersionStatus, { readonly label: string; readonly tone: 'green' | 'blue' | 'yellow' | 'gray' }>
> = {
  PUBLISHED: { label: '正式版', tone: 'green' },
  CANARY: { label: '灰度中', tone: 'blue' },
  DRAFT: { label: '草稿', tone: 'yellow' },
  ARCHIVED: { label: '已归档', tone: 'gray' },
};

export const HITL_LEVEL_OPTIONS: readonly { readonly value: HitlLevel; readonly label: string }[] = [
  { value: 'L1_AUTO', label: 'L1 自动执行' },
  { value: 'L2_INLINE_CONFIRM', label: 'L2 原位确认' },
  { value: 'L3_STRONG_APPROVAL', label: 'L3 强审批' },
];

export const HITL_LEVEL_SHORT_LABELS: Readonly<Record<HitlLevel, string>> = {
  L1_AUTO: 'L1 自动执行',
  L2_INLINE_CONFIRM: 'L2 原位确认',
  L3_STRONG_APPROVAL: 'L3 强审批',
};

export const SESSION_QUEUE_POLICY_LABELS: Readonly<Record<string, string>> = {
  QUEUE_COALESCE: '排队合并',
  DEBOUNCE_COALESCE: '防抖合并',
  REJECT: '忙碌拒绝',
};

export function formatShortDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** 判断草稿或版本在最近一次修改后是否已做过试跑 */
export function isVersionTestedSinceLastUpdate(ver: AgentPresetVersionDto): boolean {
  if (!ver.lastTestedAt) return false;
  const testedMs = new Date(ver.lastTestedAt).getTime();
  const updatedMs = new Date(ver.updatedAt ?? ver.createdAt).getTime();
  return testedMs >= updatedMs;
}
