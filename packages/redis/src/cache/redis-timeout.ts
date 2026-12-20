/**
 * 为 Redis 异步操作附加超时保护与防 unhandledRejection 守卫
 * - 入口首行即挂载静默 catch，避免超时返回或前置校验失败后底层 Promise 延迟拒绝触发进程级未捕获异常；
 * - finally 中必然清理定时器句柄，避免句柄泄漏。
 */
export async function withRedisTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  operation: string,
): Promise<T> {
  // 防止超时后底层 Redis Promise 延迟 reject 触发进程级 unhandledRejection
  void promise.catch(() => undefined);

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`Redis timeout must be a positive finite number (${operation})`);
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Redis operation timeout after ${timeoutMs}ms (${operation})`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
