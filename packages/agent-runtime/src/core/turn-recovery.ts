import type { AgentLedgerEntryRow, AgentTurnRow } from '@lingshu/db';
import type {
  AgentLedgerEntryId,
  AgentRunId,
  AgentThreadId,
  AgentTurnId,
  FileId,
  HitlLevel,
  HoldId,
  Logger,
  SessionId,
  TenantContext,
  ToolRecoveryPolicy,
} from '@lingshu/shared';
import type {
  DurableCommitPort,
  LlmRecoveryPort,
  NewDurableEvent,
  RecoveredLlmResponsePayload,
} from './durable-types.js';
import { projectHistoryWithSeqs } from './session-format.js';
import type { CoreToolPlane } from './tool-plane.js';
import type { CoreChatMessage, CoreToolCall, LingshuSessionEvent, ToolSpec } from './types.js';

export type TurnRecoveryOutcome =
  | {
      readonly action: 'ALREADY_COMPLETED';
      readonly finalPlainText: string;
      readonly loopMessages: CoreChatMessage[];
    }
  | {
      readonly action: 'RESUME_PENDING_TOOLS';
      readonly stepSeq: number;
      readonly pendingToolCalls: readonly CoreToolCall[];
      readonly loopMessages: CoreChatMessage[];
    }
  | {
      readonly action: 'RESUME_LOOP';
      readonly resumeFromStepSeq: number;
      readonly loopMessages: CoreChatMessage[];
    }
  | {
      readonly action: 'SUSPEND_TURN';
      readonly targetStatus: 'WAITING' | 'PAUSED' | 'CANCELLING';
      readonly reason: string;
      readonly loopMessages: CoreChatMessage[];
    };

export interface TurnRecoveryDeps {
  readonly ctx: TenantContext;
  readonly turn: AgentTurnRow;
  readonly runId: AgentRunId;
  readonly agentCode: string;
  readonly fencingToken: number;
  readonly durableStore: DurableCommitPort;
  readonly llmRecovery: LlmRecoveryPort;
  readonly toolPlane: CoreToolPlane;
  readonly signal: AbortSignal;
  readonly dryRun?: boolean;
  readonly isHeadless?: boolean;
  readonly remainingRunCredits?: number;
  readonly dynamicTools?: ReadonlyMap<string, ToolSpec>;
  readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
  readonly logger: Logger;
}

function buildAssistantEventFromLlmPayload(payload: RecoveredLlmResponsePayload): NewDurableEvent {
  return {
    type: 'assistant/message',
    payload: {
      text: payload.text,
      ...(payload.reasoningText ? { thinking: payload.reasoningText } : {}),
      ...(payload.toolCalls && payload.toolCalls.length > 0 ? { toolCalls: payload.toolCalls } : {}),
    },
  };
}

function buildToolResultEvent(
  entry: AgentLedgerEntryRow,
  ok: boolean,
  output: string,
  spillFileId?: FileId,
): NewDurableEvent {
  return {
    type: 'tool/result',
    payload: {
      toolCallId: entry.toolCallId ?? entry.id,
      toolName: entry.toolName ?? 'unknown',
      ok,
      output,
      ...(spillFileId ? { spillFileId } : {}),
    },
  };
}

function buildEventFromCompletedLedger(
  entry: AgentLedgerEntryRow,
  resolvedResult: Record<string, unknown>,
): NewDurableEvent {
  if (entry.entryKind === 'LLM_STEP') {
    const text = typeof resolvedResult['text'] === 'string' ? resolvedResult['text'] : '';
    const reasoningText = typeof resolvedResult['reasoningText'] === 'string' ? resolvedResult['reasoningText'] : undefined;
    const toolCalls = Array.isArray(resolvedResult['toolCalls'])
      ? (resolvedResult['toolCalls'] as CoreToolCall[])
      : undefined;
    return buildAssistantEventFromLlmPayload({ text, reasoningText, toolCalls });
  }
  const ok = resolvedResult['ok'] !== false;
  const output =
    typeof resolvedResult['output'] === 'string'
      ? resolvedResult['output']
      : JSON.stringify(resolvedResult['output'] ?? resolvedResult);
  const spillFileId = typeof resolvedResult['spillFileId'] === 'string' ? (resolvedResult['spillFileId'] as FileId) : undefined;
  return buildToolResultEvent(entry, ok, output, spillFileId);
}

function appendProjectedEvent(loopMessages: CoreChatMessage[], evt: NewDurableEvent): void {
  const synthetic: LingshuSessionEvent = {
    type: evt.type,
    seq: loopMessages.length + 1,
    time: Date.now(),
    data: evt.payload,
  };
  const projected = projectHistoryWithSeqs([synthetic]);
  for (const item of projected) {
    loopMessages.push(item.message);
  }
}

