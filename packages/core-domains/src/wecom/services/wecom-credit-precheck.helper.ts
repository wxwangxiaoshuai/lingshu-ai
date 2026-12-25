import { AppError, type TenantContext } from '@lingshu/shared';
import type { CreditQueryPort } from '../../credit/credit-query.port.js';

export const SHANGHAI_TZ = 'Asia/Shanghai';

/** 东八区日期键 YYYY-MM-DD（严禁使用 UTC 切日） */
export function formatDateInShanghai(date: Date): string {
  const cst = new Date(date.getTime() + 8 * 3600 * 1000);
  const y = cst.getUTCFullYear();
  const m = String(cst.getUTCMonth() + 1).padStart(2, '0');
  const d = String(cst.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 东八区月份键 YYYY-MM */
export function formatYearMonthInShanghai(date: Date): string {
  return formatDateInShanghai(date).slice(0, 7);
}

/** 东八区自然月起始时间戳（00:00:00+08:00） */
export function startOfMonthInShanghai(date: Date): Date {
  const ym = formatYearMonthInShanghai(date);
  return new Date(`${ym}-01T00:00:00+08:00`);
}

/** 东八区日期加 N 天 */
export function addDaysInShanghai(dateKey: string, days: number): string {
  const base = new Date(`${dateKey}T12:00:00+08:00`);
  return formatDateInShanghai(new Date(base.getTime() + days * 24 * 3600 * 1000));
}

/** 东八区频控与跨月 3 天冷却窗单次纯函数过滤（INV-02 / BR-02 / Gap-01） */
export function evaluateFrequencyEligibility(
  now: Date,
  recentTouches: readonly { readonly sentMonthKey: string; readonly sentDateKey: string; readonly touchedAt: Date }[],
):
  | { readonly eligible: true }
  | { readonly eligible: false; readonly reason: 'DAILY_LIMIT' | 'MONTHLY_LIMIT' | 'COOLDOWN_3D' } {
  const todayKey = formatDateInShanghai(now);
  const monthKey = formatYearMonthInShanghai(now);
  const cooldownCutoffMs = now.getTime() - 3 * 24 * 3600 * 1000;

  let monthCount = 0;
  for (const t of recentTouches) {
    if (t.sentDateKey === todayKey) return { eligible: false, reason: 'DAILY_LIMIT' };
    if (t.touchedAt.getTime() > cooldownCutoffMs) return { eligible: false, reason: 'COOLDOWN_3D' };
    if (t.sentMonthKey === monthKey) monthCount += 1;
  }
  if (monthCount >= 4) return { eligible: false, reason: 'MONTHLY_LIMIT' };
  return { eligible: true };
}

/** 敏感信息脱敏（手机号、18 位身份证号、疑似企微 Secret，NFR-04） */
export function maskSensitiveText(raw: string): string {
  return raw
    .replace(/\b(1[3-9]\d)\d{4}(\d{4})\b/g, '$1****$2')
    .replace(/\b(\d{4})\d{10}(\d{3}[\dXx])\b/g, '$1**********$2')
    .replace(/(secret["'=:\s]+)([A-Za-z0-9_-]{16,})/gi, '$1***');
}

export interface WecomNurtureCreditPrecheckResult {
  readonly allowed: boolean;
  readonly frozen: boolean;
  readonly spendableNetAvailablePoints: number;
  readonly requiredPoints: number;
}

/**
 * 928 专用余额 >= 0 且 ACTIVE 最前置只读预检（INV-03 / BR-03 / P1-06）：
 * - 账户冻结（status !== 'ACTIVE'）立即拦截；
 * - 严禁借用 930 的 -50 点应急透支，余额 < 0 或 < requiredPoints 立即阻断。
 */
export async function checkWecomNurtureCreditPrecheck(
  creditQuery: CreditQueryPort,
  ctx: TenantContext,
  estimatedPoints: number,
): Promise<WecomNurtureCreditPrecheckResult> {
  const requiredPoints = Math.max(1, Math.ceil(estimatedPoints));
  const summary = await creditQuery.getSpendableSummary(ctx);
  if (summary.status !== 'ACTIVE') {
    return {
      allowed: false,
      frozen: true,
      spendableNetAvailablePoints: summary.spendableNetAvailablePoints,
      requiredPoints,
    };
  }
  const spendable = summary.spendableNetAvailablePoints;
  return {
    allowed: spendable >= 0 && spendable >= requiredPoints,
    frozen: false,
    spendableNetAvailablePoints: spendable,
    requiredPoints,
  };
}

export async function assertWecomNurtureCreditOrThrow(
  creditQuery: CreditQueryPort,
  ctx: TenantContext,
  estimatedPoints: number,
): Promise<void> {
  const res = await checkWecomNurtureCreditPrecheck(creditQuery, ctx, estimatedPoints);
  if (res.frozen) {
    throw new AppError({
      code: 'CREDIT_ACCOUNT_FROZEN',
      httpStatus: 403,
      message: '当前算力账户已冻结，暂无法发起 AI 生成任务，请联系客服处理。',
    });
  }
  if (!res.allowed) {
    throw AppError.insufficientCredits(
      '当前算力余额不足，无法由 AI 起草唤醒话术或朋友圈，请先充值。不影响现有微信客服正常接待。',
      { spendableNetAvailablePoints: res.spendableNetAvailablePoints, requiredPoints: res.requiredPoints },
    );
  }
}
