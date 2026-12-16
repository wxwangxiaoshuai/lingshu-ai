import { expect, it } from 'vitest';
import { decidePendingFee, pendingFeeDeadline } from './pending-fee.js';

it.each([['model', 24n], ['write_tool', 72n]] as const)('按首次未知确定 %s 待核截止', (kind, hours) => {
  const deadlineMs = pendingFeeDeadline(kind, 100n);
  const hold = { terminal: false, platformPaid: false, deadlineMs };
  expect(deadlineMs).toBe(100n + hours * 3_600_000n);
  expect(decidePendingFee(hold, deadlineMs - 1n)).toBe('keep_reserved');
  expect(decidePendingFee(hold, deadlineMs)).toBe('release_platform_paid');
  for (const offset of [-1n, 0n, 1n]) {
    const evidence = { receivedAtMs: deadlineMs + offset, result: 'billable', units: 12n } as const;
    const now = deadlineMs + 10n;
    expect(decidePendingFee(hold, now, evidence)).toBe(offset < 0n ? 'settle_by_original_key' : 'release_platform_paid');
    expect(decidePendingFee({ ...hold, terminal: true }, now, evidence)).toBe('read_ledger');
  }
  expect(decidePendingFee(hold, deadlineMs, { receivedAtMs: deadlineMs - 1n, result: 'failed' })).toBe('release');
});
