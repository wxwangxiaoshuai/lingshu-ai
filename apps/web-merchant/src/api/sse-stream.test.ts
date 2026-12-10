import { afterEach, describe, expect, it, vi } from 'vitest';
import { consumeAgentRunSse, parseSseFrame } from './sse-stream';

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

describe('sse-stream', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parseSseFrame 正确解析事件帧并忽略 : keepalive 注释帧', () => {
    expect(parseSseFrame(': keepalive')).toBeNull();
    expect(parseSseFrame('id: 1-0\nevent: text.delta\ndata: {"delta":"你好"}')).toEqual({
      id: '1-0',
      type: 'text.delta',
      data: { delta: '你好' },
    });
  });

  it('HTTP 410 短路触发 onStreamExpired，不进入无效重连（F-05）', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 410 }));
    const onStreamExpired = vi.fn();
    const onReconnecting = vi.fn();
    const onFatalError = vi.fn();

    await consumeAgentRunSse({
      runId: 'run_410',
      signal: new AbortController().signal,
      onEvent: vi.fn(),
      onStreamExpired,
      onReconnecting,
      onFatalError,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(onStreamExpired).toHaveBeenCalledTimes(1);
    expect(onReconnecting).not.toHaveBeenCalled();
    expect(onFatalError).not.toHaveBeenCalled();
  });

  it('正常消费流式事件并在 done 帧结束', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      makeStreamResponse([
        ': keepalive\n\n',
        'id: 1-0\nevent: text.delta\ndata: {"delta":"您好"}\n\n',
        'id: 2-0\nevent: done\ndata: {"usagePoints":12}\n\n',
      ]),
    );
    const events: unknown[] = [];

    await consumeAgentRunSse({
      runId: 'run_ok',
      signal: new AbortController().signal,
      onEvent: (e) => events.push(e),
      onStreamExpired: vi.fn(),
      onFatalError: vi.fn(),
    });

    expect(events).toEqual([
      { id: '1-0', type: 'text.delta', data: { delta: '您好' } },
      { id: '2-0', type: 'done', data: { usagePoints: 12 } },
    ]);
  });

  it('HTTP 403 立即终止并回调 onFatalError', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 403 }));
    const onFatalError = vi.fn();

    await consumeAgentRunSse({
      runId: 'run_403',
      signal: new AbortController().signal,
      onEvent: vi.fn(),
      onStreamExpired: vi.fn(),
      onFatalError,
    });

    expect(onFatalError).toHaveBeenCalledWith(expect.objectContaining({ httpStatus: 403 }));
  });
});
