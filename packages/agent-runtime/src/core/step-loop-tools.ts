import type { AgentAbortTiming, AgentTurnEndReason } from '@lingshu/shared';
import { resolveScopeAbortReason } from './engine-helpers.js';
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

/** 执行单步中的工具调用批次（含循环检测、插件/ToolPlane HITL 拦截与连续失败熔断） */
export async function executeToolCallsBatch(deps: ExecuteToolCallsBatchDeps): Promise<{
  readonly circuitBroken: AgentTurnEndReason | null;
  readonly abortTiming: AgentAbortTiming | null;
}> {
  const { pluginCtx, plugins, guard, counters, toolCalls } = deps;
  const { scope, input, sink } = pluginCtx;

  const recordAbort = () => {
    const res = resolveScopeAbortReason(scope, guard);
    if (res.errorCode) counters.errorCode = res.errorCode;
    if (res.appError) counters.appError = res.appError;
    return { circuitBroken: res.turnEndReason, abortTiming: res.abortTiming };
  };

  for (const tc of toolCalls) {
    if (scope.signal.aborted) return recordAbort();

    const loopStop = guard.checkAndRecordToolCall(tc.toolName, tc.args);
    if (loopStop) return { circuitBroken: loopStop, abortTiming: null };

    const pluginDecision = await plugins.runBeforeTool(pluginCtx, tc);
    if (pluginDecision?.decision === 'SUSPEND_HITL') {
      counters.hitlApprovalId = pluginDecision.approvalId;
      if (pluginDecision.a2uiCard) await sink.emitA2ui(pluginDecision.a2uiCard);
      // 与 ToolPlane HITL 路径保持协议对称：补写配对 tool/result，避免下轮恢复时 LLM 校验 tool_calls 失配报 400
      deps.pushEvent(
        'tool/result',
        {
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          ok: false,
          output: JSON.stringify({
            ok: false,
            status: 'HITL_SUSPENDED',
            approvalId: pluginDecision.approvalId,
            summary: pluginDecision.summary ?? '等待人工审批确认',
          }),
        },
        { surfaceOp: 'append' },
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
          });

    if (scope.signal.aborted) return recordAbort();

    await plugins.runAfterTool(pluginCtx, tc, outcome);

    if (outcome.suspendedHitl) {
      counters.hitlApprovalId = outcome.suspendedHitl.approvalId;
      if (outcome.suspendedHitl.a2uiCard) await sink.emitA2ui(outcome.suspendedHitl.a2uiCard);
      deps.pushEvent(
        'tool/result',
        { toolCallId: tc.toolCallId, toolName: tc.toolName, ok: false, output: outcome.output },
        { surfaceOp: 'append' },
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
