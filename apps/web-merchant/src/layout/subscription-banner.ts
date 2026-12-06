import type { MerchantSubscriptionViewDto, PlanCode, SubscriptionStatus } from '@lingshu/shared';

/** 商家端档位中文名映射（去研发化，不暴露后端枚举） */
export const PLAN_DISPLAY_NAMES: Readonly<Record<PlanCode, string>> = {
  TRIAL: '面试体验版',
  LITE: '轻量获客组',
  PRO: '全能增长小队',
  ENTERPRISE: '企业定制版',
};

/** 商家端订阅状态中文名与语义徽标色 */
export const SUBSCRIPTION_STATUS_META: Readonly<
  Record<SubscriptionStatus, { readonly label: string; readonly tone: 'green' | 'blue' | 'orange' | 'red' | 'gray' }>
> = {
  INACTIVE: { label: '尚未启航', tone: 'gray' },
  TRIAL: { label: '面试体验中', tone: 'blue' },
  ACTIVE: { label: '全员在岗', tone: 'green' },
  PENDING_DOWNGRADE: { label: '已预约切换', tone: 'blue' },
  GRACE_PERIOD: { label: '宽限保护中', tone: 'orange' },
  FROZEN_READONLY: { label: '只读暂停', tone: 'red' },
  ARCHIVED: { label: '已归档', tone: 'gray' },
};

export interface ResolvedMerchantBanner {
  readonly kind: 'risk_frozen' | 'trial_expiring' | 'grace_period' | 'frozen_readonly';
  /** 与 @lingshu/ui TopBanner 语义色阶保持一致 */
  readonly tone: 'info' | 'warn' | 'error';
  readonly message: string;
  readonly dismissible: boolean;
  readonly actionLabel?: string;
  readonly actionTarget?: 'pricing' | 'renewal' | 'advisor';
}

/**
 * 商家端全局 TopBanner 优先级与冻结分流纯函数（D-02 / FR-07）：
 * 1. 平台风控冻结（tenantIsFrozen）> 2. 商业只读冻结（区分 TRIAL / 正式 / 大客）> 3. 宽限保护期 > 4. 体验期 ≤ 7 天
 */
export function resolveMerchantTopBanner(input: {
  readonly tenantIsFrozen: boolean;
  readonly tenantFrozenReason?: string | null;
  readonly view: MerchantSubscriptionViewDto | null;
  readonly nowMs?: number;
}): ResolvedMerchantBanner | null {
  if (input.tenantIsFrozen) {
    return {
      kind: 'risk_frozen',
      tone: 'error',
      dismissible: false,
      message: input.tenantFrozenReason
        ? `当前企业账号已被平台风控冻结（原因：${input.tenantFrozenReason}），仅支持只读查看，请联系平台客服处理。`
        : '当前企业账号已被平台风控冻结，仅支持只读查看，请联系平台客服处理。',
    };
  }

  const sub = input.view?.subscription;
  if (!sub) return null;
  const nowMs = input.nowMs ?? Date.now();
  const isEnterprise = sub.planCode === 'ENTERPRISE';

  if (sub.status === 'FROZEN_READONLY') {
    if (sub.planCode === 'TRIAL') {
      return {
        kind: 'frozen_readonly',
        tone: 'error',
        dismissible: false,
        message: '面试体验期已结束，当前为只读模式，您的历史数据已安全保留，升级正式方案后立即恢复。',
        actionLabel: '升级正式方案',
        actionTarget: 'pricing',
      };
    }
    return {
      kind: 'frozen_readonly',
      tone: 'error',
      dismissible: false,
      message: '订阅已暂停，当前为只读模式，您的历史数据与门店信息已安全保留，续费后立即恢复。',
      actionLabel: isEnterprise ? '联系专属顾问' : '立即续费恢复',
      actionTarget: isEnterprise ? 'advisor' : 'renewal',
    };
  }

  if (sub.status === 'GRACE_PERIOD') {
    const days = sub.gracePeriodEnd
      ? Math.max(1, Math.ceil((Date.parse(sub.gracePeriodEnd) - nowMs) / 86_400_000))
      : 1;
    return {
      kind: 'grace_period',
      tone: 'warn',
      dismissible: false,
      message: `当前方案已到期，处于 ${days} 天宽限保护期，服务正常运行中，请及时续费。`,
      actionLabel: isEnterprise ? '联系专属顾问' : '立即续费',
      actionTarget: isEnterprise ? 'advisor' : 'renewal',
    };
  }

  if (sub.status === 'TRIAL' && sub.currentPeriodEnd) {
    const days = Math.max(0, Math.ceil((Date.parse(sub.currentPeriodEnd) - nowMs) / 86_400_000));
    if (days <= 7) {
      return {
        kind: 'trial_expiring',
        tone: 'info',
        dismissible: true,
        message: `面试体验期还剩 ${days} 天，到期后将切换为只读查看，升级正式小队即可无缝延续业务。`,
        actionLabel: '升级正式方案',
        actionTarget: 'pricing',
      };
    }
  }

  return null;
}

/** 商家端是否允许自助购买能量点加油包（BR-01：ACTIVE / PENDING_DOWNGRADE / GRACE_PERIOD 含 ENTERPRISE） */
export function canBuyCreditPackStatus(status?: SubscriptionStatus | null): boolean {
  return status === 'ACTIVE' || status === 'PENDING_DOWNGRADE' || status === 'GRACE_PERIOD';
}
