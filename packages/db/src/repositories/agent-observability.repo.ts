import { and, desc, eq, gte, isNotNull, lt, sql, type SQL } from 'drizzle-orm';
import type { StoreId, TenantId } from '@lingshu/shared';
import type { PlatformTx } from '../client.js';
import { agentRuns, hitlApprovals } from '../schema/agent.js';
import { agentLedgerEntries } from '../schema/agent-durable.js';

export type ObservabilityGranularity = 'hour' | 'day';

export interface AgentObservabilityQueryFilter {
  readonly from: Date;
  readonly to: Date;
  readonly granularity: ObservabilityGranularity;
  readonly tenantId?: TenantId;
  readonly agentCode?: string;
  readonly presetVersion?: number;
  readonly storeId?: StoreId;
}

export interface AgentObservabilitySummary {
  readonly totalRuns: number;
  readonly completedRuns: number;
  readonly userAbortedRuns: number;
  readonly adminKilledRuns: number;
  readonly abortBeforeFirstToken: number;
  readonly abortDuringStreaming: number;
  readonly abortDuringTool: number;
  readonly clientDisconnectedRuns: number;
  readonly ttftP50Ms: number;
  readonly ttftP95Ms: number;
  readonly durationP50Ms: number;
  readonly durationP95Ms: number;
  readonly totalSteps: number;
  /** 平均步数 * 100（整数定点数，保留 2 位小数精度） */
  readonly avgStepsX100: number;
  readonly totalToolCalls: number;
  readonly totalToolSuccesses: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly totalCacheHitTokens: number;
  readonly totalConsumedCredits: number;
  readonly totalWastedCredits: number;
  readonly totalApprovals: number;
  readonly approvedCount: number;
  readonly approvedWithEditsCount: number;
  readonly rejectedCount: number;
  readonly expiredCount: number;
  readonly avgEditDistanceBps: number;
}

export interface AgentObservabilitySeriesPoint {
  readonly bucketAt: string;
  readonly totalRuns: number;
  readonly completedRuns: number;
  readonly abortedRuns: number;
  readonly ttftP95Ms: number;
  readonly consumedCredits: number;
  readonly wastedCredits: number;
  readonly totalApprovals: number;
  readonly approvedCount: number;
  readonly approvedWithEditsCount: number;
  readonly rejectedCount: number;
  readonly expiredCount: number;
}

function buildRunFilters(filter: AgentObservabilityQueryFilter): SQL[] {
  const conds: SQL[] = [gte(agentRuns.createdAt, filter.from), lt(agentRuns.createdAt, filter.to)];
  if (filter.tenantId) conds.push(eq(agentRuns.tenantId, filter.tenantId));
  if (filter.agentCode) conds.push(eq(agentRuns.agentCode, filter.agentCode));
  if (filter.presetVersion !== undefined) conds.push(eq(agentRuns.presetVersion, filter.presetVersion));
  if (filter.storeId) conds.push(eq(agentRuns.storeId, filter.storeId));
  return conds;
}

function buildApprovalFilters(filter: AgentObservabilityQueryFilter): SQL[] {
  const conds: SQL[] = [gte(hitlApprovals.createdAt, filter.from), lt(hitlApprovals.createdAt, filter.to)];
  if (filter.tenantId) conds.push(eq(hitlApprovals.tenantId, filter.tenantId));
  if (filter.agentCode) conds.push(eq(hitlApprovals.agentCode, filter.agentCode));
  if (filter.storeId) conds.push(eq(hitlApprovals.storeId, filter.storeId));
  return conds;
}

function toIsoBucket(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  return new Date(String(val)).toISOString();
}

export interface AgentAnomalyRankItem {
  readonly agentCode: string;
  readonly totalRuns: number;
  readonly failedOrAbortedRuns: number;
  readonly errorRateBps: number;
  readonly wastedCredits: number;
}

export interface ToolAnomalyRankItem {
  readonly toolName: string;
  readonly totalCalls: number;
  readonly failedCalls: number;
  readonly failureRateBps: number;
}

export interface AgentObservabilityTopAnomalies {
  readonly agents: readonly AgentAnomalyRankItem[];
  readonly tools: readonly ToolAnomalyRankItem[];
}

