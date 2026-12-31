import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, lte, max, ne, sql } from 'drizzle-orm';
import type {
  BillingCycle,
  PlanCode,
  RefundPlanAllocationItem,
  RefundPlanMode,
  RefundPlanReplayOutcome,
  RefundPlanStatus,
  SegmentEventType,
  SubscriptionSegmentState,
  TenantId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx, TenantTx } from '../client.js';
import { refundOrders } from '../schema/order.js';
import {
  refundPlans,
  segmentEvents,
  segmentSources,
  subscriptionSegments,
  type SegmentPurchasePricesSnapshot,
} from '../schema/subscription-segments.js';
import { createTenantScope } from '../tenant-scope.js';

export type SubscriptionSegmentRow = typeof subscriptionSegments.$inferSelect;
export type SegmentSourceRow = typeof segmentSources.$inferSelect;
export type RefundPlanRow = typeof refundPlans.$inferSelect;
export type SegmentEventRow = typeof segmentEvents.$inferSelect;

export interface CreateSegmentInput {
  readonly id?: string;
  readonly subscriptionId: string;
  readonly orderId: string;
  readonly periodSeq?: number;
  readonly planCode: PlanCode;
  readonly billingCycle: BillingCycle;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly anchorAt: Date;
  readonly monthCount: number;
  readonly state: SubscriptionSegmentState;
  readonly paidMicros: number;
  readonly purchasePrices?: SegmentPurchasePricesSnapshot | null;
  readonly monthlyGrantPoints: number;
}

export interface CreateSegmentSourceInput {
  readonly id?: string;
  readonly segmentId: string;
  readonly paymentId: string;
  readonly parentSourceId?: string | null;
  readonly sourcePath: string;
  readonly contributionMicros: number;
  readonly cashCapMicros: number;
  readonly creditBatchRef?: string | null;
}

export interface CreateRefundPlanInput {
  readonly id?: string;
  readonly orderId: string;
  readonly quoteId?: string | null;
  readonly mode: RefundPlanMode;
  readonly scopeSegmentIds: string[];
  readonly cutoffAt: Date;
  readonly expiresAt: Date;
  readonly floorMicros: number;
  readonly expectedAmountMicros: number;
  readonly actualAmountMicros?: number | null;
  readonly factsHash: string;
  readonly allocations: RefundPlanAllocationItem[];
  readonly snapshotPayload: Record<string, unknown>;
  readonly status: RefundPlanStatus;
  readonly operatorUserId: string;
  readonly reason: string;
  readonly idempotencyKey: string;
}

export interface AppendSegmentEventInput {
  readonly segmentId: string;
  readonly eventType: SegmentEventType;
  readonly prevRevision: number;
  readonly nextRevision: number;
  readonly sourceKey: string;
  readonly effectiveAt: Date;
  readonly payload?: Record<string, unknown>;
}

const shortId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;

