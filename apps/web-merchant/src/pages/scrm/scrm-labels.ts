import type { TagTone } from '@lingshu/ui';
import type { ScrmSessionItemDto } from './scrm.api';

export const SOURCE_CHANNEL_LABELS: Readonly<Record<string, string>> = {
  DOUYIN: '抖音',
  XHS: '小红书',
  GEO_PAGE: 'GEO 名片页',
  OFFLINE: '线下门店物料',
  WECOM_PRIVATE: '私域自然流量',
};

export const HOST_STATE_LABEL: Record<
  ScrmSessionItemDto['hostState'],
  { readonly label: string; readonly tone: TagTone }
> = {
  AI_HOSTED: { label: 'AI 托管', tone: 'blue' },
  PENDING_HUMAN: { label: '待人工', tone: 'orange' },
  HUMAN_ACTIVE: { label: '人工接管', tone: 'green' },
  WINDOW_LIMITED: { label: '已达发送上限', tone: 'orange' },
  CLOSED: { label: '已结束', tone: 'gray' },
};

export const SESSION_FILTERS = [
  { value: 'ALL', label: '全部' },
  { value: 'PENDING_HUMAN', label: '待人工' },
  { value: 'AI_HOSTED', label: 'AI 托管' },
  { value: 'HUMAN_ACTIVE', label: '人工接管' },
  { value: 'CONTACT_WELCOME', label: '好友欢迎语' },
  { value: 'WINDOW_LIMITED', label: '发送上限' },
  { value: 'CLOSED', label: '已结束' },
] as const;

export type SessionFilter = (typeof SESSION_FILTERS)[number]['value'];

export const SYSTEM_HANDOFF_GROUPS: ReadonlyArray<{
  readonly title: string;
  readonly terms: readonly string[];
}> = [
  { title: '要求人工服务', terms: ['找人工', '转人工', '要真人', '人工客服', '找店长', '找你们老板'] },
  { title: '投诉或退款', terms: ['投诉', '举报', '12315', '维权', '退款', '退钱', '退费', '骗子'] },
  { title: '询价或签约', terms: ['最低价', '底价', '打几折', '签合同', '保底'] },
];

export const WELCOME_INSERT_TOKENS = [
  { key: 'customerName', label: '客户' },
  { key: 'storeName', label: '门店' },
  { key: 'sourceIntent', label: '来源意图' },
  { key: 'promisedOffer', label: '福利' },
] as const;

export const TAG_SAMPLE_PREVIEWS = [
  '刚装修完，周六能做开荒保洁吗？价格合适今天就订。',
  '想了解日常保洁和玻璃清洁，更看重服务质量。',
  '先随便看看，暂时不需要。',
  '请转人工，我想跟店长沟通。',
  '您好，在吗？',
] as const;

export const FIXED_RULE_LABELS: ReadonlyArray<{
  readonly value: 'A' | 'B' | 'C' | 'HANDOFF';
  readonly label: string;
}> = [
  { value: 'A', label: '客户很想下单' },
  { value: 'B', label: '客户还在比较' },
  { value: 'C', label: '客户暂时没打算买' },
  { value: 'HANDOFF', label: '对话转给人工' },
];

export function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(date);
}

export function remainingWindowHours(expiresAt: string | null | undefined): number | null {
  if (!expiresAt) return null;
  const ms = Date.parse(expiresAt) - Date.now();
  if (Number.isNaN(ms)) return null;
  return Math.max(0, Math.ceil(ms / 3_600_000));
}

export function sourceChannelLabel(code: string | null | undefined): string {
  if (!code) return '未标注来源';
  return SOURCE_CHANNEL_LABELS[code] ?? code;
}
