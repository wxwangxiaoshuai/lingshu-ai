import type { AgentLedgerEntryRow, AgentTurnRow } from '@lingshu/db';
import {
  redactInviteSecretsInText,
  SignalKeys,
  WAIT_DEFAULT_DEADLINE_MS,
  type AgentLedgerEntryId,
  type AgentRunId,
  type AgentThreadId,
  type AgentTurnId,
  type HitlLevel,
  type HoldId,
  type Logger,
  type SessionId,
  type SystemCapabilityPackCode,
  type TenantContext,
  type TenantId,
  type ToolRecoveryPolicy,
  type UserId,
  type UserRole,
} from '@lingshu/shared';
import type { CapabilityProviderPort } from '../ports/extension-ports.js';
import type {
  DurableCommitPort,
  LlmRecoveryPort,
  NewDurableEvent,
  RecoveredLlmResponsePayload,
} from './durable-types.js';
import { collectSessionInviteTokens, projectHistoryWithSeqs } from './session-format.js';
import type { CoreToolPlane } from './tool-plane.js';
import {
  applySignaledLedgerEntry,
  buildManualReconcileA2uiCard,
  buildToolResultEvent,
  commitSecondarySuspendIfAny,
  ensureDynamicToolLoaded,
  preloadDynamicToolsForPendingCalls,
} from './turn-recovery-signals.js';
import type { CoreChatMessage, CoreToolCall, LingshuSessionEvent, ToolSpec } from './types.js';

export type TurnRecoveryOutcome =
  | {
      readonly action: 'ALREADY_COMPLETED';
      readonly finalPlainText: string;
      readonly loopMessages: CoreChatMessage[];
      readonly recoveredDynamicTools?: ReadonlyMap<string, ToolSpec>;
    }
  | {
      readonly action: 'TERMINATE_TURN';
      readonly targetStatus: 'COMPLETED' | 'CANCELLED' | 'FAILED';
      readonly reason: string;
      readonly loopMessages: CoreChatMessage[];
    }
  | {
      readonly action: 'RESUME_PENDING_TOOLS';
      readonly stepSeq: number;
      readonly pendingToolCalls: readonly CoreToolCall[];
      readonly loopMessages: CoreChatMessage[];
      readonly recoveredDynamicTools?: ReadonlyMap<string, ToolSpec>;
    }
  | {
      readonly action: 'RESUME_LOOP';
      readonly resumeFromStepSeq: number;
      readonly loopMessages: CoreChatMessage[];
      readonly recoveredDynamicTools?: ReadonlyMap<string, ToolSpec>;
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
  /** 本会话锁定的数字员工版本号，供跨 Worker 恢复时按版本锁解析岗位 systemPackBindings */
  readonly presetVersion?: number | null;
  readonly fencingToken: number;
  readonly durableStore: DurableCommitPort;
  readonly llmRecovery: LlmRecoveryPort;
  readonly toolPlane: CoreToolPlane;
  readonly capabilityProvider?: CapabilityProviderPort;
  /** 跨 Worker 恢复系统能力包单工具（二次复核岗位绑定、角色权限与套餐等级） */
  readonly resolveSystemPackTool?: (
    ctx: TenantContext,
    packCode: SystemCapabilityPackCode,
    toolName: string,
    agentCode?: string,
    presetVersion?: number | null,
  ) => Promise<ToolSpec | null>;
  /** 审批恢复前按裁决人 userId 重读实时角色与账号状态（防止降权/停用后仍继续执行写工具） */
  readonly loadLiveUser?: (
    tenantId: TenantId,
    userId: UserId,
  ) => Promise<{ readonly role: UserRole; readonly storeId: string | null; readonly status: string } | null>;
  readonly leaseGuard?: Pick<import('@lingshu/redis').LeaseGuard, 'checkpoint'>;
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
    surfaceOp: 'append',
  };
}

function buildEventFromCompletedLlmLedger(resolvedResult: Record<string, unknown>): NewDurableEvent {
  const text = typeof resolvedResult['text'] === 'string' ? resolvedResult['text'] : '';
  const reasoningText = typeof resolvedResult['reasoningText'] === 'string' ? resolvedResult['reasoningText'] : undefined;
  const toolCalls = Array.isArray(resolvedResult['toolCalls'])
    ? (resolvedResult['toolCalls'] as CoreToolCall[])
    : undefined;
  return buildAssistantEventFromLlmPayload({ text, reasoningText, toolCalls });
}

