import type { AgentLedgerEntryRow } from '@lingshu/db';
import {
  IdFactory,
  SignalKeys,
  WAIT_DEFAULT_DEADLINE_MS,
  type A2UIV1Message,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnId,
  type FileId,
  type HoldId,
  type SessionId,
  type SystemCapabilityPackCode,
  type TenantContext,
  type UserId,
  type UserRole,
  type WaitKind,
} from '@lingshu/shared';
import type { NewDurableEvent } from './durable-types.js';
import type { TurnRecoveryDeps } from './turn-recovery.js';
import type { CoreToolCall, ToolExecutionOutcome, ToolSpec } from './types.js';

/** 构造 A2UI manual_reconcile 异常核实业务卡（UI-01 / COPY-01~03，严禁裸露英文 toolName） */
export function buildManualReconcileA2uiCard(input: {
  readonly entryId: AgentLedgerEntryId;
  readonly turnId: AgentTurnId;
  readonly toolDisplayName: string;
  readonly summary: string;
  readonly heldCreditPoints?: number;
  readonly deadlineAtIso: string;
  readonly personalOnly: boolean;
  readonly resolvedState?: {
    readonly decision: 'CONFIRMED_DONE' | 'RETRY' | 'ABORT' | 'EXPIRED';
    readonly decidedByName?: string;
    readonly decidedAt: string;
    readonly note?: string;
  };
}): A2UIV1Message {
  const surfaceId = IdFactory.surface();
  return {
    version: '1.0',
    updateComponents: {
      surfaceId,
      components: [
        {
          id: `reconcile_${input.entryId}`,
          component: 'manual_reconcile',
          props: {
            entryId: input.entryId,
            turnId: input.turnId,
            toolDisplayName: input.toolDisplayName,
            summary: input.summary,
            ...(input.heldCreditPoints !== undefined ? { heldCreditPoints: input.heldCreditPoints } : {}),
            deadlineAt: input.deadlineAtIso,
            personalOnly: input.personalOnly,
            ...(input.resolvedState ? { resolvedState: input.resolvedState } : {}),
          },
        },
      ],
    },
  };
}

export function buildToolResultEvent(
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
    surfaceOp: 'append',
  };
}

/** 跨 Worker 恢复动态工具预加载辅助（支持外部连接器与按需 SystemCapabilityPack，防止新 Worker 报 TOOL_NOT_FOUND） */
export async function ensureDynamicToolLoaded(
  deps: TurnRecoveryDeps,
  toolName: string,
  evidenceRefsJson: Record<string, unknown> | null,
  recoveredDynamicTools: Map<string, ToolSpec>,
): Promise<void> {
  if (!toolName || deps.toolPlane.hasStaticTool(toolName) || recoveredDynamicTools.has(toolName)) return;
  if (deps.dynamicTools?.has(toolName)) {
    recoveredDynamicTools.set(toolName, deps.dynamicTools.get(toolName)!);
    return;
  }
  // 分支 A：按需 SystemCapabilityPack 跨 Worker 恢复（二次校验角色权限与套餐等级）
  const packCode =
    typeof evidenceRefsJson?.['systemPackCode'] === 'string'
      ? (evidenceRefsJson['systemPackCode'] as SystemCapabilityPackCode)
      : null;
  if (packCode && deps.resolveSystemPackTool) {
    const spec = await deps.resolveSystemPackTool(
      deps.ctx,
      packCode,
      toolName,
      deps.agentCode,
      deps.presetVersion,
    );
    if (spec) {
      recoveredDynamicTools.set(spec.name, spec);
    }
    return;
  }
  // 分支 B：既有外部连接器恢复
  const connectorId = typeof evidenceRefsJson?.['connectorId'] === 'string' ? evidenceRefsJson['connectorId'] : null;
  const rawToolName = typeof evidenceRefsJson?.['rawToolName'] === 'string' ? evidenceRefsJson['rawToolName'] : null;
  if (!connectorId || !rawToolName || !deps.capabilityProvider) return;

  const spec = await deps.capabilityProvider.resolveSingleTool(deps.ctx, connectorId, rawToolName);
  if (spec) {
    recoveredDynamicTools.set(spec.name, spec);
  }
}