function extractToolCallsFromLlmResult(resultJson: Record<string, unknown> | null): readonly CoreToolCall[] {
  if (!resultJson || !Array.isArray(resultJson['toolCalls'])) return [];
  return resultJson['toolCalls'] as CoreToolCall[];
}

function extractPlainTextFromLlmResult(resultJson: Record<string, unknown> | null): string {
  if (!resultJson) return '';
  return typeof resultJson['text'] === 'string' ? resultJson['text'] : '';
}

async function recoverDispatchedToolCall(
  deps: TurnRecoveryDeps,
  entry: AgentLedgerEntryRow,
  policy: ToolRecoveryPolicy,
): Promise<
  | { readonly kind: 'APPLIED'; readonly toolResultEvent: NewDurableEvent }
  | { readonly kind: 'SUSPENDED' }
> {
  const { ctx, turn, runId, fencingToken, durableStore, toolPlane } = deps;
  const sessionId = turn.sessionId as SessionId;
  const threadId = turn.threadId as AgentThreadId;
  const turnId = turn.id as AgentTurnId;
  const entryId = entry.id as AgentLedgerEntryId;

  const markNeedsReconcile = async (reason: string) => {
    // L4 铁律（BR-06）：严禁重发、严禁二次预冻结、保留原 billing_hold_id
    const evt: NewDurableEvent = {
      type: 'plugin:lingshu/reconcile-required',
      payload: {
        executionId: entry.id,
        toolCallId: entry.toolCallId,
        toolName: entry.toolName,
        billingHoldId: entry.billingHoldId,
        reason,
      },
      ignorable: true,
    };
    await durableStore.commitMilestone(ctx, {
      sessionId,
      threadId,
      turnId,
      runId,
      fencingToken,
      events: [evt],
      ledgerMutations: [{ entryId, status: 'NEEDS_RECONCILE', resultJson: { reason } }],
    });
    return { kind: 'SUSPENDED' as const };
  };

  if (policy === 'MANUAL_RECONCILE') {
    return markNeedsReconcile('TOOL_DECLARED_MANUAL_RECONCILE');
  }

  if (policy === 'VERIFY_BEFORE_RETRY') {
    const verifyRes = await toolPlane.verifyExecution(ctx, {
      toolName: entry.toolName ?? '',
      executionId: entryId,
      toolCallId: entry.toolCallId ?? entry.id,
      rawArgs: entry.inputJson ?? {},
      signal: deps.signal,
      dynamicTools: deps.dynamicTools,
    });
    if (verifyRes.status === 'COMPLETED') {
      if (entry.billingHoldId) {
        await toolPlane.commitExistingHold(ctx, {
          holdId: entry.billingHoldId,
          idempotencyKey: `tool_commit:${entry.id}`,
        });
      }
      const evt = buildToolResultEvent(entry, true, verifyRes.output);
      await durableStore.commitMilestone(ctx, {
        sessionId,
        threadId,
        turnId,
        runId,
        fencingToken,
        events: [evt],
        ledgerMutations: [
          {
            entryId,
            status: 'COMPLETED',
            resultJson: { ok: true, output: verifyRes.output },
            bindAppliedToEventIndex: 0,
          },
        ],
      });
      return { kind: 'APPLIED', toolResultEvent: evt };
    }
    if (verifyRes.status === 'RUNNING') {
      await durableStore.commitMilestone(ctx, {
        sessionId,
        threadId,
        turnId,
        runId,
        fencingToken,
        events: [],
        ledgerMutations: [{ entryId, status: 'WAITING' }],
      });
      return { kind: 'SUSPENDED' };
    }
    if (verifyRes.status === 'UNREACHABLE') {
      return markNeedsReconcile(verifyRes.reason ?? 'VERIFY_TARGET_UNREACHABLE');
    }
    // NOT_FOUND -> 落入下方安全重放（沿用原 executionId 与原 billingHoldId）
  }

  // L1 SAFE_RETRY / L2 IDEMPOTENT_REPLAY / L3 VERIFY=NOT_FOUND：透传 executionId 与 existingBillingHoldId
  const outcome = await toolPlane.executeTool({
    ctx,
    sessionId,
    runId,
    agentCode: deps.agentCode,
    toolCallId: entry.toolCallId ?? entry.id,
    toolName: entry.toolName ?? '',
    rawArgs: entry.inputJson ?? {},
    runSignal: deps.signal,
    dryRun: deps.dryRun,
    isHeadless: deps.isHeadless,
    remainingRunCredits: deps.remainingRunCredits,
    dynamicTools: deps.dynamicTools,
    hitlActionOverrides: deps.hitlActionOverrides,
    executionId: entryId,
    existingBillingHoldId: (entry.billingHoldId as HoldId | null) ?? undefined,
  });
  const evt = buildToolResultEvent(entry, outcome.ok, outcome.output, outcome.spillFileId);
  await durableStore.commitMilestone(ctx, {
    sessionId,
    threadId,
    turnId,
    runId,
    fencingToken,
    events: [evt],
    ledgerMutations: [
      {
        entryId,
        status: outcome.ok ? 'COMPLETED' : 'FAILED',
        resultJson: {
          ok: outcome.ok,
          output: outcome.output,
          ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
          ...(outcome.spillFileId ? { spillFileId: outcome.spillFileId } : {}),
        },
        bindAppliedToEventIndex: 0,
      },
    ],
  });
  return { kind: 'APPLIED', toolResultEvent: evt };
}

