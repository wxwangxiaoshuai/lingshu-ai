const hourMs = 3_600_000n;

export function pendingFeeDeadline(kind: 'model' | 'write_tool', firstUnknownAtMs: bigint) {
  return firstUnknownAtMs + (kind === 'model' ? 24n : 72n) * hourMs;
}

interface PendingFee {
  readonly terminal: boolean;
  readonly platformPaid: boolean;
  readonly deadlineMs: bigint;
}

type Evidence = { readonly receivedAtMs: bigint } & (
  | { readonly result: 'failed' }
  | { readonly result: 'billable'; readonly units: bigint }
);

export function decidePendingFee(hold: PendingFee, nowMs: bigint, evidence?: Evidence) {
  if (hold.terminal) return 'read_ledger';
  // 以锁内首次收到可信凭据的时间为准，结算重试跨期不改变原决议。
  if (evidence && evidence.receivedAtMs < hold.deadlineMs) {
    return evidence.result === 'failed' || hold.platformPaid || evidence.units === 0n
      ? 'release'
      : 'settle_by_original_key';
  }
  return nowMs >= hold.deadlineMs ? 'release_platform_paid' : 'keep_reserved';
}