/** 步骤 4.5 剩余工具闭合前，按历史 system_pack_load / connector_load / skill_load 账本补齐动态工具 */
export async function preloadDynamicToolsForPendingCalls(
  deps: TurnRecoveryDeps,
  entries: readonly AgentLedgerEntryRow[],
  pendingToolCalls: readonly CoreToolCall[],
  recoveredDynamicTools: Map<string, ToolSpec>,
): Promise<void> {
  const missingNames = pendingToolCalls
    .map((tc) => tc.toolName)
    .filter((name) => !deps.toolPlane.hasStaticTool(name) && !recoveredDynamicTools.has(name));
  if (missingNames.length === 0) return;

  const connectorIds = new Set<string>();
  const systemPackCodes = new Set<SystemCapabilityPackCode>();
  for (const e of entries) {
    if ((e.toolName === 'connector_load' || e.toolName === 'system_pack_load' || e.toolName === 'skill_load') && e.resultJson) {
      const outStr = typeof e.resultJson['output'] === 'string' ? e.resultJson['output'] : null;
      if (outStr) {
        try {
          const parsed = JSON.parse(outStr) as {
            connectorIds?: unknown;
            mountedPacks?: unknown;
            packCodes?: unknown;
            requiredSystemPacks?: unknown;
          };
          if (Array.isArray(parsed.connectorIds)) {
            for (const cid of parsed.connectorIds) {
              if (typeof cid === 'string') connectorIds.add(cid);
            }
          }
          for (const rawList of [parsed.mountedPacks, parsed.packCodes, parsed.requiredSystemPacks]) {
            if (Array.isArray(rawList)) {
              for (const pc of rawList) {
                if (typeof pc === 'string') systemPackCodes.add(pc as SystemCapabilityPackCode);
              }
            }
          }
        } catch {
          // 忽略非 JSON 输出
        }
      }
    }
    const evCid = typeof e.evidenceRefsJson?.['connectorId'] === 'string' ? e.evidenceRefsJson['connectorId'] : null;
    if (evCid) connectorIds.add(evCid);
    const evPack = typeof e.evidenceRefsJson?.['systemPackCode'] === 'string' ? e.evidenceRefsJson['systemPackCode'] : null;
    if (evPack) systemPackCodes.add(evPack as SystemCapabilityPackCode);
  }

  if (systemPackCodes.size > 0 && deps.resolveSystemPackTool) {
    for (const toolName of missingNames) {
      if (recoveredDynamicTools.has(toolName)) continue;
      for (const packCode of systemPackCodes) {
        const spec = await deps.resolveSystemPackTool(
          deps.ctx,
          packCode,
          toolName,
          deps.agentCode,
          deps.presetVersion,
        );
        if (spec) {
          recoveredDynamicTools.set(spec.name, spec);
          break;
        }
      }
    }
  }

  if (connectorIds.size > 0 && deps.capabilityProvider) {
    const resolved = await deps.capabilityProvider.resolveConnectorTools(deps.ctx, [...connectorIds]);
    for (const spec of resolved.tools) {
      recoveredDynamicTools.set(spec.name, spec);
    }
  }
}

