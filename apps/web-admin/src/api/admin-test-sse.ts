import type { CommittedSseEventType, PreviewSseEventType, SseEventType } from '@lingshu/shared';

export interface ParsedAdminTestSseEvent {
  readonly id: string;
  readonly type: SseEventType;
  readonly data: unknown;
}

export interface AdminTestSseOptions {
  readonly agentCode: string;
  readonly sessionId: string;
  readonly initialLastEventSeq?: number;
  readonly signal: AbortSignal;
  readonly onCommittedEvent: (seq: number, type: CommittedSseEventType, data: unknown) => void;
  readonly onPreviewEvent: (type: PreviewSseEventType, data: unknown) => void;
  readonly onFatalError?: (err: {
    readonly code: string;
    readonly message: string;
    readonly httpStatus?: number;
  }) => void;
}

const RECONNECT_DELAYS_MS = [800, 1500, 2500, 5000] as const;
const MAX_RECONNECT_ATTEMPTS = 6;

/** 解析单个双轨 SSE 帧，显式忽略 `: keepalive` 等注释行；预览帧 id 为空字符串 */
export function parseAdminTestSseFrame(rawFrame: string): ParsedAdminTestSseEvent | null {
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
 * 管理端平台试跑双轨 SSE 客户端（对齐 streamSessionDualTrack 契约）：
 * - 使用 fetch + credentials: 'include' + Last-Event-ID 读取命名 event: 帧；
 * - 预览轨（无 id:）：分发 text.delta / thinking.delta / tool.progress；
 * - 事实轨（非负整数 id:）：推进游标并分发 snapshot.reset / message.committed / a2ui.surface / turn.state。
 */
export async function consumeAdminTestSessionSse(opts: AdminTestSseOptions): Promise<void> {
  let lastEventSeq = opts.initialLastEventSeq ?? null;
  let attempt = 0;

  while (!opts.signal.aborted) {
    try {
      const headers = new Headers({ Accept: 'text/event-stream' });
      if (lastEventSeq !== null) headers.set('Last-Event-ID', String(lastEventSeq));

      const url = `/api/v1/admin/agent/presets/${encodeURIComponent(opts.agentCode)}/test-sessions/${encodeURIComponent(opts.sessionId)}/stream`;
      const res = await fetch(url, {
        method: 'GET',
        credentials: 'include',
        headers,
        signal: opts.signal,
      });

      if (res.status === 401 || res.status === 403 || res.status === 404) {
        opts.onFatalError?.({
          code: `HTTP_${res.status}`,
          message: res.status === 401 ? '登录状态已失效，请重新登录' : '试跑会话不存在或无权访问',
          httpStatus: res.status,
        });
        return;
      }
      if (!res.ok || !res.body) {
        throw new Error(`SSE_HTTP_${res.status}`);
      }

      attempt = 0;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!opts.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const rawFrame of frames) {
          const parsed = parseAdminTestSseFrame(rawFrame);
          if (!parsed) continue;
          if (!parsed.id) {
            opts.onPreviewEvent(parsed.type as PreviewSseEventType, parsed.data);
            continue;
          }
          const seq = Number(parsed.id);
          if (Number.isInteger(seq) && seq >= 0) {
            lastEventSeq = Math.max(lastEventSeq ?? 0, seq);
            opts.onCommittedEvent(seq, parsed.type as CommittedSseEventType, parsed.data);
          }
        }
      }

      if (opts.signal.aborted) return;
      throw new Error('SSE_EOF');
    } catch {
      if (opts.signal.aborted) return;
      attempt += 1;
      if (attempt > MAX_RECONNECT_ATTEMPTS) {
        opts.onFatalError?.({
          code: 'SSE_RECONNECT_EXHAUSTED',
          message: '试跑流连接中断，请刷新重试',
        });
        return;
      }
      const delay = RECONNECT_DELAYS_MS[Math.min(attempt - 1, RECONNECT_DELAYS_MS.length - 1)]!;
      await sleepWithAbort(delay, opts.signal);
    }
  }
}
