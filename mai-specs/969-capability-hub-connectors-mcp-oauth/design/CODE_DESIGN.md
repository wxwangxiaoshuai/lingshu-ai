# 969 能力层底座 — 供评审代码设计附录（CODE_DESIGN）

> 所属方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 状态：设计示意（尚未写入生产源码、未执行编译/测试）
> 说明：本附录仅展开高风险核心契约、表结构、不变量校验与关键并发分支，外围路由样板与基础 CRUD 省略。

---

## 1. `packages/shared` 新增与变更契约

### 1.1 `packages/shared/src/capability.ts`（拟新增）

```ts
import { z } from 'zod';

export const CONNECTOR_OWNER_SCOPES = ['PLATFORM', 'TENANT', 'USER'] as const;
export type ConnectorOwnerScope = (typeof CONNECTOR_OWNER_SCOPES)[number];

/** 云端严禁 stdio（BR-05），DESKTOP_BRIDGE 本期仅预留不可创建 */
export const CONNECTOR_TRANSPORT_TYPES = [
  'NATIVE',
  'MCP_STREAMABLE_HTTP',
  'MCP_SSE',
  'HTTP_BRIDGE',
  'DESKTOP_BRIDGE',
] as const;
export type ConnectorTransportType = (typeof CONNECTOR_TRANSPORT_TYPES)[number];

/** 认证归属作用域与认证协议正交解耦（BR-03） */
export const CONNECTOR_AUTH_SCOPES = [
  'NONE',
  'PLATFORM_SHARED',
  'TENANT_SHARED',
  'USER_PERSONAL',
] as const;
export type ConnectorAuthScope = (typeof CONNECTOR_AUTH_SCOPES)[number];

export const CONNECTOR_AUTH_TYPES = [
  'NONE',
  'API_KEY',
  'BEARER',
  'BASIC',
  'OAUTH_2_1',
] as const;
export type ConnectorAuthType = (typeof CONNECTOR_AUTH_TYPES)[number];

export const TOOL_INFERENCE_SOURCES = [
  'PROTOCOL_ANNOTATION',
  'SEMANTIC_HEURISTIC',
  'CONSERVATIVE_DEFAULT',
  'USER_OVERRIDE',
] as const;
export type ToolInferenceSource = (typeof TOOL_INFERENCE_SOURCES)[number];

export const AUTH_SUSPEND_STATUSES = ['PENDING', 'AUTHORIZED', 'DENIED', 'EXPIRED'] as const;
export type AuthSuspendStatus = (typeof AUTH_SUSPEND_STATUSES)[number];

/** 校验 ownerScope / authScope / authType 正交组合不变量（BR-01, BR-03） */
export function validateConnectorAuthCombination(input: {
  readonly ownerScope: ConnectorOwnerScope;
  readonly authScope: ConnectorAuthScope;
  readonly authType: ConnectorAuthType;
}): string | null {
  if (input.authScope === 'NONE' && input.authType !== 'NONE') {
    return 'authScope 为 NONE 时，authType 必须为 NONE';
  }
  if (input.authScope !== 'NONE' && input.authType === 'NONE') {
    return '非 NONE 认证作用域必须指定具体 authType';
  }
  if (input.ownerScope === 'USER' && !['NONE', 'USER_PERSONAL'].includes(input.authScope)) {
    return '个人私有连接器仅允许 NONE 或 USER_PERSONAL 认证作用域';
  }
  if (input.ownerScope === 'TENANT' && input.authScope === 'PLATFORM_SHARED') {
    return '租户连接器不允许使用 PLATFORM_SHARED 凭证作用域';
  }
  return null;
}
```

### 1.2 `packages/shared/src/a2ui-catalog.ts`（拟增量修改）

```ts
// A2UI_BUSINESS_COMPONENTS 新增 'connector_auth'（server_only，严禁 LLM 生成）
connector_auth: z
  .object({
    authRequestId: z.string().startsWith('cauth_'),
    connectorId: z.string().startsWith('conn_'),
    connectorName: z.string().min(1),
    connectorIcon: z.string().optional(),
    authMode: z.enum(['OAUTH_2_1', 'STEP_UP_SCOPE', 'API_KEY_REQUIRED']),
    canConfigureInPlace: z.boolean(),
    requestedScopes: z.array(z.string()).max(30),
    status: z.enum(['PENDING', 'AUTHORIZED', 'EXPIRED', 'DENIED']),
    expiresAt: z.string().datetime(),
    summary: z.string().min(1),
  })
  .strict(),

// hitl_approval 增量可选字段（仅 L2 且当前用户具覆写权限时为 true，L3 恒为 false）
// allowAutoApproveOverride: z.boolean().optional(),
```

