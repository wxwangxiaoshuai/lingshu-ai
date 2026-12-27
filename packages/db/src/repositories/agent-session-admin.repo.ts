import { and, desc, eq, gte, ilike, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import {
  AGENT_OBSERVABILITY_MAX_WINDOW_DAYS,
  OFFICIAL_AI_AGENT_CATALOG,
  type AdminAgentSessionListItemDto,
  type SessionId,
  type StoreId,
  type TenantId,
} from '@lingshu/shared';
import type { PlatformTx } from '../client.js';
import { agentPresets, agentRuns, agentSessions } from '../schema/agent.js';
import { agentHandoffs, agentLedgerEntries, agentTurns } from '../schema/agent-durable.js';
import { stores, tenants, users } from '../schema/tenant.js';
import { escapeLikePattern } from './agent-session-visibility.js';

export interface AdminAgentSessionListFilter {
  readonly tenantKeyword?: string;
  readonly tenantId?: TenantId;
  readonly storeId?: StoreId;
  readonly agentCode?: string;
  readonly toolName?: string;
  readonly status?: string;
  readonly hasDelegation?: boolean;
  readonly hasHandoff?: boolean;
  readonly hasError?: boolean;
  readonly hasActiveRun?: boolean;
  readonly traceId?: string;
  readonly sessionId?: SessionId;
  readonly from: Date;
  readonly to: Date;
  readonly page: number;
  readonly pageSize: number;
}

/**
 * 管理端跨租户会话检索仓储（严格 PlatformTx，强制时间窗 <= 30 天，批量 IN 补齐可读名称防 N+1）
 */
export const agentSessionAdminRepository = {
  async listAdminSessionsPlatform(
    tx: PlatformTx,
    filter: AdminAgentSessionListFilter,
  ): Promise<{ readonly items: readonly AdminAgentSessionListItemDto[]; readonly total: number }> {
    const maxWindowMs = AGENT_OBSERVABILITY_MAX_WINDOW_DAYS * 24 * 60 * 60 * 1_000;
    const effectiveFrom =
      filter.to.getTime() - filter.from.getTime() > maxWindowMs
        ? new Date(filter.to.getTime() - maxWindowMs)
        : filter.from;

    const conds: SQL[] = [
      isNull(agentSessions.deletedAt),
      gte(agentSessions.lastActiveAt, effectiveFrom),
      lt(agentSessions.lastActiveAt, filter.to),
    ];

    if (filter.tenantId) conds.push(eq(agentSessions.tenantId, filter.tenantId));
    if (filter.storeId) conds.push(eq(agentSessions.storeId, filter.storeId));
    if (filter.agentCode) conds.push(eq(agentSessions.agentCode, filter.agentCode));
    if (filter.status) conds.push(eq(agentSessions.status, filter.status as 'ACTIVE' | 'ARCHIVED'));
    if (filter.sessionId) conds.push(eq(agentSessions.id, filter.sessionId));

    const kw = filter.tenantKeyword?.trim();
    if (kw) {
      const matchedTenants = await tx
        .select({ id: tenants.id })
        .from(tenants)
        .where(or(ilike(tenants.name, `%${escapeLikePattern(kw)}%`), eq(tenants.id, kw))!)
        .limit(100);
      const matchedIds = matchedTenants.map((t) => t.id);
      if (matchedIds.length === 0) return { items: [], total: 0 };
      conds.push(inArray(agentSessions.tenantId, matchedIds));
    }

    if (filter.traceId?.trim()) {
      const tid = filter.traceId.trim();
      conds.push(
        sql`EXISTS (SELECT 1 FROM agent_runs r WHERE r.tenant_id = ${agentSessions.tenantId} AND r.session_id = ${agentSessions.id} AND r.trace_id = ${tid})`,
      );
    }
    if (filter.hasDelegation) {
      conds.push(
        sql`EXISTS (SELECT 1 FROM agent_ledger_entries l WHERE l.tenant_id = ${agentSessions.tenantId} AND l.session_id = ${agentSessions.id} AND l.entry_kind = 'DELEGATION')`,
      );
    }
    if (filter.hasHandoff) {
      conds.push(
        sql`EXISTS (SELECT 1 FROM agent_handoffs h WHERE h.tenant_id = ${agentSessions.tenantId} AND (h.source_session_id = ${agentSessions.id} OR h.target_session_id = ${agentSessions.id}))`,
      );
    }
    const tool = filter.toolName?.trim();
    if (tool) {
      // 按工具名筛选（与异常工具榜口径对齐：限定 TOOL_CALL，叠加 hasError 时精准匹配 FAILED/NEEDS_RECONCILE）
      conds.push(
        filter.hasError
          ? sql`EXISTS (SELECT 1 FROM agent_ledger_entries l WHERE l.tenant_id = ${agentSessions.tenantId} AND l.session_id = ${agentSessions.id} AND l.entry_kind = 'TOOL_CALL' AND l.tool_name = ${tool} AND l.status IN ('FAILED', 'NEEDS_RECONCILE'))`
          : sql`EXISTS (SELECT 1 FROM agent_ledger_entries l WHERE l.tenant_id = ${agentSessions.tenantId} AND l.session_id = ${agentSessions.id} AND l.entry_kind = 'TOOL_CALL' AND l.tool_name = ${tool})`,
      );
    } else if (filter.hasError) {
      // 与大盘异常统计口径对齐：含 FAILED / ABORTED / 非正常结束 / 工具调用报错
      conds.push(
        sql`EXISTS (SELECT 1 FROM agent_runs r WHERE r.tenant_id = ${agentSessions.tenantId} AND r.session_id = ${agentSessions.id} AND (r.status IN ('FAILED', 'ABORTED') OR (r.turn_end_reason IS NOT NULL AND r.turn_end_reason <> 'COMPLETED') OR r.tool_error_count > 0))`,
      );
    }
    if (filter.hasActiveRun) {
      conds.push(
        sql`EXISTS (SELECT 1 FROM agent_turns t WHERE t.tenant_id = ${agentSessions.tenantId} AND t.session_id = ${agentSessions.id} AND t.status IN ('QUEUED', 'RUNNING', 'WAITING', 'PAUSED', 'CANCELLING'))`,
      );
    }

    const whereClause = and(...conds);
    const page = Math.max(1, filter.page);
    const pageSize = Math.max(1, Math.min(50, filter.pageSize));
    const offset = (page - 1) * pageSize;

    const [countRow] = await tx
      .select({ total: sql<number>`COUNT(*)::int` })
      .from(agentSessions)
      .where(whereClause);
    const total = Number(countRow?.total ?? 0);
    if (total === 0) return { items: [], total: 0 };

    const rows = await tx
      .select()
      .from(agentSessions)
      .where(whereClause)
      .orderBy(desc(agentSessions.lastActiveAt), desc(agentSessions.id))
      .limit(pageSize)
      .offset(offset);

    const sessionIds = rows.map((r) => r.id);
    const tenantIds = [...new Set(rows.map((r) => r.tenantId))];
    const storeIds = [...new Set(rows.map((r) => r.storeId).filter((v): v is string => Boolean(v)))];
    const userIds = [...new Set(rows.map((r) => r.createdBy))];
    const agentCodes = [...new Set(rows.map((r) => r.agentCode))];

    const [tenantRows, storeRows, userRows, presetRows, dlgStats, hndStats, runStats, activeTurns] =
      await Promise.all([
        tx.select({ id: tenants.id, name: tenants.name }).from(tenants).where(inArray(tenants.id, tenantIds)),
        storeIds.length > 0
          ? tx.select({ id: stores.id, name: stores.name }).from(stores).where(inArray(stores.id, storeIds))
          : Promise.resolve([]),
        tx.select({ id: users.id, displayName: users.displayName }).from(users).where(inArray(users.id, userIds)),
        tx
          .select({ agentCode: agentPresets.agentCode, name: agentPresets.name })
          .from(agentPresets)
          .where(inArray(agentPresets.agentCode, agentCodes)),
        tx
          .select({ sessionId: agentLedgerEntries.sessionId, cnt: sql<number>`COUNT(*)::int` })
          .from(agentLedgerEntries)
          .where(and(inArray(agentLedgerEntries.sessionId, sessionIds), eq(agentLedgerEntries.entryKind, 'DELEGATION')))
          .groupBy(agentLedgerEntries.sessionId),
        tx
          .select({ sessionId: agentHandoffs.sourceSessionId, cnt: sql<number>`COUNT(*)::int` })
          .from(agentHandoffs)
          .where(inArray(agentHandoffs.sourceSessionId, sessionIds))
          .groupBy(agentHandoffs.sourceSessionId),
        tx
          .select({
            sessionId: agentRuns.sessionId,
            hasError: sql<boolean>`BOOL_OR(${agentRuns.status} IN ('FAILED', 'ABORTED') OR (${agentRuns.turnEndReason} IS NOT NULL AND ${agentRuns.turnEndReason} <> 'COMPLETED') OR ${agentRuns.toolErrorCount} > 0)`,
            lastTraceId: sql<string | null>`(ARRAY_AGG(${agentRuns.traceId} ORDER BY ${agentRuns.createdAt} DESC))[1]`,
          })
          .from(agentRuns)
          .where(inArray(agentRuns.sessionId, sessionIds))
          .groupBy(agentRuns.sessionId),
        tx
          .select({ sessionId: agentTurns.sessionId })
          .from(agentTurns)
          .where(
            and(
              inArray(agentTurns.sessionId, sessionIds),
              inArray(agentTurns.status, ['QUEUED', 'RUNNING', 'WAITING', 'PAUSED', 'CANCELLING']),
            ),
          )
          .groupBy(agentTurns.sessionId),
      ]);

    const tenantMap = new Map(tenantRows.map((t) => [t.id, t.name]));
    const storeMap = new Map(storeRows.map((s) => [s.id, s.name]));
    const userMap = new Map(userRows.map((u) => [u.id, u.displayName]));
    const presetMap = new Map(presetRows.map((p) => [p.agentCode, p.name]));
    const dlgMap = new Map(dlgStats.map((d) => [d.sessionId, Number(d.cnt ?? 0)]));
    const hndMap = new Map(
      hndStats
        .filter((h): h is { sessionId: string; cnt: number } => h.sessionId !== null)
        .map((h) => [h.sessionId, Number(h.cnt ?? 0)]),
    );
    const runMap = new Map(runStats.map((r) => [r.sessionId, r]));
    const activeSet = new Set(activeTurns.map((a) => a.sessionId));

    const items: AdminAgentSessionListItemDto[] = rows.map((r) => {
      const catalogEntry = OFFICIAL_AI_AGENT_CATALOG[r.agentCode as keyof typeof OFFICIAL_AI_AGENT_CATALOG];
      const runInfo = runMap.get(r.id);
      return {
        sessionId: r.id as SessionId,
        tenantId: r.tenantId as TenantId,
        tenantName: tenantMap.get(r.tenantId) ?? '未知租户',
        storeId: r.storeId,
        storeName: r.storeId ? (storeMap.get(r.storeId) ?? '未命名门店') : null,
        createdBy: r.createdBy,
        creatorName: userMap.get(r.createdBy) ?? '未知成员',
        agentCode: r.agentCode,
        agentName: presetMap.get(r.agentCode) ?? catalogEntry?.name ?? r.agentCode,
        title: r.title,
        status: r.status,
        spawnSource: r.spawnSource,
        eventCount: r.eventCount,
        delegationCount: dlgMap.get(r.id) ?? 0,
        handoffCount: hndMap.get(r.id) ?? 0,
        hasError: Boolean(runInfo?.hasError),
        hasActiveRun: activeSet.has(r.id),
        lastTraceId: runInfo?.lastTraceId ?? r.rootTraceId ?? null,
        lastActiveAt: r.lastActiveAt.toISOString(),
        createdAt: r.createdAt.toISOString(),
      };
    });

    return { items, total };
  },
};
