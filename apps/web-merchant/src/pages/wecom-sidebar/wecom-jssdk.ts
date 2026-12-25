/**
 * 企微聊天侧边栏 JS-SDK 桥接（支持真实企微 wx.config + wx.agentConfig 初始化、invalid signature 自动重签 1 次、openUserProfile 与 PC mock 预览模式）
 */

export interface SidebarSendMessagePayload {
  readonly msgtype: 'text' | 'image' | 'video' | 'news';
  readonly enterChat?: boolean;
  readonly text?: { readonly content: string };
  readonly image?: { readonly mediaid: string };
  readonly video?: { readonly mediaid: string };
  readonly news?: {
    readonly link: string;
    readonly title: string;
    readonly desc: string;
    readonly imgUrl?: string;
  };
}

export interface WecomJsSdkSignPayload {
  readonly corpId: string;
  readonly agentId: number;
  readonly timestamp: number;
  readonly nonceStr: string;
  readonly corpSignature: string;
  readonly agentSignature: string;
}

interface WecomJsSdkGlobal {
  config?: (opts: Record<string, unknown>) => void;
  agentConfig?: (opts: Record<string, unknown>) => void;
  invoke?: (api: string, params: Record<string, unknown>, cb: (res: Record<string, unknown>) => void) => void;
  ready?: (cb: () => void) => void;
  error?: (cb: (res: Record<string, unknown>) => void) => void;
}

const JS_API_LIST = [
  'getContext',
  'getCurExternalContact',
  'getCurExternalChat',
  'sendChatMessage',
  'openUserProfile',
] as const;

function getGlobalSdk(): WecomJsSdkGlobal | null {
  const w = window as unknown as { wx?: WecomJsSdkGlobal; ww?: WecomJsSdkGlobal };
  return w.wx ?? w.ww ?? null;
}

function runConfigOnce(sdk: WecomJsSdkGlobal, sig: WecomJsSdkSignPayload): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!sdk.config || !sdk.agentConfig) {
      resolve();
      return;
    }
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve();
    };
    const timer = window.setTimeout(() => finish(), 4000);
    sdk.error?.((res) => {
      window.clearTimeout(timer);
      finish(new Error(String(res.errMsg ?? res.err_msg ?? 'wx.config failed')));
    });
    sdk.ready?.(() => {
      sdk.agentConfig!({
        corpid: sig.corpId,
        agentid: sig.agentId,
        timestamp: sig.timestamp,
        nonceStr: sig.nonceStr,
        signature: sig.agentSignature,
        jsApiList: [...JS_API_LIST],
        success: () => {
          window.clearTimeout(timer);
          finish();
        },
        fail: (res: Record<string, unknown>) => {
          window.clearTimeout(timer);
          finish(new Error(String(res.errMsg ?? res.err_msg ?? 'wx.agentConfig failed')));
        },
      });
    });
    sdk.config({
      beta: true,
      debug: false,
      appId: sig.corpId,
      timestamp: sig.timestamp,
      nonceStr: sig.nonceStr,
      signature: sig.corpSignature,
      jsApiList: [...JS_API_LIST],
    });
  });
}

/** 真实企微环境初始化 wx.config + wx.agentConfig，遇 invalid signature 自动 forceRefresh 重试 1 次 */
export async function initWecomJsSdk(
  fetchSignature: (url: string, forceRefresh?: boolean) => Promise<WecomJsSdkSignPayload>,
  opts?: { readonly mockMode?: boolean },
): Promise<{ readonly ready: boolean; readonly error?: string }> {
  if (opts?.mockMode) {
    return { ready: true };
  }
  const sdk = getGlobalSdk();
  if (!sdk?.config || !sdk?.agentConfig) {
    return { ready: false };
  }
  const cleanUrl = window.location.href.split('#')[0] ?? window.location.href;
  try {
    const sig = await fetchSignature(cleanUrl, false);
    await runConfigOnce(sdk, sig);
    return { ready: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('invalid signature')) {
      try {
        const refreshed = await fetchSignature(cleanUrl, true);
        await runConfigOnce(sdk, refreshed);
        return { ready: true };
      } catch (retryErr) {
        return { ready: false, error: retryErr instanceof Error ? retryErr.message : 'JS-SDK 签名重试失败' };
      }
    }
    return { ready: false, error: msg };
  }
}

export async function openWecomUserProfile(
  externalUserId: string,
  opts?: { readonly mockMode?: boolean },
): Promise<{ readonly ok: boolean; readonly via: 'jssdk' | 'mock' | 'unsupported' }> {
  if (opts?.mockMode) {
    return { ok: true, via: 'mock' };
  }
  const sdk = getGlobalSdk();
  if (!sdk?.invoke) {
    return { ok: false, via: 'unsupported' };
  }
  return new Promise((resolve) => {
    sdk.invoke!('openUserProfile', { type: 2, userid: externalUserId }, (res) => {
      const errMsg = String(res.err_msg ?? '');
      resolve({ ok: errMsg.includes(':ok'), via: 'jssdk' });
    });
  });
}

export async function sendWecomChatMessage(
  payload: SidebarSendMessagePayload,
  opts?: { readonly mockMode?: boolean },
): Promise<{ readonly ok: boolean; readonly via: 'jssdk' | 'clipboard' | 'mock' }> {
  if (opts?.mockMode) {
    return { ok: true, via: 'mock' };
  }
  const sdk = getGlobalSdk();
  if (sdk?.invoke) {
    return new Promise((resolve) => {
      sdk.invoke!(
        'sendChatMessage',
        payload as unknown as Record<string, unknown>,
        (res) => {
          const errMsg = String(res.err_msg ?? '');
          resolve({ ok: errMsg.includes(':ok'), via: 'jssdk' });
        },
      );
    });
  }
  if (payload.msgtype === 'text' && payload.text?.content && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(payload.text.content).catch(() => undefined);
    return { ok: true, via: 'clipboard' };
  }
  return { ok: false, via: 'clipboard' };
}

export async function resolveWecomCurrentContext(opts?: {
  readonly mockMode?: boolean;
}): Promise<
  | { readonly entry: 'single_chat_tools'; readonly externalUserId: string }
  | { readonly entry: 'group_chat_tools'; readonly chatId: string }
  | { readonly entry: 'unknown' }
> {
  if (opts?.mockMode) {
    return { entry: 'single_chat_tools', externalUserId: 'mock_ext_customer_001' };
  }
  const sdk = getGlobalSdk();
  if (!sdk?.invoke) {
    return { entry: 'unknown' };
  }
  return new Promise((resolve) => {
    sdk.invoke!('getContext', {}, (ctxRes) => {
      const entry = String(ctxRes.entry ?? '');
      if (entry === 'group_chat_tools') {
        sdk.invoke!('getCurExternalChat', {}, (chatRes) => {
          const chatId = String(chatRes.chatId ?? '');
          resolve(chatId ? { entry: 'group_chat_tools', chatId } : { entry: 'unknown' });
        });
      } else if (entry === 'single_chat_tools' || entry === 'contact_profile') {
        sdk.invoke!('getCurExternalContact', {}, (userRes) => {
          const externalUserId = String(userRes.userId ?? '');
          resolve(externalUserId ? { entry: 'single_chat_tools', externalUserId } : { entry: 'unknown' });
        });
      } else {
        resolve({ entry: 'unknown' });
      }
    });
  });
}
