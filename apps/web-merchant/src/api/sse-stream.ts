import type {
  CommittedSseEventType,
  PreviewSseEventType,
  SessionId,
  SseEventType,
} from '@lingshu/shared';
import { bindRequest, captureContext, readStore, PICK_STORE } from '../session/browser-context';

export interface ParsedSseEvent {
  readonly id: string;
  readonly type: SseEventType;
  readonly data: unknown;
}

export interface SessionSseOptions {
  readonly sessionId: SessionId;
  readonly initialLastEventSeq?: number;
  readonly signal: AbortSignal;
  readonly onCommittedEvent: (seq: number, type: CommittedSseEventType, data: unknown) => void;
  readonly onPreviewEvent: (type: PreviewSseEventType, data: unknown) => void;
  readonly onReconnecting?: (attempt: number) => void;
  readonly onReconnected?: () => void;
  /** 连接半开失活看门狗阈值（默认 30000ms = 2 × KEEPALIVE_INTERVAL_MS，收到任意字节含 keepalive 均重置） */
  readonly watchdogTimeoutMs?: number;
  readonly onFatalError: (err: {
    readonly code: string;
    readonly message: string;
    readonly httpStatus?: number;
  }) => void;
}

const RECONNECT_DELAYS_MS = [800, 1500, 2500, 5000] as const;
const MAX_RECONNECT_ATTEMPTS = 6;
const DEFAULT_SSE_WATCHDOG_MS = 30_000;

/** 解析单个 SSE 帧，显式忽略 `: keepalive` 等注释行；预览帧 id 为空字符串 */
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
 * 商家端 Session 级双轨 SSE 长连接客户端（FR-01 / BR-01 / BR-02）：
 * - 订阅 GET /api/v1/merchant/agent/sessions/:sessionId/stream，自动带 credentials、X-Store-Id、Last-Event-ID；
 * - 仅带非负整数 id: 的事实轨帧推进 lastEventSeq，预览轨（id 为空）绝不污染游标；
 * - 遇 401/403/404 立即终止；遇网络闪断或 503 指数退避重试最多 6 次后回调 onFatalError。
 */
export async function consumeAgentSessionSse(opts: SessionSseOptions): Promise<void> {
  let lastEventSeq = opts.initialLastEventSeq ?? null;
  const current = captureContext();
  let attempt = 0;

  const initialStoreId = readStore();
  while (!opts.signal.aborted && current() && readStore() === initialStoreId) {
    try {
      const headers = new Headers({ Accept: 'text/event-stream' });
      const storeId = readStore();
      if (storeId === PICK_STORE || storeId !== initialStoreId) return;
      if (storeId) headers.set('X-Store-Id', storeId);
      if (lastEventSeq !== null) headers.set('Last-Event-ID', String(lastEventSeq));

      const url = `/api/v1/merchant/agent/sessions/${encodeURIComponent(opts.sessionId)}/stream`;
      const scope = bindRequest(url, headers, opts.signal);
      const watchdogMs = opts.watchdogTimeoutMs ?? DEFAULT_SSE_WATCHDOG_MS;
      const watchdogCtrl = new AbortController();
      const combinedSignal =
        typeof AbortSignal.any === 'function'
          ? AbortSignal.any(scope.signal ? [scope.signal, watchdogCtrl.signal] : [watchdogCtrl.signal])
          : (scope.signal ?? watchdogCtrl.signal);
      let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
      const resetWatchdog = () => {
        if (watchdogTimer !== null) clearTimeout(watchdogTimer);
        if (watchdogMs > 0) {
          watchdogTimer = setTimeout(() => {
            watchdogCtrl.abort('SSE_WATCHDOG_TIMEOUT');
          }, watchdogMs);
        }
      };
      const clearWatchdog = () => {
        if (watchdogTimer !== null) {
          clearTimeout(watchdogTimer);
          watchdogTimer = null;
        }
      };

      resetWatchdog();
      try {
        const res = await fetch(
          url,
          {
            method: 'GET',
            credentials: 'include',
            headers,
            signal: combinedSignal,
          },
        );

        scope.check();
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          clearWatchdog();
          opts.onFatalError({
            code: `HTTP_${res.status}`,
            message: res.status === 401 ? '登录状态已失效，请重新登录' : '会话不存在或无权访问',
            httpStatus: res.status,
          });
          return;
        }
        if (!res.ok || !res.body) {
          throw new Error(`SSE_HTTP_${res.status}`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!opts.signal.aborted && !watchdogCtrl.signal.aborted && current()) {
          const { value, done } = await reader.read();
          if (done) break;
          // 收到任意字节（包含 `: keepalive` 注释行）立即重置看门狗，健康待审批期间绝不误判失活
          if (value && value.byteLength > 0) {
            resetWatchdog();
          }
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';

          for (const rawFrame of frames) {
            const parsed = parseSseFrame(rawFrame);
            if (attempt > 0 && (parsed || rawFrame.trimStart().startsWith(':'))) {
              attempt = 0;
              opts.onReconnected?.();
            }
            if (!parsed) continue;
            // 预览轨无 id：绝不更新 lastEventSeq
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
      } finally {
        clearWatchdog();
      }

      if (opts.signal.aborted || !current() || readStore() !== initialStoreId) return;
      throw new Error(watchdogCtrl.signal.aborted ? 'SSE_WATCHDOG_TIMEOUT' : 'SSE_EOF');
    } catch {
      if (opts.signal.aborted || !current() || readStore() !== initialStoreId) return;
      attempt += 1;
      if (attempt > MAX_RECONNECT_ATTEMPTS) {
        opts.onFatalError({
          code: 'SSE_RECONNECT_EXHAUSTED',
          message: '连接中断，请重新连接',
        });
        return;
      }
      opts.onReconnecting?.(attempt);
      const delay = RECONNECT_DELAYS_MS[Math.min(attempt - 1, RECONNECT_DELAYS_MS.length - 1)]!;
      await sleepWithAbort(delay, opts.signal);
    }
  }
}
