import { z } from 'zod';
import type { ConnectorCapabilityCategory } from './agent-capability-catalog.js';
import type { HitlLevel } from './hitl-handoff.js';
import type {
  ConnectorAuditId,
  ConnectorAuthRequestId,
  ConnectorId,
  UserId,
} from './ids.js';

/** 连接器三层归属作用域（创建后不可变更，BR-01） */
export const CONNECTOR_OWNER_SCOPES = ['PLATFORM', 'TENANT', 'USER'] as const;
export const ConnectorOwnerScopeSchema = z.enum(CONNECTOR_OWNER_SCOPES);
export type ConnectorOwnerScope = z.infer<typeof ConnectorOwnerScopeSchema>;

/** 905 连接器可见范围：MARKETPLACE 面向商家展示，SYSTEM_INTERNAL 仅限平台内部业务域服务端调度 */
export const CONNECTOR_VISIBILITIES = ['MARKETPLACE', 'SYSTEM_INTERNAL'] as const;
export const ConnectorVisibilitySchema = z.enum(CONNECTOR_VISIBILITIES);
export type ConnectorVisibility = z.infer<typeof ConnectorVisibilitySchema>;

export const CONNECTOR_VISIBILITY_LABELS: Readonly<Record<ConnectorVisibility, string>> = {
  MARKETPLACE: '商家市场可见',
  SYSTEM_INTERNAL: '平台内部底座',
};

/** 云端严禁 stdio（BR-05），MCP 仅支持 Streamable HTTP（官方已废弃 SSE），DESKTOP_BRIDGE 本期仅预留不可创建 */
export const CONNECTOR_TRANSPORT_TYPES = [
  'MCP_STREAMABLE_HTTP',
  'HTTP_BRIDGE',
  'DESKTOP_BRIDGE',
] as const;
export const ConnectorTransportTypeSchema = z.enum(CONNECTOR_TRANSPORT_TYPES);
export type ConnectorTransportType = z.infer<typeof ConnectorTransportTypeSchema>;

/** 认证归属作用域与认证协议正交解耦（BR-03） */
export const CONNECTOR_AUTH_SCOPES = [
  'NONE',
  'PLATFORM_SHARED',
  'TENANT_SHARED',
  'USER_PERSONAL',
] as const;
export const ConnectorAuthScopeSchema = z.enum(CONNECTOR_AUTH_SCOPES);
export type ConnectorAuthScope = z.infer<typeof ConnectorAuthScopeSchema>;

export const CONNECTOR_AUTH_TYPES = [
  'NONE',
  'API_KEY',
  'BEARER',
  'BASIC',
  'OAUTH_2_1',
] as const;
export const ConnectorAuthTypeSchema = z.enum(CONNECTOR_AUTH_TYPES);
export type ConnectorAuthType = z.infer<typeof ConnectorAuthTypeSchema>;

/** 连接器生命周期状态 */
export const CONNECTOR_STATUSES = ['ACTIVE', 'DISABLED', 'SUSPENDED_BY_PLATFORM'] as const;
export const ConnectorStatusSchema = z.enum(CONNECTOR_STATUSES);
export type ConnectorStatus = z.infer<typeof ConnectorStatusSchema>;

/** 工具读/写与审批级别推断来源（BR-06） */
export const TOOL_INFERENCE_SOURCES = [
  'PROTOCOL_ANNOTATION',
  'SEMANTIC_HEURISTIC',
  'CONSERVATIVE_DEFAULT',
  'USER_OVERRIDE',
] as const;
export const ToolInferenceSourceSchema = z.enum(TOOL_INFERENCE_SOURCES);
export type ToolInferenceSource = z.infer<typeof ToolInferenceSourceSchema>;

/** 凭证状态 */
export const CONNECTOR_CREDENTIAL_STATUSES = ['ACTIVE', 'REVOKED', 'EXPIRED'] as const;
export const ConnectorCredentialStatusSchema = z.enum(CONNECTOR_CREDENTIAL_STATUSES);
export type ConnectorCredentialStatus = z.infer<typeof ConnectorCredentialStatusSchema>;

/** 挂起授权模式 */
export const CONNECTOR_AUTH_MODES = ['OAUTH_2_1', 'STEP_UP_SCOPE', 'API_KEY_REQUIRED'] as const;
export const ConnectorAuthModeSchema = z.enum(CONNECTOR_AUTH_MODES);
export type ConnectorAuthMode = z.infer<typeof ConnectorAuthModeSchema>;

/** 挂起授权请求终态状态机 */
export const AUTH_SUSPEND_STATUSES = ['PENDING', 'AUTHORIZED', 'DENIED', 'EXPIRED'] as const;
export const AuthSuspendStatusSchema = z.enum(AUTH_SUSPEND_STATUSES);
export type AuthSuspendStatus = z.infer<typeof AuthSuspendStatusSchema>;

