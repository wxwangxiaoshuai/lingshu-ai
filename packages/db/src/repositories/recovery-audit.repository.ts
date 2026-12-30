import {assetAttempts} from '../schema/assets.js';
import { and, asc, eq, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import type { TenantId } from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { connectorInvocationAudits } from '../schema/capability.js';
import { creditHolds, creditLedger } from '../schema/credit.js';
import { kbChunkVectors, kbDocuments, knowledgeBases } from '../schema/kb.js';
import { modelAsyncJobs } from '../schema/model-runtime.js';
import { wecomMomentsTasks, wecomWakeupDispatches } from '../schema/wecom-nurture.js';
import { wecomGroupBroadcastDispatches } from '../schema/wecom-sidebar-groups.js';
import { orders, refundOrders } from '../schema/order.js';
import { subscriptionCreditSchedules, subscriptionRefundRecords } from '../schema/billing.js';
import { refundPlans } from '../schema/subscription-segments.js';
import { tenantWhere } from '../tenant-scope.js';

export type RecoveryAnomalyKind =
  | 'PAYMENT_UNFULFILLED'
  | 'REFUND_UNRECOVERED'
  | 'TOOL_FAILED_NET_CHARGE'
  | 'SUCCESS_UNSETTLED'
  | 'HOLD_TIMEOUT'
  | 'KB_STALE_QUEUED'
  | 'KB_STALE_VECTORS'
  | 'MONTHLY_GRANT_OVERDUE'
  | 'REFUND_PLAN_MANUAL_REVIEW'
  | 'MODEL_ASYNC_DISPATCH_UNKNOWN'
  | 'MODEL_ASYNC_LATE_SUCCESS';

export interface DiscoveredAnomaly {
  readonly kind: RecoveryAnomalyKind;
  readonly tenantId: TenantId;
  readonly objectId: string;
  readonly evidenceRef: string;
  readonly observedAt: Date;
  readonly deadline: Date | null;
}

/**
 * 952 AC-34 / BR-19 七组全量对账只读扫描与单对象复核仓储：
 * - 跨租户枚举强制 PlatformTx 与 *Platform 后缀；
 * - 单对象复核强制 TenantTx 与显式 tenantId + tenantWhere。
 */
export const recoveryAuditRepository = {
  async scanSevenGroupsPlatform(
    tx: PlatformTx,
    now: Date,
    perGroupLimit = 100,
  ): Promise<readonly DiscoveredAnomaly[]> {
    const out: DiscoveredAnomaly[] = [];
    const twoMinAgo = new Date(now.getTime() - 120_000);
    const fiveMinAgo = new Date(now.getTime() - 300_000);

    // 1) 付款未履约：已付但履约非 FULFILLED，且未人工核清关闭
    const unfulfilledOrders = await tx
      .select({ id: orders.id, tenantId: orders.tenantId, paidAt: orders.paidAt, updatedAt: orders.updatedAt })
      .from(orders)
      .where(
        and(
          eq(orders.paymentStatus, 'PAID'),
          ne(orders.fulfillmentStatus, 'SUCCEEDED'),
          isNull(orders.resolvedAt),
          lt(orders.updatedAt, twoMinAgo),
        ),
      )
      .orderBy(asc(orders.paidAt))
      .limit(perGroupLimit);
    for (const r of unfulfilledOrders) {
      out.push({
        kind: 'PAYMENT_UNFULFILLED',
        tenantId: r.tenantId as TenantId,
        objectId: r.id,
        evidenceRef: `order:${r.id}:unfulfilled`,
        observedAt: r.paidAt ?? r.updatedAt,
        deadline: new Date((r.paidAt ?? r.updatedAt).getTime() + 3_600_000),
      });
    }

    // 2) 已退未回收：标准退订退款单已 SUCCEEDED 但商业回收非 ROLLED_BACK（排除折让 GOODWILL_ALLOWANCE）
    const unrecoveredRefunds = await tx
      .select({
        id: subscriptionRefundRecords.id,
        tenantId: subscriptionRefundRecords.tenantId,
        updatedAt: subscriptionRefundRecords.updatedAt,
      })
      .from(subscriptionRefundRecords)
      .innerJoin(
        refundOrders,
        and(
          eq(refundOrders.id, subscriptionRefundRecords.refundOrderId),
          eq(refundOrders.tenantId, subscriptionRefundRecords.tenantId),
        ),
      )
      .where(
        and(
          eq(refundOrders.status, 'SUCCEEDED'),
          eq(subscriptionRefundRecords.refundMode, 'STANDARD_REVOKE'),
          ne(subscriptionRefundRecords.rollbackStatus, 'ROLLED_BACK'),
          lt(subscriptionRefundRecords.updatedAt, twoMinAgo),
        ),
      )
      .orderBy(asc(subscriptionRefundRecords.updatedAt))
      .limit(perGroupLimit);
    for (const r of unrecoveredRefunds) {
      out.push({
        kind: 'REFUND_UNRECOVERED',
        tenantId: r.tenantId as TenantId,
        objectId: r.id,
        evidenceRef: `srf:${r.id}:unrecovered`,
        observedAt: r.updatedAt,
        deadline: new Date(r.updatedAt.getTime() + 3_600_000),
      });
    }

    // 3) 工具明确失败但仍有净扣分：以流水 CONSUME+REFUND 为准，不信审计表里写死的 0
    const failedNetCharges = await tx
      .select({
        id: connectorInvocationAudits.id,
        tenantId: connectorInvocationAudits.tenantId,
        createdAt: connectorInvocationAudits.createdAt,
      })
      .from(connectorInvocationAudits)
      .where(
        and(
          eq(connectorInvocationAudits.status, 'FAILED'),
          isNotNull(connectorInvocationAudits.toolCallId),
          sql`exists (
            select 1 from credit_ledger c
            where c.tenant_id = ${connectorInvocationAudits.tenantId}
              and c.entry_type = 'CONSUME'
              and c.idempotency_key like ('tool_commit:%:' || ${connectorInvocationAudits.toolCallId})
              and c.delta_points + coalesce((
                select sum(r.delta_points) from credit_ledger r
                where r.tenant_id = c.tenant_id and r.related_ledger_id = c.id and r.entry_type = 'REFUND'
              ), 0) < 0
          )`,
        ),
      )
      .orderBy(asc(connectorInvocationAudits.createdAt))
      .limit(perGroupLimit);
    for (const r of failedNetCharges) {
      out.push({
        kind: 'TOOL_FAILED_NET_CHARGE',
        tenantId: r.tenantId as TenantId,
        objectId: r.id,
        evidenceRef: `tool_audit:${r.id}:net_charge`,
        observedAt: r.createdAt,
        deadline: new Date(r.createdAt.getTime() + 1_800_000),
      });
    }

    // 4) 成功未结算：已发布 READY 文档仍挂着未结 activeHoldId
    const unsettledDocs = await tx
      .select({ id: kbDocuments.id, tenantId: kbDocuments.tenantId, updatedAt: kbDocuments.updatedAt })
      .from(kbDocuments)
      .where(
        and(
          eq(kbDocuments.status, 'READY'),
          isNotNull(kbDocuments.activeHoldId),
          lt(kbDocuments.updatedAt, fiveMinAgo),
        ),
      )
      .orderBy(asc(kbDocuments.updatedAt))
      .limit(perGroupLimit);
    for (const r of unsettledDocs) {
      out.push({
        kind: 'SUCCESS_UNSETTLED',
        tenantId: r.tenantId as TenantId,
        objectId: r.id,
        evidenceRef: `kb_doc:${r.id}:unsettled`,
        observedAt: r.updatedAt,
        deadline: new Date(r.updatedAt.getTime() + 3_600_000),
      });
    }
    const unsettledHolds = await tx.select({
      id: creditHolds.id, tenantId: creditHolds.tenantId, updatedAt: creditHolds.updatedAt,
    }).from(creditHolds).where(and(
      eq(creditHolds.status, 'HELD'),
      lt(creditHolds.updatedAt, fiveMinAgo),
      sql`(${creditHolds.meta} ? 'kbMetering' or (${creditHolds.meta} -> 'pendingFee') ? 'evidence')`,
    )).orderBy(asc(creditHolds.updatedAt)).limit(perGroupLimit);
    for (const r of unsettledHolds) {
      out.push({
        kind: 'SUCCESS_UNSETTLED',
        tenantId: r.tenantId as TenantId,
        objectId: r.id,
        evidenceRef: `hold:${r.id}:unsettled`,
        observedAt: r.updatedAt,
        deadline: new Date(r.updatedAt.getTime() + 3_600_000),
      });
    }

    // 5) 冻结超时（含待核截止已到仍 HELD）
    const overdueHolds = await tx
      .select({ id: creditHolds.id, tenantId: creditHolds.tenantId, expiresAt: creditHolds.expiresAt })
      .from(creditHolds)
      .where(and(eq(creditHolds.status, 'HELD'), lt(creditHolds.expiresAt, twoMinAgo)))
      .orderBy(asc(creditHolds.expiresAt))
      .limit(perGroupLimit);
    for (const r of overdueHolds) {
      out.push({
        kind: 'HOLD_TIMEOUT',
        tenantId: r.tenantId as TenantId,
        objectId: r.id,
        evidenceRef: `hold:${r.id}:timeout`,
        observedAt: r.expiresAt,
        deadline: new Date(r.expiresAt.getTime() + 3_600_000),
      });
    }

    // 6a) 文档排队超时（含漏投）
    const staleQueuedDocs = await tx
      .select({ id: kbDocuments.id, tenantId: kbDocuments.tenantId, updatedAt: kbDocuments.updatedAt })
      .from(kbDocuments)
      .where(and(eq(kbDocuments.status, 'QUEUED'), isNull(kbDocuments.deletedAt), lt(kbDocuments.updatedAt, fiveMinAgo)))
      .orderBy(asc(kbDocuments.updatedAt))
      .limit(perGroupLimit);
    for (const r of staleQueuedDocs) {
      out.push({
        kind: 'KB_STALE_QUEUED',
        tenantId: r.tenantId as TenantId,
        objectId: r.id,
        evidenceRef: `kb_doc:${r.id}:stale_queued`,
        observedAt: r.updatedAt,
        deadline: new Date(r.updatedAt.getTime() + 3_600_000),
      });
    }

    // 6b) 待清理退役索引或已删库向量（与排队文档分列）
    const staleVectorKbs = await tx
      .selectDistinct({ kbId: kbChunkVectors.kbId, tenantId: kbChunkVectors.tenantId })
      .from(kbChunkVectors)
      .innerJoin(
        knowledgeBases,
        and(eq(knowledgeBases.id, kbChunkVectors.kbId), eq(knowledgeBases.tenantId, kbChunkVectors.tenantId)),
      )
      .where(
        sql`${knowledgeBases.deletedAt} IS NOT NULL OR ${kbChunkVectors.indexVersion} < ${knowledgeBases.activeIndexVersion}`,
      )
      .limit(perGroupLimit);
    for (const r of staleVectorKbs) {
      out.push({
        kind: 'KB_STALE_VECTORS',
        tenantId: r.tenantId as TenantId,
        objectId: r.kbId,
        evidenceRef: `kb:${r.kbId}:stale_vectors`,
        observedAt: now,
        deadline: new Date(now.getTime() + 7_200_000),
      });
    }

    // 7) 月赠逾期：到期未发且未取消的发分计划
    const overdueGrants = await tx
      .select({
        id: subscriptionCreditSchedules.id,
        tenantId: subscriptionCreditSchedules.tenantId,
        scheduledAt: subscriptionCreditSchedules.scheduledAt,
      })
      .from(subscriptionCreditSchedules)
      .where(
        and(
          eq(subscriptionCreditSchedules.status, 'PENDING'),
          lt(subscriptionCreditSchedules.scheduledAt, fiveMinAgo),
        ),
      )
      .orderBy(asc(subscriptionCreditSchedules.scheduledAt))
      .limit(perGroupLimit);
    for (const r of overdueGrants) {
      out.push({
        kind: 'MONTHLY_GRANT_OVERDUE',
        tenantId: r.tenantId as TenantId,
        objectId: r.id,
        evidenceRef: `sgs:${r.id}:overdue`,
        observedAt: r.scheduledAt,
        deadline: new Date(r.scheduledAt.getTime() + 3_600_000),
      });
    }

    // 9) 预约/联合退款转人工：服务段可能仍暂停、已退款留在账上，必须有人拆分处理（AC-34 / AC-41）
    const manualPlans = await tx
      .select({ id: refundPlans.id, tenantId: refundPlans.tenantId, updatedAt: refundPlans.updatedAt })
      .from(refundPlans)
      .where(and(eq(refundPlans.status, 'MANUAL_REVIEW'), lt(refundPlans.updatedAt, twoMinAgo)))
      .orderBy(asc(refundPlans.updatedAt))
      .limit(perGroupLimit);
    for (const r of manualPlans) {
      out.push({
        kind: 'REFUND_PLAN_MANUAL_REVIEW',
        tenantId: r.tenantId as TenantId,
        objectId: r.id,
        evidenceRef: `rfp:${r.id}:manual_review`,
        observedAt: r.updatedAt,
        deadline: new Date(r.updatedAt.getTime() + 3_600_000),
      });
    }

    // 10) 937：异步模型派发未知/滞留（命中稀疏部分索引 idx_majob_recovery_pending）
    const unknownDispatches = await tx
      .select({ id: modelAsyncJobs.id, tenantId: modelAsyncJobs.tenantId, updatedAt: modelAsyncJobs.updatedAt })
      .from(modelAsyncJobs)
      .where(
        and(
          sql`${modelAsyncJobs.status} IN ('PENDING', 'RUNNING', 'TIMEOUT')`,
          sql`(${modelAsyncJobs.dispatchState} IS NULL OR ${modelAsyncJobs.dispatchState}->>'phase' IN ('SENDING', 'UNKNOWN'))`,
          sql`${modelAsyncJobs.dispatchState}->'manualResolution' IS NULL`,
          sql`(${modelAsyncJobs.status} = 'TIMEOUT' OR ${modelAsyncJobs.updatedAt} < ${twoMinAgo})`,
        ),
      )
      .orderBy(asc(modelAsyncJobs.updatedAt))
      .limit(perGroupLimit);
    for (const r of unknownDispatches) {
      out.push({
        kind: 'MODEL_ASYNC_DISPATCH_UNKNOWN',
        tenantId: r.tenantId as TenantId,
        objectId: r.id,
        evidenceRef: `majob:${r.id}:dispatch_unknown`,
        observedAt: r.updatedAt,
        deadline: new Date(r.updatedAt.getTime() + 3_600_000),
      });
    }

    // 11) 937：异步模型 TIMEOUT 后迟到成功证据（命中稀疏部分索引 idx_majob_recovery_pending）
    const lateSuccesses = await tx
      .select({
        id: modelAsyncJobs.id,
        tenantId: modelAsyncJobs.tenantId,
        vendorTaskId: modelAsyncJobs.vendorTaskId,
        updatedAt: modelAsyncJobs.updatedAt,
      })
      .from(modelAsyncJobs)
      .where(
        and(
          eq(modelAsyncJobs.status, 'TIMEOUT'),
          sql`${modelAsyncJobs.dispatchState}->'lateOutcome'->>'upstreamStatus' = 'SUCCEEDED'`,
          sql`${modelAsyncJobs.dispatchState}->'manualResolution' IS NULL`,
        ),
      )
      .orderBy(asc(modelAsyncJobs.updatedAt))
      .limit(perGroupLimit);
    for (const r of lateSuccesses) {
      out.push({
        kind: 'MODEL_ASYNC_LATE_SUCCESS',
        tenantId: r.tenantId as TenantId,
        objectId: r.id,
        evidenceRef: `majob:${r.id}:late_success:${r.vendorTaskId ?? 'none'}`,
        observedAt: r.updatedAt,
        deadline: new Date(r.updatedAt.getTime() + 3_600_000),
      });
    }

    return out;
  },

  /**
   * 902 运维健康巡检：跨租户只读统计已超期仍滞留 HELD 状态的积分预冻结数。
   * 严格使用 PlatformTx 与 *Platform 命名以遵守多租户静态门禁 T1/T2。
   */
  async countOverdueCreditHoldsPlatform(tx: PlatformTx, expiresBefore: Date): Promise<number> {
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(creditHolds)
      .where(and(eq(creditHolds.status, 'HELD'), lt(creditHolds.expiresAt, expiresBefore)));
    return row?.count ?? 0;
  },

  /** 复核消费者重读真实领域凭据，判断异常是否仍然存在；返回 false 才允许关闭案件 */
  async isAnomalyStillPresent(
    tx: TenantTx,
    tenantId: TenantId,
    kind: string,
    objectId: string,
  ): Promise<boolean> {
    if(kind==='ASSET_UNDERSTANDING'){
      const [row]=await tx.select({endedAt:assetAttempts.endedAt}).from(assetAttempts)
        .where(tenantWhere(assetAttempts,tenantId,eq(assetAttempts.id,objectId)));
      return !row||row.endedAt===null;
    }
    if (kind === 'PAYMENT_UNFULFILLED') {
      const [row] = await tx
        .select({ paymentStatus: orders.paymentStatus, fulfillmentStatus: orders.fulfillmentStatus, resolvedAt: orders.resolvedAt })
        .from(orders)
        .where(tenantWhere(orders, tenantId, eq(orders.id, objectId)));
      return Boolean(row && row.paymentStatus === 'PAID' && row.fulfillmentStatus !== 'SUCCEEDED' && !row.resolvedAt);
    }
    if (kind === 'REFUND_PLAN_MANUAL_REVIEW') {
      const [row] = await tx.select({ status: refundPlans.status }).from(refundPlans)
        .where(tenantWhere(refundPlans, tenantId, eq(refundPlans.id, objectId)));
      return Boolean(row && row.status === 'MANUAL_REVIEW');
    }
    if (kind === 'REFUND_UNRECOVERED') {
      const [row] = await tx
        .select({ rollbackStatus: subscriptionRefundRecords.rollbackStatus, refundMode: subscriptionRefundRecords.refundMode })
        .from(subscriptionRefundRecords)
        .where(tenantWhere(subscriptionRefundRecords, tenantId, eq(subscriptionRefundRecords.id, objectId)));
      return Boolean(row && row.refundMode === 'STANDARD_REVOKE' && row.rollbackStatus !== 'ROLLED_BACK');
    }
    if (kind === 'SUCCESS_UNSETTLED') {
      const [row] = await tx
        .select({ status: kbDocuments.status, activeHoldId: kbDocuments.activeHoldId })
        .from(kbDocuments)
        .where(tenantWhere(kbDocuments, tenantId, eq(kbDocuments.id, objectId)));
      if (row) return row.status === 'READY' && row.activeHoldId !== null;
      const [hold] = await tx.select({ status: creditHolds.status, meta: creditHolds.meta }).from(creditHolds)
        .where(tenantWhere(creditHolds, tenantId, eq(creditHolds.id, objectId)));
      const meta = (hold?.meta ?? {}) as { kbMetering?: unknown; pendingFee?: { evidence?: unknown } };
      return Boolean(hold && hold.status === 'HELD' && (meta.kbMetering || meta.pendingFee?.evidence));
    }
    if (kind === 'TOOL_FAILED_NET_CHARGE') {
      const [audit] = await tx.select({
        status: connectorInvocationAudits.status, toolCallId: connectorInvocationAudits.toolCallId,
      }).from(connectorInvocationAudits).where(tenantWhere(
        connectorInvocationAudits, tenantId, eq(connectorInvocationAudits.id, objectId),
      ));
      if (!audit || audit.status !== 'FAILED' || !audit.toolCallId) return false;
      const [net] = await tx.select({
        delta: sql<number>`coalesce(sum(${creditLedger.deltaPoints}), 0)`,
      }).from(creditLedger).where(and(
        eq(creditLedger.tenantId, tenantId),
        sql`(
          (${creditLedger.entryType} = 'CONSUME' and ${creditLedger.idempotencyKey} like ${'tool_commit:%:' + audit.toolCallId})
          or (${creditLedger.entryType} = 'REFUND' and ${creditLedger.relatedLedgerId} in (
            select id from credit_ledger where tenant_id = ${tenantId} and entry_type = 'CONSUME'
              and idempotency_key like ${'tool_commit:%:' + audit.toolCallId}
          ))
        )`,
      ));
      return Number(net?.delta ?? 0) < 0;
    }
    if (kind === 'HOLD_TIMEOUT') {
      const [row] = await tx
        .select({ status: creditHolds.status })
        .from(creditHolds)
        .where(tenantWhere(creditHolds, tenantId, eq(creditHolds.id, objectId)));
      return Boolean(row && row.status === 'HELD');
    }
    if (kind === 'KB_STALE_QUEUED') {
      const [row] = await tx
        .select({ status: kbDocuments.status, deletedAt: kbDocuments.deletedAt })
        .from(kbDocuments)
        .where(tenantWhere(kbDocuments, tenantId, eq(kbDocuments.id, objectId)));
      return Boolean(row && row.status === 'QUEUED' && row.deletedAt === null);
    }
    if (kind === 'KB_STALE_VECTORS') {
      const [kb] = await tx
        .select({ activeIndexVersion: knowledgeBases.activeIndexVersion, deletedAt: knowledgeBases.deletedAt })
        .from(knowledgeBases)
        .where(tenantWhere(knowledgeBases, tenantId, eq(knowledgeBases.id, objectId)));
      if (!kb) return false;
      const rows = await tx
        .select({ id: kbChunkVectors.id })
        .from(kbChunkVectors)
        .where(
          tenantWhere(
            kbChunkVectors,
            tenantId,
            eq(kbChunkVectors.kbId, objectId),
            kb.deletedAt ? sql`true` : lt(kbChunkVectors.indexVersion, kb.activeIndexVersion),
          ),
        )
        .limit(1);
      return rows.length > 0;
    }
    if (kind === 'MONTHLY_GRANT_OVERDUE') {
      const [row] = await tx
        .select({ status: subscriptionCreditSchedules.status })
        .from(subscriptionCreditSchedules)
        .where(tenantWhere(subscriptionCreditSchedules, tenantId, eq(subscriptionCreditSchedules.id, objectId)));
      return Boolean(row && row.status === 'PENDING');
    }
    if (kind === 'MODEL_ASYNC_DISPATCH_UNKNOWN') {
      const [row] = await tx
        .select({ status: modelAsyncJobs.status, dispatchState: modelAsyncJobs.dispatchState })
        .from(modelAsyncJobs)
        .where(tenantWhere(modelAsyncJobs, tenantId, eq(modelAsyncJobs.id, objectId)));
      if (!row) return false;
      const ds = row.dispatchState;
      if (ds?.manualResolution) return false;
      return (
        ['PENDING', 'RUNNING', 'TIMEOUT'].includes(row.status) &&
        (!ds || ds.phase === 'SENDING' || ds.phase === 'UNKNOWN')
      );
    }
    if (kind === 'MODEL_ASYNC_LATE_SUCCESS') {
      const [row] = await tx
        .select({ status: modelAsyncJobs.status, dispatchState: modelAsyncJobs.dispatchState })
        .from(modelAsyncJobs)
        .where(tenantWhere(modelAsyncJobs, tenantId, eq(modelAsyncJobs.id, objectId)));
      if (!row) return false;
      const ds = row.dispatchState;
      return Boolean(
        row.status === 'TIMEOUT' &&
          ds?.lateOutcome?.upstreamStatus === 'SUCCEEDED' &&
          !ds.manualResolution,
      );
    }
    if (kind === 'WECOM_WAKEUP_DISPATCH_UNKNOWN') {
      const [row] = await tx
        .select({ dispatchStatus: wecomWakeupDispatches.dispatchStatus })
        .from(wecomWakeupDispatches)
        .where(tenantWhere(wecomWakeupDispatches, tenantId, eq(wecomWakeupDispatches.id, objectId as never)));
      return Boolean(row && row.dispatchStatus === 'UNKNOWN');
    }
    if (kind === 'WECOM_MOMENTS_DISPATCH_UNKNOWN') {
      const [row] = await tx
        .select({ status: wecomMomentsTasks.status })
        .from(wecomMomentsTasks)
        .where(tenantWhere(wecomMomentsTasks, tenantId, eq(wecomMomentsTasks.id, objectId as never)));
      return Boolean(row && row.status === 'UNKNOWN');
    }
    if (kind === 'WECOM_GROUP_BROADCAST_DISPATCH_UNKNOWN') {
      const [row] = await tx
        .select({ dispatchStatus: wecomGroupBroadcastDispatches.dispatchStatus })
        .from(wecomGroupBroadcastDispatches)
        .where(
          tenantWhere(
            wecomGroupBroadcastDispatches,
            tenantId,
            eq(wecomGroupBroadcastDispatches.id, objectId as never),
          ),
        );
      return Boolean(row && row.dispatchStatus === 'UNKNOWN');
    }
    // 其余人工核查类（如 TOOL_FAILED_NET_CHARGE）默认不自动放行关闭，需明确冲正凭据后另行核销
    return true;
  },
};
