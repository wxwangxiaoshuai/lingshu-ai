import type { LeadHandoffState, LeadStatus } from '@lingshu/shared';
import type { TagTone } from '@lingshu/ui';

export type QuickLeadPreset = 'ALL' | 'ACTIVE' | 'OVERDUE' | 'HIGH_INTENT' | 'MINE';
export type LeadKpiKey = 'ALL' | 'QUALIFIED' | 'NEEDS_ATTENTION' | 'WON';

export const STATUS_TONE: Readonly<Record<LeadStatus, TagTone>> = {
  NEW: 'blue',
  CONTACTING: 'blue',
  QUALIFIED: 'green',
  WON: 'green',
  LOST: 'gray',
  INVALID: 'gray',
};

/** 承接状态口语化标签（去研发黑话：不出现 Agent / 降级） */
export function formatHandoffStateLabel(state: LeadHandoffState): string {
  switch (state) {
    case 'NONE':
      return '未派发';
    case 'DISPATCHED':
      return '已派发待接手';
    case 'ACCEPTED':
      return '承接中';
    case 'COMPLETED':
      return '已生成首响';
    case 'DEGRADED':
      return '需人工接手';
  }
}

export function formatFollowUpLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 列表「最近活跃」相对时间展示 */
export function formatRelativeActiveTime(iso: string, nowMs = Date.now()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const diffMs = nowMs - d.getTime();
  if (diffMs < 60_000) return '刚刚';
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)} 分钟前`;
  const now = new Date(nowMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  const isToday =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (isToday) return `今天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function toDatetimeLocalValue(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 快捷下次跟进时间预设（返回 datetime-local 格式字符串） */
export function computeQuickFollowUpPreset(
  preset: '1h' | 'today18' | 'tomorrow10' | '3d',
  now = new Date(),
): string {
  const target = new Date(now.getTime());
  if (preset === '1h') {
    target.setTime(target.getTime() + 60 * 60 * 1000);
  } else if (preset === 'today18') {
    target.setHours(18, 0, 0, 0);
    if (target.getTime() <= now.getTime()) {
      target.setDate(target.getDate() + 1);
    }
  } else if (preset === 'tomorrow10') {
    target.setDate(target.getDate() + 1);
    target.setHours(10, 0, 0, 0);
  } else {
    target.setDate(target.getDate() + 3);
    target.setHours(10, 0, 0, 0);
  }
  return toDatetimeLocalValue(target.toISOString());
}

export function formatYuan(cents: number | null): string {
  if (cents == null) return '未核算金额';
  return `¥${(cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatPillYuan(cents: number): string {
  return cents % 100 === 0 ? `¥${cents / 100}` : `¥${(cents / 100).toFixed(2)}`;
}

/** 读取浏览器本地文件为纯 Base64 字符串（不带 data: 前缀） */
export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('读取本地文件失败，请重试'));
    reader.readAsDataURL(file);
  });
}