/** 外部工具调用审计状态 */
export const CONNECTOR_AUDIT_STATUSES = [
  'SUCCESS',
  'FAILED',
  'TIMEOUT',
  'CIRCUIT_OPEN',
  'AUTH_SUSPENDED',
  'QUOTA_BLOCKED',
  'SSRF_BLOCKED',
] as const;
export const ConnectorAuditStatusSchema = z.enum(CONNECTOR_AUDIT_STATUSES);
export type ConnectorAuditStatus = z.infer<typeof ConnectorAuditStatusSchema>;

/** 连接器 slug 格式校验：2~24 位小写字母/数字/下划线 */
export const ConnectorSlugSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9_]{2,24}$/, '连接器标识仅支持 2-24 位小写字母、数字和下划线');

/** 32 位 FNV-1a 短哈希，用于超长工具名截断时避免 meterKey 碰撞 */
function shortStableHexHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * 为平台官方连接器下的单个工具派生 1:1 唯一确定的计费规则标识（meterKey）：
 * - 统一格式：`mcp.<connectorKey>.<toolKey>`（自动去除尾部 `_mcp` 避免 `mcp.pkulaw_mcp.*` 冗余，
 *   100% 兼容既有种子键 `mcp.pkulaw.search_laws` / `mcp.qcc.qcc_ipr`）；
 * - 严格满足 `METER_KEY_PATTERN`（小写字母/数字/点/下划线/短横线，最长 64 字符）。
 */
export function buildConnectorToolMeterKey(connectorSlug: string, rawToolName: string): string {
  const normalizedSlug = connectorSlug
    .trim()
    .toLowerCase()
    .replace(/_mcp$/, '')
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'connector';
  const normalizedTool = rawToolName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'tool';
  const full = `mcp.${normalizedSlug}.${normalizedTool}`;
  if (full.length <= 64) return full;
  const suffix = `_${shortStableHexHash(full)}`;
  return `${full.slice(0, 64 - suffix.length)}${suffix}`;
}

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

/** HTTP-to-MCP 受控内置签名策略（封闭枚举，零外部脚本执行） */
export const HTTP_SIGNING_STRATEGIES = [
  'NONE',
  'HMAC_SHA256_BODY_TIMESTAMP',
  'HMAC_SHA256_QUERY_TIMESTAMP',
  'MD5_FORM_PARAM_KEY_CUSTOMER',
] as const;
export const HttpSigningStrategySchema = z.enum(HTTP_SIGNING_STRATEGIES);
export type HttpSigningStrategy = z.infer<typeof HttpSigningStrategySchema>;

/** HTTP-to-MCP 单工具声明式请求规范 */
export interface ConnectorHttpToolSpec {
  readonly method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly urlTemplate: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly bodyTemplate?: unknown;
  readonly contentType?: 'application/json' | 'application/x-www-form-urlencoded';
  readonly signingStrategy?: HttpSigningStrategy;
  readonly jsonPathFilter?: string;
  readonly timeoutMs?: number;
}

/** 标准化连接器工具快照（落库于 connectors.tools_snapshot） */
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
    readonly openWorldHint?: boolean;
  };
  readonly httpSpec?: ConnectorHttpToolSpec;
}

/** 单工具治理覆写项（严禁覆写 L3_STRONG_APPROVAL） */
export interface ConnectorToolOverrideItem {
  readonly hitlLevel?: 'L1_AUTO' | 'L2_INLINE_CONFIRM';
  readonly enabled?: boolean;
  readonly updatedBy: string;
  readonly updatedAt: string;
}

