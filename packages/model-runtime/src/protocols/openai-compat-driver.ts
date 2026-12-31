import { readStreamEvents } from './stream-events.js';
import { zodSchema } from 'ai';
import { AppError } from '@lingshu/shared';
import type {
  ChatContentPart,
  ChatMessage,
  ChatToolCall,
  ChatToolDefinition,
  DecryptedProviderConfig,
  ProtocolStreamPart,
  ProtocolTextOutput,
} from '../types.js';
import type { MergedParams } from '../domain/param-merger.js';
import { buildOpenAiCompatThinkingBodyFields } from '../domain/thinking-params.js';
import { attachStreamUsage, normalizeTokenUsage, ZERO_TOKEN_USAGE } from '../domain/token-normalizer.js';
import { normalizeToolArguments } from '../domain/json-repair.js';

interface OpenAiCompatUsagePayload {
  readonly prompt_tokens?: number;
  readonly completion_tokens?: number;
  readonly prompt_cache_hit_tokens?: number;
  readonly prompt_tokens_details?: { readonly cached_tokens?: number };
  readonly completion_tokens_details?: { readonly reasoning_tokens?: number };
}

interface OpenAiCompatInput {
  readonly provider: DecryptedProviderConfig;
  readonly providerModelId: string;
  readonly messages: readonly ChatMessage[];
  readonly tools?: readonly ChatToolDefinition[];
  readonly params: MergedParams;
  readonly requestLogprobs?: boolean;
  readonly signal: AbortSignal;
}

/** 序列化单个多模态内容块为 OpenAI 兼容报文（text / image_url / input_audio / video_url / file） */
export function serializeCompatContentPart(part: ChatContentPart): Record<string, unknown> {
  if (part.type === 'text') return { type: 'text', text: part.text };
  if (part.type === 'image') return { type: 'image_url', image_url: { url: part.imageUrl } };
  if (part.type === 'audio') {
    return { type: 'input_audio', input_audio: { data: part.dataBase64, format: part.format } };
  }
  if (part.type === 'video') return { type: 'video_url', video_url: { url: part.videoUrl } };
  return {
    type: 'file',
    file: part.fileUrl
      ? { file_url: part.fileUrl, filename: part.fileName }
      : { file_data: `data:${part.mimeType};base64,${part.fileDataBase64 ?? ''}`, filename: part.fileName },
  };
}

/** 序列化统一消息数组为 OpenAI Chat Completions 报文格式（支持文本、多模态、多步 assistant.tool_calls 与 tool.name） */
export function serializeMessages(messages: readonly ChatMessage[]) {
  return messages.map((m) => {
    if (m.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: m.toolCallId ?? 'tool_call',
        ...(m.toolName ? { name: m.toolName } : {}),
        content:
          typeof m.content === 'string'
            ? m.content
            : m.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n'),
      };
    }
    if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
      const textContent =
        typeof m.content === 'string'
          ? m.content
          : m.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
      return {
        role: 'assistant',
        content: textContent || null,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.toolCallId,
          type: 'function' as const,
          function: {
            name: tc.toolName,
            arguments: JSON.stringify(tc.args),
          },
        })),
      };
    }
    if (typeof m.content === 'string') {
      return { role: m.role, content: m.content };
    }
    return {
      role: m.role,
      content: m.content.map((p) => serializeCompatContentPart(p)),
    };
  });
}

/** 将 Zod Tool 定义转为 OpenAI Chat Completions tools JSON Schema */
function serializeTools(tools?: readonly ChatToolDefinition[]) {
  if (!tools || tools.length === 0) return undefined;
  return tools.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.rawJsonSchema ?? zodSchema(t.parameters).jsonSchema,
    },
  }));
}

/**
 * 统一归一化 OpenAI 兼容协议四维 Token + 独立思考 Token：
 * 同时兼容 OpenAI/千问/方舟 `prompt_tokens_details.cached_tokens` 与 DeepSeek 官方 `prompt_cache_hit_tokens`
 */
function normalizeCompatUsage(
  protocol: DecryptedProviderConfig['protocol'],
  usage?: OpenAiCompatUsagePayload,
) {
  if (!usage) return ZERO_TOKEN_USAGE;
  const cachedInputTokens =
    usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? 0;
  const reasoningTokens = usage.completion_tokens_details?.reasoning_tokens ?? 0;

  return normalizeTokenUsage(protocol, {
    promptTokens: usage.prompt_tokens ?? 0,
    completionTokens: usage.completion_tokens ?? 0,
    cachedInputTokens,
    reasoningTokens,
    outputIncludesReasoning: true,
  });
}

