export interface WssSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (ev: { data?: unknown; code?: number; reason?: string }) => void): void;
}

export interface DesktopWssClientDeps {
  readonly wssUrl: string;
  readonly appVersion: string;
  readonly getAuthHeader: () => string | null;
  readonly getPaused: () => boolean;
  readonly getSlotHealthSnapshot: () => ReadonlyArray<{ readonly slotId: string; readonly health: string }>;
  readonly onDispatch: (payload: Record<string, unknown>) => {
    readonly accepted: boolean;
    readonly errorCode?: string;
    readonly errorMessage?: string;
  };
  readonly onQuery: (executionId: string) => { readonly status: string };
  readonly onCancel: (executionId: string) => { readonly status: string };
  readonly onSlotSync: (payload: Record<string, unknown>) => void;
  readonly onRefreshVerifyMedia?: (executionId: string) => void;
  readonly onResultAck?: (executionId: string) => void;
  readonly onRevoked: () => void;
  readonly onConnectionChanged?: (connected: boolean) => void;
  readonly createSocket?: (url: string, headers: Record<string, string>) => WssSocketLike;
}

const HEARTBEAT_INTERVAL_MS = 30_000;
const BASE_RECONNECT_MS = 1_500;
const MAX_RECONNECT_MS = 30_000;

/**
 * 桌面端 WSS 加密长连接客户端：
 * - Header 鉴权（Authorization: Device <deviceId>:<secret>）；
 * - 30s 心跳、急停暂停态上报、指数退避重连；
 * - 收到 4001/device.revoked 立即停止重连并回调清理本机凭证。
 */
export function createDesktopWssClient(deps: DesktopWssClientDeps) {
  let ws: WssSocketLike | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let reconnectAttempt = 0;
  let stopped = false;
  let connected = false;

  function sendFrame(type: string, payload?: Record<string, unknown>): boolean {
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify({ type, payload }));
      return true;
    } catch {
      return false;
    }
  }

  function clearTimers() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function scheduleReconnect() {
    if (stopped) return;
    const delay = Math.min(MAX_RECONNECT_MS, BASE_RECONNECT_MS * 2 ** reconnectAttempt);
    reconnectAttempt = Math.min(reconnectAttempt + 1, 6);
    reconnectTimer = setTimeout(() => {
      connect();
    }, delay);
  }

  function connect() {
    if (stopped) return;
    const authHeader = deps.getAuthHeader();
    if (!authHeader) return;
    clearTimers();

    // 建新连接前主动关闭旧 socket，并用 currentSocket 引用守卫事件回调防旧 close 竞态（D-09）
    if (ws) {
      const prev = ws;
      ws = null;
      try { prev.close(1000, 'REPLACED'); } catch { /* ignore */ }
    }

    const headers = {
      Authorization: authHeader,
      'x-app-version': deps.appVersion,
    };

    const socketFactory =
      deps.createSocket ??
      ((url, hdrs) => {
        const GlobalWs = (globalThis as unknown as {
          WebSocket: new (u: string, opts?: { headers?: Record<string, string> }) => WssSocketLike;
        }).WebSocket;
        return new GlobalWs(url, { headers: hdrs });
      });

    const currentSocket = socketFactory(deps.wssUrl, headers);
    ws = currentSocket;

    currentSocket.addEventListener('open', () => {
      if (ws !== currentSocket) return;
      connected = true;
      reconnectAttempt = 0;
      deps.onConnectionChanged?.(true);
      sendFrame('slot.report', { slots: deps.getSlotHealthSnapshot() });
      heartbeatTimer = setInterval(() => {
        sendFrame('heartbeat', { paused: deps.getPaused() });
      }, HEARTBEAT_INTERVAL_MS);
    });

    currentSocket.addEventListener('message', (ev) => {
      if (ws !== currentSocket) return;
      let frame: { type?: string; payload?: Record<string, unknown> };
      try {
        frame = JSON.parse(String(ev.data ?? '{}'));
      } catch {
        return;
      }
      if (frame.type === 'device.revoked') {
        stopped = true;
        connected = false;
        clearTimers();
        ws = null;
        try { currentSocket.close(4001, 'REVOKED'); } catch { /* ignore */ }
        deps.onRevoked();
        return;
      }
      if (frame.type === 'slot.sync' && frame.payload) {
        deps.onSlotSync(frame.payload);
        return;
      }
      if (frame.type === 'hands.refresh_verify_media' && frame.payload) {
        const execId = String(frame.payload.executionId ?? '');
        if (execId) deps.onRefreshVerifyMedia?.(execId);
        return;
      }
      if (frame.type === 'hands.dispatch' && frame.payload) {
        const executionId = String(frame.payload['executionId'] ?? '');
        const ack = deps.onDispatch(frame.payload);
        sendFrame('hands.ack', {
          executionId,
          accepted: ack.accepted,
          errorCode: ack.errorCode,
          errorMessage: ack.errorMessage,
        });
        return;
      }
      if (frame.type === 'hands.query' && frame.payload) {
        const executionId = String(frame.payload['executionId'] ?? '');
        const res = deps.onQuery(executionId);
        sendFrame('hands.query_reply', { executionId, ...res });
        return;
      }
      if (frame.type === 'hands.cancel' && frame.payload) {
        const executionId = String(frame.payload['executionId'] ?? '');
        const res = deps.onCancel(executionId);
        sendFrame('hands.cancel_reply', { executionId, ...res });
        return;
      }
      if (frame.type === 'hands.result_ack' && frame.payload) {
        const executionId = String(frame.payload['executionId'] ?? '');
        if (executionId) deps.onResultAck?.(executionId);
      }
    });

    currentSocket.addEventListener('close', (ev) => {
      if (ws !== currentSocket) return;
      ws = null;
      connected = false;
      clearTimers();
      deps.onConnectionChanged?.(false);
      if (ev.code === 4001) {
        stopped = true;
        deps.onRevoked();
        return;
      }
      scheduleReconnect();
    });
  }

  return {
    start() {
      stopped = false;
      connect();
    },
    stop() {
      stopped = true;
      clearTimers();
      if (ws) {
        try {
          ws.close(1000, 'CLIENT_STOP');
        } catch { /* ignore */ }
        ws = null;
      }
      connected = false;
      deps.onConnectionChanged?.(false);
    },
    isConnected() {
      return connected;
    },
    sendPauseChanged(paused: boolean) {
      sendFrame('device.pause_changed', { paused });
    },
    sendSlotReport() {
      sendFrame('slot.report', { slots: deps.getSlotHealthSnapshot() });
    },
    sendHandsProgress(payload: Record<string, unknown>) {
      sendFrame('hands.progress', payload);
    },
    sendHandsResult(payload: Record<string, unknown>) {
      sendFrame('hands.result', payload);
    },
  };
}

export type DesktopWssClient = ReturnType<typeof createDesktopWssClient>;
