import { boolean, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { RecoveryAction, RecoveryStatus } from '@lingshu/shared';

export const recoveryCases = pgTable('recovery_cases', {
  id: uuid('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  kind: text('kind').notNull(),
  objectId: text('object_id').notNull(),
  status: text('status').$type<RecoveryStatus>().notNull(),
  ownerId: text('owner_id').notNull(),
  firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
  lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }).notNull(),
  deadline: timestamp('deadline', { withTimezone: true }),
  round: integer('round').notNull(),
  revision: integer('revision').notNull(),
});

export const recoveryEvents = pgTable('recovery_events', {
  id: uuid('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  caseId: uuid('case_id').notNull(),
  round: integer('round').notNull(),
  revision: integer('revision').notNull(),
  action: text('action').$type<RecoveryAction>().notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  digest: text('digest').notNull(),
  actorId: text('actor_id'),
  evidenceRef: text('evidence_ref'),
  ownerId: text('owner_id').notNull(),
  status: text('status').$type<RecoveryStatus>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  notifyPending: boolean('notify_pending').notNull(),
});