> **审查问题 Q1**：`connector_auth` 严禁在 Props 中携带外部 `authorizeUrl`，用户点击主按钮时由前端凭 `authRequestId` 调 BFF 实时生成一次性 `state + PKCE` 跳转链接，杜绝 URL 伪造与模型注入。

---

## 2. `packages/db/src/schema/capability.ts`（拟新增，零物理外键）

```ts
import { boolean, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import type {
  AuthSuspendStatus,
  ConnectorAuthScope,
  ConnectorAuthType,
  ConnectorOwnerScope,
  ConnectorTransportType,
  HitlLevel,
  ToolInferenceSource,
} from '@lingshu/shared';

export interface ConnectorToolSnapshot {
  readonly rawToolName: string;
  readonly namespacedToolName: string;
  readonly displayName: string;
  readonly description: string;
  readonly inputJsonSchema: Record<string, unknown>;
  readonly isWriteExternal: boolean;
  readonly hitlLevel: HitlLevel;
  readonly inferenceSource: ToolInferenceSource;
  /** 仅 PLATFORM 连接器可绑定 985 FLAT_UNIT meterKey，自定义连接器恒为 null */
  readonly meterKey: string | null;
  readonly annotations?: {
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
    readonly idempotentHint?: boolean;
  };
  readonly httpSpec?: {
    readonly method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    readonly urlTemplate: string;
    readonly headers?: Record<string, string>;
    readonly jsonPathFilter?: string;
    readonly timeoutMs?: number;
  };
}

export interface ConnectorToolOverrideItem {
  /** 仅允许 L1_AUTO / L2_INLINE_CONFIRM；严禁覆写 L3_STRONG_APPROVAL */
  readonly hitlLevel?: 'L1_AUTO' | 'L2_INLINE_CONFIRM';
  readonly enabled?: boolean;
  readonly updatedBy: string;
  readonly updatedAt: string;
}

/** 1. 连接器定义主表（PLATFORM 行归属 PLATFORM_TENANT_ID，零物理外键） */
export const connectors = pgTable('connectors', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  ownerScope: text('owner_scope').$type<ConnectorOwnerScope>().notNull(),
  ownerUserId: text('owner_user_id'),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  icon: text('icon'),
  category: text('category').notNull().default('GENERAL'),
  transportType: text('transport_type').$type<ConnectorTransportType>().notNull(),
  endpointConfig: jsonb('endpoint_config').$type<Record<string, unknown>>().notNull().default({}),
  authScope: text('auth_scope').$type<ConnectorAuthScope>().notNull().default('NONE'),
  authType: text('auth_type').$type<ConnectorAuthType>().notNull().default('NONE'),
  authConfig: jsonb('auth_config').$type<Record<string, unknown>>().notNull().default({}),
  status: text('status').$type<'ACTIVE' | 'DISABLED' | 'SUSPENDED_BY_PLATFORM'>().notNull().default('ACTIVE'),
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
  toolOverrides: jsonb('tool_overrides').$type<Record<string, ConnectorToolOverrideItem>>().notNull().default({}),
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
  status: text('status').$type<'ACTIVE' | 'REVOKED' | 'EXPIRED'>().notNull().default('ACTIVE'),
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
  resumeRunId: text('resume_run_id'),
  agentCode: text('agent_code').notNull(),
  connectorId: text('connector_id').notNull(),
  connectorName: text('connector_name').notNull(),
  toolCallId: text('tool_call_id').notNull(),
  toolName: text('tool_name').notNull(),
  rawToolName: text('raw_tool_name').notNull(),
  toolArgs: jsonb('tool_args').$type<Record<string, unknown>>().notNull().default({}),
  checkpointRef: jsonb('checkpoint_ref').$type<Record<string, unknown> | null>(),
  authMode: text('auth_mode').$type<'OAUTH_2_1' | 'STEP_UP_SCOPE' | 'API_KEY_REQUIRED'>().notNull(),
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
  status: text('status')
    .$type<'SUCCESS' | 'FAILED' | 'TIMEOUT' | 'CIRCUIT_OPEN' | 'AUTH_SUSPENDED' | 'QUOTA_BLOCKED' | 'SSRF_BLOCKED'>()
    .notNull(),
  durationMs: integer('duration_ms').notNull().default(0),
  responseBytes: integer('response_bytes').notNull().default(0),
  /** 经 redactAuditPayload() 递归脱敏后的业务入参（不含认证头/凭证） */
  requestPayload: jsonb('request_payload').$type<Record<string, unknown> | null>(),
  /** 经 redactAuditPayload() 脱敏并截断至 ≤16KB 的响应摘要 */
  responsePreview: text('response_preview'),
  responseTruncated: boolean('response_truncated').notNull().default(false),
  meterKey: text('meter_key'),
  chargedPoints: integer('charged_points').notNull().default(0),
  errorCode: text('error_code'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
```

