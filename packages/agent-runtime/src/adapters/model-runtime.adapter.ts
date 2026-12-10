import type { ChatMessage, ChatToolDefinition, ModelRuntimeClient } from '@lingshu/model-runtime';
import type { LlmStreamChunk, LlmStreamPort } from '../core/types.js';

/**
 * 979 @lingshu/model-runtime -> Core LlmStreamPort 适配器（H-07）：
 * - 透传 979 抛出的结构化 AppError（如 BILLING_INSUFFICIENT_CREDITS / CREDIT_ACCOUNT_FROZEN / MODEL_RATE_LIMITED），
 *   绝不吞掉业务错误码或 action；
 * - 同步提供 summarize 能力并回传完整 Token 与积分消耗，支撑 H-13 Compaction 计费归因。
 */
export function createModelRuntimeLlmAdapter(modelRuntime: ModelRuntimeClient): LlmStreamPort {
  return {
    async *stream(ctx, input): AsyncIterable<LlmStreamChunk> {
      const stream = modelRuntime.chat.stream(ctx, {
        target: { mode: 'profile', profileKey: input.profileKey },
        idempotencyKey: input.idempotencyKey,
        messages: input.messages as readonly ChatMessage[],
        tools: input.tools as readonly ChatToolDefinition[],
        ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
        signal: input.signal,
      });

      for await (const chunk of stream) {
        if (chunk.type === 'reasoning-delta') {
          yield { type: 'reasoning-delta', delta: chunk.delta };
        } else if (chunk.type === 'text-delta') {
          yield { type: 'text-delta', delta: chunk.delta };
        } else if (chunk.type === 'tool-call') {
          yield {
            type: 'tool-call',
            toolCall: {
              toolCallId: chunk.toolCall.toolCallId,
              toolName: chunk.toolCall.toolName,
              args: chunk.toolCall.args,
            },
          };
        } else if (chunk.type === 'finish') {
          yield {
            type: 'finish',
            usage: {
              inputTokens: chunk.meta.usage.inputUncachedTokens + chunk.meta.usage.inputCachedTokens,
              outputTokens: chunk.meta.usage.outputTokens,
              cacheHitTokens: chunk.meta.usage.inputCachedTokens,
              chargedPoints: chunk.meta.chargedPoints,
            },
          };
        }
      }
    },

    async summarize(ctx, input) {
      const res = await modelRuntime.chat.invoke(ctx, {
        target: { mode: 'profile', profileKey: input.profileKey },
        idempotencyKey: input.idempotencyKey,
        messages: [
          { role: 'system', content: input.systemPrompt },
          { role: 'user', content: input.userPrompt },
        ],
        maxOutputTokens: input.maxOutputTokens ?? 512,
        temperature: 0.2,
      });
      return {
        text: res.text,
        usage: {
          inputTokens: res.meta.usage.inputUncachedTokens + res.meta.usage.inputCachedTokens,
          outputTokens: res.meta.usage.outputTokens,
          cacheHitTokens: res.meta.usage.inputCachedTokens,
          chargedPoints: res.meta.chargedPoints,
        },
      };
    },
  };
}
