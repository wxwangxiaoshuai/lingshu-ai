import type { SkillPreparation } from '@lingshu/shared';
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type {
  AgentAbortTiming,
  AgentConnectorPolicy,
  AgentInteractionMode,
  AgentKbPolicy,
  AgentOutputComplianceMode,
  AgentPresetStatus,
  AgentPresetVersionStatus,
  AgentRoleCategory,
  AgentRunStatus,
  AgentSessionStatus,
  AgentSessionTitleSource,
  AgentSessionVisibility,
  AgentSkillScope,
  AgentSpawnSource,
  AgentThinkingMode,
  AgentTurnEndReason,
  AgentWorkspaceEntry,
  HarnessRunPolicyInput,
  HitlApprovalStatus,
  HitlLevel,
  PermissionCode,
  PresetTestSnapshotDto,
  SkillCategory,
  TenantAgentMemoryCategory,
  TenantAgentMemoryScope,
  TenantAgentMemorySourceType,
  UserRole,
} from '@lingshu/shared';

/** 会话级已付费临时雇佣员工记录项 */
export interface TempHiredAgentRecord {
  readonly agentCode: string;
  readonly approvalId: string;
  readonly grantedAt: string;
}

/** 门店级渐进授权状态 JSONB 结构 */
export interface ProgressiveTrustState {
  readonly consecutiveApprovedCount: number;
  readonly upgradedToAuto: boolean;
  readonly upgradedBy?: string | null;
  readonly upgradedAt?: string | null;
  readonly updatedAt: string;
}

