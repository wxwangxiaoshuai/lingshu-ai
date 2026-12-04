import { KYB_STATUS_LABELS, type KybAttemptType, type KybCheckStatus, type KybStatus } from '@lingshu/shared/enums';
import type { TagTone } from '@lingshu/ui';

export const KYB_STATUS_LABEL = KYB_STATUS_LABELS;

export const KYB_STATUS_TONE: Record<KybStatus, TagTone> = {
  UNSUBMITTED: 'gray',
  MANUAL_REVIEW_PENDING: 'orange',
  WITHDRAWN: 'gray',
  APPROVED: 'green',
  REJECTED: 'red',
  REVOKED: 'orange',
};

export const ATTEMPT_LABEL: Record<KybAttemptType, string> = {
  AUTO_VERIFY: '自动核验',
  MANUAL_REVIEW: '提交复审',
  MERCHANT_WITHDRAW: '商家撤回',
  MERCHANT_REVOKE: '商家解除',
  ADMIN_APPROVE: '复审通过',
  ADMIN_REJECT: '复审驳回',
  ADMIN_REVOKE: '合规撤销',
};

export const CHECK_LABEL: Record<KybCheckStatus, string> = {
  PENDING: '处理中',
  PASSED: '通过',
  FAILED: '未通过',
  ERROR: '异常',
};

export const CHECK_TONE: Record<KybCheckStatus, TagTone> = {
  PENDING: 'orange',
  PASSED: 'green',
  FAILED: 'red',
  ERROR: 'red',
};

const DATE_TIME_FMT = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  return Number.isNaN(dt.getTime()) ? '—' : DATE_TIME_FMT.format(dt);
}