function normalizeParsedToolCalls(
  rawCalls: ReadonlyArray<{ id: string; name: string; rawArgs: string }>,
  tools?: readonly ChatToolDefinition[],
): ChatToolCall[] {
  if (rawCalls.length === 0) return [];
  const toolMap = new Map(tools?.map((t) => [t.name, t]) ?? []);
  return rawCalls.map((call) => {
    let parsedArgs: unknown = {};
    try {
      parsedArgs = call.rawArgs ? JSON.parse(call.rawArgs) : {};
    } catch {
      parsedArgs = {};
    }
    const def = toolMap.get(call.name);
    if (def && !def.rawJsonSchema) {
      const normalized = normalizeToolArguments(parsedArgs, def.parameters);
      if (normalized.ok && normalized.data && typeof normalized.data === 'object') {
        return {
          toolCallId: call.id,
          toolName: call.name,
          args: normalized.data as Record<string, unknown>,
        };
      }
    }
    return {
      toolCallId: call.id,
      toolName: call.name,
      args: (parsedArgs && typeof parsedArgs === 'object' ? parsedArgs : {}) as Record<string, unknown>,
    };
  });
}

function buildRequestBody(input: OpenAiCompatInput, stream: boolean): Record<string, unknown> {
  const serializedTools = input.requestLogprobs ? undefined : serializeTools(input.tools);
  return {
    model: input.providerModelId,
    messages: serializeMessages(input.messages),
    max_tokens: input.requestLogprobs
      ? Math.min(4, input.params.maxOutputTokens)
      : input.params.maxOutputTokens,
    ...(input.params.temperature !== undefined ? { temperature: input.params.temperature } : {}),
    ...(input.params.topP !== undefined ? { top_p: input.params.topP } : {}),
    ...(serializedTools ? { tools: serializedTools } : {}),
    ...(input.requestLogprobs ? { logprobs: true, top_logprobs: 20 } : {}),
    ...buildOpenAiCompatThinkingBodyFields({
      preset: input.provider.preset,
      thinkingMode: input.params.thinkingMode,
      effectiveThinking: input.params.effectiveThinking,
      reasoningEffort: input.params.reasoningEffort,
    }),
    ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
  };
}

/**
 * 国产及三方 OpenAI 兼容协议同步调用驱动（完整支持 reasoning_content、tools、logprobs 与 DeepSeek 缓存字段）
 */
