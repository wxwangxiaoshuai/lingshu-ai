import type { TenantStatus } from '@lingshu/shared';

/** 租户业务状态中文名：对齐管理端运营原型列表文案 */
export const TENANT_STATUS_LABELS: Record<TenantStatus, string> = {
  INACTIVE: '未订阅',
  TRIAL: '试用中',
  ACTIVE: '使用中',
  GRACE_PERIOD: '宽限期',
  FROZEN_READONLY: '只读冻结',
  ARCHIVED: '已归档',
};

/** 列表状态点色相：对齐原型 `.state` / `.wait` / `.dim` / `.bad` */
export function tenantStatusTone(status: TenantStatus): 'ok' | 'wait' | 'bad' | 'dim' {
  if (status === 'ACTIVE') return 'ok';
  if (status === 'TRIAL' || status === 'GRACE_PERIOD') return 'wait';
  if (status === 'FROZEN_READONLY') return 'bad';
  return 'dim';
}


export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

