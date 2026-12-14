import {
  agentEventRepository,
  agentLedgerRepository,
  agentSignalRepository,
  agentThreadRepository,
  agentThreadStateRepository,
  agentTurnRepository,
  type AgentThreadRow,
  type TenantTx,
} from '@lingshu/db';
import {
  AGENT_DELEGATION_INVARIANTS,
  OFFICIAL_AI_AGENT_CATALOG,
  SignalKeys,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnId,
  type AsyncInboxItem,
  type EvidenceRefItem,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';

export interface DeliverChildOutcomeInput {
  readonly childThreadId: AgentThreadId;
  readonly childTurnId: AgentTurnId;
  readonly status: 'COMPLETED' | 'FAILED' | 'CANCELLED';
  readonly summary: string;
  readonly outputRefs?: Record<string, string>;
  readonly evidenceRefs?: readonly EvidenceRefItem[];
  readonly qualityCheck?: Record<string, unknown>;
  readonly now?: Date;
}

export interface DeliverChildOutcomeResult {
  readonly wakeSessionId?: SessionId;
  readonly wakeTurnId?: AgentTurnId;
  readonly bufferedToInbox: boolean;
  readonly idempotentReplay?: boolean;
}

function resolveDisplayName(agentCode: string): string {
  const entry = OFFICIAL_AI_AGENT_CATALOG[agentCode as keyof typeof OFFICIAL_AI_AGENT_CATALOG];
  return entry?.name ?? agentCode;
}

function buildAsyncSummaryPrompt(items: readonly AsyncInboxItem[]): string {
  const lines = items.map((item, idx) => {
    const statusZh = item.status === 'COMPLETED' ? '已完成' : item.status === 'CANCELLED' ? '已取消' : '执行失败';
    return `${idx + 1}. 【${item.agentName}】（${statusZh}）：${item.summary}`;
  });
  return `以下是后台协同数字员工刚回传的任务结果，请简明汇总给商家并给出下一步建议：\n${lines.join('\n')}`;
}

async function appendAsyncInboxUpdatedEventInTx(
  tx: TenantTx,
  ctx: TenantContext,
  sessionId: SessionId,
  threadId: AgentThreadId,
  items: readonly AsyncInboxItem[],
  now: Date,
): Promise<void> {
  await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
    sessionId,
    threadId,
    events: [
      {
        eventType: 'async_inbox/updated',
        payloadJson: {
          threadId,
          count: items.length,
          items: items.map((i) => ({
            delegationId: i.delegationId,
            childThreadId: i.childThreadId,
            childTurnId: i.childTurnId,
            agentCode: i.agentCode,
            agentName: i.agentName,
            status: i.status,
            summary: i.summary.slice(0, 200),
            evidenceCount: i.evidenceCount,
            completedAt: i.completedAt,
          })),
        },
        ignorable: true,
      },
    ],
    now,
  });
}

async function enqueueAsyncSummaryTurnInTx(
  tx: TenantTx,
  ctx: TenantContext,
  parentThread: AgentThreadRow,
  items: readonly AsyncInboxItem[],
  now: Date,
): Promise<AgentTurnId> {
  const keyPart = items.map((i) => i.delegationId).sort().join(',');
  const clientRequestId = `async_sum:${keyPart.slice(0, 80)}:${items.length}`;
  const receipt = await agentTurnRepository.intakeMessage(tx, ctx.tenantId, {
    sessionId: parentThread.sessionId as SessionId,
    thread: parentThread,
    triggeredBy: ctx.userId,
    actorRole: ctx.role,
    storeId: ctx.storeId ?? null,
    traceId: ctx.traceId,
    clientRequestId,
    content: buildAsyncSummaryPrompt(items),
    fileIds: [],
    executionOptions: {
      isAsyncSummaryTurn: true,
      asyncInboxDelegationIds: items.map((i) => i.delegationId),
      ...(ctx.traceparent ? { traceparent: ctx.traceparent } : {}),
    },
    now,
  });
  return receipt.turnId;
}