export async function invokeOpenAiCompatibleChat(input: OpenAiCompatInput): Promise<ProtocolTextOutput> {
  const base = input.provider.baseUrl.replace(/\/+$/, '');
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${input.provider.apiKey}`,
      ...input.provider.customHeaders,
    },
    body: JSON.stringify(buildRequestBody(input, false)),
    signal: input.signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const err = new Error(`上游模型请求失败 (HTTP ${res.status}): ${errText.slice(0, 200)}`);
    (err as unknown as Record<string, unknown>)['statusCode'] = res.status;
    throw err;
  }

  const data = (await res.json()) as {
    choices?: Array<{
      message?: {
        content?: string | null;
        reasoning_content?: string | null;
        reasoning?: string | null;
        tool_calls?: Array<{
          id?: string;
          function?: { name?: string; arguments?: string };
        }>;
      };
      logprobs?: { content?: Array<{ top_logprobs?: Array<{ token: string; logprob: number }> }> };
    }>;
    usage?: OpenAiCompatUsagePayload;
  };

  const firstChoice = data.choices?.[0];
  const msg = firstChoice?.message;
  const reasoningText = msg?.reasoning_content ?? msg?.reasoning ?? undefined;
  const rawCalls = (msg?.tool_calls ?? [])
    .filter((tc) => tc.function?.name)
    .map((tc, idx) => ({
      id: tc.id || `call_${idx}`,
      name: tc.function!.name!,
      rawArgs: tc.function?.arguments ?? '{}',
    }));

  return {
    text: msg?.content ?? '',
    ...(reasoningText ? { reasoningText } : {}),
    toolCalls: normalizeParsedToolCalls(rawCalls, input.tools),
    usage: normalizeCompatUsage(input.provider.protocol, data.usage),
    topLogprobs: firstChoice?.logprobs?.content?.[0]?.top_logprobs,
  };
}

/**
 * 国产及三方 OpenAI 兼容协议流式驱动（全场景实时透传 delta.reasoning_content、text-delta、分片 tool_calls 与四维缓存 usage）
 */
export async function* streamOpenAiCompatibleChat(
  input: OpenAiCompatInput,
): AsyncIterable<ProtocolStreamPart> {
  const base = input.provider.baseUrl.replace(/\/+$/, '');
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${input.provider.apiKey}`,
      ...input.provider.customHeaders,
    },
    body: JSON.stringify(buildRequestBody(input, true)),
    signal: input.signal,
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => '');
    const err = new Error(`上游模型流式请求失败 (HTTP ${res.status}): ${errText.slice(0, 200)}`);
    (err as unknown as Record<string, unknown>)['statusCode'] = res.status;
    throw err;
  }

  let finalUsage = ZERO_TOKEN_USAGE;
  let finishReason: string | undefined;
  let hasText = false;
  const toolAcc = new Map<number, { id: string; name: string; rawArgs: string }>();

  try {
  for await (const payload of readStreamEvents(res.body)) {
    if (!payload || payload.trim() === '[DONE]') continue;
    let chunk: {
      error?: unknown;
      choices?: Array<{
        finish_reason?: string | null;
        delta?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
      usage?: OpenAiCompatUsagePayload;
    };
    try {
      chunk = JSON.parse(payload);
    } catch {
      throw new Error('模型流式事件格式错误');
    }

    if (chunk.error) throw new Error('模型返回错误事件');
    const reason = chunk.choices?.[0]?.finish_reason;
    if (reason) {
      if (finishReason) throw new Error('模型重复结束');
      finishReason = reason;
    }
    const delta = chunk.choices?.[0]?.delta;
    const reasoningDelta = delta?.reasoning_content ?? delta?.reasoning;
    if (reasoningDelta) {
      yield { type: 'reasoning-delta', delta: reasoningDelta };
    }
    if (delta?.content) {
      if (delta.content.trim()) hasText = true;
      yield { type: 'text-delta', delta: delta.content };
    }
    if (delta?.tool_calls) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        const prev = toolAcc.get(idx) ?? { id: tc.id ?? '', name: '', rawArgs: '' };
        if (tc.id) prev.id = tc.id;
        if (tc.function?.name) prev.name += tc.function.name;
        if (tc.function?.arguments) prev.rawArgs += tc.function.arguments;
        toolAcc.set(idx, prev);
      }
    }
    if (chunk.usage) {
      finalUsage = normalizeCompatUsage(input.provider.protocol, chunk.usage);
    }
  }

  // 传输结束不能证明业务完成。整组校验通过前禁止交出任何工具。
  if (input.signal?.aborted) throw input.signal.reason;
  if (finishReason === 'length' || finishReason === 'content_filter') {
    throw AppError.of({
      code: finishReason === 'content_filter' ? 'COMPLIANCE_BLOCKED' : 'MODEL_STRUCTURED_OUTPUT_FAILED',
      httpStatus: 422,
      message: finishReason === 'content_filter' ? '上游模型触发内容安全截断' : '模型输出达到最大长度限制',
      retryable: false,
    });
  }
  if (finishReason !== (toolAcc.size ? 'tool_calls' : 'stop')) throw new Error('模型流式输出中断');
  if (!toolAcc.size && !hasText) throw new Error('模型未返回正文');
  if (toolAcc.size > 0) {
    const ordered = [...toolAcc.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, v]) => v);
    for (const call of ordered) {
      if (!call.name || !call.id || !call.rawArgs) throw new Error('工具调用不完整');
      const args: unknown = JSON.parse(call.rawArgs);
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('工具参数无效');
    }
    for (const tc of normalizeParsedToolCalls(ordered, input.tools)) {
      yield { type: 'tool-call', toolCall: tc };
    }
  }

  yield { type: 'finish', usage: finalUsage };
  } catch (err) {
    // 中断/截断/残缺等抛错前透传供应方已返回的可信用量，由管线按实扣一次
    throw attachStreamUsage(err, finalUsage);
  }
}
