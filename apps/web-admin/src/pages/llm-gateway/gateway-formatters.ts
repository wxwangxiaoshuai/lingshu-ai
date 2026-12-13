/**
 * 模型网关零调用安全格式化（BR-03 / D6）：
 * 调用次数或完结笔数为 0 时严禁回退为 100% 或伪造延迟/故障率，统一返回 '—'。
 */
export function formatGatewaySuccessRate(
  totalCalls: number | undefined,
  successRateBps: number | undefined,
): string {
  if (!totalCalls || totalCalls <= 0 || successRateBps === undefined) {
    return '—';
  }
  return `${(successRateBps / 100).toFixed(2)}%`;
}

export function formatGatewayFallbackRate(
  totalCalls: number | undefined,
  fallbackRateBps: number | undefined,
): string {
  if (!totalCalls || totalCalls <= 0 || fallbackRateBps === undefined) {
    return '—';
  }
  return `${(fallbackRateBps / 100).toFixed(1)}%`;
}

export function formatGatewayLatencyMs(
  totalCalls: number | undefined,
  p95LatencyMs: number | undefined,
): string {
  if (!totalCalls || totalCalls <= 0 || p95LatencyMs === undefined) {
    return '—';
  }
  return `${p95LatencyMs.toLocaleString()} ms`;
}

export function formatAsyncSuccessRate(
  finishedCount: number | undefined,
  rateRatio: number | undefined,
): string {
  if (!finishedCount || finishedCount <= 0 || rateRatio === undefined) {
    return '—';
  }
  return `${(rateRatio * 100).toFixed(1)}%`;
}