---

## 3. `@lingshu/capability-hub` 核心纯函数（零 I/O）

### 3.1 跨连接器工具唯一命名空间（`domain/namespace.ts`，BR-13）

```ts
import { createHash } from 'node:crypto';

/** 构造满足 ^[a-zA-Z0-9_-]{1,64}$ 的跨连接器全局唯一工具名 */
export function buildNamespacedToolName(
  connectorId: string,
  connectorSlug: string,
  rawToolName: string,
): string {
  const safeSlug = connectorSlug.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 14) || 'ext';
  const shortHash = createHash('sha256').update(connectorId).digest('hex').slice(0, 4);
  const safeTool = rawToolName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const prefix = `conn_${safeSlug}_${shortHash}__`;
  const maxToolLen = 64 - prefix.length;
  if (safeTool.length <= maxToolLen) {
    return `${prefix}${safeTool}`;
  }
  const toolHash = createHash('sha256').update(rawToolName).digest('hex').slice(0, 6);
  return `${prefix}${safeTool.slice(0, maxToolLen - 7)}_${toolHash}`;
}
```

### 3.2 三层读/写推断与 L3 禁降级覆写（`domain/inference.ts`，BR-06）

```ts
import type { HitlLevel, ToolInferenceSource } from '@lingshu/shared';

const READ_PREFIX_RE = /^(get|list|search|query|find|fetch|read|lookup|check|describe|count)[_-]/i;
const READ_PATH_RE = /\/(search|query|list|lookup|get)(\/|$)/i;
const WRITE_KEYWORD_RE = /(create|update|delete|remove|cancel|submit|send|pay|refund|modify|edit|drop|write|publish)/i;

export interface InferredGovernance {
  readonly isWriteExternal: boolean;
  readonly hitlLevel: HitlLevel;
  readonly inferenceSource: ToolInferenceSource;
}

export function inferToolGovernance(input: {
  readonly rawToolName: string;
  readonly httpMethod?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly httpPath?: string;
  readonly mcpAnnotations?: { readonly readOnlyHint?: boolean; readonly destructiveHint?: boolean };
  readonly baseHitlLevel?: HitlLevel;
  readonly overrideLevel?: 'L1_AUTO' | 'L2_INLINE_CONFIRM';
}): InferredGovernance {
  // 红线：L3 强审批工具严禁通过覆写降级
  if (input.baseHitlLevel === 'L3_STRONG_APPROVAL') {
    return { isWriteExternal: true, hitlLevel: 'L3_STRONG_APPROVAL', inferenceSource: 'PROTOCOL_ANNOTATION' };
  }
  if (input.overrideLevel) {
    return {
      isWriteExternal: input.overrideLevel !== 'L1_AUTO',
      hitlLevel: input.overrideLevel,
      inferenceSource: 'USER_OVERRIDE',
    };
  }
  // 1. 协议原生信号
  if (input.mcpAnnotations?.destructiveHint === true || input.mcpAnnotations?.readOnlyHint === false) {
    return { isWriteExternal: true, hitlLevel: 'L2_INLINE_CONFIRM', inferenceSource: 'PROTOCOL_ANNOTATION' };
  }
  if (input.mcpAnnotations?.readOnlyHint === true) {
    return { isWriteExternal: false, hitlLevel: 'L1_AUTO', inferenceSource: 'PROTOCOL_ANNOTATION' };
  }
  if (input.httpMethod === 'GET' || input.httpMethod === 'HEAD') {
    return { isWriteExternal: false, hitlLevel: 'L1_AUTO', inferenceSource: 'PROTOCOL_ANNOTATION' };
  }
  if (input.httpMethod && ['PUT', 'PATCH', 'DELETE'].includes(input.httpMethod)) {
    return { isWriteExternal: true, hitlLevel: 'L2_INLINE_CONFIRM', inferenceSource: 'PROTOCOL_ANNOTATION' };
  }
  // 2. 语义关键词推断（仅无注解 MCP 或 HTTP POST）
  const looksRead =
    READ_PREFIX_RE.test(input.rawToolName) || (input.httpPath ? READ_PATH_RE.test(input.httpPath) : false);
  const hasWriteWord =
    WRITE_KEYWORD_RE.test(input.rawToolName) || (input.httpPath ? WRITE_KEYWORD_RE.test(input.httpPath) : false);
  if (looksRead && !hasWriteWord) {
    return { isWriteExternal: false, hitlLevel: 'L1_AUTO', inferenceSource: 'SEMANTIC_HEURISTIC' };
  }
  // 3. 安全保守兜底
  return { isWriteExternal: true, hitlLevel: 'L2_INLINE_CONFIRM', inferenceSource: 'CONSERVATIVE_DEFAULT' };
}
```

