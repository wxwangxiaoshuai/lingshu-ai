import {
  allocateRefundPayments,
  billingCycleToMonths,
  serviceMonthBoundary,
  subscriptionRefundValue,
  validateSourceBranchCaps,
  type RefundFraction,
} from '@lingshu/billing';
import {
  creditRepository,
  subscriptionSegmentRepository,
  type CreditBucketRow,
  type SegmentPurchasePricesSnapshot,
  type SubscriptionSegmentRow,
  type TenantTx,
} from '@lingshu/db';
import {
  AppError,
  MICROS_PER_FEN,
  SUBSCRIPTION_BIZ_DOMAIN,
  type BillingCycle,
  type PlanCode,
  type RefundPlanAllocationItem,
  type SubscriptionSegmentState,
  type TenantId,
} from '@lingshu/shared';

export interface RecordFulfilledSegmentInput {
  readonly subscriptionId: string;
  readonly orderId: string;
  readonly planCode: PlanCode;
  readonly billingCycle: BillingCycle;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly anchorAt: Date;
  readonly state: SubscriptionSegmentState;
  readonly paidMicros: number;
  readonly purchasePrices?: SegmentPurchasePricesSnapshot | null;
  readonly monthlyGrantPoints: number;
  readonly carryOverFromOrderId?: string | null;
  readonly carryOverResidualMicros?: number;
}

/**
 * 952 履约双写：在订阅履约同事务中登记独立服务段、资金来源链与初始事件。
 * 升级场景下按原段父来源继承现金硬上限，防止多次抵扣突破原支付实付上限。
 */
export async function recordFulfilledSegmentInTx(
  tx: TenantTx,
  tenantId: TenantId,
  input: RecordFulfilledSegmentInput,
): Promise<void> {
  const monthCount = billingCycleToMonths(input.billingCycle);
  const seg = await subscriptionSegmentRepository.upsertSegment(tx, tenantId, {
    subscriptionId: input.subscriptionId,
    orderId: input.orderId,
    periodSeq: 1,
    planCode: input.planCode,
    billingCycle: input.billingCycle,
    startAt: input.startAt,
    endAt: input.endAt,
    anchorAt: input.anchorAt,
    monthCount,
    state: input.state,
    paidMicros: input.paidMicros,
    purchasePrices: input.purchasePrices ?? null,
    monthlyGrantPoints: input.monthlyGrantPoints,
  });

  // 登记本订单直接支付现金来源
  await subscriptionSegmentRepository.upsertSegmentSource(tx, tenantId, {
    segmentId: seg.id,
    paymentId: input.orderId,
    parentSourceId: null,
    sourcePath: input.orderId,
    contributionMicros: input.paidMicros,
    cashCapMicros: input.paidMicros,
    creditBatchRef: input.orderId,
  });

  // 升级转入残值时，按全部父来源继承现金上限，子上限之和不得超过父剩余上限
  if (input.carryOverFromOrderId && (input.carryOverResidualMicros ?? 0) > 0) {
    const allSegments = await subscriptionSegmentRepository.listSegmentsByTenant(tx, tenantId);
    const parentSeg = allSegments.find((s) => s.orderId === input.carryOverFromOrderId);
    if (parentSeg) {
      const parentSources = await subscriptionSegmentRepository.listSourcesBySegmentIds(tx, tenantId, [parentSeg.id]);
      const sources = parentSources.length ? parentSources : [null];
      const residual = input.carryOverResidualMicros!;
      const totalParent = sources.reduce((sum, src) => sum + (src?.cashCapMicros ?? residual), 0);
      let assigned = 0;
      for (let index = 0; index < sources.length; index += 1) {
        const parentSource = sources[index]!;
        const share = !parentSource || totalParent <= 0
          ? residual
          : index === sources.length - 1
            ? residual - assigned
            : Math.floor((residual * parentSource.cashCapMicros) / totalParent);
        assigned += share;
        const proposed = Math.min(parentSource?.cashCapMicros ?? residual, share);
        if (parentSource) {
          const children = await subscriptionSegmentRepository.listChildSourcesByParentSourceIds(tx, tenantId, [parentSource.id]);
          const used = children.reduce((sum, child) => sum + child.cashCapMicros, 0);
          const check = validateSourceBranchCaps({
            parentSourceId: parentSource.id,
            parentRemainingCapMicros: BigInt(Math.max(0, parentSource.cashCapMicros - used)),
            childCapsMicros: [BigInt(proposed)],
          });
          if (!check.valid) throw AppError.conflict('升档来源现金上限超出原支付，需人工核算');
        }
        await subscriptionSegmentRepository.upsertSegmentSource(tx, tenantId, {
          segmentId: seg.id,
          paymentId: parentSource?.paymentId ?? input.carryOverFromOrderId,
          parentSourceId: parentSource?.id ?? null,
          sourcePath: `${parentSource?.sourcePath ?? input.carryOverFromOrderId}>${input.orderId}`,
          contributionMicros: proposed,
          cashCapMicros: proposed,
          creditBatchRef: input.carryOverFromOrderId,
        });
      }
    }
  }

  await subscriptionSegmentRepository.appendSegmentEvent(tx, tenantId, {
    segmentId: seg.id,
    eventType: 'CREATED',
    prevRevision: 0,
    nextRevision: seg.revision,
    sourceKey: `fulfill:${input.orderId}`,
    effectiveAt: input.startAt,
    payload: {
      orderId: input.orderId,
      planCode: input.planCode,
      billingCycle: input.billingCycle,
      paidMicros: input.paidMicros,
    },
  });
}

