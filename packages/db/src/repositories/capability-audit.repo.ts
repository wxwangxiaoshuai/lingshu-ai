import { and, desc, eq, gte, sql } from 'drizzle-orm';
import type {
  AgentRunId,
  ConnectorAuditId,
  ConnectorAuditStatus,
  ConnectorId,
  ConnectorTransportType,
  SessionId,
  TenantId,
  TraceId,
  UserId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { connectorInvocationAudits } from '../schema/capability.js';

export type ConnectorAuditRow = typeof connectorInvocationAudits.$inferSelect;

export interface CreateConnectorAuditInput {
  readonly id: ConnectorAuditId;
  readonly userId: UserId;
  readonly connectorId: ConnectorId;
  readonly sessionId?: SessionId | null;
  readonly runId?: AgentRunId | null;
  readonly toolCallId?: string | null;
  readonly traceId: TraceId;
  readonly rawToolName: string;
  readonly namespacedToolName: string;
  readonly transportType: ConnectorTransportType;
  readonly isSandbox?: boolean;
  readonly dryRun?: boolean;
  readonly status: ConnectorAuditStatus;
  readonly durationMs: number;
  readonly responseBytes: number;
  readonly requestPayload?: Record<string, unknown> | null;
  readonly responsePreview?: string | null;
  readonly responseTruncated?: boolean;
  readonly meterKey?: string | null;
  readonly chargedPoints?: number;
  readonly cacheHit?: boolean;
  readonly estimatedCostMicros?: number;
  readonly errorCode?: string | null;
}

/** 外部工具调用审计仓储（含脱敏入参与 ≤16KB 响应摘要） */
export const capabilityAuditRepository = {
  async create(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: CreateConnectorAuditInput,
  ): Promise<ConnectorAuditRow> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.tx
      .insert(connectorInvocationAudits)
      .values({
        id: input.id,
        tenantId,
        userId: input.userId,
        connectorId: input.connectorId,
        sessionId: input.sessionId ?? null,
        runId: input.runId ?? null,
        toolCallId: input.toolCallId ?? null,
        traceId: input.traceId,
        rawToolName: input.rawToolName,
        namespacedToolName: input.namespacedToolName,
        transportType: input.transportType,
        isSandbox: input.isSandbox ?? false,
        dryRun: input.dryRun ?? false,
        status: input.status,
        durationMs: input.durationMs,
        responseBytes: input.responseBytes,
        requestPayload: input.requestPayload ?? null,
        responsePreview: input.responsePreview ?? null,
        responseTruncated: input.responseTruncated ?? false,
        meterKey: input.meterKey ?? null,
        chargedPoints: input.chargedPoints ?? 0,
        cacheHit: input.cacheHit ?? false,
        estimatedCostMicros: input.estimatedCostMicros ?? 0,
        errorCode: input.errorCode ?? null,
        createdAt: new Date(),
      })
      .returning();
    return rows[0]!;
  },

  async listByConnector(
    tx: AnyDbTx,
    tenantId: TenantId,
    connectorId: ConnectorId,
    opts?: { readonly page?: number; readonly pageSize?: number },
  ): Promise<{ readonly items: ConnectorAuditRow[]; readonly total: number }> {
    const scope = createTenantScope(tx, tenantId);
    const page = Math.max(1, opts?.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, opts?.pageSize ?? 20));
    const offset = (page - 1) * pageSize;

    const [items, countRows] = await Promise.all([
      scope
        .selectFrom(connectorInvocationAudits, eq(connectorInvocationAudits.connectorId, connectorId))
        .orderBy(desc(connectorInvocationAudits.createdAt))
        .limit(pageSize)
        .offset(offset),
      scope.tx
        .select({ cnt: sql<number>`COUNT(*)::int` })
        .from(connectorInvocationAudits)
        .where(
          scope.where(
            connectorInvocationAudits,
            eq(connectorInvocationAudits.connectorId, connectorId),
          ),
        ),
    ]);

    return { items, total: countRows[0]?.cnt ?? 0 };
  },

  /** 平台管理端：聚合单连接器近 N 天调用量、缓存命中率、平均延迟、失败率与预估上游成本 */
  async aggregateMetricsPlatform(
    tx: PlatformTx,
    connectorId: ConnectorId,
    days = 7,
  ): Promise<{
    readonly totalCalls: number;
    readonly successCalls: number;
    readonly failedCalls: number;
    readonly timeoutCalls: number;
    readonly circuitOpenCalls: number;
    readonly cacheHitCalls: number;
    readonly avgDurationMs: number;
    readonly estimatedCostMicros: number;
  }> {
    const since = new Date(Date.now() - Math.max(1, Math.min(90, days)) * 86_400_000);
    const rows = await tx
      .select({
        totalCalls: sql<number>`COUNT(*)::int`,
        successCalls: sql<number>`COUNT(*) FILTER (WHERE ${connectorInvocationAudits.status} = 'SUCCESS')::int`,
        failedCalls: sql<number>`COUNT(*) FILTER (WHERE ${connectorInvocationAudits.status} = 'FAILED')::int`,
        timeoutCalls: sql<number>`COUNT(*) FILTER (WHERE ${connectorInvocationAudits.status} = 'TIMEOUT')::int`,
        circuitOpenCalls: sql<number>`COUNT(*) FILTER (WHERE ${connectorInvocationAudits.status} = 'CIRCUIT_OPEN')::int`,
        cacheHitCalls: sql<number>`COUNT(*) FILTER (WHERE ${connectorInvocationAudits.cacheHit} = TRUE)::int`,
        avgDurationMs: sql<number>`COALESCE(ROUND(AVG(${connectorInvocationAudits.durationMs})), 0)::int`,
        estimatedCostMicros: sql<number>`COALESCE(SUM(${connectorInvocationAudits.estimatedCostMicros}), 0)::int`,
      })
      .from(connectorInvocationAudits)
      .where(
        and(
          eq(connectorInvocationAudits.connectorId, connectorId),
          gte(connectorInvocationAudits.createdAt, since),
        ),
      );
    const r = rows[0];
    return {
      totalCalls: r?.totalCalls ?? 0,
      successCalls: r?.successCalls ?? 0,
      failedCalls: r?.failedCalls ?? 0,
      timeoutCalls: r?.timeoutCalls ?? 0,
      circuitOpenCalls: r?.circuitOpenCalls ?? 0,
      cacheHitCalls: r?.cacheHitCalls ?? 0,
      avgDurationMs: r?.avgDurationMs ?? 0,
      estimatedCostMicros: r?.estimatedCostMicros ?? 0,
    };
  },
};
