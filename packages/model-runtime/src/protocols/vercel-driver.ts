import { generateText, jsonSchema, streamText, tool, type CoreMessage, type LanguageModelV1 } from 'ai';
import { AppError } from '@lingshu/shared';
import { createOpenAI } from '@ai-sdk/openai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import type {
  ChatMessage,
  ChatToolCall,
  ChatToolDefinition,
  DecryptedProviderConfig,
  ProtocolExecutor,
  ProtocolStreamPart,
} from '../types.js';
import { normalizeTokenUsage, ZERO_TOKEN_USAGE } from '../domain/token-normalizer.js';
import { normalizeToolArguments } from '../domain/json-repair.js';
import { buildVercelThinkingProviderOptions } from '../domain/thinking-params.js';
import {
  invokeOpenAiCompatibleChat,
  streamOpenAiCompatibleChat,
} from './openai-compat-driver.js';

type SdkProviderOptions = Parameters<typeof generateText>[0]['providerOptions'];

/** 按协议构造 Vercel AI SDK LanguageModelV1 实例（openai_responses / anthropic_messages / google_gemini） */
function createLanguageModel(provider: DecryptedProviderConfig, providerModelId: string): LanguageModelV1 {
  switch (provider.protocol) {
    case 'openai_responses': {
      const openai = createOpenAI({
        baseURL: provider.baseUrl,
        apiKey: provider.apiKey,
        headers: provider.customHeaders,
      });
      return openai.responses(providerModelId);
    }
    case 'openai_chat': {
      const openai = createOpenAI({
        baseURL: provider.baseUrl,
        apiKey: provider.apiKey,
        headers: provider.customHeaders,
        compatibility: 'compatible',
      });
      return openai.chat(providerModelId);
    }
    case 'anthropic_messages': {
      const anthropic = createAnthropic({
        baseURL: provider.baseUrl,
        apiKey: provider.apiKey,
        headers: provider.customHeaders,
      });
      return anthropic(providerModelId);
    }
    case 'google_gemini': {
      const google = createGoogleGenerativeAI({
        baseURL: provider.baseUrl,
        apiKey: provider.apiKey,
        headers: provider.customHeaders,
      });
      return google(providerModelId);
    }
    default:
      throw AppError.of({
        code: 'VALIDATION_FAILED',
        httpStatus: 422,
        message: `协议 ${provider.protocol} 不支持对话推理引擎`,
      });
  }
}

/** 提取消息中的纯文本内容（兼容字符串与多模态部分数组） */
function extractPlainText(content: ChatMessage['content']): string {
  if (typeof content === 'string') return content;
  return content
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('\n');
}