function currentMonthUsed(seg: SubscriptionSegmentRow, buckets: readonly CreditBucketRow[], at: Date, index: number): bigint {
  const start = serviceMonthBoundary(seg.anchorAt, index);
  const end = serviceMonthBoundary(seg.anchorAt, index + 1);
  if (at < start || at >= end) return 0n;
  const base = BigInt(Math.max(0, seg.monthlyGrantPoints));
  const bucket = buckets.find((b) => b.sourceType === 'PLAN_MONTHLY_GRANT' && Number(b.meta?.periodIndex) === index + 1);
  if (!bucket) return 0n;
  const used = BigInt(Math.max(0, bucket.totalPoints - bucket.remainingPoints));
  return used > base ? base : used;
}

/** 按真实当月用量给出未截断的退款分数，尾差留给支付分摊 */
function segmentRefundFraction(seg: SubscriptionSegmentRow, buckets: readonly CreditBucketRow[], at: Date): RefundFraction {
  if (at.getTime() <= seg.startAt.getTime()) return { numerator: BigInt(seg.paidMicros), denominator: 1n };
  if (at.getTime() >= seg.endAt.getTime()) return { numerator: 0n, denominator: 1n };
  const prices = seg.purchasePrices;
  const monthCount = seg.monthCount;
  if (prices && (monthCount === 1 || monthCount === 3 || monthCount === 12)) {
    const monthlyBase = BigInt(Math.max(0, seg.monthlyGrantPoints));
    const bonus = buckets.find((b) => b.sourceType === 'PLAN_YEARLY_BONUS');
    const bonusUsed = bonus ? BigInt(Math.max(0, bonus.totalPoints - bonus.remainingPoints)) : 0n;
    return subscriptionRefundValue({
      anchor: seg.anchorAt,
      at,
      paidMicros: BigInt(seg.paidMicros),
      monthlyMicros: BigInt(prices.standardMonthlyMicros),
      quarterlyMicros: BigInt(prices.standardQuarterlyMicros),
      months: Array.from({ length: monthCount }, (_, index) => ({
        base: monthlyBase,
        netUsed: currentMonthUsed(seg, buckets, at, index),
      })),
      ...(bonusUsed > 0n && monthlyBase > 0n ? { gift: { used: bonusUsed, agreedMonthlyBase: monthlyBase } } : {}),
    });
  }
  const span = BigInt(Math.max(1, seg.endAt.getTime() - seg.startAt.getTime()));
  const rem = BigInt(Math.max(0, seg.endAt.getTime() - at.getTime()));
  return { numerator: BigInt(seg.paidMicros) * rem, denominator: span };
}