/** 平台级 4 维观测实时聚合仓储（无大表 JOIN，走复合索引，全部 *Platform + PlatformTx） */
export const agentObservabilityRepository = {
  async queryObservabilityPlatform(
    tx: PlatformTx,
    filter: AgentObservabilityQueryFilter,
  ): Promise<{
    readonly summary: AgentObservabilitySummary;
    readonly series: readonly AgentObservabilitySeriesPoint[];
    readonly topAnomalies: AgentObservabilityTopAnomalies;
  }> {
    const gran = filter.granularity === 'hour' ? 'hour' : 'day';
    const runWhere = and(...buildRunFilters(filter));
    const approvalWhere = and(...buildApprovalFilters(filter));

    // 查询 1：agent_runs 4 维总览聚合
    const [runSummary] = await tx
      .select({
        totalRuns: sql<number>`COUNT(*)::int`,
        completedRuns: sql<number>`COUNT(*) FILTER (WHERE ${agentRuns.turnEndReason} = 'COMPLETED')::int`,
        userAbortedRuns: sql<number>`COUNT(*) FILTER (WHERE ${agentRuns.turnEndReason} = 'USER_ABORTED')::int`,
        adminKilledRuns: sql<number>`COUNT(*) FILTER (WHERE ${agentRuns.turnEndReason} = 'ADMIN_KILLED')::int`,
        abortBeforeFirstToken: sql<number>`COUNT(*) FILTER (WHERE ${agentRuns.abortTiming} = 'BEFORE_FIRST_TOKEN')::int`,
        abortDuringStreaming: sql<number>`COUNT(*) FILTER (WHERE ${agentRuns.abortTiming} = 'DURING_STREAMING')::int`,
        abortDuringTool: sql<number>`COUNT(*) FILTER (WHERE ${agentRuns.abortTiming} = 'DURING_TOOL')::int`,
        clientDisconnectedRuns: sql<number>`COUNT(*) FILTER (WHERE ${agentRuns.clientDisconnected} = TRUE)::int`,
        ttftP50Ms: sql<number>`COALESCE(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ${agentRuns.ttftMs}), 0)::int`,
        ttftP95Ms: sql<number>`COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY ${agentRuns.ttftMs}), 0)::int`,
        durationP50Ms: sql<number>`COALESCE(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ${agentRuns.totalDurationMs}), 0)::int`,
        durationP95Ms: sql<number>`COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY ${agentRuns.totalDurationMs}), 0)::int`,
        totalSteps: sql<number>`COALESCE(SUM(${agentRuns.stepCount}), 0)::int`,
        avgStepsX100: sql<number>`COALESCE(ROUND(AVG(${agentRuns.stepCount}) * 100), 0)::int`,
        totalToolCalls: sql<number>`COALESCE(SUM(${agentRuns.toolCallCount}), 0)::int`,
        totalToolSuccesses: sql<number>`COALESCE(SUM(${agentRuns.toolSuccessCount}), 0)::int`,
        totalInputTokens: sql<number>`COALESCE(SUM(${agentRuns.inputTokens}), 0)::int`,
        totalOutputTokens: sql<number>`COALESCE(SUM(${agentRuns.outputTokens}), 0)::int`,
        totalCacheHitTokens: sql<number>`COALESCE(SUM(${agentRuns.cacheHitTokens}), 0)::int`,
        totalConsumedCredits: sql<number>`COALESCE(SUM(${agentRuns.consumedCredits}), 0)::int`,
        totalWastedCredits: sql<number>`COALESCE(SUM(${agentRuns.wastedCredits}), 0)::int`,
      })
      .from(agentRuns)
      .where(runWhere);

    // 查询 2：hitl_approvals 质量与 HITL 维总览聚合
    const [approvalSummary] = await tx
      .select({
        totalApprovals: sql<number>`COUNT(*)::int`,
        approvedCount: sql<number>`COUNT(*) FILTER (WHERE ${hitlApprovals.status} = 'APPROVED')::int`,
        approvedWithEditsCount: sql<number>`COUNT(*) FILTER (WHERE ${hitlApprovals.status} = 'APPROVED_WITH_EDITS')::int`,
        rejectedCount: sql<number>`COUNT(*) FILTER (WHERE ${hitlApprovals.status} = 'REJECTED')::int`,
        expiredCount: sql<number>`COUNT(*) FILTER (WHERE ${hitlApprovals.status} = 'EXPIRED')::int`,
        avgEditDistanceBps: sql<number>`COALESCE(AVG(${hitlApprovals.editDistanceBps}) FILTER (WHERE ${hitlApprovals.status} = 'APPROVED_WITH_EDITS'), 0)::int`,
      })
      .from(hitlApprovals)
      .where(approvalWhere);

    // 查询 3 & 4：按 Asia/Shanghai 时区按 hour/day 分桶趋势序列（严格白名单字面量，避免 PG 把重复参数视为不同 GROUP BY 表达式）
    const granLiteral = gran === 'hour' ? sql.raw("'hour'") : sql.raw("'day'");
    const runBucketExpr = sql`(date_trunc(${granLiteral}, ${agentRuns.createdAt} AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai')`;
    const runSeries = await tx
      .select({
        bucketAt: runBucketExpr,
        totalRuns: sql<number>`COUNT(*)::int`,
        completedRuns: sql<number>`COUNT(*) FILTER (WHERE ${agentRuns.turnEndReason} = 'COMPLETED')::int`,
        abortedRuns: sql<number>`COUNT(*) FILTER (WHERE ${agentRuns.turnEndReason} IN ('USER_ABORTED', 'ADMIN_KILLED'))::int`,
        ttftP95Ms: sql<number>`COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY ${agentRuns.ttftMs}), 0)::int`,
        consumedCredits: sql<number>`COALESCE(SUM(${agentRuns.consumedCredits}), 0)::int`,
        wastedCredits: sql<number>`COALESCE(SUM(${agentRuns.wastedCredits}), 0)::int`,
      })
      .from(agentRuns)
      .where(runWhere)
      .groupBy(runBucketExpr)
      .orderBy(runBucketExpr);

    const approvalBucketExpr = sql`(date_trunc(${granLiteral}, ${hitlApprovals.createdAt} AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai')`;
    const approvalSeries = await tx
      .select({
        bucketAt: approvalBucketExpr,
        totalApprovals: sql<number>`COUNT(*)::int`,
        approvedCount: sql<number>`COUNT(*) FILTER (WHERE ${hitlApprovals.status} = 'APPROVED')::int`,
        approvedWithEditsCount: sql<number>`COUNT(*) FILTER (WHERE ${hitlApprovals.status} = 'APPROVED_WITH_EDITS')::int`,
        rejectedCount: sql<number>`COUNT(*) FILTER (WHERE ${hitlApprovals.status} = 'REJECTED')::int`,
        expiredCount: sql<number>`COUNT(*) FILTER (WHERE ${hitlApprovals.status} = 'EXPIRED')::int`,
      })
      .from(hitlApprovals)
      .where(approvalWhere)
      .groupBy(approvalBucketExpr)
      .orderBy(approvalBucketExpr);

    const mergedMap = new Map<string, AgentObservabilitySeriesPoint>();
    for (const r of runSeries) {
      const bucketAt = toIsoBucket(r.bucketAt);
      mergedMap.set(bucketAt, {
        bucketAt,
        totalRuns: Number(r.totalRuns ?? 0),
        completedRuns: Number(r.completedRuns ?? 0),
        abortedRuns: Number(r.abortedRuns ?? 0),
        ttftP95Ms: Number(r.ttftP95Ms ?? 0),
        consumedCredits: Number(r.consumedCredits ?? 0),
        wastedCredits: Number(r.wastedCredits ?? 0),
        totalApprovals: 0,
        approvedCount: 0,
        approvedWithEditsCount: 0,
        rejectedCount: 0,
        expiredCount: 0,
      });
    }
    for (const a of approvalSeries) {
      const bucketAt = toIsoBucket(a.bucketAt);
      const prev = mergedMap.get(bucketAt);
      mergedMap.set(bucketAt, {
        bucketAt,
        totalRuns: prev?.totalRuns ?? 0,
        completedRuns: prev?.completedRuns ?? 0,
        abortedRuns: prev?.abortedRuns ?? 0,
        ttftP95Ms: prev?.ttftP95Ms ?? 0,
        consumedCredits: prev?.consumedCredits ?? 0,
        wastedCredits: prev?.wastedCredits ?? 0,
        totalApprovals: Number(a.totalApprovals ?? 0),
        approvedCount: Number(a.approvedCount ?? 0),
        approvedWithEditsCount: Number(a.approvedWithEditsCount ?? 0),
        rejectedCount: Number(a.rejectedCount ?? 0),
        expiredCount: Number(a.expiredCount ?? 0),
      });
    }

    const series = [...mergedMap.values()].sort((a, b) => a.bucketAt.localeCompare(b.bucketAt));

    // 查询 5：异常数字员工 Top 10（按失败/中止次数降序）
    const agentAnomalyRows = await tx
      .select({
        agentCode: agentRuns.agentCode,
        totalRuns: sql<number>`COUNT(*)::int`,
        failedOrAbortedRuns: sql<number>`COUNT(*) FILTER (WHERE ${agentRuns.turnEndReason} IS DISTINCT FROM 'COMPLETED')::int`,
        wastedCredits: sql<number>`COALESCE(SUM(${agentRuns.wastedCredits}), 0)::int`,
      })
      .from(agentRuns)
      .where(runWhere)
      .groupBy(agentRuns.agentCode)
      .orderBy(desc(sql`COUNT(*) FILTER (WHERE ${agentRuns.turnEndReason} IS DISTINCT FROM 'COMPLETED')`))
      .limit(10);

    // 查询 6：异常工具 Top 10（按失败/异常核实次数降序）
    const ledgerConds: SQL[] = [
      gte(agentLedgerEntries.createdAt, filter.from),
      lt(agentLedgerEntries.createdAt, filter.to),
      eq(agentLedgerEntries.entryKind, 'TOOL_CALL'),
      isNotNull(agentLedgerEntries.toolName),
    ];
    if (filter.tenantId) ledgerConds.push(eq(agentLedgerEntries.tenantId, filter.tenantId));
    const toolAnomalyRows = await tx
      .select({
        toolName: agentLedgerEntries.toolName,
        totalCalls: sql<number>`COUNT(*)::int`,
        failedCalls: sql<number>`COUNT(*) FILTER (WHERE ${agentLedgerEntries.status} IN ('FAILED', 'NEEDS_RECONCILE'))::int`,
      })
      .from(agentLedgerEntries)
      .where(and(...ledgerConds))
      .groupBy(agentLedgerEntries.toolName)
      .orderBy(desc(sql`COUNT(*) FILTER (WHERE ${agentLedgerEntries.status} IN ('FAILED', 'NEEDS_RECONCILE'))`))
      .limit(10);

    const topAnomalies: AgentObservabilityTopAnomalies = {
      agents: agentAnomalyRows
        .filter((r) => Number(r.failedOrAbortedRuns ?? 0) > 0)
        .map((r) => {
          const total = Number(r.totalRuns ?? 0);
          const failed = Number(r.failedOrAbortedRuns ?? 0);
          return {
            agentCode: r.agentCode,
            totalRuns: total,
            failedOrAbortedRuns: failed,
            errorRateBps: total > 0 ? Math.round((failed * 10_000) / total) : 0,
            wastedCredits: Number(r.wastedCredits ?? 0),
          };
        }),
      tools: toolAnomalyRows
        .filter((r) => Boolean(r.toolName) && Number(r.failedCalls ?? 0) > 0)
        .map((r) => {
          const total = Number(r.totalCalls ?? 0);
          const failed = Number(r.failedCalls ?? 0);
          return {
            toolName: r.toolName!,
            totalCalls: total,
            failedCalls: failed,
            failureRateBps: total > 0 ? Math.round((failed * 10_000) / total) : 0,
          };
        }),
    };

    return {
      summary: {
        totalRuns: Number(runSummary?.totalRuns ?? 0),
        completedRuns: Number(runSummary?.completedRuns ?? 0),
        userAbortedRuns: Number(runSummary?.userAbortedRuns ?? 0),
        adminKilledRuns: Number(runSummary?.adminKilledRuns ?? 0),
        abortBeforeFirstToken: Number(runSummary?.abortBeforeFirstToken ?? 0),
        abortDuringStreaming: Number(runSummary?.abortDuringStreaming ?? 0),
        abortDuringTool: Number(runSummary?.abortDuringTool ?? 0),
        clientDisconnectedRuns: Number(runSummary?.clientDisconnectedRuns ?? 0),
        ttftP50Ms: Number(runSummary?.ttftP50Ms ?? 0),
        ttftP95Ms: Number(runSummary?.ttftP95Ms ?? 0),
        durationP50Ms: Number(runSummary?.durationP50Ms ?? 0),
        durationP95Ms: Number(runSummary?.durationP95Ms ?? 0),
        totalSteps: Number(runSummary?.totalSteps ?? 0),
        avgStepsX100: Number(runSummary?.avgStepsX100 ?? 0),
        totalToolCalls: Number(runSummary?.totalToolCalls ?? 0),
        totalToolSuccesses: Number(runSummary?.totalToolSuccesses ?? 0),
        totalInputTokens: Number(runSummary?.totalInputTokens ?? 0),
        totalOutputTokens: Number(runSummary?.totalOutputTokens ?? 0),
        totalCacheHitTokens: Number(runSummary?.totalCacheHitTokens ?? 0),
        totalConsumedCredits: Number(runSummary?.totalConsumedCredits ?? 0),
        totalWastedCredits: Number(runSummary?.totalWastedCredits ?? 0),
        totalApprovals: Number(approvalSummary?.totalApprovals ?? 0),
        approvedCount: Number(approvalSummary?.approvedCount ?? 0),
        approvedWithEditsCount: Number(approvalSummary?.approvedWithEditsCount ?? 0),
        rejectedCount: Number(approvalSummary?.rejectedCount ?? 0),
        expiredCount: Number(approvalSummary?.expiredCount ?? 0),
        avgEditDistanceBps: Number(approvalSummary?.avgEditDistanceBps ?? 0),
      },
      series,
      topAnomalies,
    };
  },
};
