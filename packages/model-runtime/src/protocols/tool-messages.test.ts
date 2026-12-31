import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../types.js';
import { toCoreMessages } from './vercel-driver.js';
import { serializeMessages } from './openai-compat-driver.js';

describe('model-runtime multi-step tool calling serialization (F-01 / R2-01)', () => {
  const multiStepMessages: readonly ChatMessage[] = [
    { role: 'system', content: 'You are LingShu Orchestrator.' },
    { role: 'user', content: '查一下门店退款政策' },
    {
      role: 'assistant',
      content: '我先帮您检索企业知识库。',
      toolCalls: [
        {
          toolCallId: 'call_kb_1',
          toolName: 'kb_search',
          args: { query: '退款政策', topK: 3 },
        },
      ],
    },
    {
      role: 'tool',
      toolCallId: 'call_kb_1',
      toolName: 'kb_search',
      content: JSON.stringify({ ok: true, hits: [{ text: '7天无理由退款' }] }),
    },
  ];

  it('vercel-driver toCoreMessages maps assistant.toolCalls (v4 args) and tool.toolName without cacheControl', () => {
    const core = toCoreMessages(multiStepMessages, 'anthropic_messages');
    expect(core).toHaveLength(4);
    expect(core[0]).toEqual({ role: 'system', content: 'You are LingShu Orchestrator.' });
    expect(JSON.stringify(core)).not.toContain('cacheControl');
    expect(core[2]).toEqual({
      role: 'assistant',
      content: [
        { type: 'text', text: '我先帮您检索企业知识库。' },
        {
          type: 'tool-call',
          toolCallId: 'call_kb_1',
          toolName: 'kb_search',
          args: { query: '退款政策', topK: 3 },
        },
      ],
    });
    expect(core[3]).toEqual({
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'call_kb_1',
          toolName: 'kb_search',
          result: JSON.stringify({ ok: true, hits: [{ text: '7天无理由退款' }] }),
        },
      ],
    });
  });

  it('openai-compat-driver serializeMessages maps assistant.tool_calls and tool.name', () => {
    const serialized = serializeMessages(multiStepMessages);
    expect(serialized).toHaveLength(4);
    expect(serialized[2]).toEqual({
      role: 'assistant',
      content: '我先帮您检索企业知识库。',
      tool_calls: [
        {
          id: 'call_kb_1',
          type: 'function',
          function: {
            name: 'kb_search',
            arguments: JSON.stringify({ query: '退款政策', topK: 3 }),
          },
        },
      ],
    });
    expect(serialized[3]).toEqual({
      role: 'tool',
      tool_call_id: 'call_kb_1',
      name: 'kb_search',
      content: JSON.stringify({ ok: true, hits: [{ text: '7天无理由退款' }] }),
    });
  });
});
