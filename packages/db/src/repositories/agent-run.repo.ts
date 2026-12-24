import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import type {
  AgentAbortTiming,
  AgentOutputComplianceMode,
  AgentRunId,
  AgentRunStatus,
  AgentThinkingMode,
  AgentThreadId,
  AgentTurnEndReason,
  AgentTurnId,
  ConnectorAuthRequestId,
  HitlApprovalId,
  SessionId,
  StoreId,
  TenantId,
  TraceId,
  UserId,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { agentRuns } from '../schema/agent.js';

export type AgentRunRow = typeof agentRuns.$inferSelect;

export interface CreateAgentRunInput {
  readonly id: AgentRunId;
  readonly sessionId: SessionId;
  readonly threadId: AgentThreadId;
  readonly turnId: AgentTurnId;
  readonly storeId?: StoreId | null;
  readonly triggeredBy: UserId;
  readonly traceId: TraceId;
  readonly idempotencyKey: string;
  readonly agentCode: string;
  readonly presetVersion?: number | null;
  readonly resumedFromApprovalId?: HitlApprovalId | null;
  readonly resumedFromAuthRequestId?: ConnectorAuthRequestId | null;
  readonly thinkingMode: AgentThinkingMode;
  readonly outputComplianceMode: AgentOutputComplianceMode;
  readonly coalescedMessageCount?: number;
  readonly maxSteps: number;
  readonly maxRunCredits: number;
  readonly startedAt?: Date;
}

export interface CompleteAgentRunInput {
  readonly status: Exclude<AgentRunStatus, 'RUNNING'>;
  readonly turnEndReason: AgentTurnEndReason;
  readonly abortTiming?: AgentAbortTiming | null;
  readonly stepCount: number;
  readonly ttftMs?: number | null;
  readonly firstStepMs?: number | null;
  readonly totalDurationMs: number;
  readonly toolCallCount: number;
  readonly toolSuccessCount: number;
  readonly toolErrorCount: number;
  readonly toolTotalMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheHitTokens: number;
  readonly cacheHitRateBps: number;
  readonly consumedCredits: number;
  readonly wastedCredits: number;
  readonly wastedCreditRatioBps: number;
  readonly errorCode?: string | null;
  readonly finishedAt?: Date;
}

export const agentRunRepository = {
  async create(tx: TenantTx, tenantId: TenantId, input: CreateAgentRunInput): Promise<AgentRunRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = input.startedAt ?? new Date();
    const rows = await scope.tx
      .insert(agentRuns)
      .values({
        id: input.id,
        tenantId,
        sessionId: input.sessionId,
        threadId: input.threadId,
        turnId: input.turnId,
        storeId: input.storeId ?? null,
        triggeredBy: input.triggeredBy,
        traceId: input.traceId,
        idempotencyKey: input.idempotencyKey,
        agentCode: input.agentCode,
        presetVersion: input.presetVersion ?? null,
        resumedFromApprovalId: input.resumedFromApprovalId ?? null,
        resumedFromAuthRequestId: input.resumedFromAuthRequestId ?? null,
        status: 'RUNNING',
        thinkingMode: input.thinkingMode,
        outputComplianceMode: input.outputComplianceMode,
        coalescedMessageCount: input.coalescedMessageCount ?? 1,
        maxSteps: input.maxSteps,
        maxRunCredits: input.maxRunCredits,
        startedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },

  async findById(tx: TenantTx, tenantId: TenantId, runId: AgentRunId): Promise<AgentRunRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.selectFrom(agentRuns, eq(agentRuns.id, runId)).limit(1);
    return rows[0] ?? null;
  },

  async findByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<AgentRunRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentRuns, eq(agentRuns.idempotencyKey, idempotencyKey))
      .limit(1);
    return rows[0] ?? null;
  },

  async listBySession(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
    limit = 20,
  ): Promise<AgentRunRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(agentRuns, eq(agentRuns.sessionId, sessionId))
      .orderBy(desc(agentRuns.createdAt))
      .limit(Math.max(1, Math.min(100, limit)));
  },

  async completeRun(
    tx: TenantTx,
    tenantId: TenantId,
    runId: AgentRunId,
    input: CompleteAgentRunInput,
  ): Promise<AgentRunRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const finishedAt = input.finishedAt ?? new Date();
    const rows = await scope
      .update(
        agentRuns,
        {
          status: input.status,
          turnEndReason: input.turnEndReason,
          abortTiming: input.abortTiming ?? null,
          stepCount: input.stepCount,
          ttftMs: input.ttftMs ?? null,
          firstStepMs: input.firstStepMs ?? null,
          totalDurationMs: input.totalDurationMs,
          toolCallCount: input.toolCallCount,
          toolSuccessCount: input.toolSuccessCount,
          toolErrorCount: input.toolErrorCount,
          toolTotalMs: input.toolTotalMs,
          inputTokens: input.inputTokens,
          outputTokens: input.outputTokens,
          cacheHitTokens: input.cacheHitTokens,
          cacheHitRateBps: input.cacheHitRateBps,
          consumedCredits: input.consumedCredits,
          wastedCredits: input.wastedCredits,
          wastedCreditRatioBps: input.wastedCreditRatioBps,
          errorCode: input.errorCode ?? null,
          finishedAt,
          updatedAt: finishedAt,
        },
        eq(agentRuns.id, runId),
      )
      .returning();
    return rows[0] ?? null;
  },

  /** 原子累加单轮消耗积分（供异步 Hands 完成后归因 chargedPoints 至对应 agent_runs） */
  async addConsumedCredits(
    tx: TenantTx,
    tenantId: TenantId,
    runId: AgentRunId,
    deltaPoints: number,
  ): Promise<boolean> {
    const safeDelta = Math.trunc(deltaPoints);
    if (safeDelta <= 0) return false;
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        agentRuns,
        {
          consumedCredits: sql`${agentRuns.consumedCredits} + ${safeDelta}`,
          updatedAt: new Date(),
        },
        eq(agentRuns.id, runId),
      )
      .returning({ id: agentRuns.id });
    return rows.length > 0;
  },

  /** 批量按 turnId 汇总权威积分消耗及结算态（源自 agent_runs，单次 GROUP BY 查询命中 idx_agent_runs_tenant_turn） */
  async summarizeCreditsByTurnIds(
    tx: TenantTx,
    tenantId: TenantId,
    turnIds: readonly AgentTurnId[],
  ): Promise<Map<string, { readonly consumedCredits: number; readonly hasUnsettledRun: boolean }>> {
    const out = new Map<string, { readonly consumedCredits: number; readonly hasUnsettledRun: boolean }>();
    if (turnIds.length === 0) return out;
    const rows = await tx
      .select({
        turnId: agentRuns.turnId,
        // 中断流没有 finish 帧，执行记录未含清算费用。按任务幂等键核对冻结单，一单只加一次。
        consumedCredits: sql<number>`(COALESCE(SUM(${agentRuns.consumedCredits}), 0) + COALESCE((
          SELECT SUM(h.actual_points) FROM credit_holds h
          WHERE h.tenant_id = ${tenantId} AND h.status = 'COMMITTED' AND h.id IN (
            SELECT m.hold_id FROM model_invocation_logs m
            WHERE m.tenant_id = ${tenantId} AND m.capability_family = 'chat.stream'
              AND m.status <> 'SUCCEEDED' AND m.hold_id IS NOT NULL
              AND starts_with(m.idempotency_key, 'turn:' || agent_runs.turn_id || ':llm:step:')
              AND m.trace_id IN (SELECT ar.trace_id FROM agent_runs ar
                WHERE ar.tenant_id = ${tenantId} AND ar.turn_id = agent_runs.turn_id)
          )
        ), 0))::int`,
        hasUnsettledRun: sql<boolean>`COALESCE(BOOL_OR(${agentRuns.status} = 'RUNNING' OR EXISTS (
          SELECT 1 FROM model_invocation_logs m JOIN credit_holds h
            ON h.tenant_id = m.tenant_id AND (h.id = m.hold_id OR h.biz_ref_id = m.id)
          WHERE m.tenant_id = agent_runs.tenant_id AND m.trace_id = agent_runs.trace_id AND h.status = 'HELD'
        )), false)`,
      })
      .from(agentRuns)
      .where(and(eq(agentRuns.tenantId, tenantId), inArray(agentRuns.turnId, [...turnIds])))
      .groupBy(agentRuns.turnId);
    for (const r of rows) {
      out.set(r.turnId, {
        consumedCredits: Number(r.consumedCredits ?? 0),
        hasUnsettledRun: Boolean(r.hasUnsettledRun),
      });
    }
    return out;
  },

  /** 批量按 turnId 汇总权威积分消耗（兼容旧调用方，内部复用 summarizeCreditsByTurnIds） */
  async sumConsumedCreditsByTurnIds(
    tx: TenantTx,
    tenantId: TenantId,
    turnIds: readonly AgentTurnId[],
  ): Promise<Map<string, number>> {
    const summary = await this.summarizeCreditsByTurnIds(tx, tenantId, turnIds);
    const out = new Map<string, number>();
    for (const [turnId, item] of summary.entries()) {
      out.set(turnId, item.consumedCredits);
    }
    return out;
  },

  /** 标记客户端 SSE 意外断连（与主动 Abort 正交，不更改运行状态） */
  async markClientDisconnected(
    tx: TenantTx,
    tenantId: TenantId,
    runId: AgentRunId,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        agentRuns,
        {
          clientDisconnected: true,
          updatedAt: new Date(),
        },
        eq(agentRuns.id, runId),
      )
      .returning({ id: agentRuns.id });
    return rows.length > 0;
  },

  /** 平台回放与运维查询：按租户+RunID 定位单条 Run */
  async findByIdPlatform(
    tx: PlatformTx,
    tenantId: TenantId,
    runId: AgentRunId,
  ): Promise<AgentRunRow | null> {
    const rows = await tx
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.id, runId)))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 平台回放查询：按租户+会话列出 Run 摘要 */
  async listBySessionPlatform(
    tx: PlatformTx,
    tenantId: TenantId,
    sessionId: SessionId,
    limit = 100,
  ): Promise<AgentRunRow[]> {
    return tx
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.sessionId, sessionId)))
      .orderBy(asc(agentRuns.createdAt))
      .limit(Math.max(1, Math.min(200, limit)));
  },

  /**
   * 平台守护任务（CHG-03）：仅查询孤立 RUNNING Run 观测记录（对应 Turn 已非 RUNNING 或已有更新的接管 Run 存在），
   * 绝不干扰可被兼容 Worker 接管的过期 Turn。
   */
  async findOrphanRunningRunsPlatform(
    tx: PlatformTx,
    staleBefore: Date,
    limit = 100,
  ): Promise<AgentRunRow[]> {
    return tx
      .select()
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.status, 'RUNNING'),
          lt(agentRuns.startedAt, staleBefore),
          sql`(
            NOT EXISTS (
              SELECT 1 FROM agent_turns t
              WHERE t.tenant_id = ${agentRuns.tenantId}
                AND t.id = ${agentRuns.turnId}
                AND t.status = 'RUNNING'
            )
            OR EXISTS (
              SELECT 1 FROM agent_runs newer
              WHERE newer.tenant_id = ${agentRuns.tenantId}
                AND newer.turn_id = ${agentRuns.turnId}
                AND newer.id <> ${agentRuns.id}
                AND newer.created_at > ${agentRuns.createdAt}
            )
          )`,
        ),
      )
      .orderBy(asc(agentRuns.startedAt))
      .limit(Math.max(1, Math.min(500, limit)));
  },

  /** 平台守护任务（CHG-03）：将孤立 RUNNING 观测 Run 收口为 ABORTED（AGENT_WORKER_CRASHED） */
  async markOrphanRunAbortedPlatform(
    tx: PlatformTx,
    runId: AgentRunId,
    finishedAt: Date = new Date(),
  ): Promise<boolean> {
    const rows = await tx
      .update(agentRuns)
      .set({
        status: 'ABORTED',
        turnEndReason: 'INTERNAL_ERROR',
        errorCode: 'AGENT_WORKER_CRASHED',
        finishedAt,
        updatedAt: finishedAt,
      })
      .where(and(eq(agentRuns.id, runId), eq(agentRuns.status, 'RUNNING')))
      .returning({ id: agentRuns.id });
    return rows.length > 0;
  },
};