### 3.3 外部工具 JSON Schema 归一化与轻量校验（`domain/json-schema-normalizer.ts`，D7 / P0-2）

```ts
/** 归一化远端 MCP/OpenAPI JSON Schema，确保满足大模型工具调用顶层 object 约束（防 400） */
export function normalizeToolJsonSchema(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { type: 'object', properties: {} };
  }
  const src = { ...(raw as Record<string, unknown>) };
  if (src.type !== 'object') src.type = 'object';
  if (!src.properties || typeof src.properties !== 'object' || Array.isArray(src.properties)) {
    src.properties = {};
  }
  return src;
}

/** 轻量 JSON Schema 校验器（供 ToolPlane 步骤 ③ 与 HITL 改稿校验动态连接器工具入参） */
export function validateArgsAgainstJsonSchema(
  schema: Record<string, unknown>,
  rawArgs: unknown,
): { readonly ok: true; readonly data: Record<string, unknown> } | { readonly ok: false; readonly issues: string[] } {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return { ok: false, issues: ['工具入参必须为 JSON 对象'] };
  }
  const args = rawArgs as Record<string, unknown>;
  const issues: string[] = [];
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  for (const key of required) {
    if (args[key] === undefined || args[key] === null) issues.push(`缺少必填参数 ${key}`);
  }
  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  for (const [key, val] of Object.entries(args)) {
    const propSchema = props[key];
    if (!propSchema || val === undefined || val === null) continue;
    const expected = propSchema.type;
    if (expected === 'string' && typeof val !== 'string') issues.push(`参数 ${key} 必须为 string`);
    if (expected === 'number' && typeof val !== 'number') issues.push(`参数 ${key} 必须为 number`);
    if (expected === 'integer' && (!Number.isInteger(val))) issues.push(`参数 ${key} 必须为 integer`);
    if (expected === 'boolean' && typeof val !== 'boolean') issues.push(`参数 ${key} 必须为 boolean`);
    if (expected === 'array' && !Array.isArray(val)) issues.push(`参数 ${key} 必须为 array`);
    if (expected === 'object' && (typeof val !== 'object' || Array.isArray(val))) issues.push(`参数 ${key} 必须为 object`);
    if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(val)) {
      issues.push(`参数 ${key} 必须为允许枚举值之一`);
    }
  }
  return issues.length === 0 ? { ok: true, data: args } : { ok: false, issues };
}
```

### 3.4 审计出入参递归脱敏与截断（`domain/audit-redactor.ts`，NFR-02 / P1-5）

```ts
const SENSITIVE_KEY_RE = /(password|passwd|secret|token|apikey|api_key|authorization|cookie|credential|private_key|idcard|id_card|mobile|phone)/i;
const MAX_RESPONSE_PREVIEW_BYTES = 16 * 1024;

export function redactAuditValue(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactAuditValue(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : redactAuditValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function buildAuditedResponsePreview(rawText: string): {
  readonly responsePreview: string;
  readonly responseTruncated: boolean;
} {
  let sanitized = rawText;
  try {
    sanitized = JSON.stringify(redactAuditValue(JSON.parse(rawText)));
  } catch {
    // 非 JSON 文本直接截断，仍做 Bearer Token 特征脱敏
    sanitized = rawText.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]');
  }
  const buf = Buffer.from(sanitized, 'utf8');
  if (buf.byteLength <= MAX_RESPONSE_PREVIEW_BYTES) {
    return { responsePreview: sanitized, responseTruncated: false };
  }
  return {
    responsePreview: buf.subarray(0, MAX_RESPONSE_PREVIEW_BYTES).toString('utf8'),
    responseTruncated: true,
  };
}
```

