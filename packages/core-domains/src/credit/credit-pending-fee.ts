import { decidePendingFee } from '@lingshu/billing';
import { z } from 'zod';
import type { CreditHoldEntity } from './domain/credit.types.js';

const evidenceSchema = z.object({
  receivedAtMs: z.number().int().nonnegative(),
  actualPoints: z.number().int().nonnegative(),
  costCnyMicros: z.number().int().nonnegative(),
  receiptId: z.string().min(1),
});

export const pendingFeeSchema = z.object({
  kind: z.enum(['model', 'write_tool']),
  actionId: z.string().min(1),
  deadlineMs: z.number().int().positive(),
  evidence: evidenceSchema.optional(),
});

export function getPendingFee(hold: CreditHoldEntity, at: Date) {
  const snapshot = pendingFeeSchema.parse(hold.meta.pendingFee);
  const evidence = snapshot.evidence;
  const decision = decidePendingFee({
    terminal: hold.status !== 'HELD',
    platformPaid: false,
    deadlineMs: BigInt(snapshot.deadlineMs),
  }, BigInt(at.getTime()), evidence && {
    receivedAtMs: BigInt(evidence.receivedAtMs),
    result: 'billable',
    units: BigInt(evidence.actualPoints),
  });
  return { snapshot, decision };
}
