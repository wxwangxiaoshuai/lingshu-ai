import {
  IdFactory,
  SUBSCRIPTION_BIZ_DOMAIN,
  SYSTEM_SUBSCRIPTION_ACTOR_ID,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import type { TenantTx } from '@lingshu/db';
import type { CreditService } from '../credit/credit.service.js';
import { runAllAfterCommits } from './domain/subscription.types.js';
import type { ResumedSegment } from './segment-refund-effects.js';
import type { SubscriptionStore } from './subscription.store.js';

/** 订阅终点若正是被暂停段的原终点，只加上这段暂停时长；其它期限不动 */
export function extendedPeriodEnd(currentPeriodEnd: Date, resumed: readonly ResumedSegment[]): Date | null {
  const hit = resumed.find((item) => item.previousEndAt.getTime() === currentPeriodEnd.getTime() && item.extraMs > 0);
  return hit ? new Date(currentPeriodEnd.getTime() + hit.extraMs) : null;
}

/**
 * 渠道失败恢复时，把暂停期间被拦住的到期发放按原幂等键补一次。
 * 未到期计划保持待发，已发放的计划不会再次入账。
 */
export async function reissueSkippedGrantsOnce(
  deps: { readonly creditService?: CreditService; readonly subStore: SubscriptionStore },
  tx: TenantTx,
  tenantId: TenantId,
  orderIds: ReadonlySet<string>,
  now: Date,
): Promise<Array<() => Promise<void>>> {
  if (!deps.creditService || orderIds.size === 0) return [];
  const sub = await deps.subStore.findByTenant(tx, tenantId);
  if (!sub || (sub.status !== 'ACTIVE' && sub.status !== 'PENDING_DOWNGRADE')) return [];
  const due = await deps.subStore.listDueSchedulesForTenant(tx, tenantId, now);
  const ctx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId: SYSTEM_SUBSCRIPTION_ACTOR_ID,
    role: 'platform_admin',
  };
  const afterCommits: Array<() => Promise<void>> = [];
  for (const sched of due) {
    if (!orderIds.has(sched.sourceOrderId)) continue;
    const grantRes = await deps.creditService.grantCredits(ctx, {
      tx,
      now,
      idempotencyKey: sched.idempotencyKey,
      points: sched.grantPoints,
      bucketCategory: 'SUBSCRIPTION',
      priority: 2,
      expiresAt: sched.bucketExpiresAt,
      refundable: true,
      unitValueMicros: 0,
      sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
      sourceType: sched.grantType === 'YEARLY_BONUS' ? 'PLAN_YEARLY_BONUS' : 'PLAN_MONTHLY_GRANT',
      sourceRefId: sched.sourceOrderId,
      meta: { scheduleId: sched.id, periodIndex: sched.periodIndex, grantType: sched.grantType },
    });
    const ledgerId = grantRes.grantLedgerId ?? grantRes.repayLedgerId ?? '';
    await deps.subStore.markScheduleGranted(tx, tenantId, sched.id, ledgerId, now);
    if (grantRes.afterCommit) afterCommits.push(grantRes.afterCommit);
  }
  return afterCommits;
}

export function settleAfterCommits(hooks: ReadonlyArray<() => Promise<void>>): () => Promise<void> {
  return () => runAllAfterCommits([...hooks]);
}
