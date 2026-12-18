import { bigint, boolean, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import type {
  AgentLedgerEntryKind,
  AgentLedgerEntryStatus,
  AgentThreadStatus,
  AgentTurnStatus,
  HandoffStatus,
  HandoffType,
  PendingSteerItem,
  ThreadIntakePolicy,
  ToolRecoveryPolicy,
  TurnInputSegment,
  UserRole,
  WaitKind,
} from '@lingshu/shared';

/** 8. Agent 对话分支与排队边界表（agent_threads，零物理外键） */
export const agentThreads = pgTable('agent_threads', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  sessionId: text('session_id').notNull(),
  parentThreadId: text('parent_thread_id'),
  delegationId: text('delegation_id'),
  depth: integer('depth').notNull().default(0),
  agentCode: text('agent_code').notNull().default('orchestrator'),
  presetVersion: integer('preset_version'),
  stateSchemaVersion: integer('state_schema_version').notNull().default(1),
  intakePolicyJson: jsonb('intake_policy_json').$type<ThreadIntakePolicy>().notNull(),
  activeTurnId: text('active_turn_id'),
  status: text('status').$type<AgentThreadStatus>().notNull().default('ACTIVE'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 9. Agent 持久受理任务、调度队列与租约锁表（agent_turns，零物理外键） */
export const agentTurns = pgTable('agent_turns', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  sessionId: text('session_id').notNull(),
  threadId: text('thread_id').notNull(),
  triggeredBy: text('triggered_by').notNull(),
  actorRole: text('actor_role').$type<UserRole>().notNull(),
  storeId: text('store_id'),
  traceId: text('trace_id').notNull(),
  clientRequestId: text('client_request_id').notNull(),
  queueOrder: bigint('queue_order', { mode: 'number' }).notNull(),
  scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull().defaultNow(),
  inputSegmentsJson: jsonb('input_segments_json').$type<TurnInputSegment[]>().notNull().default([]),
  coalesceSealed: boolean('coalesce_sealed').notNull().default(false),
  totalInputChars: integer('total_input_chars').notNull().default(0),
  executionOptionsJson: jsonb('execution_options_json').$type<Record<string, unknown>>().notNull().default({}),
  status: text('status').$type<AgentTurnStatus>().notNull().default('QUEUED'),
  leaseOwner: text('lease_owner'),
  leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
  leaseFencingToken: bigint('lease_fencing_token', { mode: 'number' }).notNull().default(0),
  retryCount: integer('retry_count').notNull().default(0),
  maxRetries: integer('max_retries').notNull().default(3),
  errorCode: text('error_code'),
  pendingSteersJson: jsonb('pending_steers_json').$type<PendingSteerItem[]>().notNull().default([]),
  pausedAt: timestamp('paused_at', { withTimezone: true }),
  cancelRequestedAt: timestamp('cancel_requested_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 10. Agent 不可变事实流 WAL 表（agent_events，零物理外键） */
export const agentEvents = pgTable('agent_events', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  sessionId: text('session_id').notNull(),
  seq: integer('seq').notNull(),
  threadId: text('thread_id').notNull(),
  turnId: text('turn_id'),
  runId: text('run_id'),
  eventType: text('event_type').notNull(),
  payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
  ignorable: boolean('ignorable').notNull().default(false),
  surfaceOpJson: jsonb('surface_op_json').$type<Record<string, unknown> | null>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 11. Agent 统一执行账本表（agent_ledger_entries，id 即对外 executionId，零物理外键） */
export const agentLedgerEntries = pgTable('agent_ledger_entries', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  sessionId: text('session_id').notNull(),
  threadId: text('thread_id').notNull(),
  turnId: text('turn_id').notNull(),
  originRunId: text('origin_run_id').notNull(),
  stepSeq: integer('step_seq').notNull(),
  entryKind: text('entry_kind').$type<AgentLedgerEntryKind>().notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  status: text('status').$type<AgentLedgerEntryStatus>().notNull().default('PLANNED'),
  recoveryPolicy: text('recovery_policy').$type<ToolRecoveryPolicy | null>(),
  billingHoldId: text('billing_hold_id'),
  toolCallId: text('tool_call_id'),
  toolName: text('tool_name'),
  waitKind: text('wait_kind').$type<WaitKind | null>(),
  signalKey: text('signal_key'),
  signalIdemKeysJson: jsonb('signal_idem_keys_json').$type<string[]>().notNull().default([]),
  deadlineAt: timestamp('deadline_at', { withTimezone: true }),
  inputHash: text('input_hash'),
  inputJson: jsonb('input_json').$type<Record<string, unknown> | null>(),
  resultJson: jsonb('result_json').$type<Record<string, unknown> | null>(),
  evidenceRefsJson: jsonb('evidence_refs_json').$type<Record<string, unknown> | null>(),
  appliedAtEventSeq: integer('applied_at_event_seq'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 12. Agent 结构化业务进度白板表（agent_thread_states，CAS revision，零物理外键） */
export const agentThreadStates = pgTable('agent_thread_states', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  threadId: text('thread_id').notNull(),
  namespace: text('namespace').notNull(),
  schemaVersion: integer('schema_version').notNull().default(1),
  revision: integer('revision').notNull().default(1),
  stateJson: jsonb('state_json').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 13. 跨会话 9 态防环业务事件交接表（agent_handoffs，零物理外键） */
export const agentHandoffs = pgTable('agent_handoffs', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  bizEntityType: text('biz_entity_type'),
  bizEntityId: text('biz_entity_id'),
  sourceSessionId: text('source_session_id'),
  sourceThreadId: text('source_thread_id'),
  sourceTurnId: text('source_turn_id'),
  targetSessionId: text('target_session_id'),
  targetThreadId: text('target_thread_id'),
  rootSessionId: text('root_session_id'),
  parentHandoffId: text('parent_handoff_id'),
  rootTraceId: text('root_trace_id').notNull(),
  handoffType: text('handoff_type').$type<HandoffType>().notNull(),
  status: text('status').$type<HandoffStatus>().notNull().default('CREATED'),
  hopCount: integer('hop_count').notNull().default(1),
  visitedAgentsJson: jsonb('visited_agents_json').$type<string[]>().notNull().default([]),
  fromAgentCode: text('from_agent_code').notNull(),
  toAgentCode: text('to_agent_code').notNull(),
  triggeredBy: text('triggered_by').notNull(),
  approvalId: text('approval_id'),
  idempotencyKey: text('idempotency_key').notNull(),
  packetJson: jsonb('packet_json').$type<Record<string, unknown>>().notNull().default({}),
  outcomeJson: jsonb('outcome_json').$type<Record<string, unknown> | null>(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type AgentThreadRow = typeof agentThreads.$inferSelect;
export type AgentTurnRow = typeof agentTurns.$inferSelect;
export type AgentEventRow = typeof agentEvents.$inferSelect;
export type AgentLedgerEntryRow = typeof agentLedgerEntries.$inferSelect;
export type AgentThreadStateRow = typeof agentThreadStates.$inferSelect;
export type AgentHandoffRow = typeof agentHandoffs.$inferSelect;
