import { createDelegateToAgentTool, createHandoffToAgentTool } from '../adapters/builtin-tools.js';
import type { RunPluginContext } from './plugin.js';
import type { CoreToolCall } from './types.js';

/** 每次调用独立绑定服务端身份、租约与预算，模型参数无权覆盖这些字段。 */
export function bindCollaborationCall(run: RunPluginContext, call: CoreToolCall, step: number, credits: number) {
  const { input, runToolSession, agentCode } = run;
  const { collaboration, threadId, turnId, fencingToken, sessionId, runId, ctx } = input;
  let waiting = false;
  const base = { tools: runToolSession, isCollaboration: false, waiting: () => waiting };
  if (!collaboration || !threadId || !turnId || fencingToken == null || input.dryRun) return base;
  if (!runToolSession.has(call.toolName)) return base;
  if (!['delegate_to_agent', 'handoff_to_agent'].includes(call.toolName)) return base;

  const tools = new Map(runToolSession);
  const toolCallId = call.toolCallId;
  const spec = call.toolName === 'delegate_to_agent'
    ? createDelegateToAgentTool(async ({ mode, tasks }) => {
        const result = await collaboration.delegation.dispatchBatch(ctx, {
          sessionId, parentThreadId: threadId, parentTurnId: turnId, parentRunId: runId,
          parentStepSeq: step, toolCallId, parentFencingToken: fencingToken,
          parentDepth: collaboration.depth, parentAllowedTools: run.availableTools.map((tool) => tool.name),
          remainingParentCredits: credits, mode, tasks,
        });
        waiting = result.ok && result.mode === 'SYNC_WAIT';
        if (!result.ok && result.quotaCard) await run.sink.emitA2ui(result.quotaCard);
        return result;
      })
    : createHandoffToAgentTool((args) => collaboration.handoff.initiateHandoff(ctx, {
        ...args, sourceSessionId: sessionId, sourceThreadId: threadId, sourceTurnId: turnId,
        fromAgentCode: agentCode, idempotencyKey: `handoff:${turnId}:${step}:${toolCallId}`,
      }));
  tools.set(call.toolName, spec);
  return { ...base, tools, isCollaboration: true };
}
