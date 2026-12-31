import { createHash } from 'node:crypto';
import type { DistributedLockPort } from '@lingshu/redis';
import {
  evaluateScheduledRefundReplay,
  rescheduleSubscriptionSegments,
  serviceMonthBoundary,
  type SegmentTimelineItem,
} from '@lingshu/billing';
import {
  creditRepository,
  recoveryRepository,
  subscriptionRepository,
  subscriptionSegmentRepository as segRepo,
  withPlatformAdminTransaction,
  type LingShuDb,
  type RefundPlanRow,
  type SubscriptionSegmentRow,
  type TenantTx,
} from '@lingshu/db';
import {
  AppError,
  IdFactory,
  MICROS_PER_FEN,
  type OrderId,
  type CancelRefundPlanInput,
  type CreateScheduledRefundPlanInput,
  type Logger,
  type RefundPlanDto,
  type RefundPlanReplayOutcome,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { CreditService } from '../credit/credit.service.js';
import type { RefundService } from '../order/refund.service.js';
import type { SubscriptionStore } from './subscription.store.js';
import type { EntitlementSyncTxPort } from './tenant-entitlement.port.js';
import { cancelIntersectingScheduledPlans, pauseSegments, resumePausedSegments } from './segment-refund-effects.js';
import { runAllAfterCommits } from './domain/subscription.types.js';
import { recoverPlanScopeCredits } from './plan-refund-credit.js';
import { extendedPeriodEnd, reissueSkippedGrantsOnce, settleAfterCommits } from './refund-pause-recovery.js';
import { computePlanAllocations } from './subscription-segment-sync.js';

export interface RefundPlanServiceDeps {
  readonly db: LingShuDb;
  readonly subStore: SubscriptionStore;
  readonly entitlementSync: EntitlementSyncTxPort;
  readonly logger: Logger;
  /** 预约受理后创建真实退款单并经支付渠道原路退款（P0-1）；未注入时回放只做决策不撤销服务 */
  readonly refundService?: RefundService;
  /** 渠道失败时补发被暂停拦住的到期积分；未注入时只恢复期限 */
  readonly creditService?: CreditService;
  /** 899 P1-6：后台周期回放任务分布式锁，防多实例并发重扫 */
  readonly lock?: DistributedLockPort;
}

export type RefundPlanService = ReturnType<typeof createRefundPlanService>;

function payableAllocations(plan: RefundPlanRow) {
  return plan.allocations.filter((item) => Number(item.amountMicros) > 0);
}

function paymentHasStatus(
  refunds: readonly { readonly orderId: string; readonly status: string }[],
  paymentId: string,
  status: 'SUCCEEDED' | 'FAILED',
) {
  return refunds.some((refund) => refund.orderId === paymentId && refund.status === status);
}

function toPlanDto(row: RefundPlanRow): RefundPlanDto {
  return {
    id: row.id,
    tenantId: row.tenantId,
    orderId: row.orderId,
    quoteId: row.quoteId,
    mode: row.mode,
    scopeSegmentIds: row.scopeSegmentIds,
    cutoffAt: row.cutoffAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    floorMicros: String(row.floorMicros),
    expectedAmountMicros: String(row.expectedAmountMicros),
    actualAmountMicros: row.actualAmountMicros === null ? null : String(row.actualAmountMicros),
    status: row.status,
    revision: row.revision,
    operatorUserId: row.operatorUserId,
    reason: row.reason,
    allocations: row.allocations,
    lastReplayedAt: row.lastReplayedAt ? row.lastReplayedAt.toISOString() : null,
    replayOutcome: row.replayOutcome ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** 952 跨多笔订单服务段重排、预约退款管理与到期离线回放服务 */
export function createRefundPlanService(deps: RefundPlanServiceDeps) {
  /** 在租户事务内撤销指定服务段并连续前移后续有效段（含跨短月锚点恢复与主订阅重投影） */
  async function revokeSegmentsAndRescheduleInTx(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly revokedSegmentIds: readonly string[];
      readonly sourceKey: string;
      readonly now: Date;
    },
  ): Promise<{ readonly rescheduledSegmentIds: string[]; readonly activePeriodEnd: Date | null }> {
    const allSegments = await segRepo.listSegmentsByTenant(tx, tenantId);
    const revokeSet = new Set(input.revokedSegmentIds);
    const timeline: SegmentTimelineItem[] = allSegments.map((s) => ({
      segmentId: s.id,
      orderId: s.orderId,
      anchorAt: s.anchorAt,
      startAt: s.startAt,
      endAt: s.endAt,
      monthCount: s.monthCount,
      state: s.state,
    }));
    const nextPlan = rescheduleSubscriptionSegments(timeline, revokeSet, input.now);
    const rescheduledSegmentIds: string[] = [];
    let latestEnd: Date | null = null;
    let firstEffective: (typeof allSegments)[number] | null = null;

    for (const item of nextPlan) {
      const origin = allSegments.find((s) => s.id === item.segmentId)!;
      if (revokeSet.has(item.segmentId) && origin.state !== 'REVOKED') {
        const updated = await segRepo.updateSegmentSchedule(tx, tenantId, origin.id, origin.revision, {
          state: 'REVOKED',
          activeRefundPlanId: null,
          pausedAt: null,
        });
        if (!updated) throw AppError.conflict('服务段版本并发冲突，请重试');
        await segRepo.appendSegmentEvent(tx, tenantId, {
          segmentId: origin.id,
          eventType: 'REVOKED',
          prevRevision: origin.revision,
          nextRevision: updated.revision,
          sourceKey: input.sourceKey,
          effectiveAt: input.now,
        });
      } else if (item.shifted) {
        const updated = await segRepo.updateSegmentSchedule(tx, tenantId, origin.id, origin.revision, {
          startAt: item.startAt,
          endAt: item.endAt,
        });
        if (!updated) throw AppError.conflict('服务段重排版本并发冲突，请重试');
        rescheduledSegmentIds.push(origin.id);
        await segRepo.appendSegmentEvent(tx, tenantId, {
          segmentId: origin.id,
          eventType: 'RESCHEDULED',
          prevRevision: origin.revision,
          nextRevision: updated.revision,
          sourceKey: `${input.sourceKey}:shift:${origin.id}`,
          effectiveAt: input.now,
          payload: { prevStartAt: origin.startAt.toISOString(), prevEndAt: origin.endAt.toISOString(), nextStartAt: item.startAt.toISOString(), nextEndAt: item.endAt.toISOString() },
        });
      }
      if (item.state !== 'REVOKED' && item.state !== 'COMPLETED') {
        if (!firstEffective) firstEffective = origin;
        if (!latestEnd || item.endAt.getTime() > latestEnd.getTime()) latestEnd = item.endAt;
      }
    }

    // 重投影主订阅周期边界与权益快照（899 B-06：同步清理失效 planSnapshot/pending*，避免退高留低保留高配权益或触发已撤降级）
    const sub = await deps.subStore.ensureAndLockSubscription(tx, tenantId, input.now);
    if (firstEffective && latestEnd) {
      const planChanged = firstEffective.planCode !== sub.planCode || firstEffective.billingCycle !== sub.billingCycle;
      await deps.subStore.updateSubscription(tx, tenantId, {
        planCode: firstEffective.planCode,
        billingCycle: firstEffective.billingCycle,
        currentPeriodEnd: latestEnd,
        status: sub.status === 'FROZEN_READONLY' ? 'ACTIVE' : (sub.status === 'PENDING_DOWNGRADE' && sub.pendingOrderId && revokeSet.size > 0 ? 'ACTIVE' : sub.status),
        ...(planChanged ? { planSnapshot: {}, skuCode: null, skuVersion: null } : {}),
        ...(sub.pendingOrderId && allSegments.some((s) => s.orderId === sub.pendingOrderId && revokeSet.has(s.id))
          ? {
              pendingPlanCode: null,
              pendingEffectiveAt: null,
              pendingBillingCycle: null,
              pendingPlanSnapshot: null,
              pendingOrderId: null,
            }
          : {}),
      });
    } else {
      await deps.subStore.updateSubscription(tx, tenantId, {
        status: 'FROZEN_READONLY',
        frozenAt: input.now,
        pendingPlanCode: null,
        pendingEffectiveAt: null,
        pendingBillingCycle: null,
        pendingPlanSnapshot: null,
        pendingOrderId: null,
      });
    }
    await deps.entitlementSync.syncInTx(tx, tenantId, input.now);
    return { rescheduledSegmentIds, activePeriodEnd: latestEnd };
  }

  /** 创建或版本替换预约退款计划（mode = SCHEDULED） */
  async function createScheduledRefundPlan(
    ctx: TenantContext,
    input: CreateScheduledRefundPlanInput,
  ): Promise<RefundPlanDto> {
    return deps.subStore.runInTenantTx(input.tenantId, async (tx) => {
      // 899 B-04 / D2：最前置按 idempotencyKey 查重，杜绝网络重试自毁刚创建的预约计划
      const existingByKey = await segRepo.findRefundPlanByIdempotencyKey(tx, input.tenantId, input.idempotencyKey);
      if (existingByKey) {
        return toPlanDto(existingByKey);
      }

      const now = await segRepo.clock(tx);
      const segments = await segRepo.listSegmentsByIds(tx, input.tenantId, input.targetSegmentIds);
      if (segments.length !== input.targetSegmentIds.length) {
        throw AppError.validation({ targetSegmentIds: ['存在不属于当前租户或不存在的服务段'] });
      }
      for (const seg of segments) {
        if (seg.state === 'REVOKED' || seg.state === 'PAUSED' || seg.state === 'COMPLETED') {
          throw AppError.conflict('已撤销、已完结或退款处理中的服务段不可预约退款');
        }
        if (seg.orderId !== input.orderId) {
          throw AppError.validation({ targetSegmentIds: ['预约退款的服务段必须全部属于所选订单'] });
        }
      }
      // P0-2：截止时刻由服务端按首段锚点推导合法服务月末，客户端只提供月序号
      const first = segments[0]!;
      const cutoffAt = serviceMonthBoundary(first.anchorAt, input.cutoffMonthIndex);
      if (cutoffAt.getTime() <= now.getTime()) {
        throw AppError.validation({ cutoffMonthIndex: ['预约退款截止时间必须晚于当前服务端时间'] });
      }
      for (const seg of segments) {
        if (cutoffAt.getTime() > seg.endAt.getTime() || cutoffAt.getTime() < seg.startAt.getTime()) {
          throw AppError.validation({ cutoffMonthIndex: ['截止月末必须落在所选服务段服务期内'] });
        }
      }
      // 升级依赖闭包：范围内来源若被范围外服务段继承抵扣，必须一并选择，否则拒绝
      const scopeIds = new Set(input.targetSegmentIds);
      const sources = await segRepo.listSourcesBySegmentIds(tx, input.tenantId, [...scopeIds]);
      const children = await segRepo.listChildSourcesByParentSourceIds(tx, input.tenantId, sources.map((x) => x.id));
      if (children.some((c) => !scopeIds.has(c.segmentId))) {
        throw AppError.conflict('所选服务段存在后续升档依赖，请一并选择依赖服务段后再预约');
      }

      const { totalMicros, allocations, manualReviewMicros } = await computePlanAllocations(tx, input.tenantId, segments, cutoffAt);
      if (manualReviewMicros > 0n) throw AppError.conflict('退款尾差无法在原支付额度内补足，请转人工核算');
      const floorMicros = input.floorMicros !== undefined ? BigInt(input.floorMicros) : totalMicros;
      if (floorMicros % BigInt(MICROS_PER_FEN) !== 0n || floorMicros > totalMicros) {
        throw AppError.validation({ floorMicros: ['预约底线须精确到分且不得超过预测可退金额'] });
      }

      // 若目标段已有未受理旧预约，版本替换先取消旧约并清理其全部 scopeSegmentIds（含非重叠段）；若已有 ACCEPTED 计划则拒绝
      const priorPlanIds = new Set(segments.map((s) => s.activeRefundPlanId).filter((id): id is string => Boolean(id)));
      for (const oldPlanId of priorPlanIds) {
        const oldPlan = await segRepo.findRefundPlanById(tx, input.tenantId, oldPlanId);
        if (oldPlan && oldPlan.status === 'ACCEPTED') {
          throw AppError.conflict('目标服务段存在已受理的退款计划，不可创建新预约');
        }
      }
      await cancelIntersectingScheduledPlans(tx, input.tenantId, segments, `replace:${input.idempotencyKey}`, now);
      const refreshedSegments = await segRepo.listSegmentsByIds(tx, input.tenantId, input.targetSegmentIds);

      const snapshotEventSeq = await segRepo.getLatestEventSeq(tx, input.tenantId);
      const factsHash = createHash('sha256')
        .update(JSON.stringify({ ids: input.targetSegmentIds, cutoffAt: cutoffAt.toISOString(), snapshotEventSeq, total: String(totalMicros) }))
        .digest('hex');

      const plan = await segRepo.createRefundPlan(tx, input.tenantId, {
        orderId: input.orderId,
        mode: 'SCHEDULED',
        scopeSegmentIds: [...input.targetSegmentIds],
        cutoffAt,
        expiresAt: cutoffAt,
        floorMicros: Number(floorMicros),
        expectedAmountMicros: Number(totalMicros),
        factsHash,
        allocations,
        snapshotPayload: { snapshotEventSeq, scopeSegmentIds: input.targetSegmentIds },
        status: 'SCHEDULED',
        operatorUserId: ctx.userId,
        reason: input.reason,
        idempotencyKey: input.idempotencyKey,
      });

      for (const seg of refreshedSegments) {
        const updated = await segRepo.updateSegmentSchedule(tx, input.tenantId, seg.id, seg.revision, {
          activeRefundPlanId: plan.id,
        });
        if (!updated) throw AppError.conflict('服务段并发变更，请重试预约');
        await segRepo.appendSegmentEvent(tx, input.tenantId, {
          segmentId: seg.id,
          eventType: 'REFUND_SCHEDULED',
          prevRevision: seg.revision,
          nextRevision: updated.revision,
          sourceKey: `plan:${plan.id}`,
          effectiveAt: now,
          payload: { planId: plan.id, cutoffAt: cutoffAt.toISOString(), floorMicros: String(floorMicros) },
        });
      }
      return toPlanDto(plan);
    });
  }

  /** 查询退款计划详情 */
  async function getRefundPlan(tenantId: TenantId, planId: string): Promise<RefundPlanDto> {
    return deps.subStore.runInTenantTx(tenantId, async (tx) => {
      const plan = await segRepo.findRefundPlanById(tx, tenantId, planId);
      if (!plan) throw AppError.notFound('退款计划不存在');
      return toPlanDto(plan);
    });
  }

  /** 取消未受理的预约退款计划 */
  async function cancelRefundPlan(
    tenantId: TenantId,
    planId: string,
    input: CancelRefundPlanInput,
  ): Promise<RefundPlanDto> {
    return deps.subStore.runInTenantTx(tenantId, async (tx) => {
      const now = await segRepo.clock(tx);
      const plan = await segRepo.findRefundPlanById(tx, tenantId, planId);
      if (!plan) throw AppError.notFound('退款计划不存在');
      if (plan.status === 'CANCELLED') return toPlanDto(plan);
      if (plan.status !== 'SCHEDULED') throw AppError.conflict('仅未受理的预约计划可取消');

      const updatedPlan = await segRepo.updateRefundPlanStatus(tx, tenantId, plan.id, input.expectedRevision, {
        status: 'CANCELLED',
      });
      if (!updatedPlan) throw AppError.conflict('退款计划版本已变更，请刷新后重试');

      const segments = await segRepo.listSegmentsByIds(tx, tenantId, plan.scopeSegmentIds);
      for (const seg of segments) {
        if (seg.activeRefundPlanId !== plan.id) continue;
        const updatedSeg = await segRepo.updateSegmentSchedule(tx, tenantId, seg.id, seg.revision, {
          activeRefundPlanId: null,
        });
        if (updatedSeg) {
          await segRepo.appendSegmentEvent(tx, tenantId, {
            segmentId: seg.id,
            eventType: 'REFUND_CANCELLED',
            prevRevision: seg.revision,
            nextRevision: updatedSeg.revision,
            sourceKey: `cancel:${plan.id}:${input.idempotencyKey}`,
            effectiveAt: now,
            payload: { planId: plan.id, reason: input.reason },
          });
        }
      }
      return toPlanDto(updatedPlan);
    });
  }

  /** 单条预约退款到期回放（支持延迟多日后的离线精确回放，平台承担延迟差额） */
  async function replayDecision(
    tenantId: TenantId,
    planId: string,
    asOf?: Date,
  ): Promise<RefundPlanDto> {
    return deps.subStore.runInTenantTx(tenantId, async (tx) => {
      const now = asOf ?? (await segRepo.clock(tx));
      const plan = await segRepo.findRefundPlanById(tx, tenantId, planId);
      if (!plan) throw AppError.notFound('退款计划不存在');
      if (plan.status !== 'SCHEDULED') return toPlanDto(plan);
      if (now.getTime() < plan.cutoffAt.getTime()) {
        throw AppError.conflict('预约计划尚未到达截止时刻');
      }
      await deps.subStore.ensureAndLockSubscription(tx, tenantId, now);
      const account = await creditRepository.ensureAndLockAccount(tx, tenantId);

      const segments = await segRepo.listSegmentsByIds(tx, tenantId, plan.scopeSegmentIds);
      const events = await segRepo.listEventsBySegmentIds(tx, tenantId, plan.scopeSegmentIds);
      const { totalMicros: recomputedAtCutoff, allocations: cutoffAllocations, manualReviewMicros } = await computePlanAllocations(tx, tenantId, segments, plan.cutoffAt);
      const { totalMicros: currentRemaining } = await computePlanAllocations(tx, tenantId, segments, now);
      const snapshotEventSeq = Number(plan.snapshotPayload.snapshotEventSeq ?? 0);

      const movedAfterCutoff = await creditRepository.hasBucketMovementAfter(
        tx, tenantId, segments.map((s) => s.orderId), plan.cutoffAt,
      );
      let decision = evaluateScheduledRefundReplay({
        cutoffAt: plan.cutoffAt,
        now,
        floorMicros: BigInt(plan.floorMicros),
        recomputedAtCutoffMicros: recomputedAtCutoff,
        currentRemainingMicros: currentRemaining,
        snapshotEventSeq,
        events: events.map((e) => ({
          segmentId: e.segmentId,
          eventSeq: e.eventSeq,
          eventType: e.eventType,
          prevRevision: e.prevRevision,
          nextRevision: e.nextRevision,
          effectiveAt: e.effectiveAt,
        })),
      });
      if (decision.decision === 'ACCEPTED' && manualReviewMicros > 0n) {
        decision = {
          decision: 'MANUAL_REVIEW',
          payableMicros: 0n,
          platformSubsidyMicros: 0n,
          reason: '退款尾差无法在原支付额度内补足，转人工核算',
        };
      }
      if (decision.decision === 'ACCEPTED' && (account.heldPoints > 0 || movedAfterCutoff)) {
        decision = {
          decision: 'MANUAL_REVIEW',
          payableMicros: 0n,
          platformSubsidyMicros: 0n,
          reason: account.heldPoints > 0 ? '存在未结算冻结，暂停自动退款并转人工' : '截止后积分流水发生变化，转人工核对',
        };
      }

      const outcome: RefundPlanReplayOutcome = {
        decision: decision.decision,
        recomputedMicros: String(recomputedAtCutoff),
        currentMicros: String(currentRemaining),
        platformSubsidyMicros: String(decision.platformSubsidyMicros),
        reason: decision.reason,
        replayedAt: now.toISOString(),
      };

      const updated = await segRepo.updateRefundPlanStatus(tx, tenantId, plan.id, plan.revision, {
        status: decision.decision,
        actualAmountMicros: decision.decision === 'ACCEPTED' ? Number(decision.payableMicros) : null,
        ...(decision.decision === 'ACCEPTED' ? { allocations: cutoffAllocations } : {}),
        lastReplayedAt: now,
        replayOutcome: outcome,
      });
      if (!updated) throw AppError.conflict('预约计划并发更新，请重试回放');

      // 受理只暂停。积分回收和撤段留到全部应退支付成功后，由 settlePlanRefundInTx 做一次。
      // 真实退款单在本事务提交后经 dispatchAcceptedPlan 创建并原路退款
      if (decision.decision === 'ACCEPTED') {
        await pauseSegments(tx, tenantId, segments, `pause:${plan.id}`, now);
      }
      if (decision.decision === 'MANUAL_REVIEW') {
        // 转人工立即登记异常案件，确保进入管理端待办并触发通知（AC-34 / AC-51）
        await recoveryRepository.discover(tx, tenantId, {
          kind: 'REFUND_PLAN_MANUAL_REVIEW',
          objectId: plan.id,
          evidenceRef: `rfp:${plan.id}:manual_review`,
          ownerId: plan.operatorUserId as UserId,
          deadline: new Date(now.getTime() + 3_600_000),
        });
      }
      if (decision.decision === 'REJECTED_BELOW_FLOOR') {
        for (const seg of segments) {
          if (seg.activeRefundPlanId === plan.id) {
            const cleared = await segRepo.updateSegmentSchedule(tx, tenantId, seg.id, seg.revision, {
              activeRefundPlanId: null,
            });
            if (cleared) {
              await segRepo.appendSegmentEvent(tx, tenantId, {
                segmentId: seg.id,
                eventType: 'REFUND_REPLAYED',
                prevRevision: seg.revision,
                nextRevision: cleared.revision,
                sourceKey: `replay:${plan.id}`,
                effectiveAt: now,
                payload: { decision: decision.decision, reason: decision.reason },
              });
            }
          }
        }
      }

      return toPlanDto(updated);
    });
  }

  /**
   * 全部应退支付都已成功后，按计划范围回收一次截止后积分，再撤段结案。
   * 尚未等齐时只返回，不回收、不撤段、不因父支付缺少服务段而抛错。
   */
  async function settlePlanRefundInTx(
    tx: TenantTx,
    tenantId: TenantId,
    input: { readonly planId: string; readonly now: Date; readonly traceId: TraceId },
  ): Promise<{ readonly completed: boolean; readonly afterCommit?: () => Promise<void> }> {
    const peeked = await segRepo.findRefundPlanById(tx, tenantId, input.planId);
    if (!peeked || peeked.status !== 'ACCEPTED') return { completed: false };
    // 先锁订阅再读终态，避免两笔回调同时结案。未等齐直接返回，父支付也不会抛错。
    await deps.subStore.ensureAndLockSubscription(tx, tenantId, input.now);
    const plan = await segRepo.findRefundPlanById(tx, tenantId, input.planId);
    if (!plan || plan.status !== 'ACCEPTED') return { completed: false };
    const refunds = await segRepo.listRefundOrdersByPlanId(tx, tenantId, plan.id);
    const needed = payableAllocations(plan);
    const done = needed.length > 0 && needed.every((item) => paymentHasStatus(refunds, item.paymentId, 'SUCCEEDED'));
    if (!done) return { completed: false };
    const creditService = deps.creditService;
    if (!creditService) throw AppError.conflict('预约退款结案缺少积分服务');
    const afterCommits = await recoverPlanScopeCredits(
      { subStore: deps.subStore, creditService },
      tx,
      tenantId,
      plan.id,
      input.traceId,
    );
    await revokeSegmentsAndRescheduleInTx(tx, tenantId, {
      revokedSegmentIds: plan.scopeSegmentIds,
      sourceKey: `replay:${plan.id}`,
      now: input.now,
    });
    const settled = await segRepo.updateRefundPlanStatus(tx, tenantId, plan.id, plan.revision, { status: 'SETTLED' });
    if (!settled) throw AppError.conflict('退款计划版本已变更，请重试');
    return { completed: true, afterCommit: () => runAllAfterCommits(afterCommits) };
  }

  /**
   * 渠道明确失败。没有任何一笔已成功时，才解除暂停、顺延订阅终点并补发一次。
   * 已有成功支付时只转人工拆分，禁止整段自动恢复或全额回收。
   */
  async function failPlanRefundInTx(tx: TenantTx, tenantId: TenantId, planId: string): Promise<{ afterCommit: () => Promise<void> }> {
    const peeked = await segRepo.findRefundPlanById(tx, tenantId, planId);
    if (!peeked || peeked.status !== 'ACCEPTED') return { afterCommit: async () => undefined };
    const now = await segRepo.clock(tx);
    const sub = await deps.subStore.ensureAndLockSubscription(tx, tenantId, now);
    // 899 P0-3：锁后重读 plan，防止并发结案/失败覆盖
    const plan = await segRepo.findRefundPlanById(tx, tenantId, planId);
    if (!plan || plan.status !== 'ACCEPTED') return { afterCommit: async () => undefined };
    const refunds = await segRepo.listRefundOrdersByPlanId(tx, tenantId, plan.id);
    if (payableAllocations(plan).some((item) => paymentHasStatus(refunds, item.paymentId, 'SUCCEEDED'))) {
      const marked = await segRepo.updateRefundPlanStatus(tx, tenantId, plan.id, plan.revision, {
        status: 'MANUAL_REVIEW',
        replayOutcome: {
          decision: 'MANUAL_REVIEW',
          recomputedMicros: '0',
          currentMicros: '0',
          platformSubsidyMicros: '0',
          reason: '已有成功退款，失败后不再整段恢复，转人工拆分',
          replayedAt: now.toISOString(),
        },
      });
      if (!marked) throw AppError.conflict('退款计划版本已变更，请重试');
      // 已有成功退款后失败，服务段保持暂停，必须立即建异常案件进入管理端待办与通知队列（AC-34 / AC-41 / AC-51）
      await recoveryRepository.discover(tx, tenantId, {
        kind: 'REFUND_PLAN_MANUAL_REVIEW',
        objectId: plan.id,
        evidenceRef: `rfp:${plan.id}:manual_review`,
        ownerId: plan.operatorUserId as UserId,
        deadline: new Date(now.getTime() + 3_600_000),
      });
      return { afterCommit: async () => undefined };
    }
    const segments = await segRepo.listSegmentsByIds(tx, tenantId, plan.scopeSegmentIds);
    const grants = await recoverPausedSegmentsInTx(tx, tenantId, segments, `resume:${plan.id}`, now, sub.currentPeriodEnd);
    const marked = await segRepo.updateRefundPlanStatus(tx, tenantId, plan.id, plan.revision, { status: 'MANUAL_REVIEW' });
    if (!marked) throw AppError.conflict('退款计划版本已变更，请重试');
    await recoveryRepository.discover(tx, tenantId, {
      kind: 'REFUND_PLAN_MANUAL_REVIEW',
      objectId: plan.id,
      evidenceRef: `rfp:${plan.id}:manual_review`,
      ownerId: plan.operatorUserId as UserId,
      deadline: new Date(now.getTime() + 3_600_000),
    });
    return { afterCommit: settleAfterCommits(grants) };
  }

  /** 为已受理（ACCEPTED）计划创建真实退款单并原路退款；幂等键按 计划+订单 固定，可安全重复补派 */
  async function dispatchAcceptedPlan(tenantId: TenantId, planId: string): Promise<number> {
    if (!deps.refundService) return 0;
    const plan = await deps.subStore.runInTenantTx(tenantId, (tx) => segRepo.findRefundPlanById(tx, tenantId, planId));
    if (!plan || plan.status !== 'ACCEPTED') return 0;
    const ctx: TenantContext = {
      tenantId,
      userId: plan.operatorUserId as TenantContext['userId'],
      role: 'platform_admin',
      traceId: IdFactory.trace(),
    };
    const refunds = await deps.subStore.runInTenantTx(tenantId, (tx) => segRepo.listRefundOrdersByPlanId(tx, tenantId, plan.id));
    if (refunds.some((r) => r.status === 'PENDING')) return 0;
    // 已有失败：无成功支付才补做等时恢复；已有成功则转人工，并且不再派发未退的一笔
    if (refunds.some((r) => r.status === 'FAILED')) {
      const recovery = await deps.subStore.runInTenantTx(tenantId, (tx) => failPlanRefundInTx(tx, tenantId, plan.id));
      await recovery.afterCommit();
      return 0;
    }
    const needed = payableAllocations(plan);
    const allSucceeded = needed.length > 0 && needed.every((item) => paymentHasStatus(refunds, item.paymentId, 'SUCCEEDED'));
    if (allSucceeded) {
      const settled = await deps.subStore.runInTenantTx(tenantId, async (tx) => {
        const now = await segRepo.clock(tx);
        return settlePlanRefundInTx(tx, tenantId, { planId: plan.id, now, traceId: ctx.traceId });
      });
      if (settled.afterCommit) await settled.afterCommit();
      return 0;
    }
    let dispatched = 0;
    // 联合退款按分摊顺序一次只派发下一笔，前一笔未成功不派后续
    for (const alloc of plan.allocations) {
      const amount = Number(alloc.amountMicros);
      if (amount <= 0) continue;
      if (refunds.some((r) => r.orderId === alloc.paymentId && r.status === 'SUCCEEDED')) continue;
      await deps.refundService.createRefund(ctx, {
        orderId: alloc.paymentId as OrderId,
        amountMicros: amount,
        reason: plan.reason,
        idempotencyKey: `plan:${plan.id}:${alloc.paymentId}`,
        refundPlanId: plan.id,
        dispatchState: 'SENT',
      });
      dispatched += 1;
      break;
    }
    return dispatched;
  }

  /** 单条预约回放：先在事务内落决策，提交后再派发真实退款（外部 I/O 不进 PG 事务） */
  async function replayScheduledRefundPlan(
    tenantId: TenantId,
    planId: string,
    asOf?: Date,
  ): Promise<RefundPlanDto> {
    const dto = await replayDecision(tenantId, planId, asOf);
    if (dto.status === 'ACCEPTED') {
      try {
        await dispatchAcceptedPlan(tenantId, planId);
      } catch (err) {
        deps.logger.warn({ err, planId, tenantId }, '预约退款已受理但派发退款单失败，等待补派任务重试');
      }
    }
    return dto;
  }

  /** 跨租户扫描并回放所有到期预约退款计划（供 job-worker 周期任务调用，899 P1-6 支持系统级分布式锁防多实例重扫） */
  async function replayDueScheduledRefundPlans(nowOverride?: Date, limit = 100) {
    const traceId = IdFactory.trace();
    const lockHandle = deps.lock
      ? await deps.lock.acquire({
          target: { scope: 'system', resource: 'subscription:job:refund_plan_replay' },
          ttlMs: 60_000,
          maxDurationMs: 600_000,
          autoRenew: true,
          waitTimeoutMs: 0,
          traceId,
        })
      : null;
    if (deps.lock && !lockHandle) {
      return { scanned: 0, accepted: 0, rejectedBelowFloor: 0, manualReview: 0, failed: 0 };
    }
    try {
      const now = nowOverride ?? (await withPlatformAdminTransaction(deps.db, (tx) => segRepo.clock(tx)));
      const duePlans = await withPlatformAdminTransaction(deps.db, (tx) =>
        segRepo.listDueScheduledRefundPlansPlatform(tx, now, limit),
      );
      let accepted = 0;
      let rejectedBelowFloor = 0;
      let manualReview = 0;
      let failed = 0;

      for (const item of duePlans) {
        if (lockHandle) await lockHandle.checkpoint('remote');
        try {
          const res = await replayScheduledRefundPlan(item.tenantId, item.id, now);
          if (res.status === 'ACCEPTED') accepted += 1;
          else if (res.status === 'REJECTED_BELOW_FLOOR') rejectedBelowFloor += 1;
          else if (res.status === 'MANUAL_REVIEW') manualReview += 1;
        } catch (err) {
          failed += 1;
          deps.logger.warn({ err, planId: item.id, tenantId: item.tenantId }, '预约退款到期回放单条失败，已隔离跳过');
        }
      }
      // 补派此前受理但退款单未全部创建的计划（崩溃/渠道瞬断恢复）
      const pending = await withPlatformAdminTransaction(deps.db, (tx) => segRepo.listAcceptedPlansPlatform(tx, limit));
      for (const item of pending) {
        if (lockHandle) await lockHandle.checkpoint('remote');
        try {
          await dispatchAcceptedPlan(item.tenantId, item.id);
        } catch (err) {
          deps.logger.warn({ err, planId: item.id, tenantId: item.tenantId }, '受理计划补派退款单失败');
        }
      }
      return { scanned: duePlans.length, accepted, rejectedBelowFloor, manualReview, failed };
    } finally {
      if (lockHandle) {
        await lockHandle.release().catch((err) => {
          deps.logger.warn({ err, traceId }, '预约退款回放任务释放系统锁异常');
        });
      }
    }
  }

  async function listLiveSegmentIds(tx: TenantTx, tenantId: TenantId, orderId: string) {
    const rows = await segRepo.listSegmentsByTenant(tx, tenantId);
    return rows.filter((s) => s.orderId === orderId && s.state !== 'REVOKED' && s.state !== 'COMPLETED');
  }

  /** 立即退款：有服务段时取消相交预约并重排，不再因后购订单直接拒绝 */
  async function applyImmediateSegmentRefundInTx(
    tx: TenantTx,
    tenantId: TenantId,
    input: { readonly orderId: string; readonly now: Date; readonly sourceKey: string },
  ) {
    const live = await listLiveSegmentIds(tx, tenantId, input.orderId);
    if (!live.length) return { handled: false as const };
    await cancelIntersectingScheduledPlans(tx, tenantId, live, input.sourceKey, input.now);
    const fresh = await listLiveSegmentIds(tx, tenantId, input.orderId);
    await revokeSegmentsAndRescheduleInTx(tx, tenantId, {
      revokedSegmentIds: fresh.map((s) => s.id),
      sourceKey: input.sourceKey,
      now: input.now,
    });
    return { handled: true as const };
  }

  async function pauseOrderSegmentsInTx(tx: TenantTx, tenantId: TenantId, orderId: string, sourceKey: string, now: Date) {
    const live = await listLiveSegmentIds(tx, tenantId, orderId);
    await pauseSegments(tx, tenantId, live, sourceKey, now);
  }

  /**
   * 渠道失败后的统一恢复（预约与立即退款共用）：解除暂停，顺延订阅终点和受波及的积分有效期，
   * 再把暂停期间被拦住的到期发放补一次。无关期限不动。
   */
  async function recoverPausedSegmentsInTx(
    tx: TenantTx,
    tenantId: TenantId,
    segments: readonly SubscriptionSegmentRow[],
    sourceKey: string,
    now: Date,
    currentPeriodEnd: Date,
  ): Promise<Array<() => Promise<void>>> {
    const resumed = await resumePausedSegments(tx, tenantId, segments, sourceKey, now);
    if (resumed.length === 0) return [];
    const nextEnd = extendedPeriodEnd(currentPeriodEnd, resumed);
    const sub = await deps.subStore.findByTenant(tx, tenantId);
    const shouldRestoreActive = sub && (sub.status === 'GRACE_PERIOD' || sub.status === 'FROZEN_READONLY');
    if (nextEnd || shouldRestoreActive) {
      await deps.subStore.updateSubscription(tx, tenantId, {
        ...(nextEnd ? { currentPeriodEnd: nextEnd } : {}),
        ...(shouldRestoreActive ? { status: 'ACTIVE', gracePeriodEnd: null, frozenAt: null } : {}),
      });
      await deps.entitlementSync.syncInTx(tx, tenantId, now);
    }
    // 先顺延已有积分桶与待发计划，再补发，避免补发出的桶被二次顺延
    for (const item of resumed) {
      if (item.extraMs <= 0) continue;
      await creditRepository.extendBucketsExpiryAfter(tx, tenantId, {
        sourceRefIds: [item.orderId], after: item.pausedAt, extraMs: item.extraMs,
      });
      await subscriptionRepository.extendPendingScheduleExpiryAfter(tx, tenantId, {
        sourceOrderIds: [item.orderId], after: item.pausedAt, now, extraMs: item.extraMs,
      });
    }
    return reissueSkippedGrantsOnce(deps, tx, tenantId, new Set(resumed.map((item) => item.orderId)), now);
  }

  /** 立即退款渠道失败：恢复暂停、顺延期限并补发一次，供失败钩子调用 */
  async function recoverOrderPauseInTx(
    tx: TenantTx, tenantId: TenantId, orderId: string, sourceKey: string, now: Date,
  ): Promise<() => Promise<void>> {
    const sub = await deps.subStore.ensureAndLockSubscription(tx, tenantId, now);
    const rows = await segRepo.listSegmentsByTenant(tx, tenantId);
    const grants = await recoverPausedSegmentsInTx(
      tx, tenantId, rows.filter((s) => s.orderId === orderId), sourceKey, now, sub.currentPeriodEnd,
    );
    return settleAfterCommits(grants);
  }

  async function resumeOrderPauseInTx(tx: TenantTx, tenantId: TenantId, orderId: string, sourceKey: string, now: Date) {
    const rows = await segRepo.listSegmentsByTenant(tx, tenantId);
    await resumePausedSegments(tx, tenantId, rows.filter((s) => s.orderId === orderId), sourceKey, now);
  }

  return {
    createScheduledRefundPlan,
    getRefundPlan,
    cancelRefundPlan,
    replayScheduledRefundPlan,
    dispatchAcceptedPlan,
    settlePlanRefundInTx,
    failPlanRefundInTx,
    replayDueScheduledRefundPlans,
    revokeSegmentsAndRescheduleInTx,
    listOrderSegments: async (tenantId: TenantId, orderId: string) => {
      const rows = await deps.subStore.runInTenantTx(tenantId, (tx) => listLiveSegmentIds(tx, tenantId, orderId));
      return rows.map((s) => ({
        id: s.id, planCode: s.planCode, state: s.state,
        startAt: s.startAt.toISOString(), endAt: s.endAt.toISOString(),
      }));
    },
    listLiveSegmentIds,
    applyImmediateSegmentRefundInTx,
    pauseOrderSegmentsInTx,
    resumeOrderPauseInTx,
    recoverOrderPauseInTx,
  };
}
