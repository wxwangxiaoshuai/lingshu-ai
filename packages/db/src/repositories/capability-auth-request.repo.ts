import { and, desc, eq } from 'drizzle-orm';
import type {
  AgentRunId,
  AgentTurnId,
  AuthSuspendStatus,
  ConnectorAuthMode,
  ConnectorAuthRequestId,
  ConnectorId,
  SessionId,
  StoreId,
  TenantId,
  UserId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { connectorAuthRequests } from '../schema/capability.js';

export type ConnectorAuthRequestRow = typeof connectorAuthRequests.$inferSelect;

export interface CreateConnectorAuthRequestInput {
  readonly id: ConnectorAuthRequestId;
  readonly storeId?: StoreId | null;
  readonly userId: UserId;
  readonly sessionId: SessionId;
  readonly runId: AgentRunId;
  readonly turnId?: AgentTurnId | null;
  readonly agentCode: string;
  readonly connectorId: ConnectorId;
  readonly connectorName: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly rawToolName: string;
  readonly toolArgs: Record<string, unknown>;
  readonly checkpointRef?: Record<string, unknown> | null;
  readonly authMode: ConnectorAuthMode;
  readonly requestedScopes?: readonly string[];
  readonly isHeadless?: boolean;
  readonly notificationTitle?: string | null;
  readonly notificationBody?: string | null;
  readonly expiresAt: Date;
}

/** OAuth 2.1 与缺凭证挂起授权请求仓储（终态自动清空 tool_args 防止敏感入参残留） */
export const capabilityAuthRequestRepository = {
  async create(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: CreateConnectorAuthRequestInput,
  ): Promise<ConnectorAuthRequestRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope.tx
      .insert(connectorAuthRequests)
      .values({
        id: input.id,
        tenantId,
        storeId: input.storeId ?? null,
        userId: input.userId,
        sessionId: input.sessionId,
        runId: input.runId,
        turnId: input.turnId ?? null,
        agentCode: input.agentCode,
        connectorId: input.connectorId,
        connectorName: input.connectorName,
        toolCallId: input.toolCallId,
        toolName: input.toolName,
        rawToolName: input.rawToolName,
        toolArgs: input.toolArgs,
        checkpointRef: input.checkpointRef ?? null,
        authMode: input.authMode,
        requestedScopes: [...(input.requestedScopes ?? [])],
        status: 'PENDING',
        isHeadless: input.isHeadless ?? false,
        notificationTitle: input.notificationTitle ?? null,
        notificationBody: input.notificationBody ?? null,
        notifiedAt: input.isHeadless ? now : null,
        expiresAt: input.expiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },

  async findById(
    tx: AnyDbTx,
    tenantId: TenantId,
    authRequestId: ConnectorAuthRequestId,
  ): Promise<ConnectorAuthRequestRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(connectorAuthRequests, eq(connectorAuthRequests.id, authRequestId))
      .limit(1);
    return rows[0] ?? null;
  },

  async listByUser(
    tx: AnyDbTx,
    tenantId: TenantId,
    userId: UserId,
    filter?: { readonly status?: AuthSuspendStatus; readonly limit?: number },
  ): Promise<ConnectorAuthRequestRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [eq(connectorAuthRequests.userId, userId)];
    if (filter?.status) conds.push(eq(connectorAuthRequests.status, filter.status));
    return scope
      .selectFrom(connectorAuthRequests, ...conds)
      .orderBy(desc(connectorAuthRequests.createdAt))
      .limit(filter?.limit ?? 50);
  },

  /** 按会话批量查询挂起记录最新状态（供会话回放态合并覆写历史 connector_auth 卡片，P1-4） */
  async listBySession(
    tx: AnyDbTx,
    tenantId: TenantId,
    sessionId: SessionId,
  ): Promise<ConnectorAuthRequestRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(connectorAuthRequests, eq(connectorAuthRequests.sessionId, sessionId))
      .orderBy(desc(connectorAuthRequests.createdAt));
  },

  /** 原子跃迁 PENDING -> AUTHORIZED（清空 tool_args 防止敏感入参残留） */
  async markAuthorizedIfPending(
    tx: AnyDbTx,
    tenantId: TenantId,
    authRequestId: ConnectorAuthRequestId,
    input: { readonly callbackIdempotencyKey?: string } = {},
  ): Promise<ConnectorAuthRequestRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        connectorAuthRequests,
        {
          status: 'AUTHORIZED',
          callbackIdempotencyKey: input.callbackIdempotencyKey ?? null,
          toolArgs: {},
          resolvedAt: now,
          updatedAt: now,
        },
        eq(connectorAuthRequests.id, authRequestId),
        eq(connectorAuthRequests.status, 'PENDING'),
      )
      .returning();
    return rows[0] ?? null;
  },

  /** 原子跃迁 PENDING -> DENIED / EXPIRED（清空 tool_args） */
  async markTerminalIfPending(
    tx: AnyDbTx,
    tenantId: TenantId,
    authRequestId: ConnectorAuthRequestId,
    status: 'DENIED' | 'EXPIRED',
    errorMessage?: string,
  ): Promise<ConnectorAuthRequestRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        connectorAuthRequests,
        {
          status,
          errorMessage: errorMessage ?? null,
          toolArgs: {},
          resolvedAt: now,
          updatedAt: now,
        },
        eq(connectorAuthRequests.id, authRequestId),
        eq(connectorAuthRequests.status, 'PENDING'),
      )
      .returning();
    return rows[0] ?? null;
  },

  /** 连接器停用/删除时批量将本租户 PENDING 挂起请求收敛为 EXPIRED（BR-08） */
  async expirePendingByConnector(
    tx: AnyDbTx,
    tenantId: TenantId,
    connectorId: ConnectorId,
    reason = '连接器已停用或删除',
  ): Promise<ConnectorAuthRequestRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    return scope
      .update(
        connectorAuthRequests,
        {
          status: 'EXPIRED',
          errorMessage: reason,
          toolArgs: {},
          resolvedAt: now,
          updatedAt: now,
        },
        eq(connectorAuthRequests.connectorId, connectorId),
        eq(connectorAuthRequests.status, 'PENDING'),
      )
      .returning();
  },

  /** 平台官方连接器停用/下线/删除时，跨全部租户批量将 PENDING 挂起请求收敛为 EXPIRED（BR-08） */
  async expirePendingByConnectorPlatform(
    tx: PlatformTx,
    connectorId: ConnectorId,
    reason = '平台官方连接器已停用或下线',
  ): Promise<ConnectorAuthRequestRow[]> {
    const now = new Date();
    return tx
      .update(connectorAuthRequests)
      .set({
        status: 'EXPIRED',
        errorMessage: reason,
        toolArgs: {},
        resolvedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(connectorAuthRequests.connectorId, connectorId),
          eq(connectorAuthRequests.status, 'PENDING'),
        ),
      )
      .returning();
  },

  /** 取消 Turn 时单事务精确过期该 Turn 关联的所有 PENDING 授权请求 */
  async expirePendingByTurnId(
    tx: AnyDbTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
    now: Date = new Date(),
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        connectorAuthRequests,
        {
          status: 'EXPIRED',
          errorMessage: '任务已取消，关联授权请求自动过期',
          toolArgs: {},
          resolvedAt: now,
          updatedAt: now,
        },
        eq(connectorAuthRequests.turnId, turnId),
        eq(connectorAuthRequests.status, 'PENDING'),
      )
      .returning({ id: connectorAuthRequests.id });
    return rows.length;
  },
};