/** 将统一消息数组映射为 Vercel AI SDK v4 CoreMessage（支持多步 toolCalls/toolName 与 cacheable 缓存提示） */
export function toCoreMessages(
  messages: readonly ChatMessage[],
  protocol: DecryptedProviderConfig['protocol'],
): CoreMessage[] {
  return messages.map((msg) => {
    const cacheOpts =
      protocol === 'anthropic_messages' && msg.cacheable
        ? { anthropic: { cacheControl: { type: 'ephemeral' } } }
        : undefined;

    // F-01 / R2-01：tool 结果消息严格按 AI SDK v4 CoreToolMessage 结构映射（含真实 toolName 与 result）
    if (msg.role === 'tool') {
      const textContent = extractPlainText(msg.content);
      return {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: msg.toolCallId ?? '',
            toolName: msg.toolName ?? 'tool',
            result: textContent,
          },
        ],
      };
    }

    // F-01 / R2-01：assistant 历史消息携带 toolCalls 时构造 AI SDK v4 CoreAssistantMessage content 数组（使用 args 字段）
    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      const textContent = extractPlainText(msg.content);
      const assistantParts: Array<
        | { type: 'text'; text: string }
        | { type: 'tool-call'; toolCallId: string; toolName: string; args: Record<string, unknown> }
      > = [];
      if (textContent) {
        assistantParts.push({ type: 'text', text: textContent });
      }
      for (const tc of msg.toolCalls) {
        assistantParts.push({
          type: 'tool-call',
          toolCallId: tc.toolCallId,
          toolName: tc.toolName,
          args: tc.args,
        });
      }
      return {
        role: 'assistant',
        content: assistantParts,
        ...(cacheOpts ? { providerOptions: cacheOpts } : {}),
      };
    }

    if (typeof msg.content === 'string') {
      return {
        role: msg.role,
        content: msg.content,
        ...(cacheOpts ? { providerOptions: cacheOpts } : {}),
      };
    }

    const parts = msg.content.map((part) => {
      if (part.type === 'text') {
        const partCacheOpts =
          protocol === 'anthropic_messages' && (part.cacheable || msg.cacheable)
            ? { anthropic: { cacheControl: { type: 'ephemeral' } } }
            : undefined;
        return {
          type: 'text' as const,
          text: part.text,
          ...(partCacheOpts ? { providerOptions: partCacheOpts } : {}),
        };
      }
      if (part.type === 'image') {
      return {
        type: 'image' as const,
        image: new URL(part.imageUrl),
        ...(part.mimeType ? { mimeType: part.mimeType } : {}),
      };
    }
    if (part.type === 'audio') {
      return {
        type: 'file' as const,
        data: part.dataBase64,
        mimeType: `audio/${part.format}`,
      };
    }
    if (part.type === 'video') {
      return {
        type: 'file' as const,
        data: new URL(part.videoUrl),
        mimeType: part.mimeType ?? 'video/mp4',
      };
    }
    return {
      type: 'file' as const,
      data: part.fileUrl ? new URL(part.fileUrl) : (part.fileDataBase64 ?? ''),
      mimeType: part.mimeType,
    };
    });

    if (msg.role === 'user') {
      return { role: 'user', content: parts };
    }
    const textOnly = extractPlainText(msg.content);
    return {
      role: msg.role,
      content: textOnly,
      ...(cacheOpts ? { providerOptions: cacheOpts } : {}),
    };
  });
}

function buildSdkTools(tools?: readonly ChatToolDefinition[]) {
  if (!tools || tools.length === 0) return undefined;
  const record: Record<string, ReturnType<typeof tool>> = {};
  for (const t of tools) {
    record[t.name] = tool({
      description: t.description,
      parameters: t.rawJsonSchema ? jsonSchema(t.rawJsonSchema) : t.parameters,
    });
  }
  return record;
}

function normalizeSdkToolCalls(
  rawCalls: ReadonlyArray<{ toolCallId: string; toolName: string; args: unknown }> | undefined,
  tools?: readonly ChatToolDefinition[],
): ChatToolCall[] {
  if (!rawCalls || rawCalls.length === 0) return [];
  const toolMap = new Map(tools?.map((t) => [t.name, t]) ?? []);
  return rawCalls.map((call) => {
    const def = toolMap.get(call.toolName);
    if (def && !def.rawJsonSchema) {
      const normalized = normalizeToolArguments(call.args, def.parameters);
      if (normalized.ok && normalized.data && typeof normalized.data === 'object') {
        return {
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          args: normalized.data as Record<string, unknown>,
        };
      }
    }
    return {
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      args: (call.args && typeof call.args === 'object' ? call.args : {}) as Record<string, unknown>,
    };
  });
}

function extractRawUsage(
  usage: { promptTokens?: number; completionTokens?: number } | undefined,
  providerMetadata: Record<string, Record<string, unknown>> | undefined,
) {
  const openaiMeta = providerMetadata?.['openai'] ?? {};
  const anthropicMeta = providerMetadata?.['anthropic'] ?? {};
  const cachedInputTokens =
    toNum(openaiMeta['cachedPromptTokens']) ||
    toNum(anthropicMeta['cacheReadInputTokens']) ||
    0;
  const cacheCreationInputTokens = toNum(anthropicMeta['cacheCreationInputTokens']) || 0;
  const reasoningTokens = toNum(openaiMeta['reasoningTokens']) || 0;

  return {
    promptTokens: usage?.promptTokens ?? 0,
    completionTokens: usage?.completionTokens ?? 0,
    cachedInputTokens,
    cacheCreationInputTokens,
    reasoningTokens,
    outputIncludesReasoning: true,
  };
}