/** 处理恢复期二次挂起（如 HITL 通过后触发 OAuth / 异步 Hands / 二次 HITL） */
export async function commitSecondarySuspendIfAny(
  deps: TurnRecoveryDeps,
  entry: AgentLedgerEntryRow,
  outcome: ToolExecutionOutcome,
): Promise<boolean> {
  const { ctx, turn, runId, fencingToken, durableStore } = deps;
  const sessionId = turn.sessionId as SessionId;
  const threadId = turn.threadId as AgentThreadId;
  const turnId = turn.id as AgentTurnId;
  const entryId = entry.id as AgentLedgerEntryId;

  let waitKind: WaitKind | null = null;
  let signalKey: string | null = null;
  let deadlineAt: Date | null = null;
  let billingHoldId: string | null | undefined;
  let extraEvidence: Record<string, unknown> | undefined;
  const events: NewDurableEvent[] = [];

  if (outcome.suspendedAuth) {
    waitKind = 'OAUTH_AUTH';
    signalKey = SignalKeys.auth(outcome.suspendedAuth.authRequestId);
    deadlineAt = new Date(Date.now() + WAIT_DEFAULT_DEADLINE_MS.OAUTH_AUTH);
    events.push({
      type: 'plugin:lingshu/auth-suspended',
      payload: {
        authRequestId: outcome.suspendedAuth.authRequestId,
        toolCallId: entry.toolCallId,
        toolName: entry.toolName,
        a2uiCard: outcome.suspendedAuth.a2uiCard,
      },
      ignorable: true,
    });
  } else if (outcome.suspendedHitl) {
    waitKind = 'HITL_APPROVAL';
    signalKey = SignalKeys.hitl(outcome.suspendedHitl.approvalId);
    deadlineAt = new Date(Date.now() + WAIT_DEFAULT_DEADLINE_MS.HITL_APPROVAL);
    events.push({
      type: 'plugin:lingshu/hitl-suspended',
      payload: {
        approvalId: outcome.suspendedHitl.approvalId,
        toolCallId: entry.toolCallId,
        toolName: entry.toolName,
        ...(outcome.suspendedHitl.a2uiCard ? { a2uiCard: outcome.suspendedHitl.a2uiCard } : {}),
      },
      ignorable: true,
    });
  } else if (outcome.asyncDispatched) {
    waitKind = 'ASYNC_TOOL_HANDS';
    signalKey = SignalKeys.exec(entryId);
    deadlineAt = new Date(Date.now() + (outcome.asyncDispatched.timeoutMs ?? WAIT_DEFAULT_DEADLINE_MS.ASYNC_TOOL_HANDS));
    billingHoldId = outcome.asyncDispatched.billingHoldId;
    extraEvidence = {
      ...(outcome.asyncDispatched.evidenceRefs ?? {}),
      ...(outcome.asyncDispatched.externalJobId ? { externalJobId: outcome.asyncDispatched.externalJobId } : {}),
    };
    // 同事务随 commitMilestone 落盘 a2ui/surface 或 card/state_updated（L2 确认后原地切 GENERATING 并回填 executionId）
    if (outcome.asyncDispatched.a2uiCard) {
      events.push({
        type: 'a2ui/surface',
        payload: { message: outcome.asyncDispatched.a2uiCard },
        ignorable: true,
      });
    }
    if (outcome.asyncDispatched.cardStateUpdate) {
      events.push({
        type: 'card/state_updated',
        payload: outcome.asyncDispatched.cardStateUpdate as unknown as Record<string, unknown>,
        ignorable: true,
      });
    }
  } else if (outcome.timerScheduled) {
    waitKind = 'TIMER';
    signalKey = SignalKeys.timer(entryId);
    deadlineAt = new Date(outcome.timerScheduled.scheduledWakeAtIso);
  }

  if (!waitKind || !signalKey || !deadlineAt) return false;

  const mergedEvidence =
    extraEvidence || entry.evidenceRefsJson
      ? { ...(entry.evidenceRefsJson ?? {}), ...(extraEvidence ?? {}) }
      : undefined;

  await durableStore.commitMilestone(ctx, {
    sessionId,
    threadId,
    turnId,
    runId,
    fencingToken,
    events,
    ledgerMutations: [
      {
        entryId,
        status: 'WAITING',
        waitKind,
        signalKey,
        deadlineAt,
        ...(billingHoldId !== undefined ? { billingHoldId } : {}),
        ...(mergedEvidence ? { evidenceRefsJson: mergedEvidence } : {}),
      },
    ],
  });
  return true;
}

export type ApplySignalResult =
  | { readonly kind: 'APPLIED'; readonly events: readonly NewDurableEvent[] }
  | { readonly kind: 'SUSPEND'; readonly targetStatus: 'WAITING' }
  | {
      readonly kind: 'TERMINATE';
      readonly targetStatus: 'COMPLETED' | 'CANCELLED';
      readonly events: readonly NewDurableEvent[];
    };