function appendProjectedEvent(loopMessages: CoreChatMessage[], evt: NewDurableEvent): void {
  const synthetic: LingshuSessionEvent = {
    type: evt.type,
    seq: loopMessages.length + 1,
    time: Date.now(),
    data: evt.payload,
  };
  for (const item of projectHistoryWithSeqs([synthetic])) {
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
  recoveredDynamicTools: Map<string, ToolSpec>,
  persistedSurfaceIds: Set<string>,
): Promise<
  | { readonly kind: 'APPLIED'; readonly toolResultEvent: NewDurableEvent }
  | { readonly kind: 'SUSPENDED' }
> {
  const { ctx, turn, runId, fencingToken, durableStore, toolPlane } = deps;
  const sessionId = turn.sessionId as SessionId;
  const threadId = turn.threadId as AgentThreadId;
  const turnId = turn.id as AgentTurnId;
  const entryId = entry.id as AgentLedgerEntryId;

  const markNeedsReconcileWithCard = async (reason: string) => {
    // L4 铁律（BR-06）：严禁重发、严禁二次预冻结、保留原 billing_hold_id，并推送 manual_reconcile 核实卡
    const deadlineAt = new Date(Date.now() + WAIT_DEFAULT_DEADLINE_MS.MANUAL_RECONCILE);
    const toolDisplayName = toolPlane.getDisplayName(entry.toolName ?? '', recoveredDynamicTools);
    const personalOnly = entry.evidenceRefsJson?.['personalOnly'] === true;
    const card = buildManualReconcileA2uiCard({
      entryId,
      turnId,
      toolDisplayName,
      summary: `执行「${toolDisplayName}」时服务短暂中断，系统无法确认外部是否已生效。为避免重复执行或误扣积分，请核实后选择处理方式。`,
      deadlineAtIso: deadlineAt.toISOString(),
      personalOnly,
    });
    const reconcileEvt: NewDurableEvent = {
      type: 'plugin:lingshu/reconcile-required',
      payload: {
        executionId: entry.id,
        toolCallId: entry.toolCallId,
        toolName: entry.toolName,
        billingHoldId: entry.billingHoldId,
        reason,
        a2uiCard: card,
      },
      ignorable: true,
    };
    const surfaceEvt: NewDurableEvent = {
      type: 'a2ui/surface',
      payload: { a2uiMessage: card, entryId: entry.id, turnId },
      surfaceOp: 'append',
    };
    await durableStore.commitMilestone(ctx, {
      sessionId,
      threadId,
      turnId,
      runId,
      fencingToken,
      events: [reconcileEvt, surfaceEvt],
      ledgerMutations: [
        {
          entryId,
          status: 'NEEDS_RECONCILE',
          waitKind: 'MANUAL_RECONCILE',
          signalKey: SignalKeys.reconcile(entryId),
          deadlineAt,
          resultJson: { reason, personalOnly },
        },
      ],
    });
    return { kind: 'SUSPENDED' as const };
  };

  const resultObj = (entry.resultJson ?? {}) as Record<string, unknown>;
  const isManualRetryApproved = resultObj['reconcileRetryApproved'] === true;

  if (isManualRetryApproved) {
    // 单次消费：在真正执行工具前清除放行标记，防止重放中途再次崩溃引发无限制自动重放（P0-1）
    await durableStore.commitMilestone(ctx, {
      sessionId,
      threadId,
      turnId,
      runId,
      fencingToken,
      events: [],
      ledgerMutations: [
        {
          entryId,
          status: 'DISPATCHED',
          resultJson: { ...resultObj, reconcileRetryApproved: false, retryConsumedAt: new Date().toISOString() },
        },
      ],
    });
  } else {
    if (policy === 'MANUAL_RECONCILE') {
      return markNeedsReconcileWithCard('TOOL_DECLARED_MANUAL_RECONCILE');
    }
    if (policy === 'VERIFY_BEFORE_RETRY') {
      await ensureDynamicToolLoaded(deps, entry.toolName ?? '', entry.evidenceRefsJson, recoveredDynamicTools);
      await deps.leaseGuard?.checkpoint('remote');
      const verifyRes = await toolPlane.verifyExecution(ctx, {
        toolName: entry.toolName ?? '',
        executionId: entryId,
        toolCallId: entry.toolCallId ?? entry.id,
        rawArgs: entry.inputJson ?? {},
        signal: deps.signal,
        dynamicTools: recoveredDynamicTools,
      });
      if (verifyRes.status === 'COMPLETED') {
        if (entry.billingHoldId) {
          await deps.leaseGuard?.checkpoint('remote');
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
        return markNeedsReconcileWithCard(verifyRes.reason ?? 'VERIFY_TARGET_UNREACHABLE');
      }
    }
  }

  // L1 / L2 / L3(NOT_FOUND) / 人工 RETRY 放行：预加载动态工具，沿用原 executionId 与 billingHoldId
  await ensureDynamicToolLoaded(deps, entry.toolName ?? '', entry.evidenceRefsJson, recoveredDynamicTools);
  await deps.leaseGuard?.checkpoint('remote');
  const outcome = await toolPlane.executeTool({
    ctx,
    sessionId,
    runId,
    turnId,
    agentCode: deps.agentCode,
    toolCallId: entry.toolCallId ?? entry.id,
    toolName: entry.toolName ?? '',
    rawArgs: entry.inputJson ?? {},
    runSignal: deps.signal,
    checkQualification: async () => { await deps.leaseGuard?.checkpoint('remote'); },
    dryRun: deps.dryRun,
    isHeadless: deps.isHeadless,
    remainingRunCredits: deps.remainingRunCredits,
    dynamicTools: recoveredDynamicTools,
    hitlActionOverrides: deps.hitlActionOverrides,
    executionId: entryId,
    existingBillingHoldId: (entry.billingHoldId as HoldId | null) ?? undefined,
  });
  if (await commitSecondarySuspendIfAny(deps, entry, outcome)) {
    return { kind: 'SUSPENDED' };
  }
  const evt = buildToolResultEvent(entry, outcome.ok, outcome.output, outcome.spillFileId);
  const emittedSurfaceEvents: NewDurableEvent[] = [];
  if (outcome.ok && outcome.emittedA2uiCards?.length) {
    for (const card of outcome.emittedA2uiCards) {
      const sid = 'updateComponents' in card ? card.updateComponents.surfaceId : undefined;
      if (sid && persistedSurfaceIds.has(sid)) continue;
      if (sid) persistedSurfaceIds.add(sid);
      emittedSurfaceEvents.push({ type: 'a2ui/surface', payload: { message: card }, ignorable: true });
    }
  }
  await durableStore.commitMilestone(ctx, {
    sessionId,
    threadId,
    turnId,
    runId,
    fencingToken,
    events: [evt, ...emittedSurfaceEvents],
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
 * 统一确定性崩溃接管 & Wait/Signal 唤醒恢复编排器（FR-02 / D4）：
 * 1. 从 PG agent_events 重建现场并加载 Turn 全部账本；
 * 2. 原位应用已收到信号（waitKind 非空）或已完成但未落事件的账本（含 temp_hire/HITL/OAuth/Hands/Reconcile/Timer）；
 * 3. 按 4 级矩阵与单次 RETRY 放行标记处置 DISPATCHED 条目；
 * 4. 检查 WAITING / NEEDS_RECONCILE / paused_at / cancel_requested_at；
 * 4.5 尾部协议收敛：保留并行只读工具结果并补齐剩余未执行工具（含动态连接器工具预加载）；
 * 5. 返回 RESUME_LOOP 从 maxCompletedStep + 1 无缝续跑。
 */
export async function runDeterministicTurnRecovery(deps: TurnRecoveryDeps): Promise<TurnRecoveryOutcome> {
  const { ctx, turn, runId, fencingToken, durableStore, llmRecovery } = deps;
  const sessionId = turn.sessionId as SessionId;
  const threadId = turn.threadId as AgentThreadId;
  const turnId = turn.id as AgentTurnId;

  const recoveredDynamicTools = new Map<string, ToolSpec>(deps.dynamicTools ?? []);

  // 步骤 1：重建现场
  const loaded = await durableStore.loadContextFromPg(ctx, { sessionId, threadId });
  const sessionTokens = collectSessionInviteTokens(loaded.events);
  // 收集本会话已落库的 A2UI surfaceId，供恢复路径补发回执卡时按 surfaceId 幂等去重
  const persistedSurfaceIds = new Set<string>();
  for (const evt of loaded.events) {
    if (evt.type !== 'a2ui/surface') continue;
    const rawCard = evt.data['message'] ?? evt.data['a2uiMessage'] ?? evt.data['a2uiCard'];
    if (rawCard && typeof rawCard === 'object' && 'updateComponents' in rawCard) {
      const sid = (rawCard as { updateComponents?: { surfaceId?: unknown } }).updateComponents?.surfaceId;
      if (typeof sid === 'string' && sid) persistedSurfaceIds.add(sid);
    }
  }
  const loopMessages: CoreChatMessage[] = [];
  if (loaded.compactionSummaryText) {
    loopMessages.push({
      role: 'assistant',
      content: `[历史对话压缩摘要]\n${redactInviteSecretsInText(loaded.compactionSummaryText, sessionTokens)}`,
    });
  }
  for (const item of projectHistoryWithSeqs(loaded.events)) {
    loopMessages.push(item.message);
  }
  const lastEventSeq = loaded.events[loaded.events.length - 1]?.seq ?? 0;
  const entries = await durableStore.listTurnLedgerEntries(ctx.tenantId, turnId);

  // 步骤 2：消费已收到信号或已完成但 appliedAtEventSeq IS NULL 的账本条目
  let hasBlockingWaitOrReconcile = false;
  // 一个模型工具调用可以对应多个子项，只向模型提交一次聚合结果，包含失败和取消项。
  const batches = new Map<string, typeof entries[number][]>();
  for (const item of entries) {
    if (item.entryKind !== 'DELEGATION' || item.waitKind !== 'SUBAGENT' || item.appliedAtEventSeq !== null) continue;
    const key = JSON.stringify([item.stepSeq, item.toolCallId]);
    const batch = batches.get(key) ?? [];
    batch.push(item);
    batches.set(key, batch);
  }
  for (const batch of batches.values()) {
    if (batch.some((e) => !['COMPLETED', 'FAILED', 'CANCELLED'].includes(e.status))) {
      hasBlockingWaitOrReconcile = true;
      continue;
    }
    const first = batch[0]!;
    const evt: NewDurableEvent = {
      type: 'tool/result', surfaceOp: 'append',
      payload: { toolCallId: first.toolCallId, toolName: first.toolName, ok: true,
        output: JSON.stringify(batch.map((e) => ({ ...e.resultJson, status: e.status }))) },
    };
    await durableStore.commitMilestone(ctx, {
      sessionId, threadId, turnId, runId, fencingToken, events: [evt],
      ledgerMutations: batch.map((e) => ({ entryId: e.id as AgentLedgerEntryId, bindAppliedToEventIndex: 0 })),
    });
    appendProjectedEvent(loopMessages, evt);
  }
  for (const entry of entries) {
    if (entry.entryKind === 'DELEGATION') continue;
    if (entry.appliedAtEventSeq !== null) continue;
    if (entry.status !== 'COMPLETED' && entry.status !== 'FAILED') continue;

    if (entry.entryKind === 'LLM_STEP' && entry.status === 'COMPLETED') {
      const resolvedResult = entry.resultJson
        ? await durableStore.resolveSpilledPayload(ctx.tenantId, entry.resultJson)
        : {};
      const restoredEvt = buildEventFromCompletedLlmLedger(resolvedResult);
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
      continue;
    }

    if (entry.waitKind || entry.entryKind === 'TOOL_CALL' || entry.entryKind === 'WAIT_SIGNAL') {
      const applied = await applySignaledLedgerEntry(
        deps,
        entry,
        lastEventSeq,
        recoveredDynamicTools,
        persistedSurfaceIds,
      );
      if (applied.kind === 'SUSPEND') {
        hasBlockingWaitOrReconcile = true;
        break;
      }
      if (applied.kind === 'TERMINATE') {
        for (const evt of applied.events) appendProjectedEvent(loopMessages, evt);
        return {
          action: 'TERMINATE_TURN',
          targetStatus: applied.targetStatus,
          reason: 'SIGNAL_TERMINATED_TURN',
          loopMessages,
        };
      }
      for (const evt of applied.events) appendProjectedEvent(loopMessages, evt);
    }
  }

  // 步骤 3：处置 DISPATCHED 在途条目（含人工 RETRY 放行重放）
  if (!hasBlockingWaitOrReconcile) {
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
          const wasDispatched = Boolean(staleHoldId) || lookup.dispatched === true;
          if (staleHoldId && llmRecovery.markStaleHoldUnknown) {
            await deps.leaseGuard?.checkpoint('remote');
            await llmRecovery.markStaleHoldUnknown(ctx, staleHoldId, 'LLM_STEP_CRASH_RECOVERY');
          }
          // P0-2 / BR-23：已派发且未完整结束的模型步骤不得写回可重放 FAILED，必须保留原动作并挂起待核（带 deadline 与核实卡，防永久挂死）
          if (wasDispatched) {
            const deadlineAt = new Date(Date.now() + WAIT_DEFAULT_DEADLINE_MS.MANUAL_RECONCILE);
            const card = buildManualReconcileA2uiCard({
              entryId,
              turnId,
              toolDisplayName: '模型推理步骤',
              summary: '模型推理步骤在服务中断时已派发，系统无法确认最终结果。为避免重复扣费或重复输出，请核实后选择继续重试或中止。',
              deadlineAtIso: deadlineAt.toISOString(),
              personalOnly: false,
            });
            const reconcileEvt: NewDurableEvent = {
              type: 'plugin:lingshu/reconcile-required',
              payload: {
                executionId: entry.id,
                toolCallId: entry.toolCallId,
                toolName: 'llm_step',
                billingHoldId: staleHoldId ?? entry.billingHoldId,
                reason: 'LLM_STEP_INTERRUPTED_AFTER_DISPATCH',
                a2uiCard: card,
              },
              ignorable: true,
            };
            const surfaceEvt: NewDurableEvent = {
              type: 'a2ui/surface',
              payload: { a2uiMessage: card, entryId: entry.id, turnId },
              surfaceOp: 'append',
            };
            await durableStore.commitMilestone(ctx, {
              sessionId,
              threadId,
              turnId,
              runId,
              fencingToken,
              events: [reconcileEvt, surfaceEvt],
              ledgerMutations: [
                {
                  entryId,
                  status: 'NEEDS_RECONCILE',
                  waitKind: 'MANUAL_RECONCILE',
                  signalKey: SignalKeys.reconcile(entryId),
                  deadlineAt,
                  resultJson: {
                    recoveredFromCrash: true,
                    feeState: 'PENDING_UNKNOWN',
                    noReplay: true,
                    ...(staleHoldId ? { holdId: staleHoldId } : {}),
                  },
                },
              ],
            });
            hasBlockingWaitOrReconcile = true;
          } else {
            await durableStore.commitMilestone(ctx, {
              sessionId,
              threadId,
              turnId,
              runId,
              fencingToken,
              events: [],
              ledgerMutations: [
                { entryId, status: 'FAILED', resultJson: { recoveredFromCrash: true, dispatched: false } },
              ],
            });
          }
        }
        continue;
      }

      if (entry.entryKind === 'DELEGATION') {
        if (entry.inputJson?.mode === 'ASYNC_DELEGATE') continue;
        // agent_threads.delegation_id 存储的是业务 delegationId（inputJson.delegationId），而非账本主键 entry.id
        const delegationId =
          typeof entry.inputJson?.delegationId === 'string' && entry.inputJson.delegationId
            ? entry.inputJson.delegationId
            : entry.id;
        const childExists = await durableStore.hasChildThreadForDelegation(ctx.tenantId, delegationId);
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
        const resolved = await recoverDispatchedToolCall(
          deps,
          entry,
          policy,
          recoveredDynamicTools,
          persistedSurfaceIds,
        );
        if (resolved.kind === 'APPLIED') {
          appendProjectedEvent(loopMessages, resolved.toolResultEvent);
        } else {
          hasBlockingWaitOrReconcile = true;
        }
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
    // 此时已确认 stillWaiting === false（无在途等待或待核实账本），直接收敛为终态 CANCELLED，防止永久卡死 CANCELLING
    return {
      action: 'TERMINATE_TURN',
      targetStatus: 'CANCELLED',
      reason: 'TURN_CANCELLED_ON_RECOVERY',
      loopMessages,
    };
  }

  // 步骤 4.5（P0-2 尾部协议收敛）：保留并行只读工具结果并闭合剩余未执行工具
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
        recoveredDynamicTools,
      };
    }

    const appliedToolCallIds = new Set(
      latestEntries
        .filter(
          (e) =>
            (e.entryKind === 'TOOL_CALL' || e.entryKind === 'DELEGATION') &&
            e.stepSeq === latestCompletedLlm.stepSeq &&
            e.appliedAtEventSeq !== null &&
            Boolean(e.toolCallId),
        )
        .map((e) => e.toolCallId!),
    );
    const pendingToolCalls = plannedToolCalls.filter((tc) => !appliedToolCallIds.has(tc.toolCallId));
    if (pendingToolCalls.length > 0) {
      await preloadDynamicToolsForPendingCalls(deps, latestEntries, pendingToolCalls, recoveredDynamicTools);
      return {
        action: 'RESUME_PENDING_TOOLS',
        stepSeq: latestCompletedLlm.stepSeq,
        pendingToolCalls,
        loopMessages,
        recoveredDynamicTools,
      };
    }
  }

  // 步骤 5：所有已规划工具均已收敛，从 maxCompletedStep + 1 无缝续跑
  const maxCompletedStep = latestEntries
    .filter((e) => e.status === 'COMPLETED' && e.appliedAtEventSeq !== null)
    .reduce((max, e) => Math.max(max, e.stepSeq), 0);

  return {
    action: 'RESUME_LOOP',
    resumeFromStepSeq: maxCompletedStep + 1,
    loopMessages,
    recoveredDynamicTools,
  };
}
