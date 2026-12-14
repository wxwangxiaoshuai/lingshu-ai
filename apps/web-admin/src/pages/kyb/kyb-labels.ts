import { KYB_STATUS_LABELS, type KybAttemptType, type KybCheckStatus, type KybStatus } from '@lingshu/shared/enums';
import type { OpsStateTone, TagTone } from '@lingshu/ui';

export const KYB_STATUS_LABEL = KYB_STATUS_LABELS;

/** 管理端运营队列文案：对齐原型 admin-ops「待复审 / 已通过 / 已驳回」 */
export const ADMIN_KYB_STATUS_LABEL: Readonly<Record<KybStatus, string>> = {
  UNSUBMITTED: '未提交',
  MANUAL_REVIEW_PENDING: '待复审',
  WITHDRAWN: '已撤回',
  APPROVED: '已通过',
  REJECTED: '已驳回',
  REVOKED: '已撤销',
};

export const KYB_STATUS_TONE: Record<KybStatus, TagTone> = {
  UNSUBMITTED: 'gray',
  MANUAL_REVIEW_PENDING: 'orange',
  WITHDRAWN: 'gray',
  APPROVED: 'green',
  REJECTED: 'red',
  REVOKED: 'orange',
};

/** 列表状态点色相：对齐原型 `.state` wait / bad / dim */
export function kybOpsTone(status: KybStatus): OpsStateTone {
  if (status === 'MANUAL_REVIEW_PENDING') return 'wait';
  if (status === 'REJECTED' || status === 'REVOKED') return 'bad';
  if (status === 'APPROVED') return 'ok';
  return 'dim';
}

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
