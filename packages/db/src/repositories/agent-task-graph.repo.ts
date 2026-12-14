import { and, asc, eq, inArray, or } from 'drizzle-orm';
import type { AgentTurnId, SessionId, TenantId } from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { agentRuns, hitlApprovals } from '../schema/agent.js';
import {
  agentHandoffs,
  agentLedgerEntries,
  agentThreads,
  agentTurns,
  type AgentHandoffRow,
  type AgentLedgerEntryRow,
  type AgentThreadRow,
  type AgentTurnRow,
} from '../schema/agent-durable.js';

type AgentRunRow = typeof agentRuns.$inferSelect;
type HitlApprovalRow = typeof hitlApprovals.$inferSelect;

export interface SessionTaskGraphRawBundle {
  readonly threads: readonly AgentThreadRow[];
  readonly turns: readonly AgentTurnRow[];
  readonly runs: readonly AgentRunRow[];
  readonly ledgerEntries: readonly AgentLedgerEntryRow[];
  readonly handoffs: readonly AgentHandoffRow[];
  readonly approvals: readonly HitlApprovalRow[];
}

/**
 * Turn 级 TaskGraph 批量实时投影仓储（零 N+1，同事务顺序查询避免单连接并发弃用告警）
 * - 租户侧严格 TenantTx + createTenantScope，限定目标 Turn 及其 1~2 层委派子树
 * - 管理端严格 *Platform + PlatformTx，支持可选 turnId 过滤或全会话读取
 */
