import { z } from 'zod';
import { TenantIdSchema, UserIdSchema } from './ids.js';

export const RecoveryStatusSchema = z.enum(['OPEN', 'ASSIGNED', 'REVIEW', 'CLOSED']);
export type RecoveryStatus = z.infer<typeof RecoveryStatusSchema>;
export const RecoveryActionSchema = z.enum(['DISCOVER', 'ASSIGN', 'REQUEST_REVIEW', 'VERIFIED', 'REJECTED', 'ESCALATE']);
export type RecoveryAction = z.infer<typeof RecoveryActionSchema>;

export const RecoveryListSchema = z.object({
  tenantId: TenantIdSchema.optional(),
  status: RecoveryStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
}).strict();

const action = z.object({
  tenantId: TenantIdSchema,
  caseId: z.string().uuid(),
  round: z.number().int().positive(),
  revision: z.number().int().positive(),
  idempotencyKey: z.string().trim().min(1).max(128),
}).strict();

// 管理员只能发起复核，关闭必须由领域凭据核实后完成。
export const RecoveryCommandSchema = z.discriminatedUnion('action', [
  action.extend({ action: z.literal('ASSIGN'), ownerId: UserIdSchema }),
  action.extend({ action: z.literal('REQUEST_REVIEW'), evidenceRef: z.string().regex(/^[\w:.-]{1,160}$/) }),
]);
export type RecoveryCommand = z.infer<typeof RecoveryCommandSchema>;
export type RecoveryList = z.infer<typeof RecoveryListSchema>;

export const RecoveryHistorySchema = z.object({
  tenantId: TenantIdSchema,
  caseId: z.string().uuid(),
}).strict();

export const RecoveryCaseSchema = z.object({
  id: z.string().uuid(), tenantId: TenantIdSchema, kind: z.string(), objectId: z.string(),
  status: RecoveryStatusSchema, ownerId: UserIdSchema, firstSeenAt: z.string().datetime(),
  deadline: z.string().datetime().nullable(), lastCheckedAt: z.string().datetime(),
  round: z.number().int().positive(), revision: z.number().int().positive(),
});
export type RecoveryCase = z.infer<typeof RecoveryCaseSchema>;
