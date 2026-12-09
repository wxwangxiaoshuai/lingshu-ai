import { and, desc, eq, isNull, lt, or } from 'drizzle-orm';
import type {
  AgentRunId,
  AgentSessionStatus,
  AgentSessionTitleSource,
  AgentSessionVisibility,
  AgentSpawnSource,
  FileId,
  HandoffId,
  SessionId,
  StoreId,
  TenantId,
  TraceId,
  UserId,
  UserRole,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { agentSessions } from '../schema/agent.js';

export type AgentSessionRow = typeof agentSessions.$inferSelect;

export interface CreateAgentSessionInput {
  readonly id: SessionId;
  readonly storeId?: StoreId | null;
  readonly createdBy: UserId;
  readonly agentCode?: string;
  readonly title: string;
  readonly titleSource?: AgentSessionTitleSource;
  readonly visibilityScope?: AgentSessionVisibility;
  readonly spawnSource?: AgentSpawnSource;
  readonly parentSessionId?: SessionId | null;
  readonly rootSessionId?: SessionId | null;
  readonly rootTraceId?: TraceId | null;
  readonly handoffId?: HandoffId | null;
  readonly leadId?: string | null;
  readonly inheritedEventCount?: number;
}

export interface AgentSessionVisibilityActor {
  readonly userId: UserId;
  readonly role: UserRole;
  readonly storeId?: StoreId;
}

/** 校验当前操作人是否拥有该会话的读权限（tenant_owner 可审计全租户未删会话） */
export function canReadAgentSession(
  row: Pick<AgentSessionRow, 'createdBy' | 'storeId' | 'visibilityScope' | 'deletedAt'>,
  actor: AgentSessionVisibilityActor,
): boolean {
  if (row.deletedAt) return false;
  if (actor.role === 'tenant_owner' || actor.role === 'platform_admin') return true;
  if (row.visibilityScope === 'TENANT_SHARED') return true;
  if (row.visibilityScope === 'PRIVATE') return row.createdBy === actor.userId;
  if (row.visibilityScope === 'STORE_SHARED') {
    return Boolean(actor.storeId && row.storeId && row.storeId === actor.storeId);
  }
  return false;
}

/** 校验当前操作人是否拥有该会话的写权限（PRIVATE 仅创建人可写，老板只读审计） */
export function canWriteAgentSession(
  row: Pick<AgentSessionRow, 'createdBy' | 'storeId' | 'visibilityScope' | 'deletedAt'>,
  actor: AgentSessionVisibilityActor,
): boolean {
  if (row.deletedAt) return false;
  if (row.visibilityScope === 'PRIVATE') {
    return row.createdBy === actor.userId;
  }
  if (actor.role === 'tenant_owner' || actor.role === 'platform_admin') return true;
  if (row.visibilityScope === 'TENANT_SHARED') return true;
  if (row.visibilityScope === 'STORE_SHARED') {
    return Boolean(actor.storeId && row.storeId && row.storeId === actor.storeId);
  }
  return false;
}

export interface ListVisibleAgentSessionsFilter extends AgentSessionVisibilityActor {
  readonly status?: AgentSessionStatus;
  readonly includeStoreShared?: boolean;
  readonly cursor?: { readonly lastActiveAt: Date; readonly id: SessionId };
  readonly limit: number;
}

export const agentSessionRepository = {
  async create(
    tx: TenantTx,
    tenantId: TenantId,
    input: CreateAgentSessionInput,
  ): Promise<AgentSessionRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope.tx
      .insert(agentSessions)
      .values({
        id: input.id,
        tenantId,
        storeId: input.storeId ?? null,
        createdBy: input.createdBy,
        agentCode: input.agentCode ?? 'orchestrator',
        title: input.title,
        titleSource: input.titleSource ?? 'TRUNCATED',
        status: 'ACTIVE',
        visibilityScope: input.visibilityScope ?? 'PRIVATE',
        spawnSource: input.spawnSource ?? 'USER_CHAT',
        parentSessionId: input.parentSessionId ?? null,
        rootSessionId: input.rootSessionId ?? null,
        rootTraceId: input.rootTraceId ?? null,
        handoffId: input.handoffId ?? null,
        leadId: input.leadId ?? null,
        inheritedEventCount: input.inheritedEventCount ?? 0,
        eventCount: 0,
        archiveVersion: 0,
        lastActiveAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },

  async findById(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
  ): Promise<AgentSessionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentSessions, eq(agentSessions.id, sessionId), isNull(agentSessions.deletedAt))
      .limit(1);
    return rows[0] ?? null;
  },

  async listVisible(
    tx: TenantTx,
    tenantId: TenantId,
    filter: ListVisibleAgentSessionsFilter,
  ): Promise<AgentSessionRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const conditions = [isNull(agentSessions.deletedAt)];

    if (filter.status) {
      conditions.push(eq(agentSessions.status, filter.status));
    }

    // 可见性过滤：与 canReadAgentSession 保持严格一致
    if (filter.role !== 'tenant_owner' && filter.role !== 'platform_admin') {
      const visBranches = [
        and(eq(agentSessions.visibilityScope, 'PRIVATE'), eq(agentSessions.createdBy, filter.userId)),
        eq(agentSessions.visibilityScope, 'TENANT_SHARED'),
      ];
      if (filter.includeStoreShared !== false && filter.storeId) {
        visBranches.push(
          and(eq(agentSessions.visibilityScope, 'STORE_SHARED'), eq(agentSessions.storeId, filter.storeId)),
        );
      }
      conditions.push(or(...visBranches)!);
    }

    if (filter.cursor) {
      conditions.push(
        or(
          lt(agentSessions.lastActiveAt, filter.cursor.lastActiveAt),
          and(eq(agentSessions.lastActiveAt, filter.cursor.lastActiveAt), lt(agentSessions.id, filter.cursor.id)),
        )!,
      );
    }

    return scope
      .selectFrom(agentSessions, ...conditions)
      .orderBy(desc(agentSessions.lastActiveAt), desc(agentSessions.id))
      .limit(Math.max(1, Math.min(100, filter.limit)));
  },

  /**
   * 乐观版本更新 COS 归档指针：
   * 仅当 archive_version === expectedVersion 时推进，彻底防止失锁旧 Worker 乱序覆盖新归档
   */
  async advanceArchivePointer(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly sessionId: SessionId;
      readonly expectedVersion: number;
      readonly archiveFileId: FileId;
      readonly eventCount: number;
      readonly lastRunId: AgentRunId;
      readonly now?: Date;
    },
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const now = input.now ?? new Date();
    const rows = await scope
      .update(
        agentSessions,
        {
          archiveFileId: input.archiveFileId,
          archiveVersion: input.expectedVersion + 1,
          eventCount: input.eventCount,
          lastRunId: input.lastRunId,
          lastActiveAt: now,
          updatedAt: now,
        },
        eq(agentSessions.id, input.sessionId),
        eq(agentSessions.archiveVersion, input.expectedVersion),
        isNull(agentSessions.deletedAt),
      )
      .returning({ id: agentSessions.id });
    return rows.length > 0;
  },

  /** 首条消息写入截断占位标题：仅当标题仍为默认“新对话”且来源为 TRUNCATED 时更新，保持 titleSource='TRUNCATED' 供异步语义标题升级 */
  async updateImmediateTitleIfDefault(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
    title: string,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        agentSessions,
        {
          title,
          updatedAt: new Date(),
        },
        eq(agentSessions.id, sessionId),
        eq(agentSessions.title, '新对话'),
        eq(agentSessions.titleSource, 'TRUNCATED'),
        isNull(agentSessions.deletedAt),
      )
      .returning({ id: agentSessions.id });
    return rows.length > 0;
  },

  /** 仅当仍为截断占位标题时更新异步语义标题，绝不覆盖用户手动重命名 */
  async updateGeneratedTitleIfTruncated(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
    title: string,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        agentSessions,
        {
          title,
          titleSource: 'LLM_GENERATED',
          updatedAt: new Date(),
        },
        eq(agentSessions.id, sessionId),
        eq(agentSessions.titleSource, 'TRUNCATED'),
        isNull(agentSessions.deletedAt),
      )
      .returning({ id: agentSessions.id });
    return rows.length > 0;
  },

  async updateMetadata(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
    patch: {
      readonly title?: string;
      readonly visibilityScope?: AgentSessionVisibility;
    },
  ): Promise<AgentSessionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const setValues: Partial<typeof agentSessions.$inferInsert> = { updatedAt: now };
    if (patch.title !== undefined) {
      setValues.title = patch.title;
      setValues.titleSource = 'USER_RENAMED';
    }
    if (patch.visibilityScope !== undefined) {
      setValues.visibilityScope = patch.visibilityScope;
    }
    const rows = await scope
      .update(agentSessions, setValues, eq(agentSessions.id, sessionId), isNull(agentSessions.deletedAt))
      .returning();
    return rows[0] ?? null;
  },

  async updateArchiveStatus(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
  ): Promise<AgentSessionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        agentSessions,
        {
          status: 'ARCHIVED',
          archivedAt: now,
          updatedAt: now,
        },
        eq(agentSessions.id, sessionId),
        isNull(agentSessions.deletedAt),
      )
      .returning();
    return rows[0] ?? null;
  },

  async softDelete(tx: TenantTx, tenantId: TenantId, sessionId: SessionId): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        agentSessions,
        {
          deletedAt: now,
          updatedAt: now,
        },
        eq(agentSessions.id, sessionId),
        isNull(agentSessions.deletedAt),
      )
      .returning({ id: agentSessions.id });
    return rows.length > 0;
  },
};