/** 1. Agent 会话主表（预埋 W2-6 谱系字段与 W2-5b 代际版本/临时雇佣清单，零物理外键） */
export const agentSessions = pgTable('agent_sessions', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  createdBy: text('created_by').notNull(),
  agentCode: text('agent_code').notNull().default('orchestrator'),
  presetVersion: integer('preset_version'),
  presetConfigRevision: integer('preset_config_revision'),
  presetSnapshotJson: jsonb('preset_snapshot_json').$type<PresetTestSnapshotDto | null>(),
  tempHiredAgents: jsonb('temp_hired_agents').$type<TempHiredAgentRecord[]>().notNull().default([]),
  title: text('title').notNull(),
  titleSource: text('title_source').$type<AgentSessionTitleSource>().notNull().default('TRUNCATED'),
  status: text('status').$type<AgentSessionStatus>().notNull().default('ACTIVE'),
  visibilityScope: text('visibility_scope').$type<AgentSessionVisibility>().notNull().default('PRIVATE'),
  spawnSource: text('spawn_source').$type<AgentSpawnSource>().notNull().default('USER_CHAT'),
  parentSessionId: text('parent_session_id'),
  rootSessionId: text('root_session_id'),
  rootTraceId: text('root_trace_id'),
  handoffId: text('handoff_id'),
  leadId: text('lead_id'),
  inheritedEventCount: integer('inherited_event_count').notNull().default(0),
  eventCount: integer('event_count').notNull().default(0),
  lastEventSeq: integer('last_event_seq').notNull().default(0),
  coldArchiveFileId: text('cold_archive_file_id'),
  coldArchivedSeq: integer('cold_archived_seq').notNull().default(0),
  lastRunId: text('last_run_id'),
  lastActiveAt: timestamp('last_active_at', { withTimezone: true }).notNull().defaultNow(),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 2. Agent 单轮执行与 4 维观测主表（含 preset_version 冗余与 Resume 溯源，零物理外键） */
export const agentRuns = pgTable('agent_runs', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  sessionId: text('session_id').notNull(),
  threadId: text('thread_id').notNull(),
  turnId: text('turn_id').notNull(),
  storeId: text('store_id'),
  triggeredBy: text('triggered_by').notNull(),
  traceId: text('trace_id').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  agentCode: text('agent_code').notNull(),
  presetVersion: integer('preset_version'),
  resumedFromApprovalId: text('resumed_from_approval_id'),
  resumedFromAuthRequestId: text('resumed_from_auth_request_id'),
  status: text('status').$type<AgentRunStatus>().notNull().default('RUNNING'),
  turnEndReason: text('turn_end_reason').$type<AgentTurnEndReason>(),
  abortTiming: text('abort_timing').$type<AgentAbortTiming>(),
  clientDisconnected: boolean('client_disconnected').notNull().default(false),
  thinkingMode: text('thinking_mode').$type<AgentThinkingMode>().notNull().default('AUTO'),
  outputComplianceMode: text('output_compliance_mode')
    .$type<AgentOutputComplianceMode>()
    .notNull()
    .default('POST_AUDIT_ANNOTATE'),
  coalescedMessageCount: integer('coalesced_message_count').notNull().default(1),
  stepCount: integer('step_count').notNull().default(0),
  maxSteps: integer('max_steps').notNull(),
  maxRunCredits: integer('max_run_credits').notNull(),
  ttftMs: integer('ttft_ms'),
  firstStepMs: integer('first_step_ms'),
  totalDurationMs: integer('total_duration_ms'),
  toolCallCount: integer('tool_call_count').notNull().default(0),
  toolSuccessCount: integer('tool_success_count').notNull().default(0),
  toolErrorCount: integer('tool_error_count').notNull().default(0),
  toolTotalMs: integer('tool_total_ms').notNull().default(0),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  cacheHitTokens: integer('cache_hit_tokens').notNull().default(0),
  cacheHitRateBps: integer('cache_hit_rate_bps').notNull().default(0),
  consumedCredits: integer('consumed_credits').notNull().default(0),
  wastedCredits: integer('wasted_credits').notNull().default(0),
  wastedCreditRatioBps: integer('wasted_credit_ratio_bps').notNull().default(0),
  errorCode: text('error_code'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 3. 分级 HITL 人工审批表（跨无状态实例挂起/恢复、行内改稿 diff 与双审计，零物理外键） */
export const hitlApprovals = pgTable('hitl_approvals', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  sessionId: text('session_id').notNull(),
  runId: text('run_id').notNull(),
  turnId: text('turn_id'),
  agentCode: text('agent_code').notNull(),
  actionType: text('action_type').notNull(),
  toolName: text('tool_name').notNull(),
  toolCallId: text('tool_call_id').notNull(),
  level: text('level').$type<Exclude<HitlLevel, 'L1_AUTO'>>().notNull(),
  requiredPermission: text('required_permission').$type<PermissionCode>().notNull(),
  title: text('title').notNull(),
  summary: text('summary').notNull(),
  status: text('status').$type<HitlApprovalStatus>().notNull().default('PENDING'),
  originalArgs: jsonb('original_args').$type<Record<string, unknown>>().notNull().default({}),
  editedArgs: jsonb('edited_args').$type<Record<string, unknown> | null>(),
  editDiff: jsonb('edit_diff').$type<Record<string, unknown> | null>(),
  editDistanceBps: integer('edit_distance_bps'),
  checkpointRef: jsonb('checkpoint_ref').$type<Record<string, unknown> | null>(),
  requestedBy: text('requested_by').notNull(),
  decidedBy: text('decided_by'),
  decidedByRole: text('decided_by_role').$type<UserRole>(),
  decisionReason: text('decision_reason'),
  decisionIdempotencyKey: text('decision_idempotency_key'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 4. 平台数字员工 Preset 主表（纯粹底层能力资产，零商业化字段） */
export const agentPresets = pgTable('agent_presets', {
  id: text('id').primaryKey(),
  agentCode: text('agent_code').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  icon: text('icon'),
  category: text('category').$type<AgentRoleCategory>().notNull().default('CONTENT_GROWTH'),
  isOfficial: boolean('is_official').notNull().default(false),
  isProtected: boolean('is_protected').notNull().default(false),
  status: text('status').$type<AgentPresetStatus>().notNull().default('ACTIVE'),
  publishedVersion: integer('published_version'),
  maxAllocatedVersion: integer('max_allocated_version').notNull().default(0),
  canaryVersion: integer('canary_version'),
  canaryPercent: integer('canary_percent').notNull().default(0),
  canaryTenantIds: jsonb('canary_tenant_ids').$type<string[]>().notNull().default([]),
  interactionMode: text('interaction_mode')
    .$type<AgentInteractionMode>()
    .notNull()
    .default('orchestrator_delegated'),
  delegationPrompt: text('delegation_prompt'),
  workspaceEntry: jsonb('workspace_entry').$type<AgentWorkspaceEntry | null>(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 5. 平台数字员工 Preset 版本快照表（草稿/发布/单灰度/回滚，零物理外键） */
export const agentPresetVersions = pgTable('agent_preset_versions', {
  id: text('id').primaryKey(),
  presetId: text('preset_id').notNull(),
  agentCode: text('agent_code').notNull(),
  version: integer('version').notNull(),
  status: text('status').$type<AgentPresetVersionStatus>().notNull().default('DRAFT'),
  systemPrompt: text('system_prompt').notNull(),
  modelProfileKey: text('model_profile_key').notNull().default('chat.standard'),
  allowedTools: jsonb('allowed_tools').$type<string[]>().notNull().default([]),
  featuredSkillCodes: jsonb('featured_skill_codes').$type<string[] | null>(),
  connectorPolicy: jsonb('connector_policy')
    .$type<AgentConnectorPolicy>()
    .notNull()
    .default({ mode: 'ALL', allowedCategories: [], allowedConnectorIds: [] }),
  kbPolicy: jsonb('kb_policy')
    .$type<AgentKbPolicy>()
    .notNull()
    .default({ mode: 'ALL', recommendedBizScopes: [], recommendedPlatformKbIds: [] }),
  delegateTargetCodes: jsonb('delegate_target_codes').$type<string[] | null>(),
  handoffTargetCodes: jsonb('handoff_target_codes').$type<string[] | null>(),
  boundSkillCodes: jsonb('bound_skill_codes').$type<string[] | null>(),
  harnessPolicy: jsonb('harness_policy').$type<HarnessRunPolicyInput>().notNull().default({}),
  hitlActionOverrides: jsonb('hitl_action_overrides').$type<Record<string, HitlLevel>>().notNull().default({}),
  changeNote: text('change_note').notNull().default(''),
  lastTestedAt: timestamp('last_tested_at', { withTimezone: true }),
  configRevision: integer('config_revision').notNull().default(1),
  createIdempotencyKey: text('create_idempotency_key'),
  createdBy: text('created_by').notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 6. 三层 Skill Plane 主表（PLATFORM/INDUSTRY 统一归属 PLATFORM_TENANT_ID + FORCE RLS） */
export const agentSkills = pgTable('agent_skills', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  icon: text('icon'),
  skillCode: text('skill_code').notNull(),
  scope: text('scope').$type<AgentSkillScope>().notNull(),
  category: text('category').$type<SkillCategory>().notNull().default('general'),
  industryCode: text('industry_code'),
  title: text('title').notNull(),
  summary: text('summary').notNull(),
  content: text('content').notNull(),
  preparation: jsonb('preparation').$type<SkillPreparation>(),
  sampleOutputTitle: text('sample_output_title'),
  sampleOutputContent: text('sample_output_content'),
  starterPrompt: text('starter_prompt'),
  requiredConnectors: jsonb('required_connectors').$type<string[]>().notNull().default([]),
  requiredTools: jsonb('required_tools').$type<string[]>().notNull().default([]),
  requiredSystemPacks: jsonb('required_system_packs').$type<string[]>().notNull().default([]),
  targetAgentCodes: jsonb('target_agent_codes').$type<string[]>().notNull().default([]),
  locked: boolean('locked').notNull().default(false),
  enabled: boolean('enabled').notNull().default(true),
  createdBy: text('created_by').notNull(),
  updatedBy: text('updated_by').notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 7. L3 租户偏好记忆与渐进授权状态主表（TENANT / STORE / USER 三作用域 + FORCE RLS） */
export const tenantAgentMemories = pgTable('tenant_agent_memories', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  ownerUserId: text('owner_user_id'),
  scope: text('scope').$type<TenantAgentMemoryScope>().notNull(),
  category: text('category').$type<TenantAgentMemoryCategory>().notNull(),
  agentCode: text('agent_code'),
  memoryKey: text('memory_key').notNull(),
  content: text('content').notNull(),
  weight: integer('weight').notNull().default(100),
  trustState: jsonb('trust_state').$type<ProgressiveTrustState | null>(),
  sourceType: text('source_type').$type<TenantAgentMemorySourceType>().notNull().default('MANUAL'),
  sourceRefId: text('source_ref_id'),
  enabled: boolean('enabled').notNull().default(true),
  createdBy: text('created_by').notNull(),
  updatedBy: text('updated_by').notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 8. 租户级数字员工能力绑定表（KB 精准绑定、门店私有技能归属与置顶 + FORCE RLS，零物理外键） */
export const tenantAgentBindings = pgTable(
  'tenant_agent_bindings',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    agentCode: text('agent_code').notNull(),
    boundKbIds: jsonb('bound_kb_ids').$type<string[]>().notNull().default([]),
    /** 专项员工外部工具三态绑定：null=跟随岗位默认推荐，[]=明确禁用，非空=显式列表 */
    boundConnectorIds: jsonb('bound_connector_ids').$type<string[] | null>().default(null),
    assignedSkillCodes: jsonb('assigned_skill_codes').$type<string[]>().notNull().default([]),
    pinnedSkillCodes: jsonb('pinned_skill_codes').$type<string[]>().notNull().default([]),
    updatedBy: text('updated_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('ux_tenant_agent_bindings_tenant_agent').on(table.tenantId, table.agentCode),
    index('idx_tenant_agent_bindings_tenant').on(table.tenantId),
  ],
);

export * from './agent-durable.js';
