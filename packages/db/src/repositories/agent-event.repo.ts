import { and, asc, desc, eq, gt, lt, sql } from 'drizzle-orm';
import {
  IdFactory,
  type AgentEventId,
  type AgentRunId,
  type AgentThreadId,
  type AgentTurnId,
  type SessionId,
  type TenantId,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { agentSessions } from '../schema/agent.js';
import { agentEvents, type AgentEventRow } from '../schema/agent-durable.js';

export type { AgentEventRow };

export interface AppendDurableEventItem {
  readonly id?: AgentEventId;
  readonly eventType: string;
  readonly payloadJson: Record<string, unknown>;
  readonly ignorable?: boolean;
  readonly surfaceOpJson?: Record<string, unknown> | null;
  readonly createdAt?: Date;
}

/** 统一会话事件投影结构（对齐 Session Format v4 LingshuSessionEvent 字段） */
export interface DurableSessionEventView {
  readonly type: string;
  readonly seq: number;
  readonly time: number;
  readonly turnId?: AgentTurnId | null;
  readonly data: Record<string, unknown>;
  readonly ignorable?: true;
  readonly surfaceOp?: 'append' | { readonly op: 'replace'; readonly startSeq: number; readonly endSeq: number };
}

/** P1-3：统一纯函数收口 agent_events 行到 LingshuSessionEvent 映射 */
export function toLingshuSessionEvent(row: AgentEventRow): DurableSessionEventView {
  return {
    type: row.eventType,
    seq: row.seq,
    time: row.createdAt.getTime(),
    ...(row.turnId ? { turnId: row.turnId as AgentTurnId } : {}),
    data: row.payloadJson ?? {},
    ...(row.ignorable ? { ignorable: true as const } : {}),
    ...(row.surfaceOpJson
      ? {
          surfaceOp: row.surfaceOpJson as unknown as
            | 'append'
            | { readonly op: 'replace'; readonly startSeq: number; readonly endSeq: number },
        }
      : {}),
  };
}

const DISPLAY_MESSAGE_EVENT_TYPES = new Set(['user/message', 'assistant/message']);

/**
 * 截断并反转为正序后，弹出头部位于第一条展示消息之前的所有附属事件
 * （如紧跟第 N+1 条旧消息的 plugin:lingshu/compliance-annotate、hitl-suspended、auth-suspended、a2ui/surface），
 * 防止当前页首条成为无主孤立事件，并使 oldestSeq 严格对齐首条展示消息的 seq。
 */
function trimLeadingOrphanEvents(chronological: AgentEventRow[]): AgentEventRow[] {
  const firstDisplayIdx = chronological.findIndex((row) => DISPLAY_MESSAGE_EVENT_TYPES.has(row.eventType));
  if (firstDisplayIdx <= 0) return chronological;
  return chronological.slice(firstDisplayIdx);
}

export const agentEventRepository = {
  /**
   * 原子推进 agent_sessions.last_event_seq（并同步维护 event_count = last_event_seq）并批量写入 agent_events：
   * 返回本次分配的严格单调连续 seq 列表。
   */
  async appendEventsAtomic(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly sessionId: SessionId;
      readonly threadId: AgentThreadId;
      readonly turnId?: AgentTurnId | null;
      readonly runId?: AgentRunId | null;
      readonly events: readonly AppendDurableEventItem[];
      readonly now?: Date;
    },
  ): Promise<number[]> {
    if (input.events.length === 0) return [];

    const scope = createTenantScope(tx, tenantId);
    const now = input.now ?? new Date();
    const count = input.events.length;

    const updatedSessions = await scope
      .update(
        agentSessions,
        {
          lastEventSeq: sql`${agentSessions.lastEventSeq} + ${count}`,
          eventCount: sql`${agentSessions.lastEventSeq} + ${count}`,
          ...(input.runId ? { lastRunId: input.runId } : {}),
          lastActiveAt: now,
          updatedAt: now,
        },
        eq(agentSessions.id, input.sessionId),
      )
      .returning({ lastEventSeq: agentSessions.lastEventSeq });

    const sessionRow = updatedSessions[0];
    if (!sessionRow) {
      throw new Error(`会话不存在，无法追加事件: sessionId=${input.sessionId}`);
    }

    const endSeq = sessionRow.lastEventSeq;
    const startSeq = endSeq - count + 1;
    const assignedSeqs: number[] = [];

    const rowsToInsert = input.events.map((evt, idx) => {
      const seq = startSeq + idx;
      assignedSeqs.push(seq);
      return {
        id: evt.id ?? IdFactory.agentEvent(),
        tenantId,
        sessionId: input.sessionId,
        seq,
        threadId: input.threadId,
        turnId: input.turnId ?? null,
        runId: input.runId ?? null,
        eventType: evt.eventType,
        payloadJson: evt.payloadJson,
        ignorable: evt.ignorable ?? false,
        surfaceOpJson: evt.surfaceOpJson ?? null,
        createdAt: evt.createdAt ?? now,
      };
    });

    await scope.tx.insert(agentEvents).values(rowsToInsert);
    return assignedSeqs;
  },

  /** 按会话 seq > afterSeq 顺序读取全部热事件（供会话详情投影与冷归档使用） */
  async listBySessionAfterSeq(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
    afterSeq = 0,
    limit?: number,
  ): Promise<AgentEventRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const query = scope
      .selectFrom(agentEvents, eq(agentEvents.sessionId, sessionId), gt(agentEvents.seq, afterSeq))
      .orderBy(asc(agentEvents.seq));
    return limit !== undefined ? query.limit(limit) : query;
  },

  /**
   * 逆序窗口分批扫描会话展示消息事件（复用 (tenant_id, session_id, seq) 唯一索引）：
   * 收集最近 messageLimit 条展示消息（user/message 或 assistant/message）及其后续附属事件；
   * 若存在更早展示消息则截断、反转为正序并弹出头部无主附属事件，确保 oldestSeq 严格对齐首条展示消息。
   */
  async listRecentWindowBySession(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
    opts: { readonly beforeSeq?: number; readonly messageLimit: number },
  ): Promise<{
    readonly events: AgentEventRow[];
    readonly hasEarlier: boolean;
    readonly oldestSeq: number | null;
  }> {
    const scope = createTenantScope(tx, tenantId);
    const targetMessages = Math.max(1, Math.min(50, opts.messageLimit));
    const batchSize = Math.max(100, targetMessages * 3);

    const collectedDesc: AgentEventRow[] = [];
    let upperSeq = opts.beforeSeq;
    let displayMsgCount = 0;
    let reachedBeginning = false;

    while (displayMsgCount <= targetMessages) {
      const rows = await scope
        .selectFrom(
          agentEvents,
          eq(agentEvents.sessionId, sessionId),
          ...(upperSeq !== undefined ? [lt(agentEvents.seq, upperSeq)] : []),
        )
        .orderBy(desc(agentEvents.seq))
        .limit(batchSize);

      if (rows.length === 0) {
        reachedBeginning = true;
        break;
      }

      for (const row of rows) {
        if (DISPLAY_MESSAGE_EVENT_TYPES.has(row.eventType)) {
          displayMsgCount += 1;
          if (displayMsgCount > targetMessages) {
            const trimmed = trimLeadingOrphanEvents(collectedDesc.reverse());
            return {
              events: trimmed,
              hasEarlier: true,
              oldestSeq: trimmed[0]?.seq ?? null,
            };
          }
        }
        collectedDesc.push(row);
      }

      upperSeq = rows[rows.length - 1]!.seq;
      if (rows.length < batchSize) {
        reachedBeginning = true;
        break;
      }
    }

    const chronological = collectedDesc.reverse();
    return {
      events: chronological,
      hasEarlier: !reachedBeginning,
      oldestSeq: chronological[0]?.seq ?? null,
    };
  },

  /**
   * 定位最近一次 compaction/summary 事件并读取 coveredUntilSeq 之后的全部有效上下文事件：
   * 返回 { compactionEvent, coveredUntilSeq, events }。
   */
  async listSinceLastCompaction(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
  ): Promise<{
    readonly compactionEvent: AgentEventRow | null;
    readonly coveredUntilSeq: number;
    readonly events: AgentEventRow[];
  }> {
    const scope = createTenantScope(tx, tenantId);
    const compRows = await scope
      .selectFrom(
        agentEvents,
        eq(agentEvents.sessionId, sessionId),
        eq(agentEvents.eventType, 'compaction/summary'),
      )
      .orderBy(desc(agentEvents.seq))
      .limit(1);

    const compactionEvent = compRows[0] ?? null;
    const rawCovered = compactionEvent?.payloadJson?.['coveredUntilSeq'];
    const coveredUntilSeq = typeof rawCovered === 'number' && Number.isFinite(rawCovered) ? rawCovered : 0;

    const events = await this.listBySessionAfterSeq(tx, tenantId, sessionId, coveredUntilSeq);
    return { compactionEvent, coveredUntilSeq, events };
  },

  /** P2-3：判定指定 Turn 是否已写入特定类型事件（如 user/message），防止崩溃接管重复写入 */
  async hasTurnEventType(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
    eventType: string,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentEvents, and(eq(agentEvents.turnId, turnId), eq(agentEvents.eventType, eventType)))
      .limit(1);
    return rows.length > 0;
  },

  async listByTurn(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
  ): Promise<AgentEventRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(agentEvents, eq(agentEvents.turnId, turnId)).orderBy(asc(agentEvents.seq));
  },

  /** 在 Fencing 保护的里程碑事务内合并补丁字段（如 usagePoints 或 BUFFER_BEFORE_SEND 审改文本） */
  async patchEventPayload(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly sessionId: SessionId;
      readonly seq: number;
      readonly patch: Record<string, unknown>;
    },
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    const patchJson = JSON.stringify(input.patch);
    await scope.update(
      agentEvents,
      {
        payloadJson: sql`${agentEvents.payloadJson} || ${patchJson}::jsonb`,
      },
      eq(agentEvents.sessionId, input.sessionId),
      eq(agentEvents.seq, input.seq),
    );
  },

  /** 平台回放与运维查询：跨租户只读列出指定会话的 PG 热事件 */
  async listBySessionPlatform(
    tx: PlatformTx,
    tenantId: TenantId,
    sessionId: SessionId,
    afterSeq = 0,
  ): Promise<AgentEventRow[]> {
    return tx
      .select()
      .from(agentEvents)
      .where(
        and(
          eq(agentEvents.tenantId, tenantId),
          eq(agentEvents.sessionId, sessionId),
          gt(agentEvents.seq, afterSeq),
        ),
      )
      .orderBy(asc(agentEvents.seq));
  },
};
