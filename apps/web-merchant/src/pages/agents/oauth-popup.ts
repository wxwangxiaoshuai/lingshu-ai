import { OAUTH_BROADCAST_CHANNEL, type OAuthCallbackMessage } from '@lingshu/shared';

export interface OAuthTerminalResult {
  readonly status: 'AUTHORIZED' | 'DENIED' | 'EXPIRED' | 'PENDING';
  readonly resumeRunId?: string | null;
}

export interface StartOAuthPopupOptions {
  readonly authorize: () => Promise<{ readonly authorizeUrl: string; readonly state: string }>;
  readonly pollStatus?: () => Promise<OAuthTerminalResult | null>;
  readonly pollIntervalMs?: number;
  readonly timeoutMs?: number;
}

export interface OAuthPopupSession {
  readonly state: string;
  readonly popupBlocked: boolean;
  readonly fallbackUrl?: string;
  /** 后台等待终态的 Promise（工作台可异步挂接 .then 续跑，/agents 页可直接 await） */
  readonly completion: Promise<OAuthTerminalResult>;
  /** 取消监听并清理定时器（页面卸载或用户点击暂不授权时调用） */
  readonly cancel: () => void;
}

/**
 * 商家端 OAuth 2.1 受控弹窗与双通道/轮询协调器（非阻塞返回，避免与 LiquidActionButton busy 冲突）
 */
export async function startOAuthPopupSession(opts: StartOAuthPopupOptions): Promise<OAuthPopupSession> {
  // 1. 同步帧先占空白弹窗，规避异步 await 丢失用户手势导致浏览器拦截（R-02）
  const popup = window.open(
    'about:blank',
    'lingshu_oauth_popup',
    'width=560,height=680,resizable=yes,scrollbars=yes',
  );
  let authorizeUrl: string;
  let state: string;
  try {
    const res = await opts.authorize();
    authorizeUrl = res.authorizeUrl;
    state = res.state;
  } catch (err) {
    popup?.close();
    throw err;
  }

  const popupBlocked = !popup || popup.closed;
  if (!popupBlocked) {
    popup.location.href = authorizeUrl;
    popup.focus();
  }

  let settled = false;
  const channel =
    typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(OAUTH_BROADCAST_CHANNEL) : null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveCompletion!: (result: OAuthTerminalResult) => void;

  const cleanup = () => {
    if (pollTimer) clearInterval(pollTimer);
    if (timeoutTimer) clearTimeout(timeoutTimer);
    window.removeEventListener('message', onWindowMessage);
    channel?.close();
  };

  const finish = (result: OAuthTerminalResult) => {
    if (settled) return;
    settled = true;
    cleanup();
    resolveCompletion(result);
  };

  const handleSignal = (msg: OAuthCallbackMessage) => {
    if (msg.type !== 'CONNECTOR_OAUTH_RESULT') return;
    if (msg.trustDomain !== 'merchant' || msg.state !== state) return;
    finish({ status: msg.status, resumeRunId: msg.turnId ?? null });
  };

  const onWindowMessage = (evt: MessageEvent) => {
    // 严守同源校验，防止跨站伪造回调消息
    if (evt.origin !== window.location.origin) return;
    if (evt.data && typeof evt.data === 'object') {
      handleSignal(evt.data as OAuthCallbackMessage);
    }
  };

  const completion = new Promise<OAuthTerminalResult>((resolve) => {
    resolveCompletion = resolve;
  });

  window.addEventListener('message', onWindowMessage);
  if (channel) {
    channel.onmessage = (evt) => {
      if (evt.data && typeof evt.data === 'object') {
        handleSignal(evt.data as OAuthCallbackMessage);
      }
    };
  }

  if (opts.pollStatus) {
    pollTimer = setInterval(() => {
      void opts
        .pollStatus?.()
        .then((res) => {
          if (res && res.status !== 'PENDING') {
            finish({ status: res.status, resumeRunId: res.resumeRunId ?? null });
          }
        })
        .catch(() => {});
    }, opts.pollIntervalMs ?? 2000);
  }

  timeoutTimer = setTimeout(() => {
    finish({ status: 'PENDING' });
  }, opts.timeoutMs ?? 10 * 60 * 1000);

  return {
    state,
    popupBlocked,
    ...(popupBlocked && /^https?:\/\//i.test(authorizeUrl) ? { fallbackUrl: authorizeUrl } : {}),
    completion,
    cancel: () => finish({ status: 'PENDING' }),
  };
}

type OAuthExchangeResult = {
  readonly status: 'AUTHORIZED' | 'DENIED';
  readonly turnId?: string | null;
  readonly resumeRunId?: string;
};

const inflightCallbackMap = new Map<string, Promise<OAuthExchangeResult>>();

/** 回调页模块级幂等锁：防 React 19 StrictMode 双挂载二次消费一次性 state（R-01） */
export function exchangeOAuthCodeOnce(
  state: string,
  executor: () => Promise<OAuthExchangeResult>,
): Promise<OAuthExchangeResult> {
  const existing = inflightCallbackMap.get(state);
  if (existing) return existing;
  const p = executor();
  inflightCallbackMap.set(state, p);
  return p;
}

/** 仅供单测清理模块级幂等缓存 */
export function resetOAuthCallbackExchangeCache(): void {
  inflightCallbackMap.clear();
}
