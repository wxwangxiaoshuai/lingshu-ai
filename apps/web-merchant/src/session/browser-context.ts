import { MERCHANT_BOOTSTRAP, MERCHANT_CONTEXT_HEADER, MERCHANT_RENEW_HEADER } from '@lingshu/shared';

export const CONTEXT_KEY = 'ls.merchant.context';
export const MERCHANT_STORE_STORAGE_KEY = 'ls.merchant.currentStoreId';
export const PICK_STORE = 'choose';
const pending = 'pending:';
const blocked = 'blocked';

// 标签绑定渲染时身份。共享值只用于比对，绝不能拿新身份代旧页面发请求。
function shared() {
  try {
    const value = localStorage.getItem(CONTEXT_KEY);
    if (document.cookie.split('; ').includes('ls_exit=1')) return blocked;
    // 只读存储也无法保证离线退出后安全恢复。
    localStorage.removeItem('ls.merchant.storage-probe');
    return value ?? '';
  } catch {
    return blocked;
  }
}
let identity = shared();
let lifetime = new AbortController();
let selection = new AbortController();

export function contextCurrent() {
  return identity === shared();
}

export function captureContext() {
  const signal = lifetime.signal;
  return () => !signal.aborted && contextCurrent();
}

export function invalidateScope() {
  lifetime.abort();
  lifetime = new AbortController();
}

export function resetBrowserContextForTest() {
  lifetime.abort();
  selection.abort();
  lifetime = new AbortController();
  selection = new AbortController();
  identity = shared();
}

function publish(next: string) {
  if (!contextCurrent()) throw new DOMException('身份已切换', 'AbortError');
  invalidateScope();
  try {
    localStorage.setItem(CONTEXT_KEY, next);
    document.cookie = 'ls_exit=; Max-Age=0; Path=/; SameSite=Lax';
    identity = next;
  } catch {
    // 存储写满时用独立的非敏感拒绝标记阻止刷新后自动恢复。
    document.cookie = 'ls_exit=1; Max-Age=691200; Path=/; SameSite=Lax';
    identity = blocked;
    throw new DOMException('浏览器存储不可用，请允许网站存储后重新登录', 'SecurityError');
  }
}

export function pendingLogout() {
  return identity.startsWith(pending) ? identity.slice(pending.length) : '';
}

export function signedOut() {
  return Boolean(pendingLogout()) || identity === blocked;
}

export function beginLogout() {
  if (!contextCurrent()) return false;
  clearStore();
  publish(identity ? pending + identity : blocked);
  return true;
}

export function finishLogout() {
  if (pendingLogout() && contextCurrent()) publish(blocked);
}

export function clearStore() {
  try {
    localStorage.removeItem(MERCHANT_STORE_STORAGE_KEY);
    sessionStorage.removeItem(MERCHANT_STORE_STORAGE_KEY);
    sessionStorage.removeItem(CONTEXT_KEY);
  } catch {
    // 存储不可用时不复用旧选择。
  }
}

export function readStore() {
  try {
    if (sessionStorage.getItem(CONTEXT_KEY) !== identity || !contextCurrent()) return null;
    return sessionStorage.getItem(MERCHANT_STORE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function writeStore(value: string) {
  if (readStore() !== value) {
    selection.abort();
    selection = new AbortController();
  }
  sessionStorage.setItem(CONTEXT_KEY, identity);
  sessionStorage.setItem(MERCHANT_STORE_STORAGE_KEY, value);
}

export function resolveSelection(ids: readonly string[], previous: string | null, fallback: string | null) {
  if (!ids.length) return null;
  if (previous && ids.includes(previous)) return previous;
  if (previous && ids.length > 1) return PICK_STORE;
  return fallback && ids.includes(fallback) ? fallback : ids[0]!;
}

export async function exclusiveAuth<T>(run: () => Promise<T>): Promise<T> {
  return navigator.locks ? await navigator.locks.request('merchant-auth', run) : run();
}

export function bindRequest(path: string, headers: Headers, signal?: AbortSignal | null) {
  const pathname = path.split(/[?#]/, 1)[0] ?? path;
  const isPublic = pathname.startsWith('/api/v1/public/');
  const expired = () => new DOMException('操作上下文已失效', 'AbortError');
  // 公开路由不绑定商家登录上下文，避免跨标签清存储或切换身份后误拦截邀请页等公开接口。
  if (isPublic) {
    return {
      signal: signal ?? undefined,
      check() {
        if (signal?.aborted) throw expired();
      },
      accept() {},
    };
  }
  const me = path.endsWith('/auth/me');
  const login = path.includes('/auth/login/') || path.endsWith('/auth/register');
  const logout = path.endsWith('/auth/logout');
  if (!contextCurrent() || (me && signedOut())) throw expired();
  if (signedOut() && !logout && !path.includes('/auth/')) throw expired();
  const expected = logout ? pendingLogout() : signedOut() ? '' : identity;
  if (logout && !expected) throw expired();
  if (expected || me) headers.set(MERCHANT_CONTEXT_HEADER, expected || MERCHANT_BOOTSTRAP);
  if (me && expected && navigator.locks) headers.set(MERCHANT_RENEW_HEADER, '1');
  const hasStoreHeader = headers.has('X-Store-Id');
  const signals = [lifetime.signal];
  if (hasStoreHeader) signals.push(selection.signal);
  if (signal) signals.push(signal);
  if (me || login) signals.push(AbortSignal.timeout(15000));
  const combined = AbortSignal.any(signals);
  return {
    signal: combined,
    check() {
      // 仅上下文/切店/调用方取消视为 AbortError；超时(TimeoutError)保留给上层转为可重试提示。
      const contextAborted =
        lifetime.signal.aborted ||
        (hasStoreHeader && selection.signal.aborted) ||
        !contextCurrent() ||
        Boolean(signal?.aborted);
      if (contextAborted) throw expired();
    },
    accept(response: Response) {
      if (!login && !me) return;
      const next = response.headers?.get?.(MERCHANT_CONTEXT_HEADER);
      if (!next) throw new DOMException('缺少登录上下文', 'SecurityError');
      if (me && expected && next !== expected) throw expired();
      if (login || !identity) {
        clearStore();
        publish(next);
      }
    },
  };
}
