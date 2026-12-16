import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { ModelProviderId } from '@lingshu/shared';
import type { DecryptedProviderConfig, ProtocolStreamPart } from '../types.js';
import {
  invokeOpenAiCompatibleChat,
  streamOpenAiCompatibleChat,
} from './openai-compat-driver.js';

const mockProvider: DecryptedProviderConfig = {
  id: 'mprv_ds_test' as ModelProviderId,
  providerCode: 'deepseek',
  displayName: 'DeepSeek 测试',
  preset: 'deepseek',
  protocol: 'openai_chat',
  baseUrl: 'https://mock-deepseek.local/v1',
  apiKey: 'sk-test-key',
  customHeaders: {},
  defaultTimeoutMs: 30_000,
};

const baseParams = {
  maxOutputTokens: 4096,
  attemptTimeoutMs: 30_000,
  totalTimeoutMs: 60_000,
  temperature: 0.3,
  thinkingMode: 'none' as const,
  effectiveThinking: 'inherit' as const,
  prunedParams: [] as const,
};

describe('国产 OpenAI 兼容协议驱动（openai-compat-driver）', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('同步调用完整提取 reasoning_content、DeepSeek prompt_cache_hit_tokens 与工具参数归一化', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                reasoning_content: '先检查违规词，再调用查询工具',
                content: '已完成合规分析',
                tool_calls: [
                  {
                    id: 'call_1',
                    function: { name: 'lookup_rule', arguments: '{"limit":"10","active":"true"}' },
                  },
                ],
              },
            },
          ],
          usage: {
            prompt_tokens: 200,
            completion_tokens: 150,
            prompt_cache_hit_tokens: 120,
            completion_tokens_details: { reasoning_tokens: 100 },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const out = await invokeOpenAiCompatibleChat({
      provider: mockProvider,
      providerModelId: 'deepseek-v4-pro',
      messages: [{ role: 'user', content: '测试同步推理' }],
      tools: [
        {
          name: 'lookup_rule',
          description: '查询规则',
          parameters: z.object({ limit: z.number(), active: z.boolean() }),
        },
      ],
      params: baseParams,
      signal: AbortSignal.timeout(10_000),
    });

    expect(out.reasoningText).toBe('先检查违规词，再调用查询工具');
    expect(out.text).toBe('已完成合规分析');
    expect(out.toolCalls).toEqual([
      { toolCallId: 'call_1', toolName: 'lookup_rule', args: { limit: 10, active: true } },
    ]);
    expect(out.usage).toEqual({
      inputUncachedTokens: 80,
      inputCachedTokens: 120,
      cacheWriteTokens: 0,
      outputTokens: 150,
      reasoningTokens: 100,
    });
  });

  it('流式调用实时透传 delta.reasoning_content、分片 tool_calls 聚合归一化与缓存四维 Token', async () => {
    const sseChunks = [
      'data: {"choices":[{"delta":{"reasoning_content":"第一步思考"}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning_content":"，第二步验证"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"最终"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"回答"}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"tc_9","function":{"name":"calc","arguments":"{\\"n\\":"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"42\\"}"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":80,"prompt_cache_hit_tokens":60,"completion_tokens_details":{"reasoning_tokens":50}}}\n\n',
      'data: [DONE]\n\n',
    ];

    const stream = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        for (const chunk of sseChunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    );

    const parts: ProtocolStreamPart[] = [];
    for await (const p of streamOpenAiCompatibleChat({
      provider: mockProvider,
      providerModelId: 'deepseek-v4-pro',
      messages: [{ role: 'user', content: '流式测试' }],
      tools: [
        {
          name: 'calc',
          description: '计算',
          parameters: z.object({ n: z.number() }),
        },
      ],
      params: baseParams,
      signal: AbortSignal.timeout(10_000),
    })) {
      parts.push(p);
    }

    expect(parts).toEqual([
      { type: 'reasoning-delta', delta: '第一步思考' },
      { type: 'reasoning-delta', delta: '，第二步验证' },
      { type: 'text-delta', delta: '最终' },
      { type: 'text-delta', delta: '回答' },
      { type: 'tool-call', toolCall: { toolCallId: 'tc_9', toolName: 'calc', args: { n: 42 } } },
      {
        type: 'finish',
        usage: {
          inputUncachedTokens: 40,
          inputCachedTokens: 60,
          cacheWriteTokens: 0,
          outputTokens: 80,
          reasoningTokens: 50,
        },
      },
    ]);
  });
});

describe('流式结束证据', () => {
  afterEach(() => vi.restoreAllMocks());

  async function consume(body: string, parts: ProtocolStreamPart[]) {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(body));
    for await (const part of streamOpenAiCompatibleChat({
      provider: mockProvider, providerModelId: 'test', messages: [{ role: 'user', content: '测试' }],
      params: baseParams, signal: AbortSignal.timeout(1000),
    })) parts.push(part);
  }

  const text = 'data: {"choices":[{"delta":{"content":"部分正文"}}]}\r\n\r\n';
  it('识别无换行结束帧及多行事件', async () => {
    const parts: ProtocolStreamPart[] = [];
    await consume(text + 'data: {"choices":\ndata: [{"finish_reason":"stop"}]}', parts);
    expect(parts.map(p => p.type)).toEqual(['text-delta', 'finish']);
  });

  it.each(['', 'data: [DONE]', 'data: {"choices":[{"finish_reason":"length"}]}',
    'event: error\ndata: {}', 'data: {"error":{}}', 'data: {'])('保留部分正文，拒绝错误或截断尾帧 %s', async tail => {
    const parts: ProtocolStreamPart[] = [];
    await expect(consume(text + tail, parts)).rejects.toThrow();
    expect(parts).toEqual([{ type: 'text-delta', delta: '部分正文' }]);
  });

  it('后一项参数残缺时不交出第一项', async () => {
    const parts: ProtocolStreamPart[] = [];
    const calls = ['{}', '{'].map((args, index) => ({ index, id: String(index), function: { name: 'write', arguments: args } }));
    const body = JSON.stringify({ choices: [{ finish_reason: 'tool_calls', delta: { tool_calls: calls } }] });
    await expect(consume('data: ' + body, parts)).rejects.toThrow();
    expect(parts).toEqual([]);
  });
});
