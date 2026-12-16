import { z } from 'zod';
import { OrderIdSchema, TenantIdSchema } from './ids.js';
import { SubscriptionRefundModeSchema } from './subscription.js';

const key = z.string().trim().min(4).max(128);
export const RefundQuoteRequestSchema = z.object({
  tenantId: TenantIdSchema, orderId: OrderIdSchema, idempotencyKey: key,
  refundMode: SubscriptionRefundModeSchema,
  targetLineItemIds: z.array(z.string().trim().min(1)).min(1).max(100).optional(),
}).strict();
export type RefundQuoteRequest = z.infer<typeof RefundQuoteRequestSchema>;

export const RefundConfirmationSchema = z.object({
  tenantId: TenantIdSchema, quoteId: z.string().uuid(), idempotencyKey: key,
  reason: z.string().trim().min(2).max(500),
  amountMicros: z.string().regex(/^[1-9]\d{0,15}$/).refine(v => Number.isSafeInteger(Number(v))),
}).strict();
export type RefundConfirmation = z.infer<typeof RefundConfirmationSchema>;

export interface SubscriptionRefundPreviewDto {
  readonly allowed: boolean;
  readonly maxRefundableMicros: string;
  readonly willRevokeEntitlements: boolean;
  readonly willRevokeCredits: boolean;
  readonly effectiveLineItemIds: readonly string[];
  readonly quoteId: string;
  readonly cutoff: string;
  readonly expiresAt: string;
}

export interface RefundQuoteEvidence {
  request: RefundQuoteRequest;
  result: SubscriptionRefundPreviewDto;
  accountVersion: number;
  subscriptionVersion: number | null;
  orderUpdatedAt: string;
}
