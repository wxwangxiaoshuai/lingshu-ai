import type { SseEventType } from '@lingshu/shared';
import { MERCHANT_STORE_STORAGE_KEY } from '../api-client';

export interface ParsedSseEvent {
  readonly id: string;
  readonly type: SseEventType;
  readonly data: unknown;
}

export interface SseStreamOptions {
  readonly runId: string;
  readonly initialLastEventId?: string;
  readonly signal: AbortSignal;
  readonly onEvent: (event: ParsedSseEvent) => void;
  readonly onReconnecting?: (attempt: number) => void;
  readonly onReconnected?: () => void;
  /** F-05：HTTP 410 AGENT_STREAM_EXPIRED 短路，立即回拉 getSessionDetail 快照 */
  readonly onStreamExpired: () => void;
  readonly onFatalError: (err: { readonly code: string; readonly message: string; readonly httpStatus?: number }) => void;
}

const RECONNECT_DELAYS_MS = [800, 1500, 2500] as const;

/** 解析单个 SSE 帧，显式忽略 `: keepalive` 等注释行（F-05） */
export function parseSseFrame(rawFrame: string): ParsedSseEvent | null {
  const lines = rawFrame.replace(/\r\n/g, '\n').split('\n');
  let id = '';
  let eventType = '';
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('id:')) {
      id = line.slice(3).trim();
    } else if (line.startsWith('event:')) {
      eventType = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (!eventType && dataLines.length === 0) return null;
  const rawData = dataLines.join('\n');
  let data: unknown = rawData;
  if (rawData) {
    try {
      data = JSON.parse(rawData);
    } catch {
      data = rawData;
    }
  }
  return {
    id,
    type: (eventType || 'text.delta') as SseEventType,
    data,
  };
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 基于 fetch + ReadableStream 的商家端 SSE 续流客户端（D-01 / F-05）：
 * - 自动携带 credentials: 'include'、X-Store-Id 与 Last-Event-ID；
 * - 410 短路触发 onStreamExpired 回拉完整快照，不进入无效重连；
 * - 401/403/404 立即终止并回调 onFatalError；
 * - 网络闪断 ≤ 3s 自动退避续流（最多 6 次）。
 */
export async function consumeAgentRunSse(opts: SseStreamOptions): Promise<void> {
  let lastEventId = opts.initialLastEventId ?? '';
  let attempt = 0;

  while (!opts.signal.aborted) {
    try {
      const headers = new Headers({ Accept: 'text/event-stream' });
      let storeId: string | null = null;
      try {
        storeId = globalThis.localStorage?.getItem(MERCHANT_STORE_STORAGE_KEY) ?? null;
      } catch {
        storeId = null;
      }
      if (storeId) headers.set('X-Store-Id', storeId);
      if (lastEventId) headers.set('Last-Event-ID', lastEventId);

      const res = await fetch(`/api/v1/merchant/agent/runs/${encodeURIComponent(opts.runId)}/stream`, {
        method: 'GET',
        credentials: 'include',
        headers,
        signal: opts.signal,
      });

      if (res.status === 410) {
        opts.onStreamExpired();
        return;
      }
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        opts.onFatalError({
          code: `HTTP_${res.status}`,
          message: res.status === 401 ? '登录状态已失效，请重新登录' : '会话流无权限或已失效',
          httpStatus: res.status,
        });
        return;
      }
      if (!res.ok || !res.body) {
        throw new Error(`SSE_HTTP_${res.status}`);
      }

      if (attempt > 0) {
        attempt = 0;
        opts.onReconnected?.();
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let streamCompleted = false;

      while (!opts.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const rawFrame of frames) {
          const parsed = parseSseFrame(rawFrame);
          if (!parsed) continue;
          if (parsed.id) lastEventId = parsed.id;
          opts.onEvent(parsed);
          if (parsed.type === 'done' || parsed.type === 'error') {
            streamCompleted = true;
          }
        }
      }

      if (streamCompleted || opts.signal.aborted) return;
      throw new Error('SSE_EOF_BEFORE_DONE');
    } catch {
      if (opts.signal.aborted) return;
      attempt += 1;
      if (attempt > 6) {
        opts.onFatalError({
          code: 'SSE_RECONNECT_EXHAUSTED',
          message: '流式连接多次中断，请点击重试或刷新页面',
        });
        return;
      }
      opts.onReconnecting?.(attempt);
      const delay = RECONNECT_DELAYS_MS[Math.min(attempt - 1, RECONNECT_DELAYS_MS.length - 1)]!;
      await sleepWithAbort(delay, opts.signal);
    }
  }
}
