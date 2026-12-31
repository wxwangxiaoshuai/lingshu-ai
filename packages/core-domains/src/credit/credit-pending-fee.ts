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
  lateEvidence: z.array(evidenceSchema).optional(),
});

export function getPendingFee(hold: CreditHoldEntity, at: Date) {
  const snapshot = pendingFeeSchema.parse(hold.meta.pendingFee);
  const evidence = snapshot.evidence;
  // 托管素材按父回执裁决。超过通用期限只升级人工核账，不能将未知当作免费失败。
  if(hold.meterKey==='asset.understand'){
    const matched=snapshot.kind==='model'&&snapshot.actionId===hold.bizRefId;
    const decision=hold.status!=='HELD'?'read_ledger':!matched||!evidence?'keep_reserved':
      evidence.actualPoints===0?'release':'settle_by_original_key';
    return {snapshot,decision} as const;
  }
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