---

## 4. Auth Resume 与 10 步 `ToolPlane` 核心骨架

### 4.1 窄 Port 定义（`packages/agent-runtime/src/ports/extension-ports.ts`，拟升级）

```ts
export interface ToolQuotaPreCheckResult {
  readonly allowed: boolean;
  readonly requiredPoints: number;
  readonly availablePoints: number;
  readonly a2uiCard?: A2UIV1Message; // 复用 credit_insufficient
  readonly message?: string;
}

export interface ToolBillingGatePort {
  preCheckQuota(input: {
    readonly ctx: TenantContext;
    readonly meterKey: string;
    readonly toolDisplayName: string;
    readonly remainingRunCredits: number;
  }): Promise<ToolQuotaPreCheckResult>;

  holdCredits(input: {
    readonly ctx: TenantContext;
    readonly meterKey: string;
    readonly idempotencyKey: string; // tool:{runId}:{toolCallId}
    readonly connectorId: string;
    readonly rawToolName: string;
    readonly toolName: string;
  }): Promise<
    | { readonly ok: true; readonly holdId: string; readonly estimatedPoints: number }
    | { readonly ok: false; readonly requiredPoints: number; readonly availablePoints: number; readonly a2uiCard: A2UIV1Message }
  >;

  commitHold(ctx: TenantContext, input: { readonly holdId: string; readonly idempotencyKey: string }): Promise<{ readonly chargedPoints: number }>;
  releaseHold(
    ctx: TenantContext,
    input: { readonly holdId: string; readonly idempotencyKey: string; readonly reason: string; readonly forceCancel?: boolean },
  ): Promise<void>;
}

/** 透传给 HitlGatePort 的动态连接器治理契约（P0-1：解决动态工具绕过静态 Registry 审批问题） */
export interface DynamicToolGovernanceSnapshot {
  readonly connectorId: string;
  readonly rawToolName: string;
  readonly ownerScope: 'PLATFORM' | 'TENANT' | 'USER';
  readonly authScope: 'NONE' | 'PLATFORM_SHARED' | 'TENANT_SHARED' | 'USER_PERSONAL';
  readonly hitlLevel: HitlLevel;
  readonly isWriteExternal: boolean;
  readonly requiredPermission?: PermissionCode;
  readonly meterKey?: string | null;
  readonly rawJsonSchema?: Record<string, unknown>;
  /** 仅 L2 且当前用户具覆写权限时为 true，L3 恒为 false */
  readonly allowAutoApproveOverride: boolean;
}

export type ToolAuthCheckDecision =
  | { readonly decision: 'READY' }
  | {
      readonly decision: 'SUSPEND_AUTH';
      readonly authRequestId: string;
      readonly a2uiCard: A2UIV1Message; // connector_auth
      readonly summary: string;
    };

export interface ToolAuthGatePort {
  ensureCredentialReady(input: {
    readonly ctx: TenantContext;
    readonly sessionId: SessionId;
    readonly runId: AgentRunId;
    readonly agentCode: string;
    readonly connectorId: string;
    readonly toolCallId: string;
    readonly toolName: string;
    readonly rawToolName: string;
    readonly args: Record<string, unknown>;
    readonly isHeadless: boolean;
    readonly checkpointRef?: HitlCheckpointRef;
  }): Promise<ToolAuthCheckDecision>;

  handleRuntimeAuthError(input: {
    readonly ctx: TenantContext;
    readonly sessionId: SessionId;
    readonly runId: AgentRunId;
    readonly agentCode: string;
    readonly connectorId: string;
    readonly toolCallId: string;
    readonly toolName: string;
    readonly rawToolName: string;
    readonly args: Record<string, unknown>;
    readonly isHeadless: boolean;
    readonly requiredScopes: readonly string[];
    readonly isStepUp: boolean;
    readonly checkpointRef?: HitlCheckpointRef;
  }): Promise<Extract<ToolAuthCheckDecision, { decision: 'SUSPEND_AUTH' }>>;
}
```

### 4.2 双模式 `rawJsonSchema` 透传（`@lingshu/model-runtime`，D7 / P0-2）

