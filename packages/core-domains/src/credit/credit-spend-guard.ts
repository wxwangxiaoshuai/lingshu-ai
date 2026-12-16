import { computeSignedNetAvailable } from '@lingshu/billing';
import { subscriptionRepository, subscriptionSegmentRepository, type TenantTx } from '@lingshu/db';
import { AppError, type TenantId } from '@lingshu/shared';
import type { CreditBucketEntity, CreditTxHandle } from './domain/credit.types.js';

function asTenantTx(tx: CreditTxHandle): TenantTx | null {
  if (tx && typeof tx === 'object' && '__inMemoryCreditTx' in tx) return null;
  return tx as TenantTx;
}

/** 积分写入前先锁订阅行，与退款暂停使用同一把锁，避免受理和扣费交错 */
export async function lockSubscriptionBeforeCredits(tx: CreditTxHandle, tenantId: TenantId): Promise<void> {
  const pgTx = asTenantTx(tx);
  if (!pgTx) return;
  await subscriptionRepository.lockByTenantIfPresent(pgTx, tenantId);
}

/** 受理暂停中的订单来源不参与新的冻结和扣减，其它订单的积分仍可使用 */
export async function bucketsSpendableDuringRefundPause(
  tx: CreditTxHandle,
  tenantId: TenantId,
  buckets: readonly CreditBucketEntity[],
): Promise<CreditBucketEntity[]> {
  const pgTx = asTenantTx(tx);
  if (!pgTx) return [...buckets];
  const paused = await subscriptionSegmentRepository.listPausedOrderIds(pgTx, tenantId);
  if (!paused.length) return [...buckets];
  const blocked = new Set(paused);
  return buckets.filter((bucket) => !blocked.has(bucket.sourceRefId));
}

/** 仅当扣费必须动用暂停订单的积分时拒绝；余额本身不足仍走原有不足错误 */
export function assertNotBlockedByRefundPause(params: {
  readonly all: readonly CreditBucketEntity[];
  readonly spendable: readonly CreditBucketEntity[];
  readonly heldPoints: number;
  readonly overdraftPoints: number;
  readonly requiredPoints: number;
  readonly overdraftLimit: number;
  readonly now: Date;
}): void {
  const net = (rows: readonly CreditBucketEntity[]) => computeSignedNetAvailable({
    activeBuckets: rows,
    heldPoints: params.heldPoints,
    overdraftPoints: params.overdraftPoints,
    now: params.now,
  });
  const spendableNet = net(params.spendable);
  if (spendableNet - params.requiredPoints >= -params.overdraftLimit) return;
  if (params.spendable.length < params.all.length && net(params.all) - params.requiredPoints >= -params.overdraftLimit) {
    throw AppError.of({
      code: 'SUBSCRIPTION_REFUND_BLOCKED',
      httpStatus: 409,
      message: '退款已受理，相关权益暂不可使用',
    });
  }
}
