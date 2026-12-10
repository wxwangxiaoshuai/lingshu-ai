import { desc, eq, sql } from 'drizzle-orm';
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
import type { AnyDbTx } from '../client.js';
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
};
