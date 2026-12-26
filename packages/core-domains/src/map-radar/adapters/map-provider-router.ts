import { MapProviderHttpError, type MapProviderPort } from '../ports.js';

/**
 * 923 三段式图商路由器：
 * 1) 透传 AbortSignal.timeout(8_000) 真正中止底层 HTTP 请求，杜绝僵尸连接与定时器泄漏；
 * 2) 仅对可重试故障（超时、网络抖动、429、5xx）短退避 250ms 重试 1 次，仍失败则平滑切备源；
 * 3) 对 4xx 参数/鉴权错误立即抛出，不盲目重试。
 */

function isRetryableProviderError(err: unknown): boolean {
  if (err instanceof MapProviderHttpError) {
    return err.httpStatus === 429 || err.httpStatus >= 500;
  }
  if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
    return true;
  }
  return (
    err instanceof TypeError ||
    (err instanceof Error && /timeout|network|fetch|econnreset|etimedout/i.test(err.message))
  );
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createMapProviderRouter(deps: {
  readonly primary: MapProviderPort;
  readonly fallback?: MapProviderPort;
  readonly timeoutMs?: number;
  readonly retryBackoffMs?: number;
}): MapProviderPort {
  const timeoutMs = deps.timeoutMs ?? 8_000;
  const retryBackoffMs = deps.retryBackoffMs ?? 250;

  async function callOnce<T>(
    provider: MapProviderPort,
    fn: (p: MapProviderPort, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    return fn(provider, AbortSignal.timeout(timeoutMs));
  }

  async function withResilience<T>(
    fn: (p: MapProviderPort, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    try {
      return await callOnce(deps.primary, fn);
    } catch (firstErr) {
      if (!isRetryableProviderError(firstErr)) throw firstErr;
      await sleep(retryBackoffMs);
      try {
        return await callOnce(deps.primary, fn);
      } catch (retryErr) {
        if (!deps.fallback || !isRetryableProviderError(retryErr)) throw retryErr;
        return callOnce(deps.fallback, fn);
      }
    }
  }

  return {
    providerCode: deps.primary.providerCode,
    geocode: (input) => withResilience((p, signal) => p.geocode(input, signal)),
    searchAround: (input) => withResilience((p, signal) => p.searchAround(input, signal)),
    searchText: (input) => withResilience((p, signal) => p.searchText(input, signal)),
  };
}