export interface PlanAllocationResult {
  readonly totalMicros: bigint;
  readonly manualReviewMicros: bigint;
  readonly allocations: RefundPlanAllocationItem[];
}

/** 按服务段、真实用量、已退与在途金额计算逐笔支付分配，分数在分摊时才取整 */
export async function computePlanAllocations(
  tx: TenantTx,
  tenantId: TenantId,
  segments: readonly SubscriptionSegmentRow[],
  at: Date,
): Promise<PlanAllocationResult> {
  const sources = await subscriptionSegmentRepository.listSourcesBySegmentIds(tx, tenantId, segments.map((s) => s.id));
  const exposure = await subscriptionSegmentRepository.sumOrderRefundTotals(tx, tenantId, segments.map((s) => s.orderId));
  const bucketsByOrder = new Map<string, CreditBucketRow[]>();
  for (const orderId of new Set(segments.map((s) => s.orderId))) {
    bucketsByOrder.set(orderId, await creditRepository.findBucketsBySource(tx, tenantId, SUBSCRIPTION_BIZ_DOMAIN, orderId));
  }
  const byPayment = new Map<string, { paidAt: Date; remaining: bigint; ranges: {
    raw: RefundFraction; inheritedCapMicros: bigint; returnedMicros: bigint; pendingMicros: bigint;
  }[] }>();
  for (const seg of segments) {
    const raw = segmentRefundFraction(seg, bucketsByOrder.get(seg.orderId) ?? [], at);
    const segSources = sources.filter((s) => s.segmentId === seg.id);
    const rows = segSources.length ? segSources : [{
      paymentId: seg.orderId, contributionMicros: seg.paidMicros, cashCapMicros: seg.paidMicros,
    }];
    const totalContrib = rows.reduce((acc, s) => acc + BigInt(Math.max(0, s.contributionMicros)), 0n);
    for (const src of rows) {
      const share = totalContrib > 0n ? BigInt(src.contributionMicros) : 1n;
      const denom = totalContrib > 0n ? totalContrib : 1n;
      const money = exposure.get(src.paymentId) ?? { returnedMicros: 0n, pendingMicros: 0n };
      const cur = byPayment.get(src.paymentId) ?? { paidAt: seg.createdAt, remaining: 0n, ranges: [] };
      cur.remaining += BigInt(src.cashCapMicros);
      cur.ranges.push({
        raw: { numerator: raw.numerator * share, denominator: raw.denominator * denom },
        inheritedCapMicros: BigInt(src.cashCapMicros),
        returnedMicros: money.returnedMicros,
        pendingMicros: money.pendingMicros,
      });
      byPayment.set(src.paymentId, cur);
    }
  }
  if (!byPayment.size) return { totalMicros: 0n, manualReviewMicros: 0n, allocations: [] };
  const allocated = allocateRefundPayments([...byPayment.entries()].map(([paymentId, item]) => ({
    paymentId,
    paidAt: item.paidAt,
    paymentRemainingMicros: item.remaining,
    ranges: item.ranges,
  })));
  const allocations = allocated.payments.map((p) => ({
    paymentId: p.paymentId,
    amountMicros: String(p.amountMicros),
    cashCapMicros: String(byPayment.get(p.paymentId)?.remaining ?? 0n),
  }));
  const totalMicros = allocated.payments.reduce((sum, p) => sum + p.amountMicros, 0n);
  return { totalMicros, manualReviewMicros: allocated.manualReviewMicros, allocations };
}
void MICROS_PER_FEN;
