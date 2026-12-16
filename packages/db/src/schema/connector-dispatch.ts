import { pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

export const connectorWriteDispatches = pgTable('connector_write_dispatches', {
  tenantId: text('tenant_id').notNull(),
  actionId: text('action_id').notNull(),
  holdId: text('hold_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, t => [primaryKey({ columns: [t.tenantId, t.actionId] })]);
