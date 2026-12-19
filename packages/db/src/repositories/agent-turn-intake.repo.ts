import { and, desc, eq, sql } from 'drizzle-orm';
import {
  AGENT_DURABLE_INVARIANTS,
  IdFactory,
  type AgentThreadId,
  type AgentTurnId,
  type FileId,
  type SendMessageReceiptDto,
  type SessionId,
  type StoreId,
  type TenantId,
  type TraceId,
  type TurnInputSegment,
  type UserId,
  type UserRole,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { agentTurns, type AgentThreadRow, type AgentTurnRow } from '../schema/agent-durable.js';
import { assertSamePlaceholderIntent, assertSameTurnIntent, isPlaceholderTurn } from './agent-turn-intent.js';

export interface IntakeMessageInput {
  /** 子任务先写父账本，再以同一个标识入队。 */
  readonly allocatedTurnId?: AgentTurnId;
  readonly sessionId: SessionId;
  readonly thread: AgentThreadRow;
  readonly triggeredBy: UserId;
  readonly actorRole: UserRole;
  readonly storeId?: StoreId | null;
  readonly traceId: TraceId;
  readonly clientRequestId: string;
  readonly content: string;
  readonly fileIds: readonly FileId[];
  readonly executionOptions?: Record<string, unknown>;
  readonly maxRetries?: number;
  readonly now?: Date;
}

function toReceipt(turn: AgentTurnRow, coalesced: boolean): SendMessageReceiptDto {
  const segments = Array.isArray(turn.inputSegmentsJson) ? turn.inputSegmentsJson : [];
  return {
    sessionId: turn.sessionId as SessionId,
    threadId: turn.threadId as AgentThreadId,
    turnId: turn.id as AgentTurnId,
    status: turn.status,
    scheduledAt: turn.scheduledAt.toISOString(),
    coalesced,
    segmentCount: Math.max(1, segments.length),
  };
}

/**
 * 幂等查找：
 * 1. 先命中 (tenant_id, thread_id, client_request_id) 唯一索引；
 * 2. COALESCE_NEXT 策略下再扫描同 Thread 最近 20 条 Turn 的 input_segments_json（P2-2 窗口保护）。
 */
export async function findTurnByClientRequestId(
  tx: TenantTx,
  tenantId: TenantId,
  threadId: AgentThreadId,
  clientRequestId: string,
  scanWindow: number,
): Promise<AgentTurnRow | null> {
  const scope = createTenantScope(tx, tenantId);
  const direct = await scope
    .selectFrom(agentTurns, eq(agentTurns.threadId, threadId), eq(agentTurns.clientRequestId, clientRequestId))
    .limit(1);
  if (direct[0]) return direct[0];

  if (scanWindow <= 0) return null;

  const recent = await scope
    .selectFrom(agentTurns, eq(agentTurns.threadId, threadId))
    .orderBy(desc(agentTurns.queueOrder))
    .limit(scanWindow);

  for (const row of recent) {
    const segments = Array.isArray(row.inputSegmentsJson) ? row.inputSegmentsJson : [];
    if (segments.some((seg) => seg.clientRequestId === clientRequestId)) {
      return row;
    }
  }
  return null;
}

async function findLatestOpenQueuedTurn(
  tx: TenantTx,
  tenantId: TenantId,
  threadId: AgentThreadId,
): Promise<AgentTurnRow | null> {
  const scope = createTenantScope(tx, tenantId);
  const rows = await scope
    .selectFrom(
      agentTurns,
      eq(agentTurns.threadId, threadId),
      eq(agentTurns.status, 'QUEUED'),
      eq(agentTurns.coalesceSealed, false),
    )
    .orderBy(desc(agentTurns.queueOrder))
    .limit(1);
  return rows[0] ?? null;
}

/** P0-4 条件追加合并：强制带 status='QUEUED' AND coalesce_sealed=false RETURNING *，0 行说明刚被 Worker 抢占 */
async function appendSegmentToQueuedTurnConditional(
  tx: TenantTx,
  tenantId: TenantId,
  turnId: AgentTurnId,
  input: {
    readonly segments: readonly TurnInputSegment[];
    readonly totalInputChars: number;
    readonly coalesceSealed: boolean;
    readonly scheduledAt: Date;
    readonly now: Date;
  },
): Promise<AgentTurnRow | null> {
  const scope = createTenantScope(tx, tenantId);
  const rows = await scope
    .update(
      agentTurns,
      {
        inputSegmentsJson: [...input.segments],
        totalInputChars: input.totalInputChars,
        coalesceSealed: input.coalesceSealed,
        scheduledAt: input.scheduledAt,
        updatedAt: input.now,
      },
      eq(agentTurns.id, turnId),
      eq(agentTurns.status, 'QUEUED'),
      eq(agentTurns.coalesceSealed, false),
    )
    .returning();
  return rows[0] ?? null;
}

/** P0-4 条件封口旧 Turn：若已被抢占返回 0 行无副作用 */
async function sealQueuedTurnConditional(
  tx: TenantTx,
  tenantId: TenantId,
  turnId: AgentTurnId,
  now: Date,
): Promise<boolean> {
  const scope = createTenantScope(tx, tenantId);
  const rows = await scope
    .update(
      agentTurns,
      {
        coalesceSealed: true,
        scheduledAt: sql`LEAST(${agentTurns.scheduledAt}, ${now.toISOString()}::timestamptz)`,
        updatedAt: now,
      },
      eq(agentTurns.id, turnId),
      eq(agentTurns.status, 'QUEUED'),
      eq(agentTurns.coalesceSealed, false),
    )
    .returning({ id: agentTurns.id });
  return rows.length > 0;
}

async function promotePlaceholderTurn(
  tx: TenantTx,
  tenantId: TenantId,
  turn: AgentTurnRow,
  input: IntakeMessageInput,
  now: Date,
): Promise<AgentTurnRow> {
  const scope = createTenantScope(tx, tenantId);
  const [updated] = await scope
    .update(
      agentTurns,
      {
        status: 'QUEUED',
        errorCode: null,
        finishedAt: null,
        executionOptionsJson: input.executionOptions ?? {},
        scheduledAt: now,
        updatedAt: now,
      },
      eq(agentTurns.id, turn.id),
    )
    .returning();
  return updated ?? turn;
}

async function getNextQueueOrder(
  tx: TenantTx,
  tenantId: TenantId,
  threadId: AgentThreadId,
): Promise<number> {
  const res = await tx
    .select({ maxOrder: sql<string>`COALESCE(MAX(${agentTurns.queueOrder}), 0)` })
    .from(agentTurns)
    .where(and(eq(agentTurns.tenantId, tenantId), eq(agentTurns.threadId, threadId)));
  return Number(res[0]?.maxOrder ?? 0) + 1;
}

/**
 * 受理消息并写入/合并至 PG agent_turns：
 * 前置条件：调用方已在同一 TenantTx 内对 thread 行加 FOR UPDATE 锁。
 */
export async function intakeTurnMessage(
  tx: TenantTx,
  tenantId: TenantId,
  input: IntakeMessageInput,
): Promise<SendMessageReceiptDto> {
  const now = input.now ?? new Date();
  const threadId = input.thread.id as AgentThreadId;
  const policy = input.thread.intakePolicyJson;
  const isCoalesce = policy.inFlightPolicy === 'COALESCE_NEXT';

  // A. 幂等校验
  const existing = await findTurnByClientRequestId(
    tx,
    tenantId,
    threadId,
    input.clientRequestId,
    isCoalesce ? 20 : 0,
  );
  if (existing) {
    if (isPlaceholderTurn(existing)) {
      assertSamePlaceholderIntent(existing, input);
      // 门禁已由调用方放行：把占位提升为真正排队，不新开第二轮。
      const promoted = await promotePlaceholderTurn(tx, tenantId, existing, input, now);
      return toReceipt(promoted, false);
    }
    assertSameTurnIntent(existing, input);
    return toReceipt(existing, existing.clientRequestId !== input.clientRequestId);
  }

  const newSegment: TurnInputSegment = {
    clientRequestId: input.clientRequestId,
    content: input.content,
    fileIds: [...input.fileIds],
    receivedAtIso: now.toISOString(),
    triggeredBy: input.triggeredBy,
  };
  const newChars = input.content.length;

  // B. 私域防抖合并（COALESCE_NEXT）
  if (isCoalesce) {
    const openTurn = await findLatestOpenQueuedTurn(tx, tenantId, threadId);
    if (openTurn) {
      const prevSegments = Array.isArray(openTurn.inputSegmentsJson) ? openTurn.inputSegmentsJson : [];
      const firstIso = prevSegments[0]?.receivedAtIso ?? openTurn.createdAt.toISOString();
      const maxDeadlineMs = Date.parse(firstIso) + policy.maxDebounceMs;
      const withinMaxWindow = now.getTime() < maxDeadlineMs;
      const nextSegCount = prevSegments.length + 1;
      const nextChars = openTurn.totalInputChars + newChars;

      if (
        withinMaxWindow &&
        nextSegCount <= policy.maxCoalesceSegments &&
        nextChars <= policy.maxCoalesceChars
      ) {
        const hitCap =
          nextSegCount === policy.maxCoalesceSegments || nextChars === policy.maxCoalesceChars;
        const nextScheduledAt = hitCap
          ? now
          : new Date(Math.min(now.getTime() + policy.debounceWindowMs, maxDeadlineMs));

        const updated = await appendSegmentToQueuedTurnConditional(
          tx,
          tenantId,
          openTurn.id as AgentTurnId,
          {
            segments: [...prevSegments, newSegment],
            totalInputChars: nextChars,
            coalesceSealed: hitCap,
            scheduledAt: nextScheduledAt,
            now,
          },
        );
        if (updated) {
          return toReceipt(updated, true);
        }
        // updated === null：刚被 Worker 抢占置 RUNNING，安全降级新建下一个 QUEUED Turn
      } else {
        await sealQueuedTurnConditional(tx, tenantId, openTurn.id as AgentTurnId, now);
      }
    }
  }

  // C. 新建独立 QUEUED Turn
  const nextOrder = await getNextQueueOrder(tx, tenantId, threadId);
  const hitCapImmediately = !isCoalesce || newChars >= policy.maxCoalesceChars || policy.maxCoalesceSegments <= 1;
  const scheduledAt =
    isCoalesce && !hitCapImmediately && policy.debounceWindowMs > 0
      ? new Date(now.getTime() + policy.debounceWindowMs)
      : now;

  const scope = createTenantScope(tx, tenantId);
  const [created] = await scope.tx
    .insert(agentTurns)
    .values({
      id: input.allocatedTurnId ?? IdFactory.agentTurn(),
      tenantId,
      sessionId: input.sessionId,
      threadId,
      triggeredBy: input.triggeredBy,
      actorRole: input.actorRole,
      storeId: input.storeId ?? null,
      traceId: input.traceId,
      clientRequestId: input.clientRequestId,
      queueOrder: nextOrder,
      scheduledAt,
      inputSegmentsJson: [newSegment],
      coalesceSealed: hitCapImmediately,
      totalInputChars: newChars,
      executionOptionsJson: input.executionOptions ?? {},
      status: 'QUEUED',
      leaseFencingToken: 0,
      retryCount: 0,
      maxRetries: input.maxRetries ?? AGENT_DURABLE_INVARIANTS.DEFAULT_TURN_MAX_RETRIES,
      pendingSteersJson: [],
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return toReceipt(created!, false);
}
