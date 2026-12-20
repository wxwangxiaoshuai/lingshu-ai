import { and, desc, eq, ilike, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type {
  AgentSessionVisibility,
  FileId,
  SessionId,
  TenantId,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { agentSessions, type TempHiredAgentRecord } from '../schema/agent.js';
import {
  canReadAgentSession,
  canWriteAgentSession,
  escapeLikePattern,
  type AgentSessionRow,
  type AgentSessionVisibilityActor,
  type CreateAgentSessionInput,
  type ListVisibleAgentSessionsFilter,
} from './agent-session-visibility.js';

export { canReadAgentSession, canWriteAgentSession };
export type {
  AgentSessionRow,
  AgentSessionVisibilityActor,
  CreateAgentSessionInput,
  ListVisibleAgentSessionsFilter,
};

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
        presetVersion: input.presetVersion ?? null,
        presetConfigRevision: input.presetConfigRevision ?? null,
        presetSnapshotJson: input.presetSnapshotJson ?? null,
        tempHiredAgents: [],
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
        lastEventSeq: 0,
        coldArchivedSeq: 0,
        lastActiveAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },

  async findById(tx: TenantTx, tenantId: TenantId, sessionId: SessionId): Promise<AgentSessionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentSessions, eq(agentSessions.id, sessionId), isNull(agentSessions.deletedAt))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 按会话 ID 列表批量查询本租户未删除会话（供审批中心溯源总管家父会话复用，零 N+1） */
  async findByIds(
    tx: TenantTx,
    tenantId: TenantId,
    sessionIds: readonly SessionId[],
  ): Promise<AgentSessionRow[]> {
    const uniqueIds = [...new Set(sessionIds)];
    if (uniqueIds.length === 0) return [];
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(
      agentSessions,
      inArray(agentSessions.id, uniqueIds),
      isNull(agentSessions.deletedAt),
    );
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

    if (filter.agentCode) {
      conditions.push(eq(agentSessions.agentCode, filter.agentCode));
    }

    // 白名单准入：工作台左侧日常会话栏默认仅展示 USER_CHAT，永久隔离定时托管/跨员工交接/无头后台会话（954/946/944）
    if (filter.includeBackgroundSessions !== true && filter.includeScheduledJobs !== true) {
      conditions.push(eq(agentSessions.spawnSource, 'USER_CHAT'));
    }

    const trimmedKw = filter.keyword?.trim();
    if (trimmedKw) {
      conditions.push(ilike(agentSessions.title, `%${escapeLikePattern(trimmedKw)}%`));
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

  /** 平台守护任务（FR-08）：扫描待异步冷归档的终态或静默会话（排除存在活跃 Turn 的会话） */
  async findColdArchiveCandidatesPlatform(
    tx: PlatformTx,
    idleBefore: Date,
    limit = 50,
  ): Promise<AgentSessionRow[]> {
    const safeLimit = Math.max(1, Math.min(200, limit));
    const idleIso = idleBefore.toISOString();
    return tx
      .select()
      .from(agentSessions)
      .where(
        and(
          isNull(agentSessions.deletedAt),
          sql`${agentSessions.lastEventSeq} > ${agentSessions.coldArchivedSeq}`,
          or(
            eq(agentSessions.status, 'ARCHIVED'),
            and(
              sql`${agentSessions.lastActiveAt} <= ${idleIso}::timestamptz`,
              sql`NOT EXISTS (
                SELECT 1 FROM agent_turns t
                WHERE t.tenant_id = ${agentSessions.tenantId}
                  AND t.session_id = ${agentSessions.id}
                  AND t.status IN ('QUEUED', 'RUNNING', 'WAITING', 'PAUSED', 'CANCELLING')
              )`,
            ),
          )!,
        ),
      )
      .orderBy(agentSessions.lastActiveAt)
      .limit(safeLimit);
  },

  /** 平台守护任务（FR-08）：乐观推进 COS 异步冷归档指针（绝不触碰任何在线热状态） */
  async advanceColdArchivePointerPlatform(
    tx: PlatformTx,
    input: {
      readonly tenantId: TenantId;
      readonly sessionId: SessionId;
      readonly expectedArchivedSeq: number;
      readonly nextArchivedSeq: number;
      readonly coldArchiveFileId: FileId;
      readonly now?: Date;
    },
  ): Promise<boolean> {
    const now = input.now ?? new Date();
    const rows = await tx
      .update(agentSessions)
      .set({
        coldArchiveFileId: input.coldArchiveFileId,
        coldArchivedSeq: input.nextArchivedSeq,
        updatedAt: now,
      })
      .where(
        and(
          eq(agentSessions.tenantId, input.tenantId),
          eq(agentSessions.id, input.sessionId),
          eq(agentSessions.coldArchivedSeq, input.expectedArchivedSeq),
          isNull(agentSessions.deletedAt),
        ),
      )
      .returning({ id: agentSessions.id });
    return rows.length > 0;
  },

  /** 首条消息写入截断占位标题（保持 titleSource='TRUNCATED' 供异步语义标题升级） */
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
        { title, updatedAt: new Date() },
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
        { title, titleSource: 'LLM_GENERATED', updatedAt: new Date() },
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
    patch: { readonly title?: string; readonly visibilityScope?: AgentSessionVisibility },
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
        { status: 'ARCHIVED', archivedAt: now, updatedAt: now },
        eq(agentSessions.id, sessionId),
        isNull(agentSessions.deletedAt),
      )
      .returning();
    return rows[0] ?? null;
  },

  /** 取消归档：将已归档会话恢复为 ACTIVE 状态（幂等） */
  async unarchive(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
  ): Promise<AgentSessionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        agentSessions,
        { status: 'ACTIVE', archivedAt: null, updatedAt: now },
        eq(agentSessions.id, sessionId),
        isNull(agentSessions.deletedAt),
      )
      .returning();
    return rows[0] ?? null;
  },

  async findByIdPlatform(tx: PlatformTx, tenantId: TenantId, sessionId: SessionId): Promise<AgentSessionRow | null> {
    const rows = await tx
      .select()
      .from(agentSessions)
      .where(and(eq(agentSessions.tenantId, tenantId), eq(agentSessions.id, sessionId)))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 追加本会话已付费放行的 LITE 临时雇佣员工（单会话有效，幂等去重） */
  async appendTempHiredAgent(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
    entry: TempHiredAgentRecord,
  ): Promise<AgentSessionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    // 加行锁防止同会话并发确认两条不同临时雇佣审批时丢更新
    const lockedRows = await scope
      .selectFrom(agentSessions, eq(agentSessions.id, sessionId), isNull(agentSessions.deletedAt))
      .for('update')
      .limit(1);
    const existing = lockedRows[0] ?? null;
    if (!existing) return null;
    const current = Array.isArray(existing.tempHiredAgents) ? existing.tempHiredAgents : [];
    if (
      current.some(
        (item) => item.agentCode === entry.agentCode || (entry.approvalId && item.approvalId === entry.approvalId),
      )
    ) {
      return existing;
    }
    const rows = await scope
      .update(
        agentSessions,
        { tempHiredAgents: [...current, entry], updatedAt: new Date() },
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
      .update(agentSessions, { deletedAt: now, updatedAt: now }, eq(agentSessions.id, sessionId), isNull(agentSessions.deletedAt))
      .returning({ id: agentSessions.id });
    return rows.length > 0;
  },

  /** 按员工编码与创建者查询平台试跑会话列表（可选按版本筛选） */
  async listByAgentAndCreator(
    tx: TenantTx,
    tenantId: TenantId,
    filter: {
      readonly agentCode: string;
      readonly createdBy: string;
      readonly presetVersion?: number;
      readonly limit?: number;
    },
  ): Promise<AgentSessionRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [
      eq(agentSessions.agentCode, filter.agentCode),
      eq(agentSessions.createdBy, filter.createdBy),
      isNull(agentSessions.deletedAt),
    ];
    if (filter.presetVersion !== undefined) {
      conds.push(eq(agentSessions.presetVersion, filter.presetVersion));
    }
    return scope
      .selectFrom(agentSessions, ...conds)
      .orderBy(desc(agentSessions.lastActiveAt), desc(agentSessions.id))
      .limit(Math.max(1, Math.min(100, filter.limit ?? 30)));
  },
};