/** 连接器面向前端的摘要/详情 DTO（永不含密文或明文凭证） */
export interface ConnectorDto {
  readonly id: ConnectorId;
  readonly ownerScope: ConnectorOwnerScope;
  readonly visibility?: ConnectorVisibility;
  readonly ownerUserId: UserId | null;
  readonly templateCode?: string | null;
  readonly templateName?: string | null;
  readonly equippedAgentCount?: number;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly icon: string | null;
  readonly category: ConnectorCapabilityCategory;
  readonly transportType: ConnectorTransportType;
  readonly endpointConfig: Record<string, unknown>;
  readonly authScope: ConnectorAuthScope;
  readonly authType: ConnectorAuthType;
  readonly authConfig: Record<string, unknown>;
  readonly status: ConnectorStatus;
  readonly toolsSnapshot: readonly ConnectorToolSnapshot[];
  readonly toolCount: number;
  readonly toolsSyncedAt: string | null;
  readonly installedEnabled: boolean;
  readonly toolOverrides: Readonly<Record<string, ConnectorToolOverrideItem>>;
  readonly credentialStatus: 'NONE' | 'CONFIGURED' | 'EXPIRED' | 'NOT_CONFIGURED';
  readonly credentialMaskedHint: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 待授权挂起请求 DTO（含无头任务站内待授权通知） */
export interface ConnectorAuthRequestDto {
  readonly id: ConnectorAuthRequestId;
  readonly connectorId: ConnectorId;
  readonly connectorName: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly turnId: string | null;
  readonly agentCode: string;
  readonly toolName: string;
  readonly rawToolName: string;
  readonly authMode: ConnectorAuthMode;
  readonly requestedScopes: readonly string[];
  readonly status: AuthSuspendStatus;
  readonly isHeadless: boolean;
  readonly notificationTitle: string | null;
  readonly notificationBody: string | null;
  readonly errorMessage: string | null;
  readonly expiresAt: string;
  readonly resolvedAt: string | null;
  readonly createdAt: string;
}

/** 外部工具调用审计记录 DTO */
export interface ConnectorSandboxResultDto {
  readonly ok: boolean;
  readonly dryRun: boolean;
  readonly durationMs: number;
  readonly responseBytes: number;
  readonly responsePreview: string;
  readonly responseTruncated: boolean;
  readonly chargedPoints: number;
  readonly estimatedPoints: number;
  readonly meterKey: string | null;
}

export interface ConnectorAuditDto {
  readonly id: ConnectorAuditId;
  readonly connectorId: ConnectorId;
  readonly userId: UserId;
  readonly sessionId: string | null;
  readonly runId: string | null;
  readonly traceId: string;
  readonly rawToolName: string;
  readonly namespacedToolName: string;
  readonly transportType: ConnectorTransportType;
  readonly isSandbox: boolean;
  readonly dryRun: boolean;
  readonly status: ConnectorAuditStatus;
  readonly durationMs: number;
  readonly responseBytes: number;
  readonly requestPayload: Record<string, unknown> | null;
  readonly responsePreview: string | null;
  readonly responseTruncated: boolean;
  readonly meterKey: string | null;
  readonly chargedPoints: number;
  readonly cacheHit?: boolean;
  readonly estimatedCostMicros?: number;
  readonly errorCode: string | null;
  readonly createdAt: string;
}

/** 905 管理端连接器近 7 天调用、缓存命中率与上游成本观测 DTO */
export interface ConnectorMetrics7dDto {
  readonly connectorId: ConnectorId;
  readonly days: number;
  readonly totalCalls: number;
  readonly successCalls: number;
  readonly failedCalls: number;
  readonly timeoutCalls: number;
  readonly circuitOpenCalls: number;
  readonly cacheHitCalls: number;
  readonly cacheHitRateBps: number;
  readonly avgDurationMs: number;
  readonly failureRateBps: number;
  readonly estimatedCostMicros: number;
  readonly circuitOpen: boolean;
}

/** 连接器归属范围人话中文标签（SSOT，禁止前端重复硬编码或暴露裸枚举） */
export const CONNECTOR_OWNER_SCOPE_LABELS: Readonly<Record<ConnectorOwnerScope, string>> = {
  PLATFORM: '官方内置',
  TENANT: '团队共享',
  USER: '仅我可用',
};

/** 连接器认证作用域人话中文标签 */
export const CONNECTOR_AUTH_SCOPE_LABELS: Readonly<Record<ConnectorAuthScope, string>> = {
  NONE: '无需授权',
  PLATFORM_SHARED: '平台托管授权',
  TENANT_SHARED: '全店共享授权',
  USER_PERSONAL: '个人账号授权',
};

/** 连接器传输协议人话中文标签 */
export const CONNECTOR_TRANSPORT_LABELS: Readonly<Record<ConnectorTransportType, string>> = {
  MCP_STREAMABLE_HTTP: '标准 MCP',
  HTTP_BRIDGE: 'HTTP 接口桥接',
  DESKTOP_BRIDGE: '桌面端桥接',
};

/** 连接器状态人话中文标签 */
export const CONNECTOR_STATUS_LABELS: Readonly<Record<ConnectorStatus, string>> = {
  ACTIVE: '已启用',
  DISABLED: '已停用 / 草稿',
  SUSPENDED_BY_PLATFORM: '平台维护中',
};

/** 工具确认级别（HITL）人话中文标签 */
export const CONNECTOR_HITL_LABELS: Readonly<Record<HitlLevel, string>> = {
  L1_AUTO: '自动执行',
  L2_INLINE_CONFIRM: '执行前需确认',
  L3_STRONG_APPROVAL: '强审批（不可降级）',
};

/** 双端 OAuth 同域回调广播频道与纯消息契约（零 DOM 依赖，避免 apps/* 互引） */
export const OAUTH_BROADCAST_CHANNEL = 'lingshu_oauth_callback';

export interface OAuthCallbackMessage {
  readonly type: 'CONNECTOR_OAUTH_RESULT';
  readonly trustDomain: 'merchant' | 'admin';
  readonly state: string;
  readonly status: 'AUTHORIZED' | 'DENIED';
  readonly turnId?: string | null;
  readonly errorMessage?: string | null;
}
