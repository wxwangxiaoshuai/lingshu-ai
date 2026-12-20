/** 剥离 Electron IPC 远程调用前缀与底层英文技术栈，仅保留面向商家的可读中文提示 */
export function formatDesktopError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const cleaned = raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^(?:Error|TypeError|RangeError):\s*/i, '')
    .trim();
  if (!cleaned) return fallback;
  if (
    /fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|NetworkError|Unexpected token|JSON|stack|invoke/i.test(cleaned)
  ) {
    return fallback;
  }
  return cleaned;
}