/**
 * 公共事务级子任务终态回报（供 apps/agent-worker 与 apps/job-worker 共同调用）：
 * - 全局固定锁序：FOR UPDATE 先锁父 agent_threads -> 再锁活跃父 agent_turns -> 读写账本与 async_inbox
 * - SYNC_WAIT：走 agentSignalRepository.signalTurn 唤醒父 Turn
 * - ASYNC_DELEGATE：先闭合父 DELEGATION 账本终态，再判断父空闲直启汇总 Turn 或 CAS 入 async_inbox
 */
export async function deliverChildOutcomeInTx(
  tx: TenantTx,
  ctx: TenantContext,
  input: DeliverChildOutcomeInput,
): Promise<DeliverChildOutcomeResult> {
  const now = input.now ?? new Date();
  const childThread = await agentThreadRepository.findById(tx, ctx.tenantId, input.childThreadId);
  if (!childThread || !childThread.parentThreadId || !childThread.delegationId) {
    return { bufferedToInbox: false };
  }

  const parentThreadId = childThread.parentThreadId as AgentThreadId;
  const delegationId = childThread.delegationId;
  const delegationEntry = await agentLedgerRepository.findDelegationByDelegationId(tx, ctx.tenantId, delegationId);
  if (!delegationEntry) {
    return { bufferedToInbox: false };
  }

  const entryInput = (delegationEntry.inputJson ?? {}) as Record<string, unknown>;
  const mode = entryInput.mode === 'ASYNC_DELEGATE' ? 'ASYNC_DELEGATE' : 'SYNC_WAIT';
  const resultPayload: Record<string, unknown> = {
    delegationId,
    childThreadId: input.childThreadId,
    childTurnId: input.childTurnId,
    agentCode: childThread.agentCode,
    agentName: resolveDisplayName(childThread.agentCode),
    summary: input.summary.slice(0, 2000),
    outputRefs: input.outputRefs ?? {},
    evidenceCount: input.evidenceRefs?.length ?? 0,
    completedAt: now.toISOString(),
    ...(input.qualityCheck ? { qualityCheck: input.qualityCheck } : {}),
  };

  if (mode === 'SYNC_WAIT') {
    const sigRes = await agentSignalRepository.signalTurn(tx, ctx.tenantId, {
      signalKey: SignalKeys.subagent(delegationId),
      idempotencyKey: `child_done:${input.childTurnId}`,
      targetStatus: input.status,
      resultJson: resultPayload,
      now,
    });
    return {
      wakeSessionId: sigRes.shouldPublishWake ? sigRes.sessionId : undefined,
      wakeTurnId: sigRes.shouldPublishWake ? sigRes.turnId : undefined,
      bufferedToInbox: false,
      idempotentReplay: sigRes.idempotentReplay,
    };
  }

  // ASYNC_DELEGATE：固定锁序 1 先锁父 Thread -> 2 锁活跃父 Turn
  const parentThread = await agentThreadRepository.lockByIdForUpdate(
    tx,
    ctx.tenantId,
    parentThreadId,
    childThread.sessionId as SessionId,
  );
  if (!parentThread) return { bufferedToInbox: false };

  const activeTurn = parentThread.activeTurnId
    ? await agentTurnRepository.findByIdForUpdate(tx, ctx.tenantId, parentThread.activeTurnId as AgentTurnId)
    : null;

  // 闭合父 DELEGATION 账本终态（保证并发计数、TaskGraph 与父 CANCELLING 状态收敛一致）
  await agentLedgerRepository.applyMutation(tx, ctx.tenantId, {
    entryId: delegationEntry.id as AgentLedgerEntryId,
    status: input.status,
    resultJson: resultPayload,
    now,
  });

  const inboxItem: AsyncInboxItem = {
    delegationId,
    childThreadId: input.childThreadId,
    childTurnId: input.childTurnId,
    agentCode: childThread.agentCode,
    agentName: resolveDisplayName(childThread.agentCode),
    status: input.status,
    summary: input.summary.slice(0, 2000),
    ...(input.outputRefs ? { outputRefs: input.outputRefs } : {}),
    evidenceCount: input.evidenceRefs?.length ?? 0,
    completedAt: now.toISOString(),
  };

  const parentBusy =
    activeTurn !== null &&
    (activeTurn.status === 'RUNNING' ||
      activeTurn.status === 'WAITING' ||
      activeTurn.status === 'PAUSED' ||
      activeTurn.status === 'CANCELLING');

  if (parentBusy) {
    const existing = await agentThreadStateRepository.getByNamespace(tx, ctx.tenantId, parentThreadId, 'async_inbox');
    const prevItems = Array.isArray(existing?.stateJson?.items)
      ? (existing.stateJson.items as AsyncInboxItem[])
      : [];
    if (prevItems.some((x) => x.delegationId === delegationId)) {
      return { bufferedToInbox: true, idempotentReplay: true };
    }
    const nextItems = [...prevItems, inboxItem].slice(-AGENT_DELEGATION_INVARIANTS.ASYNC_INBOX_MAX_ITEMS);
    await agentThreadStateRepository.upsertCas(tx, ctx.tenantId, {
      threadId: parentThreadId,
      namespace: 'async_inbox',
      expectedRevision: existing?.revision ?? 0,
      stateJson: { items: nextItems },
      now,
    });
    await appendAsyncInboxUpdatedEventInTx(
      tx,
      ctx,
      parentThread.sessionId as SessionId,
      parentThreadId,
      nextItems,
      now,
    );
    return { bufferedToInbox: true, idempotentReplay: false };
  }

  const wakeTurnId = await enqueueAsyncSummaryTurnInTx(tx, ctx, parentThread, [inboxItem], now);
  return {
    wakeSessionId: parentThread.sessionId as SessionId,
    wakeTurnId,
    bufferedToInbox: false,
  };
}