```ts
// packages/model-runtime/src/types.ts（增量）
export interface ChatToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: z.ZodTypeAny;
  /** 外部连接器工具（MCP / HTTP-to-MCP）归一化后的原始 JSON Schema，优先级高于 parameters */
  readonly rawJsonSchema?: Record<string, unknown>;
}

// packages/model-runtime/src/protocols/openai-compat-driver.ts
// parameters: t.rawJsonSchema ?? zodSchema(t.parameters).jsonSchema

// packages/model-runtime/src/protocols/vercel-driver.ts
// parameters: t.rawJsonSchema ? jsonSchema(t.rawJsonSchema) : t.parameters
```

### 4.3 无状态 10 步 `ToolPlane` 与统一执行尾链（P0-1, P0-3, P1-1）

```ts
// 无状态工具查找：每轮动态工具经 dynamicTools 参数传入，严禁写入单例 toolMap
const spec = input.dynamicTools?.get(input.toolName) ?? toolMap.get(input.toolName);

// ① 最前置只读逾额预检（Fail-Fast：零审批、零授权、零外调）
if (spec.meterKey && !input.dryRun && input.ctx.tenantId !== PLATFORM_TENANT_ID && deps.toolBillingGate) {
  const pre = await deps.toolBillingGate.preCheckQuota({
    ctx: input.ctx,
    meterKey: spec.meterKey,
    toolDisplayName: spec.displayName ?? spec.name,
    remainingRunCredits: input.remainingRunCredits ?? Number.MAX_SAFE_INTEGER,
  });
  if (!pre.allowed) {
    return buildQuotaBlockedOutcome(startedAt, pre);
  }
}

// ② Dry-Run 拦截 -> ③ 入参校验（有 rawJsonSchema 走轻量 JSON Schema 校验，否则走 Zod.safeParse）
// -> ④ 非可代批 RBAC & 合规前置（USER_PERSONAL 工具 spec.delegatable 强制为 false）

// ⑤ Auth Pre-Check（早于 HITL，缺凭证或刷新失败直接 SUSPEND_AUTH）
if (spec.connectorId && !input.dryRun && deps.toolAuthGate) {
  const authRes = await deps.toolAuthGate.ensureCredentialReady({ ... });
  if (authRes.decision === 'SUSPEND_AUTH') {
    return buildAuthSuspendedOutcome(startedAt, authRes);
  }
}

// ⑥ HITL 门禁评估（透传 spec.dynamicGovernance 给 db-hitl-gate.ts，彻底封堵动态 L2/L3 绕过审批）
//    db-hitl-gate.ts: const gov = input.toolGovernance ?? deps.toolGovernanceRegistry.getSpec(input.toolName);
// -> ⑦ 可代批 RBAC 复核

// ⑧~⑩ 公共执行尾链（executeTool 与 executeApprovedTool 共同复用，消除付费 L2 工具批准后 0 扣费漏洞）
async function executeWithBillingAndResilience(params: {
  readonly spec: ToolSpec;
  readonly ctx: TenantContext;
  readonly runId: AgentRunId;
  readonly toolCallId: string;
  readonly args: Record<string, unknown>;
  readonly dryRun?: boolean;
  readonly combinedSignal: AbortSignal;
}): Promise<ToolExecutionOutcome> {
  let activeHoldId: string | null = null;
  if (params.spec.meterKey && !params.dryRun && params.ctx.tenantId !== PLATFORM_TENANT_ID && deps.toolBillingGate) {
    const hold = await deps.toolBillingGate.holdCredits({
      ctx: params.ctx,
      meterKey: params.spec.meterKey,
      idempotencyKey: `tool:${params.runId}:${params.toolCallId}`,
      connectorId: params.spec.connectorId!,
      rawToolName: params.spec.rawToolName ?? params.spec.name,
      toolName: params.spec.name,
    });
    if (!hold.ok) return buildQuotaBlockedOutcome(startedAt, hold);
    activeHoldId = hold.holdId;
  }

  try {
    const rawResult = await params.spec.execute(params.ctx, params.args, params.combinedSignal);
    let chargedPoints = 0;
    if (activeHoldId && deps.toolBillingGate) {
      const settled = await deps.toolBillingGate.commitHold(params.ctx, {
        holdId: activeHoldId,
        idempotencyKey: `tool_commit:${params.runId}:${params.toolCallId}`,
      });
      chargedPoints = settled.chargedPoints;
    }
    const spilledRes = await spillToolResultIfNeeded({ ... });
    return { ok: true, output: spilledRes.content, durationMs, spilled: spilledRes.spilled, spillFileId: spilledRes.spillFileId, chargedPoints };
  } catch (err) {
    const isAuthErr = isConnectorAuthRequiredError(err);
    if (activeHoldId && deps.toolBillingGate) {
      await deps.toolBillingGate.releaseHold(params.ctx, {
        holdId: activeHoldId,
        idempotencyKey: `tool_release:${params.runId}:${params.toolCallId}`,
        reason: isAuthErr ? 'RUNTIME_AUTH_REQUIRED' : 'TOOL_EXECUTION_FAILED',
        // P1-1：运行期 401 尚未产生真实成功外调，显式 forceCancel 防 985 409 拦截
        forceCancel: isAuthErr ? true : undefined,
      });
    }
    if (isAuthErr && params.spec.connectorId && !params.dryRun && deps.toolAuthGate) {
      const stepUp = await deps.toolAuthGate.handleRuntimeAuthError({ ... });
      return buildAuthSuspendedOutcome(startedAt, stepUp);
    }
    throw err;
  }
}
```

