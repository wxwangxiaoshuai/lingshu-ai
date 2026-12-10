import { createHash } from 'node:crypto';
import { AppError, type KybStatus, type TenantStatus } from '@lingshu/shared';

export const KYB_DEFAULT_FREE_ATTEMPTS = 2;
export const KYB_SELF_REVOKE_COOLDOWN_DAYS = 30;
export const KYB_FACE_POLL_THROTTLE_MS = 2_000;

/** PRD 第 8 节标准文案（严禁暴露内部防刷/未付费等措辞） */
export const KYB_COPY = {
  PLAN_ACTIVATION_GUIDE: '开通体验套餐或任意正式版本后，即可开启企业实名认证，解锁直播与 AI 外呼等高级能力。',
  PLAN_ACTIVATION_REQUIRED: '开通体验套餐或正式版本后即可提交企业实名认证',
  FROZEN_READONLY_GUIDE: '当前企业套餐已到期处于只读状态，续费恢复后即可继续办理企业实名认证。',
  TENANT_FROZEN_GUIDE: '当前企业账号处于风控冻结状态，暂无法变更实名认证信息，请联系平台客服处理。',
} as const;

export interface KybEligibilityView {
  readonly eligible: boolean;
  readonly reasonCode?: 'PLAN_ACTIVATION_REQUIRED' | 'TENANT_FROZEN_READONLY' | 'TENANT_FROZEN';
  readonly action?: 'UPGRADE_PLAN';
  readonly ctaLabel?: string;
  readonly guideMessage?: string;
}

/** 归一化统一社会信用代码（去空格转大写）并校验 18 位基础格式 */
export function normalizeCreditCode(raw: string): string {
  const normalized = raw.trim().toUpperCase();
  if (!/^[0-9A-Z_]{8,32}$/.test(normalized)) {
    throw AppError.validation({ creditCode: ['请输入有效的统一社会信用代码'] });
  }
  return normalized;
}

/** 法人身份证号脱敏展示值（严禁落明文） */
export function maskLegalPersonId(idNo: string): string {
  const clean = idNo.trim().toUpperCase();
  if (clean.length < 8) return '****';
  return `${clean.slice(0, 4)}${'*'.repeat(Math.max(4, clean.length - 8))}${clean.slice(-4)}`;
}

/** 法人身份证号加盐 SHA-256 单向摘要 */
export function hashLegalPersonId(idNo: string, salt: string): string {
  return createHash('sha256').update(`${salt}:${idNo.trim().toUpperCase()}`, 'utf8').digest('hex');
}

/**
 * 解析并校验腾讯慧眼回跳地址（防开放重定向）：
 * 允许 origin 匹配默认 TENCENT_HUIYAN_REDIRECT_URL 或命中 CORS_ALLOWED_ORIGINS；
 * 生产环境强制 https:，非生产放行 localhost、127.0.0.1 与 *.localhost。
 */
export function resolveSafeHuiyanRedirectUrl(input: {
  requested?: string;
  defaultUrl: string;
  corsAllowedOrigins?: string;
  isProduction: boolean;
}): string {
  const candidate = input.requested?.trim() || input.defaultUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw AppError.validation({ redirectUrl: ['回跳地址格式无效'] });
  }

  if (input.isProduction && parsed.protocol !== 'https:') {
    throw AppError.validation({ redirectUrl: ['生产环境回跳地址必须为 HTTPS'] });
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw AppError.validation({ redirectUrl: ['回跳地址协议不受支持'] });
  }

  const allowedOrigins = new Set<string>();
  try {
    allowedOrigins.add(new URL(input.defaultUrl).origin);
  } catch {
    // 忽略非法默认值
  }
  for (const item of (input.corsAllowedOrigins ?? '').split(',')) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    try {
      allowedOrigins.add(new URL(trimmed).origin);
    } catch {
      // 忽略无效项
    }
  }

  const isLocalDev = !input.isProduction && isLocalDevHostname(parsed.hostname);
  if (!allowedOrigins.has(parsed.origin) && !isLocalDev) {
    throw AppError.validation({ redirectUrl: ['回跳地址不在允许的白名单域名内'] });
  }
  return parsed.toString();
}

function isLocalDevHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.localhost');
}

