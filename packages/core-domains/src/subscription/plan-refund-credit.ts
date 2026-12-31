import { selectRefundRevokeBucketIds, shouldCancelPendingGrant } from '@lingshu/billing';
import { creditRepository, subscriptionSegmentRepository as segRepo, type TenantTx } from '@lingshu/db';
import {
  SUBSCRIPTION_BIZ_DOMAIN,
  SYSTEM_PAYMENT_ACTOR_ID,
  type BucketId,
  type SubscriptionId,
  type TenantId,
  type TraceId,
} from '@lingshu/shared';
import type { CreditService } from '../credit/credit.service.js';
import type { SubscriptionStore } from './subscription.store.js';

interface ScopeAnchor {
  readonly orderId: string;
  readonly subscriptionId: string;
  readonly anchorAt: Date;
}

/** 同一服务订单只取最早锚点，避免后段把保留月误判成截止后 */
function earliestAnchorByOrder(segments: readonly ScopeAnchor[]): ScopeAnchor[] {
  const byOrder = new Map<string, ScopeAnchor>();
  for (const segment of segments) {
    const prev = byOrder.get(segment.orderId);
    if (!prev || segment.anchorAt.getTime() < prev.anchorAt.getTime()) byOrder.set(segment.orderId, segment);
  }
  return [...byOrder.values()];
}

async function cancelPostCutoffSchedules(
  deps: { readonly subStore: SubscriptionStore },
  tx: TenantTx,
  tenantId: TenantId,
  segment: ScopeAnchor,
  cutoffAt: Date,
) {
  // 899 B-08：使用无截断的 listPendingCreditSchedules，避免累计历史排期超 36 条的老客户漏取消待发计划
  const schedules = await deps.subStore.listPendingCreditSchedules(
    tx, tenantId, segment.subscriptionId as SubscriptionId,
  );
  const cancelIds = schedules
    .filter((item) => item.status === 'PENDING' && item.sourceOrderId === segment.orderId
      && shouldCancelPendingGrant(item.grantType, item.periodIndex, segment.anchorAt, cutoffAt))
    .map((item) => item.id);
  await deps.subStore.cancelPendingSchedulesByIds(tx, tenantId, cancelIds, segment.orderId);
}

async function recoverOrderCredits(
  deps: { readonly subStore: SubscriptionStore; readonly creditService: CreditService },
  tx: TenantTx,
  tenantId: TenantId,
  planId: string,
  cutoffAt: Date,
  segment: ScopeAnchor,
  traceId: TraceId,
): Promise<(() => Promise<void>) | undefined> {
  await cancelPostCutoffSchedules(deps, tx, tenantId, segment, cutoffAt);
  const buckets = await creditRepository.findBucketsBySource(tx, tenantId, SUBSCRIPTION_BIZ_DOMAIN, segment.orderId);
  const onlyBucketIds = selectRefundRevokeBucketIds(
    buckets.map((bucket) => ({ id: bucket.id, sourceType: bucket.sourceType, meta: bucket.meta ?? {} })),
    segment.anchorAt,
    cutoffAt,
  );
  if (!onlyBucketIds.length) return undefined;
  const revoke = await deps.creditService.revokeBySource(
    { traceId, tenantId, userId: SYSTEM_PAYMENT_ACTOR_ID, role: 'platform_admin' },
    {
      tx,
      idempotencyKey: `sub:revoke:${planId}:${segment.orderId}`,
      sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
      sourceRefId: segment.orderId,
      mode: 'REVOKE_REMAINING',
      onlyBucketIds: onlyBucketIds as BucketId[],
      reason: `预约退款回收截止后积分（${planId}）`,
    },
  );
  return revoke.afterCommit;
}

/**
 * 全部应退支付都成功后调用一次。
 * 只按计划范围内服务段的锚点回收这些服务订单的截止后积分；父支付没有自己的服务段时不查找、不抛错。
 */
export async function recoverPlanScopeCredits(
  deps: { readonly subStore: SubscriptionStore; readonly creditService: CreditService },
  tx: TenantTx,
  tenantId: TenantId,
  planId: string,
  traceId: TraceId,
): Promise<Array<() => Promise<void>>> {
  const plan = await segRepo.findRefundPlanById(tx, tenantId, planId);
  if (!plan) return [];
  const segments = earliestAnchorByOrder(await segRepo.listSegmentsByIds(tx, tenantId, plan.scopeSegmentIds));
  const afterCommits: Array<() => Promise<void>> = [];
  for (const segment of segments) {
    const afterCommit = await recoverOrderCredits(deps, tx, tenantId, plan.id, plan.cutoffAt, segment, traceId);
    if (afterCommit) afterCommits.push(afterCommit);
  }
  return afterCommits;
}
