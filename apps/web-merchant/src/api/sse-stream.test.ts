import type { SessionId } from '@lingshu/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { consumeAgentSessionSse, parseSseFrame } from './sse-stream';

function makeStreamResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, { status, headers: { 'content-type': 'text/event-stream' } });
}

describe('sse-stream (Session 双轨 SSE)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parseSseFrame 正确解析事实轨（带 id）与预览轨（无 id），并忽略 : keepalive 注释帧', () => {
    expect(parseSseFrame(': keepalive')).toBeNull();
    expect(parseSseFrame('id: 12\nevent: turn.state\ndata: {"status":"RUNNING"}')).toEqual({
      id: '12',
      type: 'turn.state',
      data: { status: 'RUNNING' },
    });
    expect(parseSseFrame('event: text.delta\ndata: {"delta":"你好"}')).toEqual({
      id: '',
      type: 'text.delta',
      data: { delta: '你好' },
    });
  });

  it('仅事实轨帧推进 Last-Event-ID，预览轨绝不污染游标', async () => {
    const ac = new AbortController();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        makeStreamResponse([
          ': keepalive\n\n',
          'event: text.delta\ndata: {"turnId":"atrn_1","runId":"arun_1","delta":"预览"}\n\n',
          'id: 5\nevent: message.committed\ndata: {"seq":5,"role":"assistant","content":"完成"}\n\n',
        ]),
      )
      .mockImplementationOnce(async (_url, init) => {
        const headers = init?.headers as Headers;
        expect(headers.get('Last-Event-ID')).toBe('5');
        ac.abort();
        return makeStreamResponse([]);
      });

    const committed: unknown[] = [];
    const previews: unknown[] = [];

    await consumeAgentSessionSse({
      sessionId: 'ses_dual_1' as SessionId,
      initialLastEventSeq: 2,
      signal: ac.signal,
      onCommittedEvent: (seq, type, data) => committed.push({ seq, type, data }),
      onPreviewEvent: (type, data) => previews.push({ type, data }),
      onFatalError: vi.fn(),
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect((fetchSpy.mock.calls[0]?.[1]?.headers as Headers).get('Last-Event-ID')).toBe('2');
    expect(previews).toEqual([{ type: 'text.delta', data: { turnId: 'atrn_1', runId: 'arun_1', delta: '预览' } }]);
    expect(committed).toEqual([
      { seq: 5, type: 'message.committed', data: { seq: 5, role: 'assistant', content: '完成' } },
    ]);
  });

  it('HTTP 403 立即终止并回调 onFatalError', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 403 }));
    const onFatalError = vi.fn();

    await consumeAgentSessionSse({
      sessionId: 'ses_403' as SessionId,
      signal: new AbortController().signal,
      onCommittedEvent: vi.fn(),
      onPreviewEvent: vi.fn(),
      onFatalError,
    });

    expect(onFatalError).toHaveBeenCalledWith(expect.objectContaining({ httpStatus: 403 }));
  });
});