/**
 * 5 步确定性崩溃恢复编排器（FR-05 / FR-06 / P0-1 / P0-2）：
 * 1. 从 PG agent_events 最近一次 compaction/summary.coveredUntilSeq 起重建上下文，加载 Turn 全部账本；
 * 2. 收口 status=COMPLETED 且 applied_at_event_seq IS NULL 的账本；
 * 3. 按 4 级矩阵与模型明文存证处置 status=DISPATCHED 的在途账本；
 * 4. 检查 WAITING / NEEDS_RECONCILE / paused_at / cancel_requested_at；
 * 4.5 尾部 assistant 协议收敛（空 toolCalls 直接 ALREADY_COMPLETED；缺失工具返回 RESUME_PENDING_TOOLS）；
 * 5. 返回 RESUME_LOOP 从 maxCompletedStep + 1 无缝续跑。
 */
export async function runDeterministicTurnRecovery(deps: TurnRecoveryDeps): Promise<TurnRecoveryOutcome> {
  const { ctx, turn, runId, fencingToken, durableStore, llmRecovery } = deps;
  const sessionId = turn.sessionId as SessionId;
  const threadId = turn.threadId as AgentThreadId;
  const turnId = turn.id as AgentTurnId;

  // 步骤 1：重建现场
  const loaded = await durableStore.loadContextFromPg(ctx, { sessionId, threadId });
  const loopMessages: CoreChatMessage[] = [];
  if (loaded.compactionSummaryText) {
    loopMessages.push({
      role: 'assistant',
      content: `[历史对话压缩摘要]\n${loaded.compactionSummaryText}`,
    });
  }
  for (const item of projectHistoryWithSeqs(loaded.events)) {
    loopMessages.push(item.message);
  }
  const entries = await durableStore.listTurnLedgerEntries(ctx.tenantId, turnId);

  // 步骤 2：收口 COMPLETED 未落事件的账本
  for (const entry of entries) {
    if (entry.status !== 'COMPLETED' || entry.appliedAtEventSeq !== null) continue;
    const resolvedResult = entry.resultJson
      ? await durableStore.resolveSpilledPayload(ctx.tenantId, entry.resultJson)
      : {};
    const restoredEvt = buildEventFromCompletedLedger(entry, resolvedResult);
    await durableStore.commitMilestone(ctx, {
      sessionId,
      threadId,
      turnId,
      runId,
      fencingToken,
      events: [restoredEvt],
      ledgerMutations: [
        {
          entryId: entry.id as AgentLedgerEntryId,
          status: 'COMPLETED',
          bindAppliedToEventIndex: 0,
        },
      ],
    });
    appendProjectedEvent(loopMessages, restoredEvt);
  }

  // 步骤 3：处置 DISPATCHED 在途条目
  let hasBlockingWaitOrReconcile = false;
  for (const entry of entries) {
    if (entry.status !== 'DISPATCHED') continue;
    const entryId = entry.id as AgentLedgerEntryId;

    if (entry.entryKind === 'LLM_STEP') {
      const lookup = await llmRecovery.lookupByIdempotencyKey(ctx.tenantId, entry.idempotencyKey);
      if (lookup.state === 'SUCCEEDED') {
        const evt = buildAssistantEventFromLlmPayload(lookup.responsePayload);
        await durableStore.commitMilestone(ctx, {
          sessionId,
          threadId,
          turnId,
          runId,
          fencingToken,
          events: [evt],
          ledgerMutations: [
            {
              entryId,
              status: 'COMPLETED',
              resultJson: lookup.responsePayload as unknown as Record<string, unknown>,
              bindAppliedToEventIndex: 0,
            },
          ],
        });
        appendProjectedEvent(loopMessages, evt);
      } else {
        const staleHoldId = entry.billingHoldId ?? lookup.unsettledHoldId ?? null;
        if (staleHoldId && llmRecovery.releaseStaleHold) {
          await llmRecovery.releaseStaleHold(ctx, staleHoldId, 'LLM_STEP_CRASH_RECOVERY');
        }
        await durableStore.commitMilestone(ctx, {
          sessionId,
          threadId,
          turnId,
          runId,
          fencingToken,
          events: [],
          ledgerMutations: [{ entryId, status: 'FAILED', resultJson: { recoveredFromCrash: true } }],
        });
      }
      continue;
    }

    if (entry.entryKind === 'DELEGATION') {
      const childExists = await durableStore.hasChildThreadForDelegation(ctx.tenantId, entry.id);
      await durableStore.commitMilestone(ctx, {
        sessionId,
        threadId,
        turnId,
        runId,
        fencingToken,
        events: [],
        ledgerMutations: [{ entryId, status: childExists ? 'WAITING' : 'FAILED' }],
      });
      if (childExists) hasBlockingWaitOrReconcile = true;
      continue;
    }

    if (entry.entryKind === 'TOOL_CALL') {
      const policy = entry.recoveryPolicy ?? 'MANUAL_RECONCILE';
      const resolved = await recoverDispatchedToolCall(deps, entry, policy);
      if (resolved.kind === 'APPLIED') {
        appendProjectedEvent(loopMessages, resolved.toolResultEvent);
      } else {
        hasBlockingWaitOrReconcile = true;
      }
    }
  }

  // 步骤 4：检查挂起与控制态
  const latestEntries = await durableStore.listTurnLedgerEntries(ctx.tenantId, turnId);
  const stillWaiting =
    hasBlockingWaitOrReconcile ||
    latestEntries.some((e) => e.status === 'WAITING' || e.status === 'NEEDS_RECONCILE');
  if (stillWaiting) {
    return {
      action: 'SUSPEND_TURN',
      targetStatus: 'WAITING',
      reason: 'LEDGER_WAITING_OR_RECONCILE',
      loopMessages,
    };
  }
  if (turn.pausedAt) {
    return { action: 'SUSPEND_TURN', targetStatus: 'PAUSED', reason: 'TURN_PAUSED', loopMessages };
  }
  if (turn.cancelRequestedAt) {
    return {
      action: 'SUSPEND_TURN',
      targetStatus: 'CANCELLING',
      reason: 'TURN_CANCELLING',
      loopMessages,
    };
  }

  // 步骤 4.5（P0-2 尾部协议收敛）：同一步 LLM_STEP 与派生 TOOL_CALL 共享 step_seq
  const latestCompletedLlm = latestEntries
    .filter((e) => e.entryKind === 'LLM_STEP' && e.status === 'COMPLETED' && e.appliedAtEventSeq !== null)
    .sort((a, b) => b.stepSeq - a.stepSeq)[0];

  if (latestCompletedLlm) {
    const resolvedLlmResult = latestCompletedLlm.resultJson
      ? await durableStore.resolveSpilledPayload(ctx.tenantId, latestCompletedLlm.resultJson)
      : null;
    const plannedToolCalls = extractToolCallsFromLlmResult(resolvedLlmResult);
    if (plannedToolCalls.length === 0) {
      return {
        action: 'ALREADY_COMPLETED',
        finalPlainText: extractPlainTextFromLlmResult(resolvedLlmResult),
        loopMessages,
      };
    }

    const appliedToolCallIds = new Set(
      latestEntries
        .filter(
          (e) =>
            e.entryKind === 'TOOL_CALL' &&
            e.stepSeq === latestCompletedLlm.stepSeq &&
            e.appliedAtEventSeq !== null &&
            Boolean(e.toolCallId),
        )
        .map((e) => e.toolCallId!),
    );
    const pendingToolCalls = plannedToolCalls.filter((tc) => !appliedToolCallIds.has(tc.toolCallId));
    if (pendingToolCalls.length > 0) {
      return {
        action: 'RESUME_PENDING_TOOLS',
        stepSeq: latestCompletedLlm.stepSeq,
        pendingToolCalls,
        loopMessages,
      };
    }
  }

  // 步骤 5：所有已规划工具均已收敛，从 maxCompletedStep + 1 无缝续跑
  const maxCompletedStep = latestEntries
    .filter((e) => e.status === 'COMPLETED' && e.appliedAtEventSeq !== null)
    .reduce((max, e) => Math.max(max, e.stepSeq), 0);

  return { action: 'RESUME_LOOP', resumeFromStepSeq: maxCompletedStep + 1, loopMessages };
}