### 4.4 Resume 动态工具预加载、早退收敛与 `USER_PERSONAL` 禁代批（P0-3, P1-3）

```ts
// 1. packages/agent-runtime/src/core/resume-handler.ts（增量）
// 进入重放前预加载动态工具至本轮 runToolSession（避免新 Run 找不到 connector_load/skill_load 工具）
if (resumeConnectorId && resumeRawToolName && deps.capabilityProvider) {
  const dynamicSpec = await deps.capabilityProvider.resolveSingleTool(deps.input.ctx, resumeConnectorId, resumeRawToolName);
  if (dynamicSpec) deps.runToolSession.set(dynamicSpec.name, dynamicSpec);
}
// Auth Resume 重放走 toolPlane.executeTool（传 dynamicTools: deps.runToolSession）；
// HITL APPROVED 重放走升级后的 toolPlane.executeApprovedTool（复用 ⑧~⑩ 尾链 + 余额预检）；
// 若重放返回 suspendedHitl / suspendedAuth / quotaBlocked：
//   -> 立即写入对应 A2UI 卡片与 session event，返回 { earlySuspend: { turnEndReason, ... } }
//   -> engine.ts 参照 evaluateTempHireEntryGate 落 Checkpoint、turn/end、persistRunMetrics 直接返回。
// 若重放成功且 execOutcome.chargedPoints > 0：调用 guard.recordStepCredits(execOutcome.chargedPoints, false)。

// 2. apps/api/src/modules/agent/agent-hitl.service.ts（loadAndAuthorizeApproval 增量）
const cpAuthScope = (approval.checkpointRef as Record<string, unknown> | null)?.authScope;
if (cpAuthScope === 'USER_PERSONAL' && approval.requestedBy !== ctx.userId) {
  throw AppError.forbidden('个人授权工具仅限发起人本人确认，不支持他人代批');
}
```

> **审查问题 Q2**：① `executeTool` 与 `executeApprovedTool` 复用同一计费/401/Spill 尾链，彻底杜绝付费 L2 工具批准后 0 扣费；② `prepareResumeTurn` 遇二次挂起（如 Auth 完成后紧接着需 L2 审批）直接早退下发审批卡，不进入无效 LLM 推理；③ `USER_PERSONAL` 工具在审批 API 入口即拦截跨人代批，杜绝错取审批人个人 Token。

---

## 5. SSRF 防护与 OAuth 2.1 回调幂等核心骨架

### 5.1 SSRF 防 DNS Rebinding 执行器（`security/ssrf-fetch.ts`，BR-05）