/** 步骤 2 信号原位应用：消费已收到外部信号且 appliedAtEventSeq IS NULL 的账本条目 */
export async function applySignaledLedgerEntry(
  deps: TurnRecoveryDeps,
  entry: AgentLedgerEntryRow,
  lastEventSeq: number,
  recoveredDynamicTools: Map<string, ToolSpec>,
  persistedSurfaceIds?: Set<string>,
): Promise<ApplySignalResult> {
  const { ctx, turn, runId, fencingToken, durableStore, toolPlane } = deps;
  const sessionId = turn.sessionId as SessionId;
  const threadId = turn.threadId as AgentThreadId;
  const turnId = turn.id as AgentTurnId;
  const entryId = entry.id as AgentLedgerEntryId;

  const res = entry.resultJson
    ? await durableStore.resolveSpilledPayload(ctx.tenantId, entry.resultJson)
    : {};

  const commitWithEvents = async (
    evts: readonly NewDurableEvent[],
    finalStatus: 'COMPLETED' | 'FAILED' | 'CANCELLED' = entry.status === 'FAILED' ? 'FAILED' : 'COMPLETED',
    resultPatch?: Record<string, unknown>,
  ) => {
    await durableStore.commitMilestone(ctx, {
      sessionId,
      threadId,
      turnId,
      runId,
      fencingToken,
      events: [...evts],
      ledgerMutations: [
        {
          entryId,
          status: finalStatus,
          ...(resultPatch ? { resultJson: resultPatch } : {}),
          bindAppliedToEventIndex: 0,
        },
      ],
    });
  };

  const commitWithEvent = (
    evt: NewDurableEvent,
    finalStatus: 'COMPLETED' | 'FAILED' | 'CANCELLED' = entry.status === 'FAILED' ? 'FAILED' : 'COMPLETED',
    resultPatch?: Record<string, unknown>,
  ) => commitWithEvents([evt], finalStatus, resultPatch);

  /** 恢复路径补发工具返回的回执 A2UI 卡片（按 surfaceId 幂等去重，防止重复恢复双卡） */
  const collectEmittedSurfaceEvents = (outcome: ToolExecutionOutcome): NewDurableEvent[] => {
    if (!outcome.ok || !outcome.emittedA2uiCards?.length) return [];
    const surfaceEvents: NewDurableEvent[] = [];
    for (const card of outcome.emittedA2uiCards) {
      const sid =
        'updateComponents' in card ? card.updateComponents.surfaceId : undefined;
      if (sid && persistedSurfaceIds?.has(sid)) continue;
      if (sid) persistedSurfaceIds?.add(sid);
      surfaceEvents.push({
        type: 'a2ui/surface',
        payload: { message: card },
        ignorable: true,
      });
    }
    return surfaceEvents;
  };

  // 1) 会话准入级 HITL（agent.temp_hire，stepSeq === 0 且无 toolCallId）
  if (entry.stepSeq === 0 && entry.waitKind === 'HITL_APPROVAL' && !entry.toolCallId) {
    if (res['decision'] === 'REJECTED') {
      const evt: NewDurableEvent = {
        type: 'assistant/message',
        payload: { text: '已取消本次临时雇佣，本次任务已结束。' },
        surfaceOp: 'append',
      };
      await commitWithEvent(evt, 'COMPLETED');
      return { kind: 'TERMINATE', targetStatus: 'COMPLETED', events: [evt] };
    }
    // APPROVED：仅标记 appliedAtEventSeq，绝不写孤立 tool/result，随后正常进入 Step 1 推理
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
          status: 'COMPLETED',
          explicitAppliedAtEventSeq: Math.max(1, lastEventSeq),
        },
      ],
    });
    return { kind: 'APPLIED', events: [] };
  }

  // 2) 工具级 HITL 审批回执
  if (entry.waitKind === 'HITL_APPROVAL' && entry.toolCallId) {
    if (res['decision'] === 'REJECTED') {
      const reason = typeof res['decisionReason'] === 'string' ? res['decisionReason'].trim() : '';
      if (!reason) {
        // 971 静默收口策略：无原因拒绝直接收敛 Turn
        const evt: NewDurableEvent = {
          type: 'assistant/message',
          payload: { text: '已按你的决定取消该操作，本次任务已结束。' },
          surfaceOp: 'append',
        };
        await commitWithEvent(evt, 'COMPLETED');
        return { kind: 'TERMINATE', targetStatus: 'COMPLETED', events: [evt] };
      }
      const evt = buildToolResultEvent(
        entry,
        false,
        JSON.stringify({ ok: false, code: 'HITL_REJECTED', reason }),
      );
      await commitWithEvent(evt, 'FAILED');
      return { kind: 'APPLIED', events: [evt] };
    }

    // APPROVED / APPROVED_WITH_EDITS：重读裁决人实时角色与账号状态，严禁沿用信号快照角色绕过降权检查
    await ensureDynamicToolLoaded(deps, entry.toolName ?? '', entry.evidenceRefsJson, recoveredDynamicTools);
    const decidedBy = typeof res['decidedBy'] === 'string' ? (res['decidedBy'] as UserId) : ctx.userId;
    let effectiveDeciderRole: UserRole =
      typeof res['decidedByRole'] === 'string' ? (res['decidedByRole'] as UserRole) : ctx.role;
    const approvedArgs = (res['effectiveArgs'] as Record<string, unknown> | undefined) ?? entry.inputJson ?? {};
    if (deps.loadLiveUser) {
      const liveDecider = await deps.loadLiveUser(ctx.tenantId, decidedBy);
      // 审批后可能调店或降权，任务与实际写入的门店都要重新核对。
      const targetStore = approvedArgs['storeId'] ?? ctx.storeId;
      if (!liveDecider || liveDecider.status !== 'ACTIVE' ||
          (liveDecider.role !== 'tenant_owner' && (!liveDecider.storeId ||
            liveDecider.storeId !== ctx.storeId || targetStore !== liveDecider.storeId))) {
        const failEvt = buildToolResultEvent(
          entry,
          false,
          JSON.stringify({ ok: false, code: 'APPROVER_UNAVAILABLE', message: '审批人账号或门店权限已变更，无法继续执行' }),
        );
        await commitWithEvent(failEvt, 'FAILED', { ok: false, errorCode: 'APPROVER_UNAVAILABLE' });
        return { kind: 'APPLIED', events: [failEvt] };
      }
      effectiveDeciderRole = liveDecider.role;
    }
    const endorsedCtx: TenantContext = { ...ctx, userId: decidedBy, role: effectiveDeciderRole };
    await deps.leaseGuard?.checkpoint('remote');
    const outcome = await toolPlane.executeTool({
      ctx: endorsedCtx,
      sessionId,
      runId,
      turnId,
      agentCode: deps.agentCode,
      toolCallId: entry.toolCallId,
      toolName: entry.toolName ?? '',
      rawArgs: approvedArgs,
      runSignal: deps.signal,
      checkQualification: async () => { await deps.leaseGuard?.checkpoint('remote'); },
      dryRun: deps.dryRun,
      isHeadless: deps.isHeadless,
      remainingRunCredits: deps.remainingRunCredits,
      dynamicTools: recoveredDynamicTools,
      hitlActionOverrides: deps.hitlActionOverrides,
      executionId: entryId,
      existingBillingHoldId: (entry.billingHoldId as HoldId | null) ?? undefined,
      approvedHitlContext: {
        approvalId: String(res['approvalId'] ?? ''),
        decidedBy,
        decidedByRole: effectiveDeciderRole,
      },
    });
    if (await commitSecondarySuspendIfAny(deps, entry, outcome)) {
      return { kind: 'SUSPEND', targetStatus: 'WAITING' };
    }
    const evt = buildToolResultEvent(entry, outcome.ok, outcome.output, outcome.spillFileId);
    const emittedSurfaceEvents = collectEmittedSurfaceEvents(outcome);
    await commitWithEvents([evt, ...emittedSurfaceEvents], outcome.ok ? 'COMPLETED' : 'FAILED', {
      ok: outcome.ok,
      output: outcome.output,
      ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
      ...(outcome.spillFileId ? { spillFileId: outcome.spillFileId } : {}),
    });
    return { kind: 'APPLIED', events: [evt] };
  }

  // 3) OAuth 授权回执
  if (entry.waitKind === 'OAUTH_AUTH' && entry.toolCallId) {
    if (res['status'] === 'DENIED') {
      const evt = buildToolResultEvent(entry, false, JSON.stringify({ ok: false, code: 'AUTH_DENIED' }));
      await commitWithEvent(evt, 'FAILED');
      return { kind: 'APPLIED', events: [evt] };
    }
    await ensureDynamicToolLoaded(deps, entry.toolName ?? '', entry.evidenceRefsJson, recoveredDynamicTools);
    await deps.leaseGuard?.checkpoint('remote');
    const outcome = await toolPlane.executeTool({
      ctx,
      sessionId,
      runId,
      turnId,
      agentCode: deps.agentCode,
      toolCallId: entry.toolCallId,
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
      return { kind: 'SUSPEND', targetStatus: 'WAITING' };
    }
    const evt = buildToolResultEvent(entry, outcome.ok, outcome.output, outcome.spillFileId);
    const emittedSurfaceEvents = collectEmittedSurfaceEvents(outcome);
    await commitWithEvents([evt, ...emittedSurfaceEvents], outcome.ok ? 'COMPLETED' : 'FAILED', {
      ok: outcome.ok,
      output: outcome.output,
      ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
      ...(outcome.spillFileId ? { spillFileId: outcome.spillFileId } : {}),
    });
    return { kind: 'APPLIED', events: [evt] };
  }

  // 4) ASYNC_TOOL_HANDS / SUBAGENT / MANUAL_RECONCILE(CONFIRMED_DONE|ABORT) / TIMER
  const evt: NewDurableEvent = entry.toolCallId
    ? buildToolResultEvent(
        entry,
        res['ok'] !== false,
        typeof res['output'] === 'string' ? res['output'] : JSON.stringify(res),
        typeof res['spillFileId'] === 'string' ? (res['spillFileId'] as FileId) : undefined,
      )
    : {
        type: 'system/timer_fired',
        payload: { entryId: entry.id, ...res },
        ignorable: true,
      };
  await commitWithEvent(evt, entry.status === 'FAILED' ? 'FAILED' : 'COMPLETED');

  if (turn.status === 'CANCELLING' || turn.cancelRequestedAt !== null) {
    return { kind: 'TERMINATE', targetStatus: 'CANCELLED', events: [evt] };
  }
  return { kind: 'APPLIED', events: [evt] };
}
