import type { TenantContext } from '@lingshu/shared';
import type {
  ChatInvokeRequest,
  ChatInvokeResult,
  ChatStreamChunk,
  ChatStreamRequest,
  ProtocolExecutor,
} from '../types.js';
import { addTokenUsage } from '../domain/token-normalizer.js';
import { parseStructuredWithRepair } from '../domain/json-repair.js';
import { StructuredOutputRepairError } from '../domain/error-classifier.js';
import { executeSyncWithGovernance, type PipelineDeps } from '../core/runtime-pipeline.js';
import { executeStreamWithGovernance } from '../core/stream-pipeline.js';

/**
 * 构造 Chat 正交原语门面（chat.invoke / chat.stream）
 */
export function createChatCapability(deps: PipelineDeps, executor: ProtocolExecutor) {
  return {
    async invoke<T = string>(
      ctx: TenantContext,
      req: ChatInvokeRequest<T>,
    ): Promise<ChatInvokeResult<T>> {
      interface ChatAttemptData {
        readonly text: string;
        readonly reasoningText?: string;
        readonly object?: T;
        readonly toolCalls: readonly import('../types.js').ChatToolCall[];
      }

      const { data, meta, billingSummary } = await executeSyncWithGovernance<ChatAttemptData>(deps, {
        ctx,
        target: req.target,
        idempotencyKey: req.idempotencyKey,
        capabilityFamily: 'chat.invoke',
        messages: req.messages,
        tools: req.tools,
        callerOverrides: {
          maxOutputTokens: req.maxOutputTokens,
          timeoutMs: req.timeoutMs,
          temperature: req.temperature,
          topP: req.topP,
          enableThinking: req.enableThinking,
          reasoningEffort: req.reasoningEffort,
        },
        hasOutputSchema: Boolean(req.outputSchema),
        guardMode: req.guardMode,
        billingContext: req.billingContext,
        affinityKey: req.affinityKey,
        agentTrace: req.agentTrace,
        signal: req.signal,
        executeAttempt: async (candidate, attemptSignal) => {
          const first = await executor.generateText({
            provider: candidate.provider,
            providerModelId: candidate.providerModelId,
            messages: req.messages,
            tools: req.tools,
            params: candidate.mergedParams,
            signal: attemptSignal,
          });

          if (!req.outputSchema) {
            return {
              data: {
                text: first.text,
                reasoningText: first.reasoningText,
                toolCalls: first.toolCalls,
              },
              usage: first.usage,
              outputChars: first.text.length + (first.reasoningText?.length ?? 0),
              responseSummary: first.text,
            };
          }

          // NONE -> L1 -> L2
          const repaired = parseStructuredWithRepair(first.text, req.outputSchema);
          if (repaired.ok) {
            return {
              data: {
                text: first.text,
                reasoningText: first.reasoningText,
                object: repaired.data,
                toolCalls: first.toolCalls,
              },
              usage: first.usage,
              outputChars: first.text.length,
              responseSummary: first.text,
              jsonRepairLevel: repaired.repairLevel,
            };
          }

          // F-01：触发 L3 受控纠错调用，累加两次上游调用四维 Token
          const repairPrompt = [
            ...req.messages,
            { role: 'assistant' as const, content: first.text },
            {
              role: 'user' as const,
              content: `你上一次返回的 JSON 未通过严格格式校验，错误原因：${repaired.errorSummary}。请仅输出严格合法的 JSON 对象，不要附加任何解释或 Markdown 围栏。`,
            },
          ];

          const second = await executor.generateText({
            provider: candidate.provider,
            providerModelId: candidate.providerModelId,
            messages: repairPrompt,
            params: candidate.mergedParams,
            signal: attemptSignal,
          });

          const totalUsage = addTokenUsage(first.usage, second.usage);
          const totalChars = first.text.length + second.text.length;
          const secondParsed = parseStructuredWithRepair(second.text, req.outputSchema);
          if (!secondParsed.ok) {
            throw new StructuredOutputRepairError({
              reason: secondParsed.errorSummary,
              outputChars: totalChars,
              accumulatedUsage: totalUsage,
            });
          }

          return {
            data: {
              text: second.text,
              reasoningText: second.reasoningText ?? first.reasoningText,
              object: secondParsed.data,
              toolCalls: first.toolCalls,
            },
            usage: totalUsage,
            outputChars: totalChars,
            responseSummary: second.text,
            jsonRepairLevel: 'L3',
          };
        },
      });

      return {
        text: data.text,
        ...(data.reasoningText ? { reasoningText: data.reasoningText } : {}),
        ...(data.object !== undefined ? { object: data.object } : {}),
        toolCalls: data.toolCalls,
        meta,
        billingSummary,
      };
    },

    stream<T = string>(
      ctx: TenantContext,
      req: ChatStreamRequest<T>,
    ): AsyncIterable<ChatStreamChunk<T>> {
      return executeStreamWithGovernance(deps, executor, ctx, req);
    },
  };
}
