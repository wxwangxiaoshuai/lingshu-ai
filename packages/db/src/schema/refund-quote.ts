import { jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import type { RefundQuoteEvidence } from '@lingshu/shared';

export const refundQuotes = pgTable('subscription_refund_quotes', {
  id: uuid('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  orderId: text('order_id').notNull(),
  operatorId: text('operator_id').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  evidence: jsonb('evidence').$type<RefundQuoteEvidence>().notNull(),
  acceptedKey: text('accepted_key'),
});