/** 952 跨多笔订单服务段、来源价值流、退款计划与事件日志仓储 */
export const subscriptionSegmentRepository = {
  async upsertSegment(tx: AnyDbTx, tenantId: TenantId, input: CreateSegmentInput): Promise<SubscriptionSegmentRow> {
    const scope = createTenantScope(tx, tenantId);
    const periodSeq = input.periodSeq ?? 1;
    const [created] = await scope.tx
      .insert(subscriptionSegments)
      .values({
        id: input.id ?? shortId('seg'),
        tenantId,
        subscriptionId: input.subscriptionId,
        orderId: input.orderId,
        periodSeq,
        planCode: input.planCode,
        billingCycle: input.billingCycle,
        startAt: input.startAt,
        endAt: input.endAt,
        anchorAt: input.anchorAt,
        monthCount: input.monthCount,
        state: input.state,
        paidMicros: input.paidMicros,
        purchasePrices: input.purchasePrices ?? null,
        monthlyGrantPoints: input.monthlyGrantPoints,
      })
      .onConflictDoNothing()
      .returning();
    if (created) return created;
    const [existing] = await scope
      .selectFrom(subscriptionSegments, eq(subscriptionSegments.orderId, input.orderId), eq(subscriptionSegments.periodSeq, periodSeq))
      .limit(1);
    return existing!;
  },

  /** 退款受理暂停中的订单。扣费与发分用它挡住受影响权益，不影响其它订单 */
  async listPausedOrderIds(tx: AnyDbTx, tenantId: TenantId): Promise<string[]> {
    const rows = await tx
      .select({ orderId: subscriptionSegments.orderId })
      .from(subscriptionSegments)
      .where(and(eq(subscriptionSegments.tenantId, tenantId), eq(subscriptionSegments.state, 'PAUSED')));
    return [...new Set(rows.map((row) => row.orderId))];
  },

  async listSegmentsByTenant(tx: AnyDbTx, tenantId: TenantId): Promise<SubscriptionSegmentRow[]> {
    return createTenantScope(tx, tenantId)
      .selectFrom(subscriptionSegments)
      .orderBy(asc(subscriptionSegments.startAt), asc(subscriptionSegments.periodSeq));
  },

  async listSegmentsByIds(tx: AnyDbTx, tenantId: TenantId, ids: readonly string[]): Promise<SubscriptionSegmentRow[]> {
    if (!ids.length) return [];
    return createTenantScope(tx, tenantId)
      .selectFrom(subscriptionSegments, inArray(subscriptionSegments.id, [...ids]))
      .orderBy(asc(subscriptionSegments.startAt));
  },

  async listSegmentsByOrderId(tx: AnyDbTx, tenantId: TenantId, orderId: string): Promise<SubscriptionSegmentRow[]> {
    return createTenantScope(tx, tenantId)
      .selectFrom(subscriptionSegments, eq(subscriptionSegments.orderId, orderId))
      .orderBy(asc(subscriptionSegments.startAt), asc(subscriptionSegments.periodSeq));
  },

  async listChildSourcesByParentSourceIds(
    tx: AnyDbTx,
    tenantId: TenantId,
    parentSourceIds: readonly string[],
  ): Promise<SegmentSourceRow[]> {
    if (!parentSourceIds.length) return [];
    return createTenantScope(tx, tenantId)
      .selectFrom(segmentSources, inArray(segmentSources.parentSourceId, [...parentSourceIds]))
      .orderBy(asc(segmentSources.createdAt));
  },

  /** 聚合指定订单的已退金额（SUCCEEDED）与在途金额（PENDING），排除双付退款 */
  async sumOrderRefundTotals(
    tx: AnyDbTx,
    tenantId: TenantId,
    orderIds: readonly string[],
  ): Promise<Map<string, { returnedMicros: bigint; pendingMicros: bigint }>> {
    const result = new Map<string, { returnedMicros: bigint; pendingMicros: bigint }>();
    if (!orderIds.length) return result;
    const rows = await createTenantScope(tx, tenantId).selectFrom(
      refundOrders,
      inArray(refundOrders.orderId, [...orderIds]),
      eq(refundOrders.isDuplicatePaymentRefund, false),
      ne(refundOrders.status, 'FAILED'),
    );
    for (const r of rows) {
      const cur = result.get(r.orderId) ?? { returnedMicros: 0n, pendingMicros: 0n };
      if (r.status === 'SUCCEEDED') cur.returnedMicros += BigInt(r.amountMicros);
      else if (r.status === 'PENDING') cur.pendingMicros += BigInt(r.amountMicros);
      result.set(r.orderId, cur);
    }
    return result;
  },

  /** 查询退款计划关联的全部退款单（联合退款按计划汇总终态） */
  async listRefundOrdersByPlanId(tx: AnyDbTx, tenantId: TenantId, planId: string) {
    return createTenantScope(tx, tenantId).selectFrom(refundOrders, eq(refundOrders.refundPlanId, planId));
  },

  /** 跨租户扫描已受理但退款单尚未全部派发完成的计划（PlatformTx，供 job-worker 补派） */
  async listAcceptedPlansPlatform(tx: PlatformTx, limit = 100) {
    const rows = await tx
      .select({ id: refundPlans.id, tenantId: refundPlans.tenantId })
      .from(refundPlans)
      .where(eq(refundPlans.status, 'ACCEPTED'))
      .orderBy(asc(refundPlans.updatedAt))
      .limit(limit);
    return rows.map((r) => ({ id: r.id, tenantId: r.tenantId as TenantId }));
  },


  async updateSegmentSchedule(
    tx: TenantTx,
    tenantId: TenantId,
    segmentId: string,
    expectedRevision: number,
    patch: {
      readonly startAt?: Date;
      readonly endAt?: Date;
      readonly state?: SubscriptionSegmentState;
      readonly activeRefundPlanId?: string | null;
      readonly pausedAt?: Date | null;
    },
  ): Promise<SubscriptionSegmentRow | null> {
    const [updated] = await createTenantScope(tx, tenantId)
      .update(
        subscriptionSegments,
        {
          ...(patch.startAt !== undefined ? { startAt: patch.startAt } : {}),
          ...(patch.endAt !== undefined ? { endAt: patch.endAt } : {}),
          ...(patch.state !== undefined ? { state: patch.state } : {}),
          ...(patch.activeRefundPlanId !== undefined ? { activeRefundPlanId: patch.activeRefundPlanId } : {}),
          ...(patch.pausedAt !== undefined ? { pausedAt: patch.pausedAt } : {}),
          revision: expectedRevision + 1,
          updatedAt: new Date(),
        },
        eq(subscriptionSegments.id, segmentId),
        eq(subscriptionSegments.revision, expectedRevision),
      )
      .returning();
    return updated ?? null;
  },

  async upsertSegmentSource(tx: AnyDbTx, tenantId: TenantId, input: CreateSegmentSourceInput): Promise<SegmentSourceRow> {
    const scope = createTenantScope(tx, tenantId);
    const [created] = await scope.tx
      .insert(segmentSources)
      .values({
        id: input.id ?? shortId('segs'),
        tenantId,
        segmentId: input.segmentId,
        paymentId: input.paymentId,
        parentSourceId: input.parentSourceId ?? null,
        sourcePath: input.sourcePath,
        contributionMicros: input.contributionMicros,
        cashCapMicros: input.cashCapMicros,
        creditBatchRef: input.creditBatchRef ?? null,
      })
      .onConflictDoNothing()
      .returning();
    if (created) return created;
    const [existing] = await scope
      .selectFrom(segmentSources, eq(segmentSources.segmentId, input.segmentId), eq(segmentSources.sourcePath, input.sourcePath))
      .limit(1);
    return existing!;
  },

  async listSourcesBySegmentIds(tx: AnyDbTx, tenantId: TenantId, segmentIds: readonly string[]): Promise<SegmentSourceRow[]> {
    if (!segmentIds.length) return [];
    return createTenantScope(tx, tenantId)
      .selectFrom(segmentSources, inArray(segmentSources.segmentId, [...segmentIds]))
      .orderBy(asc(segmentSources.createdAt));
  },

  async appendSegmentEvent(tx: AnyDbTx, tenantId: TenantId, input: AppendSegmentEventInput): Promise<SegmentEventRow> {
    const scope = createTenantScope(tx, tenantId);
    // 952 P1-5 + 899 BUG-7：先获租户级事务咨询锁，再在锁内查重并分配 event_seq，杜绝并发 23505
    await scope.tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`sege:${tenantId}`}))`);
    const [existing] = await scope
      .selectFrom(
        segmentEvents,
        eq(segmentEvents.segmentId, input.segmentId),
        eq(segmentEvents.eventType, input.eventType),
        eq(segmentEvents.sourceKey, input.sourceKey),
      )
      .limit(1);
    if (existing) return existing;

    const [seqRow] = await scope.tx
      .select({ maxSeq: max(segmentEvents.eventSeq) })
      .from(segmentEvents)
      .where(eq(segmentEvents.tenantId, tenantId));
    const [created] = await scope.tx
      .insert(segmentEvents)
      .values({
        id: shortId('sege'),
        tenantId,
        segmentId: input.segmentId,
        eventSeq: Number(seqRow?.maxSeq ?? 0) + 1,
        eventType: input.eventType,
        prevRevision: input.prevRevision,
        nextRevision: input.nextRevision,
        sourceKey: input.sourceKey,
        effectiveAt: input.effectiveAt,
        payload: input.payload ?? {},
      })
      .returning();
    return created!;
  },

  async listEventsBySegmentIds(tx: AnyDbTx, tenantId: TenantId, segmentIds: readonly string[]): Promise<SegmentEventRow[]> {
    if (!segmentIds.length) return [];
    return createTenantScope(tx, tenantId)
      .selectFrom(segmentEvents, inArray(segmentEvents.segmentId, [...segmentIds]))
      .orderBy(asc(segmentEvents.eventSeq));
  },

  async getLatestEventSeq(tx: AnyDbTx, tenantId: TenantId): Promise<number> {
    const [row] = await tx
      .select({ maxSeq: max(segmentEvents.eventSeq) })
      .from(segmentEvents)
      .where(eq(segmentEvents.tenantId, tenantId));
    return Number(row?.maxSeq ?? 0);
  },

  async findRefundPlanByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<RefundPlanRow | null> {
    const [row] = await createTenantScope(tx, tenantId)
      .selectFrom(refundPlans, eq(refundPlans.idempotencyKey, idempotencyKey))
      .limit(1);
    return row ?? null;
  },

  async createRefundPlan(tx: TenantTx, tenantId: TenantId, input: CreateRefundPlanInput): Promise<RefundPlanRow> {
    const scope = createTenantScope(tx, tenantId);
    const [created] = await scope.tx
      .insert(refundPlans)
      .values({
        id: input.id ?? shortId('rpl'),
        tenantId,
        orderId: input.orderId,
        quoteId: input.quoteId ?? null,
        mode: input.mode,
        scopeSegmentIds: input.scopeSegmentIds,
        cutoffAt: input.cutoffAt,
        expiresAt: input.expiresAt,
        floorMicros: input.floorMicros,
        expectedAmountMicros: input.expectedAmountMicros,
        actualAmountMicros: input.actualAmountMicros ?? null,
        factsHash: input.factsHash,
        allocations: input.allocations,
        snapshotPayload: input.snapshotPayload,
        status: input.status,
        operatorUserId: input.operatorUserId,
        reason: input.reason,
        idempotencyKey: input.idempotencyKey,
      })
      .onConflictDoNothing()
      .returning();
    if (created) return created;
    const [existing] = await scope.selectFrom(refundPlans, eq(refundPlans.idempotencyKey, input.idempotencyKey)).limit(1);
    return existing!;
  },

  async findRefundPlanById(tx: AnyDbTx, tenantId: TenantId, planId: string): Promise<RefundPlanRow | null> {
    const [row] = await createTenantScope(tx, tenantId).selectFrom(refundPlans, eq(refundPlans.id, planId)).limit(1);
    return row ?? null;
  },

  async updateRefundPlanStatus(
    tx: TenantTx,
    tenantId: TenantId,
    planId: string,
    expectedRevision: number,
    patch: {
      readonly status: RefundPlanStatus;
      readonly actualAmountMicros?: number | null;
      readonly allocations?: RefundPlanAllocationItem[];
      readonly lastReplayedAt?: Date | null;
      readonly replayOutcome?: RefundPlanReplayOutcome | null;
    },
  ): Promise<RefundPlanRow | null> {
    const [updated] = await createTenantScope(tx, tenantId)
      .update(
        refundPlans,
        {
          status: patch.status,
          ...(patch.actualAmountMicros !== undefined ? { actualAmountMicros: patch.actualAmountMicros } : {}),
          ...(patch.allocations !== undefined ? { allocations: patch.allocations } : {}),
          ...(patch.lastReplayedAt !== undefined ? { lastReplayedAt: patch.lastReplayedAt } : {}),
          ...(patch.replayOutcome !== undefined ? { replayOutcome: patch.replayOutcome } : {}),
          revision: expectedRevision + 1,
          updatedAt: new Date(),
        },
        eq(refundPlans.id, planId),
        eq(refundPlans.revision, expectedRevision),
      )
      .returning();
    return updated ?? null;
  },

  /** 跨租户扫描到期预约退款计划（仅限 PlatformTx，供 job-worker 周期回放） */
  async listDueScheduledRefundPlansPlatform(
    tx: PlatformTx,
    now: Date,
    limit = 100,
  ): Promise<Array<{ readonly id: string; readonly tenantId: TenantId; readonly cutoffAt: Date }>> {
    const rows = await tx
      .select({ id: refundPlans.id, tenantId: refundPlans.tenantId, cutoffAt: refundPlans.cutoffAt })
      .from(refundPlans)
      .where(and(eq(refundPlans.status, 'SCHEDULED'), lte(refundPlans.cutoffAt, now)))
      .orderBy(asc(refundPlans.cutoffAt))
      .limit(limit);
    return rows.map((r) => ({ id: r.id, tenantId: r.tenantId as TenantId, cutoffAt: r.cutoffAt }));
  },

  async clock(tx: AnyDbTx): Promise<Date> {
    const res = await tx.execute<{ now: Date | string }>(sql`SELECT clock_timestamp() AS now`);
    const raw = res.rows[0]?.now;
    return raw instanceof Date ? raw : new Date(String(raw));
  },
};