```ts
import { lookup } from 'node:dns/promises';
import { Agent, fetch as undiciFetch, type RequestInit } from 'undici';
import { assertSafeRemoteIp, assertSafeRemoteUrl } from '../domain/ssrf-policy.js';

/** 构造防 DNS Rebinding + 逐跳重定向校验的安全 fetch */
export function createSsrfSafeFetch(opts: { readonly allowLocalhostDev: boolean }) {
  const dispatcher = new Agent({
    connect: {
      lookup(hostname, _options, callback) {
        lookup(hostname, { all: true })
          .then((records) => {
            if (records.length === 0) throw new Error('DNS 解析为空');
            for (const rec of records) {
              assertSafeRemoteIp(rec.address, opts.allowLocalhostDev);
            }
            const first = records[0]!;
            callback(null, first.address, first.family);
          })
          .catch((err) => callback(err as NodeJS.ErrnoException, '', 4));
      },
    },
  });

  return async function ssrfSafeFetch(url: string, init: RequestInit = {}, maxRedirects = 3) {
    let currentUrl = url;
    let currentInit: RequestInit = { ...init };
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      assertSafeRemoteUrl(currentUrl, opts.allowLocalhostDev);
      const res = await undiciFetch(currentUrl, { ...currentInit, redirect: 'manual', dispatcher });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return res;
        const nextUrl = new URL(location, currentUrl).toString();
        // P2-1：跨 origin 重定向自动剥离敏感认证头，防止凭证泄露给第三方域名
        if (new URL(nextUrl).origin !== new URL(currentUrl).origin && currentInit.headers) {
          const sanitizedHeaders = new Headers(currentInit.headers as HeadersInit);
          sanitizedHeaders.delete('authorization');
          sanitizedHeaders.delete('cookie');
          sanitizedHeaders.delete('x-api-key');
          currentInit = { ...currentInit, headers: sanitizedHeaders };
        }
        // HTTP 303 重定向按规范转为 GET 并清空请求体
        if (res.status === 303) {
          currentInit = { ...currentInit, method: 'GET', body: undefined };
        }
        currentUrl = nextUrl;
        continue;
      }
      return res;
    }
    throw new Error('外部请求重定向次数超限（最大 3 跳）');
  };
}
```

### 5.2 OAuth 2.1 回调并发幂等与防 Login CSRF（`services/oauth21.service.ts`，BR-07, NFR-04）

```ts
export async function handleOAuthCallback(input: {
  readonly ctx: TenantContext; // 来自同域 Host-Only ls_sid 登录态
  readonly trustDomain: 'merchant' | 'admin';
  readonly state: string;
  readonly code?: string;
  readonly error?: string;
}): Promise<{ readonly status: 'AUTHORIZED' | 'DENIED'; readonly resumeRunId?: string }> {
  // 1. 原子消费一次性 state（防重放）
  const rawState = await redis.getdel(RedisKeys.capabilityOAuthState(input.ctx.tenantId, input.state));
  if (!rawState) throw AppError.of({ code: 'OAUTH_STATE_INVALID', httpStatus: 400, message: '授权会话已过期或无效，请重新发起授权' });
  const parsed = JSON.parse(rawState) as StoredOAuthState;

  // 2. 防 Login CSRF：强校验当前登录态与发起人、租户、信任域完全一致
  if (parsed.userId !== input.ctx.userId || parsed.tenantId !== input.ctx.tenantId || parsed.trustDomain !== input.trustDomain) {
    throw AppError.forbidden('当前登录账号与授权发起人不一致，已拒绝本次回调');
  }

  // 3. 若用户拒绝授权（error=access_denied），幂等收敛为 DENIED、清空 tool_args、发布实时 SSE 状态帧
  if (input.error || !input.code) {
    if (parsed.authRequestId) {
      await resolveAuthRequestDenied(input.ctx, parsed.authRequestId, input.error ?? 'USER_DENIED');
    }
    return { status: 'DENIED' };
  }

  // 4. 事务外使用 code + PKCE code_verifier + RFC 8707 resource 换取 Token（经 ssrfSafeFetch）
  const tokens = await exchangeCodeForTokens({ ...parsed, code: input.code });

  // 5. 加密入库（Step-Up 自动合并新旧 grantedScopes）
  await credentialVault.upsertOAuthToken(input.ctx, { ...parsed, tokens });

  // 6. 若关联挂起请求，加分布锁 + DB WHERE status='PENDING' 原子跃迁（同时清空 tool_args 为 {}）+ 发布 SSE 终态帧
  if (!parsed.authRequestId) return { status: 'AUTHORIZED' };
  return withLock(lock, RedisKeys.capabilityAuthReqLock(input.ctx.tenantId, parsed.authRequestId), 10_000, async () => {
    const transition = await markAuthRequestAuthorizedIfPending(input.ctx, parsed.authRequestId!);
    if (!transition.transitioned) {
      return { status: 'AUTHORIZED', resumeRunId: transition.existingResumeRunId ?? undefined };
    }
    await publishConnectorAuthCardStatus(input.ctx, parsed.authRequestId!, 'AUTHORIZED');
    await workerClient.dispatchRun(transition.resumeDispatchPayload);
    return { status: 'AUTHORIZED', resumeRunId: transition.resumeRunId };
  });
}
```
