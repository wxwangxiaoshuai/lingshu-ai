import { z } from 'zod';
import { OrderIdSchema, TenantIdSchema } from './ids.js';

export const SubscriptionSegmentStateSchema = z.enum([
  'ACTIVE',
  'SCHEDULED',
  'PAUSED',
  'REVOKED',
  'COMPLETED',
]);
export type SubscriptionSegmentState = z.infer<typeof SubscriptionSegmentStateSchema>;

export const RefundPlanModeSchema = z.enum([
  'IMMEDIATE',
  'SCHEDULED',
  'GOODWILL_ALLOWANCE',
]);
export type RefundPlanMode = z.infer<typeof RefundPlanModeSchema>;

export const RefundPlanStatusSchema = z.enum([
  'SCHEDULED',
  'ACCEPTED',
  'SETTLED',
  'CANCELLED',
  'MANUAL_REVIEW',
  'REJECTED_BELOW_FLOOR',
]);
export type RefundPlanStatus = z.infer<typeof RefundPlanStatusSchema>;

export const SegmentEventTypeSchema = z.enum([
  'CREATED',
  'RESCHEDULED',
  'PAUSED',
  'RESUMED',
  'REVOKED',
  'USAGE_RECORDED',
  'USAGE_REVERSED',
  'REFUND_SCHEDULED',
  'REFUND_CANCELLED',
  'REFUND_REPLAYED',
  'DOWNGRADE_SCHEDULED',
]);
export type SegmentEventType = z.infer<typeof SegmentEventTypeSchema>;

export interface RefundPlanAllocationItem {
  readonly paymentId: string;
  readonly amountMicros: string;
  readonly cashCapMicros: string;
}

export interface RefundPlanReplayOutcome {
  readonly decision: 'ACCEPTED' | 'REJECTED_BELOW_FLOOR' | 'MANUAL_REVIEW';
  readonly recomputedMicros: string;
  readonly currentMicros: string;
  readonly platformSubsidyMicros: string;
  readonly reason: string;
  readonly replayedAt: string;
}

export interface RefundPlanDto {
  readonly id: string;
  readonly tenantId: string;
  readonly orderId: string;
  readonly quoteId: string | null;
  readonly mode: RefundPlanMode;
  readonly scopeSegmentIds: readonly string[];
  readonly cutoffAt: string;
  readonly expiresAt: string;
  readonly floorMicros: string;
  readonly expectedAmountMicros: string;
  readonly actualAmountMicros: string | null;
  readonly status: RefundPlanStatus;
  readonly revision: number;
  readonly operatorUserId: string;
  readonly reason: string;
  readonly allocations: readonly RefundPlanAllocationItem[];
  readonly lastReplayedAt: string | null;
  readonly replayOutcome: RefundPlanReplayOutcome | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const keySchema = z.string().trim().min(4).max(128);
const nonNegativeMicrosStr = z
  .string()
  .regex(/^(0|[1-9]\d{0,15})$/)
  .refine((v) => Number.isSafeInteger(Number(v)));

export const RefundDispatchStateSchema = z.enum(['READY', 'SENT', 'VOID']);
export type RefundDispatchState = z.infer<typeof RefundDispatchStateSchema>;

export const CreateScheduledRefundPlanSchema = z
  .object({
    tenantId: TenantIdSchema,
    orderId: OrderIdSchema,
    targetSegmentIds: z.array(z.string().trim().min(1)).min(1).max(32),
    /** 目标截止服务月序号（1..12，由服务端按 anchorAt 与 serviceMonthBoundary 推导合法未来月末） */
    cutoffMonthIndex: z.number().int().min(1).max(12),
    floorMicros: nonNegativeMicrosStr.optional(),
    reason: z.string().trim().min(2).max(500),
    idempotencyKey: keySchema,
  })
  .strict();
export type CreateScheduledRefundPlanInput = z.infer<typeof CreateScheduledRefundPlanSchema>;

export const CancelRefundPlanSchema = z
  .object({
    tenantId: TenantIdSchema,
    expectedRevision: z.number().int().positive(),
    reason: z.string().trim().min(2).max(500),
    idempotencyKey: keySchema,
  })
  .strict();
export type CancelRefundPlanInput = z.infer<typeof CancelRefundPlanSchema>;

/** 952 P0-2：禁止客户端传入任意 asOf，服务端统一使用 PG clock_timestamp() */
export const ReplayRefundPlanSchema = z
  .object({
    tenantId: TenantIdSchema,
  })
  .strict();
export type ReplayRefundPlanInput = z.infer<typeof ReplayRefundPlanSchema>;
