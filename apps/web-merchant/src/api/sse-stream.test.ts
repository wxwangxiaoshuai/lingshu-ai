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

  it('连续 200 空流重试六次后终止，不报告连接恢复', async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => makeStreamResponse([]));
      const onFatalError = vi.fn();
      const onReconnected = vi.fn();
      const task = consumeAgentSessionSse({
        sessionId: 'ses_empty' as SessionId, signal: new AbortController().signal,
        onCommittedEvent: vi.fn(), onPreviewEvent: vi.fn(), onReconnected, onFatalError,
      });
      await vi.runAllTimersAsync();
      await task;
      expect(fetcher).toHaveBeenCalledTimes(7);
      expect(onReconnected).not.toHaveBeenCalled();
      expect(onFatalError).toHaveBeenCalledWith(expect.objectContaining({ code: 'SSE_RECONNECT_EXHAUSTED' }));
    } finally {
      vi.useRealTimers();
    }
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

  it('看门狗在半开流长时间无字节时自动中断并重连，收到 keepalive 注释行则重置计时不误断', async () => {
    const encoder = new TextEncoder();
    const ac = new AbortController();
    const onReconnecting = vi.fn();
    let calls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      calls += 1;
      const sig = init?.signal as AbortSignal | undefined;
      if (calls === 1) {
        // 模拟半开连接：先发一条 keepalive 重置计时，随后挂起直到被看门狗打断
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(': keepalive\n\n'));
            sig?.addEventListener('abort', () => {
              controller.error(new DOMException('aborted', 'AbortError'));
            });
          },
        });
        return Promise.resolve(new Response(stream, { status: 200 }));
      }
      // 第 2 次重连成功收到事实帧
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode('id: 9\nevent: turn.state\ndata: {"turnId":"atrn_1","threadId":"athr_1","status":"QUEUED"}\n\n'),
          );
          controller.close();
        },
      });
      return Promise.resolve(new Response(stream, { status: 200 }));
    });

    const committed: Array<{ seq: number; type: string }> = [];
    await consumeAgentSessionSse({
      sessionId: 'ses_watchdog' as SessionId,
      signal: ac.signal,
      watchdogTimeoutMs: 60,
      onReconnecting,
      onCommittedEvent: (seq, type) => {
        committed.push({ seq, type });
        ac.abort();
      },
      onPreviewEvent: vi.fn(),
      onFatalError: vi.fn(),
    });

    expect(calls).toBe(2);
    expect(onReconnecting).toHaveBeenCalledTimes(1);
    expect(committed).toEqual([{ seq: 9, type: 'turn.state' }]);
  });
});
