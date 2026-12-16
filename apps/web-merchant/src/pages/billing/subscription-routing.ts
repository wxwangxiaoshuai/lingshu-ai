import type {MerchantSubscriptionViewDto} from '@lingshu/shared';
import {canBuyCreditPackStatus} from '../../layout/subscription-banner';
import type {SubscriptionModalAction} from './SubscriptionActionModals';

type Subscription = MerchantSubscriptionViewDto['subscription'];

// 仅未开通、试用和试用到期用户走首次购买。正式套餐到期沿用续费恢复流程。
export function canStartPlan(sub: Subscription) {
  return sub.status === 'INACTIVE' || sub.status === 'TRIAL' ||
    (sub.status === 'FROZEN_READONLY' && sub.planCode === 'TRIAL');
}

export function resolveEntry(sub: Subscription, entry: SubscriptionModalAction): SubscriptionModalAction {
  if (!entry || entry === 'advisor') return entry;
  if (entry === 'credit-pack' && canBuyCreditPackStatus(sub.status)) return entry;
  if (canStartPlan(sub)) return 'pricing';
  if (sub.planCode === 'ENTERPRISE' || sub.status === 'ARCHIVED') return 'advisor';
  if (sub.status === 'GRACE_PERIOD' || sub.status === 'FROZEN_READONLY') return 'renewal';
  if (entry === 'credit-pack') return 'pricing';
  if (entry === 'upgrade' && sub.planCode === 'PRO' && sub.billingCycle === 'YEARLY') return 'pricing';
  if (entry === 'downgrade' && (sub.planCode !== 'PRO' || sub.status !== 'ACTIVE')) return 'pricing';
  if (entry === 'cancel-downgrade' && sub.status !== 'PENDING_DOWNGRADE') return 'pricing';
  return entry;
}