/** 计算商家端前置准入引导视图（优先感知风控冻结、欠费只读，其次套餐开通门槛） */
export function resolveKybEligibility(input: {
  tenantStatus: TenantStatus;
  isFrozen: boolean;
  hasPaidOrder: boolean;
}): KybEligibilityView {
  if (input.isFrozen) {
    return {
      eligible: false,
      reasonCode: 'TENANT_FROZEN',
      guideMessage: KYB_COPY.TENANT_FROZEN_GUIDE,
    };
  }
  if (input.tenantStatus === 'FROZEN_READONLY') {
    return {
      eligible: false,
      reasonCode: 'TENANT_FROZEN_READONLY',
      action: 'UPGRADE_PLAN',
      ctaLabel: '前往续费套餐',
      guideMessage: KYB_COPY.FROZEN_READONLY_GUIDE,
    };
  }
  if (!input.hasPaidOrder) {
    return {
      eligible: false,
      reasonCode: 'PLAN_ACTIVATION_REQUIRED',
      action: 'UPGRADE_PLAN',
      ctaLabel: '前往开通套餐',
      guideMessage: KYB_COPY.PLAN_ACTIVATION_GUIDE,
    };
  }
  return { eligible: true };
}

/** 校验当前状态与剩余次数是否允许初始化人脸或提交自动核验 */
export function assertCanSubmitAuto(existing: { status: KybStatus; remainingFreeAttempts: number } | null): void {
  if (!existing) return;
  if (existing.status === 'APPROVED') {
    throw AppError.conflict('当前企业已完成实名认证，无需重复提交', 'KYB_ALREADY_VERIFIED');
  }
  if (existing.status === 'MANUAL_REVIEW_PENDING') {
    throw AppError.conflict('当前正在人工复审中，如需修改资料请先撤回申请', 'KYB_INVALID_STATE');
  }
  if (existing.status === 'WITHDRAWN') {
    throw AppError.conflict('已撤回的人工复审申请请直接重新提交人工复审', 'KYB_INVALID_STATE');
  }
  if (existing.remainingFreeAttempts <= 0) {
    throw AppError.of({
      code: 'KYB_ATTEMPTS_EXCEEDED',
      httpStatus: 403,
      message: '免费自动核验次数（2 次）已用尽，请提交人工复审',
    });
  }
}

/** 校验当前状态是否允许提交人工复审（仅当免费自动核验次数已用尽时开放） */
export function assertCanSubmitManualReview(
  existing: { status: KybStatus; remainingFreeAttempts: number } | null,
): void {
  if (!existing) {
    throw AppError.of({
      code: 'KYB_MANUAL_REVIEW_NOT_ALLOWED',
      httpStatus: 403,
      message: '请优先使用免费的自动实名核验',
    });
  }
  if (existing.status === 'APPROVED') {
    throw AppError.conflict('当前企业已完成实名认证，无需人工复审', 'KYB_ALREADY_VERIFIED');
  }
  if (existing.status === 'MANUAL_REVIEW_PENDING') {
    throw AppError.conflict('当前已有进行中的人工复审申请，请勿重复提交', 'KYB_INVALID_STATE');
  }
  if (existing.remainingFreeAttempts > 0) {
    throw AppError.of({
      code: 'KYB_MANUAL_REVIEW_NOT_ALLOWED',
      httpStatus: 403,
      message: '您仍有免费自动核验次数，请优先使用自动核验',
    });
  }
}

/** 校验商家自助解除 30 天频控并返回下次允许时间 */
export function computeNextSelfRevokeAllowedAt(lastMerchantRevokeAt: Date | null): Date | null {
  if (!lastMerchantRevokeAt) return null;
  return new Date(lastMerchantRevokeAt.getTime() + KYB_SELF_REVOKE_COOLDOWN_DAYS * 86_400_000);
}

export function assertSelfRevokeRateLimit(lastMerchantRevokeAt: Date | null, now: Date): void {
  const nextAllowed = computeNextSelfRevokeAllowedAt(lastMerchantRevokeAt);
  if (nextAllowed && nextAllowed.getTime() > now.getTime()) {
    const dateLabel = nextAllowed.toISOString().slice(0, 10);
    throw AppError.of({
      code: 'KYB_SELF_REVOKE_RATE_LIMITED',
      httpStatus: 429,
      message: `30 天内仅支持自助解除认证 1 次，请于 ${dateLabel} 后重试；如需紧急变更主体，请联系平台客服协助处理。`,
      meta: { nextAllowedAt: nextAllowed.toISOString() },
    });
  }
}