export const agentTaskGraphRepository = {
  async queryTurnTaskGraph(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
    turnId: AgentTurnId,
  ): Promise<SessionTaskGraphRawBundle> {
    const scope = createTenantScope(tx, tenantId);
    const rootTurns = await scope.selectFrom(
      agentTurns,
      eq(agentTurns.sessionId, sessionId),
      eq(agentTurns.id, turnId),
    );
    if (rootTurns.length === 0) {
      return { threads: [], turns: [], runs: [], ledgerEntries: [], handoffs: [], approvals: [] };
    }

    const turnIdSet = new Set<string>([turnId]);
    const threadIdSet = new Set<string>([rootTurns[0]!.threadId]);

    // 按最大 2 层委派深度逐层收敛子树 Turn 与 Thread 范围，避免加载整个长会话
    let frontierTurnIds: string[] = [turnId];
    const allLedgerEntries: AgentLedgerEntryRow[] = [];
    for (let depth = 0; depth < 3 && frontierTurnIds.length > 0; depth += 1) {
      const entries = await scope
        .selectFrom(
          agentLedgerEntries,
          eq(agentLedgerEntries.sessionId, sessionId),
          inArray(agentLedgerEntries.turnId, frontierTurnIds),
        )
        .orderBy(asc(agentLedgerEntries.stepSeq), asc(agentLedgerEntries.createdAt));
      allLedgerEntries.push(...entries);

      const nextFrontier: string[] = [];
      for (const entry of entries) {
        threadIdSet.add(entry.threadId);
        if (entry.entryKind !== 'DELEGATION') continue;
        const input = entry.inputJson;
        if (typeof input?.childThreadId === 'string') threadIdSet.add(input.childThreadId);
        if (typeof input?.childTurnId === 'string' && !turnIdSet.has(input.childTurnId)) {
          turnIdSet.add(input.childTurnId);
          nextFrontier.push(input.childTurnId);
        }
      }
      frontierTurnIds = nextFrontier;
    }

    const allTurnIds = [...turnIdSet];
    const allThreadIds = [...threadIdSet];

    const threads = await scope
      .selectFrom(agentThreads, eq(agentThreads.sessionId, sessionId), inArray(agentThreads.id, allThreadIds))
      .orderBy(asc(agentThreads.depth), asc(agentThreads.createdAt));
    const turns = await scope
      .selectFrom(agentTurns, eq(agentTurns.sessionId, sessionId), inArray(agentTurns.id, allTurnIds))
      .orderBy(asc(agentTurns.createdAt));
    const runs = await scope
      .selectFrom(agentRuns, eq(agentRuns.sessionId, sessionId), inArray(agentRuns.turnId, allTurnIds))
      .orderBy(asc(agentRuns.createdAt));
    const handoffs = await scope
      .selectFrom(
        agentHandoffs,
        eq(agentHandoffs.sourceSessionId, sessionId),
        inArray(agentHandoffs.sourceTurnId, allTurnIds),
      )
      .orderBy(asc(agentHandoffs.createdAt));
    const approvals = await scope
      .selectFrom(hitlApprovals, eq(hitlApprovals.sessionId, sessionId), inArray(hitlApprovals.turnId, allTurnIds))
      .orderBy(asc(hitlApprovals.createdAt));

    return { threads, turns, runs, ledgerEntries: allLedgerEntries, handoffs, approvals };
  },

  async querySessionTaskGraphsPlatform(
    tx: PlatformTx,
    tenantId: TenantId,
    sessionId: SessionId,
    turnId?: AgentTurnId,
  ): Promise<SessionTaskGraphRawBundle> {
    if (turnId) {
      const rootTurns = await tx
        .select()
        .from(agentTurns)
        .where(and(eq(agentTurns.tenantId, tenantId), eq(agentTurns.sessionId, sessionId), eq(agentTurns.id, turnId)));
      if (rootTurns.length === 0) {
        return { threads: [], turns: [], runs: [], ledgerEntries: [], handoffs: [], approvals: [] };
      }
      const turnIdSet = new Set<string>([turnId]);
      const threadIdSet = new Set<string>([rootTurns[0]!.threadId]);
      let frontierTurnIds: string[] = [turnId];
      const allLedgerEntries: AgentLedgerEntryRow[] = [];
      for (let depth = 0; depth < 3 && frontierTurnIds.length > 0; depth += 1) {
        const entries = await tx
          .select()
          .from(agentLedgerEntries)
          .where(
            and(
              eq(agentLedgerEntries.tenantId, tenantId),
              eq(agentLedgerEntries.sessionId, sessionId),
              inArray(agentLedgerEntries.turnId, frontierTurnIds),
            ),
          )
          .orderBy(asc(agentLedgerEntries.stepSeq), asc(agentLedgerEntries.createdAt));
        allLedgerEntries.push(...entries);
        const nextFrontier: string[] = [];
        for (const entry of entries) {
          threadIdSet.add(entry.threadId);
          if (entry.entryKind !== 'DELEGATION') continue;
          const input = entry.inputJson;
          if (typeof input?.childThreadId === 'string') threadIdSet.add(input.childThreadId);
          if (typeof input?.childTurnId === 'string' && !turnIdSet.has(input.childTurnId)) {
            turnIdSet.add(input.childTurnId);
            nextFrontier.push(input.childTurnId);
          }
        }
        frontierTurnIds = nextFrontier;
      }
      const allTurnIds = [...turnIdSet];
      const allThreadIds = [...threadIdSet];
      const threads = await tx
        .select()
        .from(agentThreads)
        .where(
          and(
            eq(agentThreads.tenantId, tenantId),
            eq(agentThreads.sessionId, sessionId),
            inArray(agentThreads.id, allThreadIds),
          ),
        )
        .orderBy(asc(agentThreads.depth), asc(agentThreads.createdAt));
      const turns = await tx
        .select()
        .from(agentTurns)
        .where(
          and(
            eq(agentTurns.tenantId, tenantId),
            eq(agentTurns.sessionId, sessionId),
            inArray(agentTurns.id, allTurnIds),
          ),
        )
        .orderBy(asc(agentTurns.createdAt));
      const runs = await tx
        .select()
        .from(agentRuns)
        .where(
          and(
            eq(agentRuns.tenantId, tenantId),
            eq(agentRuns.sessionId, sessionId),
            inArray(agentRuns.turnId, allTurnIds),
          ),
        )
        .orderBy(asc(agentRuns.createdAt));
      const handoffs = await tx
        .select()
        .from(agentHandoffs)
        .where(
          and(
            eq(agentHandoffs.tenantId, tenantId),
            or(
              and(eq(agentHandoffs.sourceSessionId, sessionId), inArray(agentHandoffs.sourceTurnId, allTurnIds)),
              eq(agentHandoffs.targetSessionId, sessionId),
            )!,
          ),
        )
        .orderBy(asc(agentHandoffs.createdAt));
      const approvals = await tx
        .select()
        .from(hitlApprovals)
        .where(
          and(
            eq(hitlApprovals.tenantId, tenantId),
            eq(hitlApprovals.sessionId, sessionId),
            inArray(hitlApprovals.turnId, allTurnIds),
          ),
        )
        .orderBy(asc(hitlApprovals.createdAt));
      return { threads, turns, runs, ledgerEntries: allLedgerEntries, handoffs, approvals };
    }

    const threads = await tx
      .select()
      .from(agentThreads)
      .where(and(eq(agentThreads.tenantId, tenantId), eq(agentThreads.sessionId, sessionId)))
      .orderBy(asc(agentThreads.depth), asc(agentThreads.createdAt));
    const turns = await tx
      .select()
      .from(agentTurns)
      .where(and(eq(agentTurns.tenantId, tenantId), eq(agentTurns.sessionId, sessionId)))
      .orderBy(asc(agentTurns.createdAt));
    const runs = await tx
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.tenantId, tenantId), eq(agentRuns.sessionId, sessionId)))
      .orderBy(asc(agentRuns.createdAt));
    const ledgerEntries = await tx
      .select()
      .from(agentLedgerEntries)
      .where(and(eq(agentLedgerEntries.tenantId, tenantId), eq(agentLedgerEntries.sessionId, sessionId)))
      .orderBy(asc(agentLedgerEntries.stepSeq), asc(agentLedgerEntries.createdAt));
    const handoffs = await tx
      .select()
      .from(agentHandoffs)
      .where(
        and(
          eq(agentHandoffs.tenantId, tenantId),
          or(eq(agentHandoffs.sourceSessionId, sessionId), eq(agentHandoffs.targetSessionId, sessionId))!,
        ),
      )
      .orderBy(asc(agentHandoffs.createdAt));
    const approvals = await tx
      .select()
      .from(hitlApprovals)
      .where(and(eq(hitlApprovals.tenantId, tenantId), eq(hitlApprovals.sessionId, sessionId)))
      .orderBy(asc(hitlApprovals.createdAt));
    return { threads, turns, runs, ledgerEntries, handoffs, approvals };
  },
};
