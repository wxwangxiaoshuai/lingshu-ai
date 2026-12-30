import { boolean, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import type {
  AuthSuspendStatus,
  ConnectorAuditStatus,
  ConnectorAuthMode,
  ConnectorAuthScope,
  ConnectorAuthType,
  ConnectorCapabilityCategory,
  ConnectorCredentialStatus,
  ConnectorOwnerScope,
  ConnectorStatus,
  ConnectorToolOverrideItem,
  ConnectorToolSnapshot,
  ConnectorTransportType,
  ConnectorVisibility,
} from '@lingshu/shared';

/** 1. 连接器定义主表（PLATFORM 行归属 PLATFORM_TENANT_ID，零物理外键） */
export const connectors = pgTable('connectors', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  ownerScope: text('owner_scope').$type<ConnectorOwnerScope>().notNull(),
  /** 连接器可见范围：MARKETPLACE 对商家可见；SYSTEM_INTERNAL 仅限平台内部服务端调度 */
  visibility: text('visibility').$type<ConnectorVisibility>().notNull().default('MARKETPLACE'),
  ownerUserId: text('owner_user_id'),
  /** 官方轻量连接器模板编码（基于官方模板实例化创建时非空） */
  templateCode: text('template_code'),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  icon: text('icon'),
  category: text('category').$type<ConnectorCapabilityCategory>().notNull().default('office_general'),
  transportType: text('transport_type').$type<ConnectorTransportType>().notNull(),
  endpointConfig: jsonb('endpoint_config').$type<Record<string, unknown>>().notNull().default({}),
  authScope: text('auth_scope').$type<ConnectorAuthScope>().notNull().default('NONE'),
  authType: text('auth_type').$type<ConnectorAuthType>().notNull().default('NONE'),
  authConfig: jsonb('auth_config').$type<Record<string, unknown>>().notNull().default({}),
  status: text('status').$type<ConnectorStatus>().notNull().default('ACTIVE'),
  toolsSnapshot: jsonb('tools_snapshot').$type<ConnectorToolSnapshot[]>().notNull().default([]),
  toolCount: integer('tool_count').notNull().default(0),
  toolsSyncedAt: timestamp('tools_synced_at', { withTimezone: true }),
  createdBy: text('created_by').notNull(),
  updatedBy: text('updated_by').notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 2. 租户/个人安装开关与工具治理覆写表（零物理外键） */
export const connectorInstallations = pgTable('connector_installations', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  connectorId: text('connector_id').notNull(),
  scopeType: text('scope_type').$type<'TENANT' | 'USER'>().notNull(),
  userId: text('user_id'),
  enabled: boolean('enabled').notNull().default(true),
  toolOverrides: jsonb('tool_overrides')
    .$type<Record<string, ConnectorToolOverrideItem>>()
    .notNull()
    .default({}),
  updatedBy: text('updated_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 3. 多租户四级加密凭证保险箱表（零物理外键） */
export const connectorCredentials = pgTable('connector_credentials', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  connectorId: text('connector_id').notNull(),
  authScope: text('auth_scope').$type<Exclude<ConnectorAuthScope, 'NONE'>>().notNull(),
  authType: text('auth_type').$type<Exclude<ConnectorAuthType, 'NONE'>>().notNull(),
  userId: text('user_id'),
  encryptedPayload: text('encrypted_payload').notNull(),
  keyVersion: text('key_version').notNull(),
  maskedHint: text('masked_hint').notNull(),
  grantedScopes: jsonb('granted_scopes').$type<string[]>().notNull().default([]),
  oauthClientId: text('oauth_client_id'),
  oauthTokenEndpoint: text('oauth_token_endpoint'),
  oauthResource: text('oauth_resource'),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  status: text('status').$type<ConnectorCredentialStatus>().notNull().default('ACTIVE'),
  createdBy: text('created_by').notNull(),
  updatedBy: text('updated_by').notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 4. OAuth 2.1 / 缺凭证挂起授权请求表（含无头任务站内待授权通知字段，零物理外键） */
export const connectorAuthRequests = pgTable('connector_auth_requests', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  userId: text('user_id').notNull(),
  sessionId: text('session_id').notNull(),
  runId: text('run_id').notNull(),
  turnId: text('turn_id'),
  agentCode: text('agent_code').notNull(),
  connectorId: text('connector_id').notNull(),
  connectorName: text('connector_name').notNull(),
  toolCallId: text('tool_call_id').notNull(),
  toolName: text('tool_name').notNull(),
  rawToolName: text('raw_tool_name').notNull(),
  toolArgs: jsonb('tool_args').$type<Record<string, unknown>>().notNull().default({}),
  checkpointRef: jsonb('checkpoint_ref').$type<Record<string, unknown> | null>(),
  authMode: text('auth_mode').$type<ConnectorAuthMode>().notNull(),
  requestedScopes: jsonb('requested_scopes').$type<string[]>().notNull().default([]),
  status: text('status').$type<AuthSuspendStatus>().notNull().default('PENDING'),
  isHeadless: boolean('is_headless').notNull().default(false),
  notificationTitle: text('notification_title'),
  notificationBody: text('notification_body'),
  notifiedAt: timestamp('notified_at', { withTimezone: true }),
  callbackIdempotencyKey: text('callback_idempotency_key'),
  errorMessage: text('error_message'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 5. 外部工具调用审计表（含脱敏截断出入参，满足排查与 NFR-02 零明文凭证泄漏，零物理外键） */
export const connectorInvocationAudits = pgTable('connector_invocation_audits', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  userId: text('user_id').notNull(),
  connectorId: text('connector_id').notNull(),
  sessionId: text('session_id'),
  runId: text('run_id'),
  toolCallId: text('tool_call_id'),
  traceId: text('trace_id').notNull(),
  rawToolName: text('raw_tool_name').notNull(),
  namespacedToolName: text('namespaced_tool_name').notNull(),
  transportType: text('transport_type').$type<ConnectorTransportType>().notNull(),
  isSandbox: boolean('is_sandbox').notNull().default(false),
  dryRun: boolean('dry_run').notNull().default(false),
  status: text('status').$type<ConnectorAuditStatus>().notNull(),
  durationMs: integer('duration_ms').notNull().default(0),
  responseBytes: integer('response_bytes').notNull().default(0),
  /** 经 redactAuditValue() 递归脱敏后的业务入参（不含认证头/凭证） */
  requestPayload: jsonb('request_payload').$type<Record<string, unknown> | null>(),
  /** 经 buildAuditedResponsePreview() 脱敏并截断至 ≤16KB 的响应摘要 */
  responsePreview: text('response_preview'),
  responseTruncated: boolean('response_truncated').notNull().default(false),
  meterKey: text('meter_key'),
  chargedPoints: integer('charged_points').notNull().default(0),
  /** 是否命中平台 24h 脱敏响应缓存（供管理端近 7 天命中率统计） */
  cacheHit: boolean('cache_hit').notNull().default(false),
  /** 预估上游采购成本（微元，整数，命中缓存为 0） */
  estimatedCostMicros: integer('estimated_cost_micros').notNull().default(0),
  errorCode: text('error_code'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
