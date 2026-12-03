import type { TenantStatus } from '@lingshu/shared';

/** 租户业务状态中文名：租户页与概览页共用 */
export const TENANT_STATUS_LABELS: Record<TenantStatus, string> = {
  UNVERIFIED: '未认证',
  KYB_TRIAL: '体验期',
  ACTIVE: '正常',
  GRACE_PERIOD: '宽限期',
  FROZEN_READONLY: '只读冻结',
  ARCHIVED: '已归档',
};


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

