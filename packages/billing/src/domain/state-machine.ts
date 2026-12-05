import { AppError, type SubscriptionStatus, type TenantStatus } from '@lingshu/shared';

export type { SubscriptionStatus };

const ALLOWED_TRANSITIONS: Record<SubscriptionStatus, readonly SubscriptionStatus[]> = {
  // FR-CHG-02：放开 INACTIVE -> ACTIVE，允许新注册商家跳过 9.9 元直购正式套餐或线下首开
  INACTIVE: ['TRIAL', 'ACTIVE'],
  TRIAL: ['ACTIVE', 'FROZEN_READONLY'],
  // ACTIVE/PENDING_DOWNGRADE -> FROZEN_READONLY 仅限首购退款回滚路径调用
  ACTIVE: ['ACTIVE', 'PENDING_DOWNGRADE', 'GRACE_PERIOD', 'FROZEN_READONLY'],
  PENDING_DOWNGRADE: ['ACTIVE', 'PENDING_DOWNGRADE', 'GRACE_PERIOD', 'FROZEN_READONLY'],
  GRACE_PERIOD: ['ACTIVE', 'FROZEN_READONLY'],
  FROZEN_READONLY: ['ACTIVE', 'ARCHIVED'],
  ARCHIVED: [],
};

/** 校验订阅状态跃迁是否合法，非法跃迁抛出标准业务异常 */
export function assertValidSubscriptionTransition(
  from: SubscriptionStatus,
  to: SubscriptionStatus,
): void {
  const allowed = ALLOWED_TRANSITIONS[from];
  if (!allowed.includes(to)) {
    throw AppError.of({
      code: 'BILLING_INVALID_TRANSITION',
      httpStatus: 409,
      message: `不允许的订阅状态流转：${from} -> ${to}`,
    });
  }
}

/** 判断当前订阅状态是否允许执行主动 AI 写操作与自动任务 */
export function canExecuteActiveAiTasks(status: SubscriptionStatus): boolean {
  return status === 'TRIAL' || status === 'ACTIVE' || status === 'PENDING_DOWNGRADE' || status === 'GRACE_PERIOD';
}

/** 将订阅状态映射为 tenants.status（PENDING_DOWNGRADE 对外仍映射为 ACTIVE） */
export function mapSubscriptionToTenantStatus(status: SubscriptionStatus): TenantStatus {
  return status === 'PENDING_DOWNGRADE' ? 'ACTIVE' : status;
}