/**
 * 父 Turn 置终态（COMPLETED / FAILED / CANCELLED）释放 activeTurnId 的同一事务内调用：
 * 与 deliverChildOutcomeInTx 共用完全一致的锁序（先锁父 Thread -> 再锁 Turn -> 读/清空 async_inbox），
 * 彻底消除「父 Turn 刚要结束、子任务恰好写入 inbox」导致的 Lost Wakeup 竞态（DR-02）。
 */
export async function drainAsyncInboxOnParentTurnFinishInTx(
  tx: TenantTx,
  ctx: TenantContext,
  sessionId: SessionId,
  parentThreadId: AgentThreadId,
  finishingTurnId: AgentTurnId,
  now: Date = new Date(),
): Promise<{ readonly wakeSessionId?: SessionId; readonly wakeTurnId?: AgentTurnId }> {
  const parentThread = await agentThreadRepository.lockByIdForUpdate(tx, ctx.tenantId, parentThreadId, sessionId);
  if (!parentThread) return {};
  await agentTurnRepository.findByIdForUpdate(tx, ctx.tenantId, finishingTurnId);

  const inbox = await agentThreadStateRepository.getByNamespace(tx, ctx.tenantId, parentThreadId, 'async_inbox');
  const items = Array.isArray(inbox?.stateJson?.items) ? (inbox.stateJson.items as AsyncInboxItem[]) : [];
  if (items.length === 0) return {};

  await agentThreadStateRepository.upsertCas(tx, ctx.tenantId, {
    threadId: parentThreadId,
    namespace: 'async_inbox',
    expectedRevision: inbox!.revision,
    stateJson: { items: [] },
    now,
  });

  const wakeTurnId = await enqueueAsyncSummaryTurnInTx(tx, ctx, parentThread, items, now);
  await appendAsyncInboxUpdatedEventInTx(tx, ctx, parentThread.sessionId as SessionId, parentThreadId, [], now);
  return {
    wakeSessionId: parentThread.sessionId as SessionId,
    wakeTurnId,
  };
}
