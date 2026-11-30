import { AppError } from '@lingshu/shared';

/** 订阅全生命周期状态机 */
export type SubscriptionStatus =
  | 'UNVERIFIED'
  | 'KYB_TRIAL'
  | 'ACTIVE'
  | 'PENDING_DOWNGRADE'
  | 'GRACE_PERIOD'
  | 'FROZEN_READONLY'
  | 'ARCHIVED';

const ALLOWED_TRANSITIONS: Record<SubscriptionStatus, readonly SubscriptionStatus[]> = {
  UNVERIFIED: ['KYB_TRIAL'],
  KYB_TRIAL: ['ACTIVE', 'FROZEN_READONLY'],
  ACTIVE: ['ACTIVE', 'PENDING_DOWNGRADE', 'GRACE_PERIOD'],
  PENDING_DOWNGRADE: ['ACTIVE', 'GRACE_PERIOD'],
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
  return status === 'KYB_TRIAL' || status === 'ACTIVE' || status === 'PENDING_DOWNGRADE' || status === 'GRACE_PERIOD';
}