function toNum(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** 默认生产级协议驱动：openai_chat 走完整国产兼容驱动，其余 3 协议走 Vercel AI SDK */
export function createVercelProtocolExecutor(): ProtocolExecutor {
  return {
    async generateText(input) {
      if (
        input.provider.protocol === 'openai_chat' ||
        (input.requestLogprobs && input.provider.protocol === 'openai_responses')
      ) {
        return invokeOpenAiCompatibleChat(input);
      }

      const model = createLanguageModel(input.provider, input.providerModelId);
      const res = await generateText({
        model,
        messages: toCoreMessages(input.messages, input.provider.protocol),
        tools: buildSdkTools(input.tools),
        maxTokens: input.params.maxOutputTokens,
        temperature: input.params.temperature,
        topP: input.params.topP,
        abortSignal: input.signal,
        providerOptions: buildVercelThinkingProviderOptions({
          protocol: input.provider.protocol,
          thinkingMode: input.params.thinkingMode,
          effectiveThinking: input.params.effectiveThinking,
          reasoningEffort: input.params.reasoningEffort,
        }) as SdkProviderOptions,
      });

      const usage = normalizeTokenUsage(
        input.provider.protocol,
        extractRawUsage(res.usage, res.experimental_providerMetadata as Record<string, Record<string, unknown>> | undefined),
      );

      return {
        text: res.text,
        reasoningText: res.reasoning ?? undefined,
        toolCalls: normalizeSdkToolCalls(res.toolCalls, input.tools),
        usage,
      };
    },

    async *streamText(input): AsyncIterable<ProtocolStreamPart> {
      if (input.provider.protocol === 'openai_chat') {
        yield* streamOpenAiCompatibleChat(input);
        return;
      }

      const model = createLanguageModel(input.provider, input.providerModelId);
      const result = streamText({
        model,
        messages: toCoreMessages(input.messages, input.provider.protocol),
        tools: buildSdkTools(input.tools),
        maxTokens: input.params.maxOutputTokens,
        temperature: input.params.temperature,
        topP: input.params.topP,
        abortSignal: input.signal,
        providerOptions: buildVercelThinkingProviderOptions({
          protocol: input.provider.protocol,
          thinkingMode: input.params.thinkingMode,
          effectiveThinking: input.params.effectiveThinking,
          reasoningEffort: input.params.reasoningEffort,
        }) as SdkProviderOptions,
      });

      let finishedUsage = ZERO_TOKEN_USAGE;

      for await (const part of result.fullStream) {
        if (part.type === 'reasoning') {
          yield { type: 'reasoning-delta', delta: part.textDelta };
        } else if (part.type === 'text-delta') {
          yield { type: 'text-delta', delta: part.textDelta };
        } else if (part.type === 'tool-call') {
          const normalized = normalizeSdkToolCalls([part], input.tools);
          if (normalized[0]) {
            yield { type: 'tool-call', toolCall: normalized[0] };
          }
        } else if (part.type === 'finish') {
          if (part.finishReason !== 'stop' && part.finishReason !== 'tool-calls') {
            throw new Error(part.finishReason === 'length' ? '模型输出达到长度限制' : '模型流式输出中断');
          }
          finishedUsage = normalizeTokenUsage(
            input.provider.protocol,
            extractRawUsage(part.usage, part.providerMetadata as Record<string, Record<string, unknown>> | undefined),
          );
          yield { type: 'finish', usage: finishedUsage };
        } else if (part.type === 'error') {
          throw part.error;
        }
      }
    },
  };
}
