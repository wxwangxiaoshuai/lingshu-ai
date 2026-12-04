import type { KybStatus } from '@lingshu/shared';

export type KybScreen =
  | { readonly kind: 'guide'; readonly copyId: 'COPY-01' | 'COPY-05' | 'COPY-06' }
  | { readonly kind: 'readonly' }
  | { readonly kind: 'auto' }
  | { readonly kind: 'manual' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'approved' };

/** 与后端 normalizeCreditCode 相同：去空格、转大写、允许 8–32 位及下划线。 */
const CREDIT_CODE = /^[0-9A-Z_]{8,32}$/;
const ID_CARD = /^[1-9]\d{16}[0-9Xx]$/;

export function remainingAttemptsForDisplay(
  verification: { readonly remainingFreeAttempts: number } | null,
): number {
  return verification?.remainingFreeAttempts ?? 2;
}

export function normalizeCreditCodeInput(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '');
}

export function isValidCreditCode(raw: string): boolean {
  return CREDIT_CODE.test(normalizeCreditCodeInput(raw));
}

export function isValidIdCard(raw: string): boolean {
  return ID_CARD.test(raw.trim());
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

/** 已产生非错误核验结果的键不能再复用，否则服务端会回放旧档案。 */
export function nextIdempotencyKey(current: string, consumed: boolean): string {
  return consumed ? newIdempotencyKey() : current;
}

/**
 * 落点只看服务端状态。已撤回不能回到自动核验，即使还剩次数；
 * 未准入优先于只读，避免店长先看到半套表单。
 */
export function resolveKybScreen(input: {
  readonly isOwner: boolean;
  readonly eligible: boolean;
  readonly reasonCode?: 'PLAN_ACTIVATION_REQUIRED' | 'TENANT_FROZEN_READONLY' | 'TENANT_FROZEN';
  readonly kybStatus: KybStatus;
  readonly remainingFreeAttempts: number;
}): KybScreen {
  if (!input.eligible) {
    if (input.reasonCode === 'TENANT_FROZEN') return { kind: 'guide', copyId: 'COPY-06' };
    if (input.reasonCode === 'TENANT_FROZEN_READONLY') return { kind: 'guide', copyId: 'COPY-05' };
    return { kind: 'guide', copyId: 'COPY-01' };
  }
  if (!input.isOwner) return { kind: 'readonly' };
  switch (input.kybStatus) {
    case 'MANUAL_REVIEW_PENDING':
      return { kind: 'pending' };
    case 'APPROVED':
      return { kind: 'approved' };
    case 'WITHDRAWN':
      return { kind: 'manual' };
    case 'REJECTED':
    case 'REVOKED':
      return input.remainingFreeAttempts > 0 ? { kind: 'auto' } : { kind: 'manual' };
    case 'UNSUBMITTED':
      return { kind: 'auto' };
    default: {
      const neverStatus: never = input.kybStatus;
      return neverStatus;
    }
  }
}

export function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, totalSeconds);
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

const DATE_TIME_FMT = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatLocalDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  return Number.isNaN(dt.getTime()) ? '—' : DATE_TIME_FMT.format(dt);
}
