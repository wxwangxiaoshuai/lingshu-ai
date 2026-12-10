import type { AgentAbortTiming, AgentTurnEndReason, HitlLevel } from '@lingshu/shared';
import { resolveScopeAbortReason } from './engine-helpers.js';
import type { DryRunInterceptRecord } from './hitl-types.js';
import type { HarnessGuardTracker } from './guard.js';
import type { AgentPluginPipeline, RunPluginContext } from './plugin.js';
import type { StepLoopCounters } from './step-loop.js';
import type { CoreToolPlane } from './tool-plane.js';
import type { CoreToolCall, LingshuSessionEvent } from './types.js';

export interface ExecuteToolCallsBatchDeps {
  readonly pluginCtx: RunPluginContext;
  readonly plugins: AgentPluginPipeline;
  readonly guard: HarnessGuardTracker;
  readonly toolPlane: CoreToolPlane;
  readonly counters: StepLoopCounters;
  readonly toolCalls: readonly CoreToolCall[];
  readonly pushEvent: (
    type: LingshuSessionEvent['type'],
    data: Record<string, unknown>,
    extra?: { readonly ignorable?: true; readonly surfaceOp?: LingshuSessionEvent['surfaceOp'] },
  ) => void;
}

/**
 * 执行单步中的工具调用批次（DR-10 升级）：
 * 1. 先分组完成同 step 全部 L1 工具并写 tool/result；
 * 2. 再依次执行候选 HITL 工具，遇首个 SUSPEND_HITL 立即闭合当前 tc（PENDING_HITL_APPROVAL）
 *    以及同 step 剩余未执行候选工具（DEFERRED_BY_HITL），并写入 plugin:lingshu/hitl-suspended（含 a2uiCard）。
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
    if (deps.toolPlane.isPotentialHitlTool(tc.toolName, hitlOverrides)) {
      hitlCandidates.push(tc);
    } else {
      l1Calls.push(tc);
    }
  }
  const orderedCalls = [...l1Calls, ...hitlCandidates];

  const closeDeferredCalls = (deferredCalls: readonly CoreToolCall[], approvalId: string) => {
    for (const deferred of deferredCalls) {
      deps.pushEvent(
        'tool/result',
        {
          toolCallId: deferred.toolCallId,
          toolName: deferred.toolName,
          ok: true,
          output: JSON.stringify({
            status: 'DEFERRED_BY_HITL',
            blockedByApprovalId: approvalId,
            message: '因前序高风险操作待审批，本步剩余写操作已延后',
          }),
        },
        { surfaceOp: 'append' },
      );
    }
  };

  for (let idx = 0; idx < orderedCalls.length; idx += 1) {
    const tc = orderedCalls[idx]!;
    if (scope.signal.aborted) return recordAbort();

    const loopStop = guard.checkAndRecordToolCall(tc.toolName, tc.args);
    if (loopStop) return { circuitBroken: loopStop, abortTiming: null };

    const pluginDecision = await plugins.runBeforeTool(pluginCtx, tc);
    if (pluginDecision?.decision === 'SUSPEND_HITL') {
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
      closeDeferredCalls(orderedCalls.slice(idx + 1), pluginDecision.approvalId);
      deps.pushEvent(
        'plugin:lingshu/hitl-suspended',
        {
          approvalId: pluginDecision.approvalId,
          toolName: tc.toolName,
          ...(pluginDecision.a2uiCard ? { a2uiCard: pluginDecision.a2uiCard } : {}),
        },
        { ignorable: true },
      );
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
            hitlActionOverrides: hitlOverrides,
            checkpointRef: {
              archiveVersion: counters.archiveVersion,
              stepIndex: guard.summary().stepCount,
              toolCallId: tc.toolCallId,
            },
            onDryRunIntercept: dryRunIntercepts ? (rec) => dryRunIntercepts.push(rec) : undefined,
          });

    if (scope.signal.aborted) return recordAbort();
    await plugins.runAfterTool(pluginCtx, tc, outcome);

    if (outcome.suspendedHitl) {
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
      closeDeferredCalls(orderedCalls.slice(idx + 1), outcome.suspendedHitl.approvalId);
      deps.pushEvent(
        'plugin:lingshu/hitl-suspended',
        {
          approvalId: outcome.suspendedHitl.approvalId,
          toolName: tc.toolName,
          ...(outcome.suspendedHitl.a2uiCard ? { a2uiCard: outcome.suspendedHitl.a2uiCard } : {}),
        },
        { ignorable: true },
      );
      await sink.emitStepUpdate({ step: `tool_${tc.toolName}`, status: 'done', summary: '等待人工审批确认' });
      return { circuitBroken: 'HITL_SUSPENDED', abortTiming: null };
    }

    counters.toolCallCount += 1;
    counters.toolTotalMs += outcome.durationMs;
    if (outcome.ok) counters.toolSuccessCount += 1;
    else counters.toolErrorCount += 1;

    deps.pushEvent(
      'tool/result',
      {
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        ok: outcome.ok,
        output: outcome.output,
        ...(outcome.spillFileId ? { spillFileId: outcome.spillFileId } : {}),
      },
      { surfaceOp: 'append' },
    );
    pluginCtx.loopMessages.push({
      role: 'tool',
      toolCallId: tc.toolCallId,
      toolName: tc.toolName,
      content: outcome.output,
    });
    await sink.emitStepUpdate({ step: `tool_${tc.toolName}`, status: 'done' });

    const failStop = guard.recordToolOutcome(outcome.ok);
    if (failStop) return { circuitBroken: failStop, abortTiming: null };
  }

  return { circuitBroken: null, abortTiming: null };
}
