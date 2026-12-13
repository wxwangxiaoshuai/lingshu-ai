import { createHash } from 'node:crypto';
import {
  IdFactory,
  type AgentAbortTiming,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnEndReason,
  type AgentTurnId,
  type HitlLevel,
} from '@lingshu/shared';
import type { CapabilityProviderPort } from '../ports/extension-ports.js';
import type { DurableCommitPort } from './durable-types.js';
import { resolveScopeAbortReason } from './engine-helpers.js';
import type { DryRunInterceptRecord } from './hitl-types.js';
import type { HarnessGuardTracker } from './guard.js';
import type { AgentPluginPipeline, RunPluginContext } from './plugin.js';
import type { StepLoopCounters } from './step-loop.js';
import type { CoreToolPlane } from './tool-plane.js';
import type { CoreToolCall, LingshuSessionEvent, ToolSpec } from './types.js';

export interface DurableStepContext {
  readonly durableStore: DurableCommitPort;
  readonly threadId: AgentThreadId;
  readonly turnId: AgentTurnId;
  readonly fencingToken: number;
  readonly retryCount: number;
}

export interface ExecuteToolCallsBatchDeps {
  readonly pluginCtx: RunPluginContext;
  readonly plugins: AgentPluginPipeline;
  readonly guard: HarnessGuardTracker;
  readonly toolPlane: CoreToolPlane;
  readonly capabilityProvider?: CapabilityProviderPort;
  readonly counters: StepLoopCounters;
  readonly toolCalls: readonly CoreToolCall[];
  readonly stepSeq?: number;
  readonly durableCtx?: DurableStepContext;
  readonly pushEvent: (
    type: LingshuSessionEvent['type'],
    data: Record<string, unknown>,
    extra?: { readonly ignorable?: true; readonly surfaceOp?: LingshuSessionEvent['surfaceOp'] },
  ) => void;
}

/** 将动态发现的工具合入本轮 runToolSession 与 availableTools（不污染全局单例 toolMap） */
export function mountDynamicToolsIntoRun(
  pluginCtx: RunPluginContext,
  tools: readonly ToolSpec[],
): string[] {
  const existingNames = new Set(pluginCtx.availableTools.map((t) => t.name));
  const mountedNames: string[] = [];
  for (const spec of tools) {
    pluginCtx.runToolSession.set(spec.name, spec);
    if (!existingNames.has(spec.name)) {
      pluginCtx.availableTools.push({
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters,
        ...(spec.rawJsonSchema ? { rawJsonSchema: spec.rawJsonSchema } : {}),
      });
      existingNames.add(spec.name);
    }
    mountedNames.push(spec.name);
  }
  return mountedNames;
}

/** 根据 connector_load 或 skill_load 输出动态挂载关联工具（FR-10 / FR-11 / BR-08） */
async function maybeMountToolsFromMetaOutput(
  pluginCtx: RunPluginContext,
  capabilityProvider: CapabilityProviderPort | undefined,
  toolName: string,
  rawOutput: string,
): Promise<string> {
  if (!capabilityProvider || (toolName !== 'connector_load' && toolName !== 'skill_load')) {
    return rawOutput;
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawOutput) as Record<string, unknown>;
  } catch {
    return rawOutput;
  }
  if (parsed.ok !== true) return rawOutput;

  if (toolName === 'connector_load') {
    const ids = Array.isArray(parsed.connectorIds) ? (parsed.connectorIds as string[]) : [];
    if (ids.length === 0) return rawOutput;
    const resolved = await capabilityProvider.resolveConnectorTools(
      pluginCtx.scope.tenantContext, ids, pluginCtx.input.selectedConnectorIds,
    );
    const mounted = mountDynamicToolsIntoRun(pluginCtx, resolved.tools);
    return JSON.stringify({
      ...parsed,
      mountedTools: mounted,
      ...(resolved.missingConnectors.length > 0
        ? {
            missingConnectors: resolved.missingConnectors,
            degradedMessage: `以下连接器不可用或已停用，已跳过挂载：${resolved.missingConnectors.join(', ')}`,
          }
        : {}),
    });
  }

  // skill_load 2.0：自动联动挂载 Skill 声明的 requiredConnectors / requiredTools
  const reqConns = Array.isArray(parsed.requiredConnectors) ? (parsed.requiredConnectors as string[]) : [];
  const reqTools = Array.isArray(parsed.requiredTools) ? (parsed.requiredTools as string[]) : [];
  if (reqConns.length === 0) return rawOutput;
  const resolved = await capabilityProvider.resolveToolsForSkill(
    pluginCtx.scope.tenantContext,
    reqConns,
    reqTools,
    pluginCtx.input.selectedConnectorIds,
  );
  const mounted = mountDynamicToolsIntoRun(pluginCtx, resolved.tools);
  return JSON.stringify({
    ...parsed,
    mountedTools: mounted,
    ...(resolved.missingConnectors.length > 0
      ? {
          missingConnectors: resolved.missingConnectors,
          degradedMessage: `该技能依赖的连接器当前未启用或不可用：${resolved.missingConnectors.join(', ')}`,
        }
      : {}),
  });
}

