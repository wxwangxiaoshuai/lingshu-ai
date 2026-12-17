import { and, eq, sql } from 'drizzle-orm';
import {
  AGENT_DURABLE_INVARIANTS,
  IdFactory,
  type AgentThreadId,
  type AgentTurnId,
  type FileId,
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
import { agentTurns, type AgentThreadRow } from '../schema/agent-durable.js';
import { agentEventRepository } from './agent-event.repo.js';

export interface CreditBlockedExchangeInput {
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
  readonly userPayload: Record<string, unknown>;
  readonly assistantPayload: Record<string, unknown>;
  /** 终态错误码，供历史区分中断原因；Worker 不会认领 COMPLETED */
  readonly errorCode: string;
  readonly now?: Date;
}

/**
 * 受理前中断时写入已终结 Turn 与可回放事件。
 * 状态直接为 COMPLETED，Worker 不会认领，同 clientRequestId 重放不重复落库。
 */
export async function recordCreditBlockedExchange(
  tx: TenantTx,
  tenantId: TenantId,
  input: CreditBlockedExchangeInput,
): Promise<number | null> {
  const now = input.now ?? new Date();
  const threadId = input.thread.id as AgentThreadId;
  const scope = createTenantScope(tx, tenantId);
  const existing = await scope
    .selectFrom(agentTurns, eq(agentTurns.threadId, threadId), eq(agentTurns.clientRequestId, input.clientRequestId))
    .limit(1);
  if (existing[0]) return null;

  const turnId = IdFactory.agentTurn();
  await insertCompletedTurn(tx, tenantId, input, threadId, turnId, now);
  const seqs = await agentEventRepository.appendEventsAtomic(tx, tenantId, {
    sessionId: input.sessionId,
    threadId,
    turnId,
    events: [
      { eventType: 'user/message', payloadJson: { ...input.userPayload, turnId } },
      { eventType: 'assistant/message', payloadJson: { ...input.assistantPayload, turnId } },
    ],
    now,
  });
  return seqs[seqs.length - 1] ?? null;
}

async function insertCompletedTurn(
  tx: TenantTx,
  tenantId: TenantId,
  input: CreditBlockedExchangeInput,
  threadId: AgentThreadId,
  turnId: AgentTurnId,
  now: Date,
): Promise<void> {
  const scope = createTenantScope(tx, tenantId);
  const orderRes = await tx
    .select({ maxOrder: sql<string>`COALESCE(MAX(${agentTurns.queueOrder}), 0)` })
    .from(agentTurns)
    .where(and(eq(agentTurns.tenantId, tenantId), eq(agentTurns.threadId, threadId)));
  const segment: TurnInputSegment = {
    clientRequestId: input.clientRequestId,
    content: input.content,
    fileIds: [...input.fileIds],
    receivedAtIso: now.toISOString(),
    triggeredBy: input.triggeredBy,
  };
  await scope.tx.insert(agentTurns).values({
    id: turnId,
    tenantId,
    sessionId: input.sessionId,
    threadId,
    triggeredBy: input.triggeredBy,
    actorRole: input.actorRole,
    storeId: input.storeId ?? null,
    traceId: input.traceId,
    clientRequestId: input.clientRequestId,
    queueOrder: Number(orderRes[0]?.maxOrder ?? 0) + 1,
    scheduledAt: now,
    inputSegmentsJson: [segment],
    coalesceSealed: true,
    totalInputChars: input.content.length,
    executionOptionsJson: input.executionOptions ?? {},
    status: 'COMPLETED',
    errorCode: input.errorCode,
    finishedAt: now,
    leaseFencingToken: 0,
    retryCount: 0,
    maxRetries: AGENT_DURABLE_INVARIANTS.DEFAULT_TURN_MAX_RETRIES,
    pendingSteersJson: [],
    createdAt: now,
    updatedAt: now,
  });
}
