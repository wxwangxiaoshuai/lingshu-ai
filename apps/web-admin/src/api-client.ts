import type { ApiResult } from '@lingshu/shared';

export async function adminFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (typeof init?.body === 'string') headers.set('content-type', 'application/json');

  const response = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  const payload: unknown = await response.json().catch(() => undefined);
  if (typeof payload === 'object' && payload !== null && 'ok' in payload) {
    if (response.ok && payload.ok === true && 'data' in payload) {
      return (payload as Extract<ApiResult<T>, { ok: true }>).data;
    }
    if (payload.ok === false && 'error' in payload && typeof payload.error === 'object'
        && payload.error !== null && 'message' in payload.error && typeof payload.error.message === 'string') {
      throw new Error(payload.error.message);
    }
  }
  throw new Error(response.ok ? '服务器响应格式有误' : `请求失败（${response.status}）`);
}
