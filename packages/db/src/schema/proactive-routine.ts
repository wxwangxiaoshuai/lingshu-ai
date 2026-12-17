import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type {
  ProactiveBroadcastItemId,
  ProactiveBroadcastKind,
  ProactiveBriefProps,
  ProactiveQuietAlertBufferId,
  ProactiveQuietBufferStatus,
  ProactiveRoutineId,
  ProactiveRoutineRunId,
  RoutineKind,
  RoutineRecipientPolicy,
  RoutineRunStatus,
  RoutineRunTriggerMode,
  RoutineScheduleConfig,
  RoutineScope,
  RoutineStatus,
  RoutineThresholdConfig,
  RoutineType,
  StoreId,
  TenantId,
  UserId,
} from '@lingshu/shared';

/**
 * 1. 主动托管任务配置表（proactive_routines）
 * 全字符串列统一 text，严禁物理外键 DDL；按 tenant_id 隔离。
 */
export const proactiveRoutines = pgTable(
  'proactive_routines',
  {
    id: text('id').$type<ProactiveRoutineId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    scope: text('scope').$type<RoutineScope>().notNull(),
    storeId: text('store_id').$type<StoreId>(),
    ownerUserId: text('owner_user_id').$type<UserId>().notNull(),
    recipientPolicy: text('recipient_policy')
      .$type<RoutineRecipientPolicy>()
      .notNull()
      .default('CREATOR_ONLY'),
    kind: text('kind').$type<RoutineKind>().notNull(),
    routineType: text('routine_type').$type<RoutineType>().notNull(),
    name: text('name').notNull(),
    scheduleConfigJson: jsonb('schedule_config_json').$type<RoutineScheduleConfig>(),
    thresholdConfigJson: jsonb('threshold_config_json').$type<RoutineThresholdConfig>(),
    instructionText: text('instruction_text'),
    status: text('status').$type<RoutineStatus>().notNull().default('ACTIVE'),
    statusReason: text('status_reason'),
    consecutiveCreditSkips: integer('consecutive_credit_skips').notNull().default(0),
    consecutiveErrors: integer('consecutive_errors').notNull().default(0),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    lastRunStatus: text('last_run_status').$type<RoutineRunStatus>(),
    lastTriggeredAt: timestamp('last_triggered_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    index('idx_prtn_due_scan')
      .on(t.status, t.kind, t.nextRunAt)
      .where(sql`${t.deletedAt} IS NULL AND ${t.status} = 'ACTIVE'`),
    index('idx_prtn_tenant_scope')
      .on(t.tenantId, t.scope, t.storeId, t.ownerUserId)
      .where(sql`${t.deletedAt} IS NULL`),
    index('idx_prtn_tenant_owner')
      .on(t.tenantId, t.ownerUserId)
      .where(sql`${t.deletedAt} IS NULL`),
    index('idx_prtn_tenant_store')
      .on(t.tenantId, t.storeId)
      .where(sql`${t.deletedAt} IS NULL AND ${t.storeId} IS NOT NULL`),
  ],
);

/**
 * 2. 托管任务执行历史与幂等窗口表（proactive_routine_runs）
 */
export const proactiveRoutineRuns = pgTable(
  'proactive_routine_runs',
  {
    id: text('id').$type<ProactiveRoutineRunId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    routineId: text('routine_id').$type<ProactiveRoutineId>().notNull(),
    windowKey: text('window_key').notNull(),
    triggerMode: text('trigger_mode').$type<RoutineRunTriggerMode>().notNull(),
    status: text('status').$type<RoutineRunStatus>().notNull(),
    consumedPoints: integer('consumed_points').notNull().default(0),
    summaryText: text('summary_text'),
    errorMessage: text('error_message'),
    agentRunId: text('agent_run_id'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_prun_tenant_routine_window').on(t.tenantId, t.routineId, t.windowKey),
    index('idx_prun_tenant_routine_recent').on(t.tenantId, t.routineId, t.createdAt),
  ],
);

/**
 * 3. 纯净「管家播报」收件箱表（proactive_broadcast_items）
 * 按 (tenant_id, user_id) 物理隔离，无自由聊天输入。
 */
export const proactiveBroadcastItems = pgTable(
  'proactive_broadcast_items',
  {
    id: text('id').$type<ProactiveBroadcastItemId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    userId: text('user_id').$type<UserId>().notNull(),
    routineId: text('routine_id').$type<ProactiveRoutineId>(),
    runId: text('run_id').$type<ProactiveRoutineRunId>(),
    broadcastKind: text('broadcast_kind').$type<ProactiveBroadcastKind>().notNull(),
    title: text('title').notNull(),
    cardPayloadJson: jsonb('card_payload_json').$type<ProactiveBriefProps>().notNull(),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_pbc_tenant_user_feed').on(t.tenantId, t.userId, t.createdAt, t.id),
    index('idx_pbc_tenant_user_unread')
      .on(t.tenantId, t.userId)
      .where(sql`${t.readAt} IS NULL`),
  ],
);

/**
 * 4. 夜间静默异常暂存表（proactive_quiet_alert_buffers）
 */
export const proactiveQuietAlertBuffers = pgTable(
  'proactive_quiet_alert_buffers',
  {
    id: text('id').$type<ProactiveQuietAlertBufferId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    routineId: text('routine_id').$type<ProactiveRoutineId>().notNull(),
    routineType: text('routine_type').$type<RoutineType>().notNull(),
    scope: text('scope').$type<RoutineScope>().notNull(),
    storeId: text('store_id').$type<StoreId>(),
    recipientUserIdsJson: jsonb('recipient_user_ids_json').$type<UserId[]>().notNull(),
    firstTriggeredAt: timestamp('first_triggered_at', { withTimezone: true }).notNull(),
    lastReadingJson: jsonb('last_reading_json').$type<Record<string, unknown>>().notNull(),
    flushAfterAt: timestamp('flush_after_at', { withTimezone: true }).notNull(),
    status: text('status').$type<ProactiveQuietBufferStatus>().notNull().default('PENDING'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_pqbf_pending_flush')
      .on(t.status, t.flushAfterAt)
      .where(sql`${t.status} = 'PENDING'`),
    uniqueIndex('uq_pqbf_tenant_routine_pending')
      .on(t.tenantId, t.routineId)
      .where(sql`${t.status} = 'PENDING'`),
  ],
);

export type ProactiveRoutineRow = typeof proactiveRoutines.$inferSelect;
export type ProactiveRoutineRunRow = typeof proactiveRoutineRuns.$inferSelect;
export type ProactiveBroadcastItemRow = typeof proactiveBroadcastItems.$inferSelect;
export type ProactiveQuietAlertBufferRow = typeof proactiveQuietAlertBuffers.$inferSelect;
