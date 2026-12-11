import { OAUTH_BROADCAST_CHANNEL, type OAuthCallbackMessage } from '@lingshu/shared';

export interface AdminOAuthTerminalResult {
  readonly status: 'AUTHORIZED' | 'DENIED' | 'PENDING';
}

export interface AdminOAuthPopupSession {
  readonly state: string;
  readonly popupBlocked: boolean;
  readonly completion: Promise<AdminOAuthTerminalResult>;
  readonly cancel: () => void;
}

/** 管理端独立轻量 OAuth 2.1 受控弹窗协调器（严禁跨 apps/* 引用商家端文件） */
export async function startAdminOAuthPopupSession(opts: {
  readonly authorize: () => Promise<{ readonly authorizeUrl: string; readonly state: string }>;
  readonly timeoutMs?: number;
}): Promise<AdminOAuthPopupSession> {
  const popup = window.open(
    'about:blank',
    'lingshu_admin_oauth_popup',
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
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveCompletion!: (result: AdminOAuthTerminalResult) => void;

  const cleanup = () => {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    window.removeEventListener('message', onWindowMessage);
    channel?.close();
  };

  const finish = (result: AdminOAuthTerminalResult) => {
    if (settled) return;
    settled = true;
    cleanup();
    resolveCompletion(result);
  };

  const handleSignal = (msg: OAuthCallbackMessage) => {
    if (msg.type !== 'CONNECTOR_OAUTH_RESULT') return;
    if (msg.trustDomain !== 'admin' || msg.state !== state) return;
    finish({ status: msg.status });
  };

  const onWindowMessage = (evt: MessageEvent) => {
    if (evt.origin !== window.location.origin) return;
    if (evt.data && typeof evt.data === 'object') {
      handleSignal(evt.data as OAuthCallbackMessage);
    }
  };

  const completion = new Promise<AdminOAuthTerminalResult>((resolve) => {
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

  timeoutTimer = setTimeout(() => {
    finish({ status: 'PENDING' });
  }, opts.timeoutMs ?? 10 * 60 * 1000);

  return {
    state,
    popupBlocked,
    completion,
    cancel: () => finish({ status: 'PENDING' }),
  };
}

const adminInflightMap = new Map<string, Promise<{ readonly status: 'AUTHORIZED' | 'DENIED' }>>();

export function exchangeAdminOAuthCodeOnce(
  state: string,
  executor: () => Promise<{ readonly status: 'AUTHORIZED' | 'DENIED' }>,
): Promise<{ readonly status: 'AUTHORIZED' | 'DENIED' }> {
  const existing = adminInflightMap.get(state);
  if (existing) return existing;
  const p = executor();
  adminInflightMap.set(state, p);
  return p;
}
