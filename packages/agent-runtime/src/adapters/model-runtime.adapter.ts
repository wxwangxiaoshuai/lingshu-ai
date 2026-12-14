import type { ChatInvokeRequest, ChatMessage, ChatToolDefinition, ModelRuntimeClient } from '@lingshu/model-runtime';
import { AppError, SYSTEM_ROUTING_PROFILE_KEYS, type TenantContext } from '@lingshu/shared';
import type { LlmStreamChunk, LlmStreamPort } from '../core/types.js';

/** 仅当策略未 Seed 或空链/全熔断时允许回退至 chat.default 快链，绝不吞掉 402/429 等业务错误（R2-P2-1） */
export function isUnconfiguredProfileError(err: unknown): boolean {
  return (
    err instanceof AppError &&
    (err.code === 'MODEL_PROFILE_NOT_FOUND' || err.code === 'MODEL_CIRCUIT_OPEN')
  );
}

/**
 * 内部轻量辅助任务统一调用入口（D7）：
 * 优先走 agent.utility（固定强制关思考）；若尚未绑定模型链，平滑回退至 chat.default(fast + enableThinking: false)。
 */
export async function invokeUtilityChat(
  modelRuntime: ModelRuntimeClient,
  ctx: TenantContext,
  req: Omit<ChatInvokeRequest, 'target' | 'enableThinking'>,
  preferredProfileKey: string = SYSTEM_ROUTING_PROFILE_KEYS.AGENT_UTILITY,
) {
  try {
    return await modelRuntime.chat.invoke(ctx, {
      ...req,
      target: { mode: 'profile', profileKey: preferredProfileKey },
      enableThinking: false,
    });
  } catch (err) {
    if (
      preferredProfileKey === SYSTEM_ROUTING_PROFILE_KEYS.CHAT_DEFAULT ||
      !isUnconfiguredProfileError(err)
    ) {
      throw err;
    }
    return modelRuntime.chat.invoke(ctx, {
      ...req,
      target: {
        mode: 'profile',
        profileKey: SYSTEM_ROUTING_PROFILE_KEYS.CHAT_DEFAULT,
        complexityHint: 'fast',
      },
      enableThinking: false,
    });
  }
}

/**
 * 979 @lingshu/model-runtime -> Core LlmStreamPort 适配器（H-07 / D7）：
 * - 透传 979 抛出的结构化 AppError（如 BILLING_INSUFFICIENT_CREDITS / CREDIT_ACCOUNT_FROZEN / MODEL_RATE_LIMITED），
 *   绝不吞掉业务错误码或 action；
 * - 显式透传 enableThinking（非 DEEP 关思考），避免静默丢弃思考 Token 仍扣费；
 * - 同步提供 summarize 能力（优先走 agent.utility，空链回退 chat.default 快链），支撑 H-13 Compaction 计费归因。
 */
export function createModelRuntimeLlmAdapter(modelRuntime: ModelRuntimeClient): LlmStreamPort {
  return {
    async *stream(ctx, input): AsyncIterable<LlmStreamChunk> {
      const stream = modelRuntime.chat.stream(ctx, {
        target: { mode: 'profile', profileKey: input.profileKey },
        idempotencyKey: input.idempotencyKey,
        messages: input.messages as readonly ChatMessage[],
        tools: input.tools as readonly ChatToolDefinition[],
        ...(input.enableThinking !== undefined ? { enableThinking: input.enableThinking } : {}),
        ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
        ...(input.agentTrace ? { agentTrace: input.agentTrace } : {}),
        ...(input.affinityKey ? { affinityKey: input.affinityKey } : {}),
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
      const res = await invokeUtilityChat(
        modelRuntime,
        ctx,
        {
          idempotencyKey: input.idempotencyKey,
          messages: [
            { role: 'system', content: input.systemPrompt },
            { role: 'user', content: input.userPrompt },
          ],
          maxOutputTokens: input.maxOutputTokens ?? 512,
          temperature: 0.2,
        },
        input.profileKey,
      );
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