/**
 * 执行单步中的工具调用批次（升级支持 10 步治理、动态挂载、985 积分归因与 AUTH_SUSPENDED）
 */
export async function executeToolCallsBatch(deps: ExecuteToolCallsBatchDeps): Promise<{
  readonly circuitBroken: AgentTurnEndReason | null;
  readonly abortTiming: AgentAbortTiming | null;
}> {
  const { pluginCtx, plugins, guard, counters, toolCalls } = deps;
  const { scope, input, sink } = pluginCtx;
  const hitlOverrides = pluginCtx.state.get('hitlActionOverrides') as Readonly<Record<string, HitlLevel>> | undefined;
  const dryRunIntercepts = pluginCtx.state.get('dryRunIntercepts') as DryRunInterceptRecord[] | undefined;

  const recordAbort = () => {
    const res = resolveScopeAbortReason(scope, guard);
    if (res.errorCode) counters.errorCode = res.errorCode;
    if (res.appError) counters.appError = res.appError;
    return { circuitBroken: res.turnEndReason, abortTiming: res.abortTiming };
  };

  const l1Calls: CoreToolCall[] = [];
  const hitlCandidates: CoreToolCall[] = [];
  for (const tc of toolCalls) {
    if (deps.toolPlane.isPotentialHitlTool(tc.toolName, hitlOverrides, pluginCtx.runToolSession)) {
      hitlCandidates.push(tc);
    } else {
      l1Calls.push(tc);
    }
  }
  const orderedCalls = [...l1Calls, ...hitlCandidates];

  const closeDeferredCalls = (
    deferredCalls: readonly CoreToolCall[],
    reason: 'HITL' | 'AUTH',
    refId: string,
  ) => {
    for (const deferred of deferredCalls) {
      deps.pushEvent(
        'tool/result',
        {
          toolCallId: deferred.toolCallId,
          toolName: deferred.toolName,
          ok: true,
          output: JSON.stringify(
            reason === 'HITL'
              ? {
                  status: 'DEFERRED_BY_HITL',
                  blockedByApprovalId: refId,
                  message: '因前序高风险操作待审批，本步剩余写操作已延后',
                }
              : {
                  status: 'DEFERRED_BY_AUTH',
                  blockedByAuthRequestId: refId,
                  message: '因前序连接器工具待完成授权，本步剩余工具已延后',
                },
          ),
        },
        { surfaceOp: 'append' },
      );
    }
  };

  const commitPendingSuspendEvents = async (startIdx: number) => {
    const durableCtx = deps.durableCtx;
    if (!durableCtx) return;
    const added = pluginCtx.events.slice(startIdx).map((evt) => ({
      type: evt.type,
      payload: evt.data,
      ...(evt.ignorable ? { ignorable: true } : {}),
      ...(evt.surfaceOp ? { surfaceOp: evt.surfaceOp } : {}),
    }));
    if (added.length === 0) return;
    await durableCtx.durableStore.commitMilestone(scope.tenantContext, {
      sessionId: input.sessionId,
      threadId: durableCtx.threadId,
      turnId: durableCtx.turnId,
      runId: input.runId,
      fencingToken: durableCtx.fencingToken,
      events: added,
      ledgerMutations: [],
    });
  };

  for (let idx = 0; idx < orderedCalls.length; idx += 1) {
    const tc = orderedCalls[idx]!;
    if (scope.signal.aborted) return recordAbort();

    const loopStop = guard.checkAndRecordToolCall(tc.toolName, tc.args);
    if (loopStop) return { circuitBroken: loopStop, abortTiming: null };

    const pluginDecision = await plugins.runBeforeTool(pluginCtx, tc);
    if (pluginDecision?.decision === 'SUSPEND_HITL') {
      const suspendStartIdx = pluginCtx.events.length;
      counters.hitlApprovalId = pluginDecision.approvalId;
      if (pluginDecision.a2uiCard) await sink.emitA2ui(pluginDecision.a2uiCard);
      deps.pushEvent(
        'tool/result',
        {
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          ok: true,
          output: JSON.stringify({
            status: 'PENDING_HITL_APPROVAL',
            approvalId: pluginDecision.approvalId,
            message: pluginDecision.summary ?? '该操作已提交人工审批，等待确认后执行',
          }),
        },
        { surfaceOp: 'append' },
      );
      closeDeferredCalls(orderedCalls.slice(idx + 1), 'HITL', pluginDecision.approvalId);
      deps.pushEvent(
        'plugin:lingshu/hitl-suspended',
        {
          approvalId: pluginDecision.approvalId,
          toolName: tc.toolName,
          ...(pluginDecision.a2uiCard ? { a2uiCard: pluginDecision.a2uiCard } : {}),
        },
        { ignorable: true },
      );
      await commitPendingSuspendEvents(suspendStartIdx);
      await sink.emitStepUpdate({
        step: `tool_${tc.toolName}`,
        status: 'done',
        summary: pluginDecision.summary ?? '等待人工审批确认',
      });
      return { circuitBroken: 'HITL_SUSPENDED', abortTiming: null };
    }

    deps.pushEvent('tool/call', { toolCallId: tc.toolCallId, toolName: tc.toolName });
    await sink.emitStepUpdate({
      step: `tool_${tc.toolName}`,
      status: 'running',
      summary: `正在调用 ${tc.toolName}`,
    });

    const remainingRunCredits = Math.max(0, scope.policy.maxRunCredits - guard.summary().consumedCredits);
    const durableCtx = deps.durableCtx;
    const effectiveStepSeq = deps.stepSeq ?? guard.summary().stepCount;
    const toolExecutionId: AgentLedgerEntryId | undefined = durableCtx ? IdFactory.agentLedgerEntry() : undefined;
    let toolLedgerDispatched = false;
    const toolArgsObj =
      tc.args && typeof tc.args === 'object' && !Array.isArray(tc.args)
        ? (tc.args as Record<string, unknown>)
        : { raw: tc.args };
    const toolInputHash = durableCtx
      ? createHash('sha256').update(JSON.stringify(toolArgsObj)).digest('hex').slice(0, 32)
      : undefined;

    const outcome =
      pluginDecision?.decision === 'DENY'
        ? {
            ok: false,
            output: JSON.stringify({
              ok: false,
              errorCode: 'TOOL_DENIED_BY_POLICY',
              message: pluginDecision.reason ?? '该工具调用被插件策略拒绝',
              retryable: false,
            }),
            durationMs: 0,
            spilled: false,
            errorCode: 'TOOL_DENIED_BY_POLICY',
          }
        : await deps.toolPlane.executeTool({
            ctx: scope.tenantContext,
            sessionId: input.sessionId,
            runId: input.runId,
            agentCode: pluginCtx.agentCode,
            toolCallId: tc.toolCallId,
            toolName: tc.toolName,
            rawArgs: tc.args,
            runSignal: scope.signal,
            dryRun: input.dryRun,
            isHeadless: input.isHeadless,
            remainingRunCredits,
            dynamicTools: pluginCtx.runToolSession,
            hitlActionOverrides: hitlOverrides,
            checkpointRef: {
              archiveVersion: counters.archiveVersion,
              selectedConnectorIds: input.selectedConnectorIds,
              stepIndex: effectiveStepSeq,
              toolCallId: tc.toolCallId,
            },
            executionId: toolExecutionId,
            onBeforeExecute:
              durableCtx && toolExecutionId
                ? async (meta) => {
                    const idemKey = `turn:${durableCtx.turnId}:tool:step:${effectiveStepSeq}:${tc.toolCallId}`;
                    await durableCtx.durableStore.commitMilestone(scope.tenantContext, {
                      sessionId: input.sessionId,
                      threadId: durableCtx.threadId,
                      turnId: durableCtx.turnId,
                      runId: input.runId,
                      fencingToken: durableCtx.fencingToken,
                      events: [],
                      ledgerMutations: [
                        {
                          entryId: meta.executionId,
                          create: {
                            stepSeq: effectiveStepSeq,
                            entryKind: 'TOOL_CALL',
                            idempotencyKey: idemKey,
                            status: 'DISPATCHED',
                            recoveryPolicy: meta.recoveryPolicy,
                            billingHoldId: meta.billingHoldId,
                            toolCallId: tc.toolCallId,
                            toolName: tc.toolName,
                            inputHash: toolInputHash ?? null,
                            inputJson: toolArgsObj,
                          },
                        },
                      ],
                    });
                    toolLedgerDispatched = true;
                  }
                : undefined,
            onDryRunIntercept: dryRunIntercepts ? (rec) => dryRunIntercepts.push(rec) : undefined,
          });

    if (scope.signal.aborted) return recordAbort();
    await plugins.runAfterTool(pluginCtx, tc, outcome);

    // P1-2：官方付费工具实扣积分归因计入本轮 consumedCredits 与 maxRunCredits 预算
    if (outcome.chargedPoints && outcome.chargedPoints > 0) {
      guard.recordStepCredits(outcome.chargedPoints, false);
    }

    if (outcome.suspendedAuth) {
      const suspendStartIdx = pluginCtx.events.length;
      counters.authRequestId = outcome.suspendedAuth.authRequestId;
      await sink.emitA2ui(outcome.suspendedAuth.a2uiCard);
      deps.pushEvent(
        'tool/result',
        {
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          ok: true,
          output: JSON.stringify({
            status: 'PENDING_CONNECTOR_AUTH',
            authRequestId: outcome.suspendedAuth.authRequestId,
            message: outcome.suspendedAuth.summary,
          }),
        },
        { surfaceOp: 'append' },
      );
      closeDeferredCalls(orderedCalls.slice(idx + 1), 'AUTH', outcome.suspendedAuth.authRequestId);
      deps.pushEvent(
        'plugin:lingshu/auth-suspended',
        {
          authRequestId: outcome.suspendedAuth.authRequestId,
          toolName: tc.toolName,
          a2uiCard: outcome.suspendedAuth.a2uiCard,
        },
        { ignorable: true },
      );
      await commitPendingSuspendEvents(suspendStartIdx);
      await sink.emitStepUpdate({ step: `tool_${tc.toolName}`, status: 'done', summary: '等待连接器授权确认' });
      return { circuitBroken: 'AUTH_SUSPENDED', abortTiming: null };
    }

    if (outcome.suspendedHitl) {
      const suspendStartIdx = pluginCtx.events.length;
      counters.hitlApprovalId = outcome.suspendedHitl.approvalId;
      if (outcome.suspendedHitl.a2uiCard) await sink.emitA2ui(outcome.suspendedHitl.a2uiCard);
      deps.pushEvent(
        'tool/result',
        {
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          ok: true,
          output: JSON.stringify({
            status: 'PENDING_HITL_APPROVAL',
            approvalId: outcome.suspendedHitl.approvalId,
            message: outcome.suspendedHitl.summary ?? '该操作已提交人工审批，等待确认后执行',
          }),
        },
        { surfaceOp: 'append' },
      );
      closeDeferredCalls(orderedCalls.slice(idx + 1), 'HITL', outcome.suspendedHitl.approvalId);
      deps.pushEvent(
        'plugin:lingshu/hitl-suspended',
        {
          approvalId: outcome.suspendedHitl.approvalId,
          toolName: tc.toolName,
          ...(outcome.suspendedHitl.a2uiCard ? { a2uiCard: outcome.suspendedHitl.a2uiCard } : {}),
        },
        { ignorable: true },
      );
      await commitPendingSuspendEvents(suspendStartIdx);
      await sink.emitStepUpdate({ step: `tool_${tc.toolName}`, status: 'done', summary: '等待人工审批确认' });
      return { circuitBroken: 'HITL_SUSPENDED', abortTiming: null };
    }

    if (outcome.quotaBlocked?.a2uiCard) {
      await sink.emitA2ui(outcome.quotaBlocked.a2uiCard);
    }

    const finalOutput = outcome.ok
      ? await maybeMountToolsFromMetaOutput(pluginCtx, deps.capabilityProvider, tc.toolName, outcome.output)
      : outcome.output;

    counters.toolCallCount += 1;
    counters.toolTotalMs += outcome.durationMs;
    if (outcome.ok) counters.toolSuccessCount += 1;
    else counters.toolErrorCount += 1;

    const toolResultPayload: Record<string, unknown> = {
      toolCallId: tc.toolCallId,
      toolName: tc.toolName,
      ok: outcome.ok,
      output: finalOutput,
      ...(outcome.spillFileId ? { spillFileId: outcome.spillFileId } : {}),
    };
    deps.pushEvent('tool/result', toolResultPayload, { surfaceOp: 'append' });

    if (durableCtx && toolExecutionId) {
      await durableCtx.durableStore.commitMilestone(scope.tenantContext, {
        sessionId: input.sessionId,
        threadId: durableCtx.threadId,
        turnId: durableCtx.turnId,
        runId: input.runId,
        fencingToken: durableCtx.fencingToken,
        events: [{ type: 'tool/result', payload: toolResultPayload, surfaceOp: 'append' }],
        ledgerMutations: toolLedgerDispatched
          ? [
              {
                entryId: toolExecutionId,
                status: outcome.ok ? 'COMPLETED' : 'FAILED',
                resultJson: {
                  ok: outcome.ok,
                  output: finalOutput,
                  ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
                  ...(outcome.spillFileId ? { spillFileId: outcome.spillFileId } : {}),
                },
                bindAppliedToEventIndex: 0,
              },
            ]
          : [
              {
                entryId: toolExecutionId,
                create: {
                  stepSeq: effectiveStepSeq,
                  entryKind: 'TOOL_CALL',
                  idempotencyKey: `turn:${durableCtx.turnId}:tool:step:${effectiveStepSeq}:${tc.toolCallId}`,
                  status: 'COMPLETED',
                  recoveryPolicy: deps.toolPlane.getRecoveryPolicy(tc.toolName, pluginCtx.runToolSession),
                  toolCallId: tc.toolCallId,
                  toolName: tc.toolName,
                  inputHash: toolInputHash ?? null,
                  inputJson: toolArgsObj,
                },
                status: outcome.ok ? 'COMPLETED' : 'FAILED',
                resultJson: {
                  ok: outcome.ok,
                  output: finalOutput,
                  ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
                },
                bindAppliedToEventIndex: 0,
              },
            ],
      });
    }
    pluginCtx.loopMessages.push({
      role: 'tool',
      toolCallId: tc.toolCallId,
      toolName: tc.toolName,
      content: finalOutput,
    });
    await sink.emitStepUpdate({ step: `tool_${tc.toolName}`, status: 'done' });

    const failStop = guard.recordToolOutcome(outcome.ok);
    if (failStop) return { circuitBroken: failStop, abortTiming: null };
  }

  return { circuitBroken: null, abortTiming: null };
}
