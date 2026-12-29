import { z } from 'zod';
import type { A2UIV1Message } from './a2ui.js';
import type { AssetComplianceStatus, AssetMediaType } from './assets.js';
import type { AgentThreadId, AgentTurnId, AssetId, FileId, SessionId } from './ids.js';
import type { ModalityKey } from './model-runtime.js';
import type { ComplianceAnnotationItem } from './realtime.js';
import type { ActiveTurnViewDto, AgentTurnStatus, QueuedTurnViewDto } from './agent-durable.js';
import type { AgentSystemPackBinding } from './system-capability-pack.js';

/** Agent 会话生命周期状态 */
export const AGENT_SESSION_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export const AgentSessionStatusSchema = z.enum(AGENT_SESSION_STATUSES);
export type AgentSessionStatus = z.infer<typeof AgentSessionStatusSchema>;

/** Agent 会话标题来源 */
export const AGENT_SESSION_TITLE_SOURCES = ['TRUNCATED', 'LLM_GENERATED', 'USER_RENAMED'] as const;
export const AgentSessionTitleSourceSchema = z.enum(AGENT_SESSION_TITLE_SOURCES);
export type AgentSessionTitleSource = z.infer<typeof AgentSessionTitleSourceSchema>;

/** Agent 会话可见范围 */
export const AGENT_SESSION_VISIBILITIES = ['PRIVATE', 'STORE_SHARED', 'TENANT_SHARED'] as const;
export const AgentSessionVisibilitySchema = z.enum(AGENT_SESSION_VISIBILITIES);
export type AgentSessionVisibility = z.infer<typeof AgentSessionVisibilitySchema>;

/** Agent 会话发起源 */
export const AGENT_SPAWN_SOURCES = [
  'USER_CHAT',
  'HEADLESS_API',
  'HANDOFF',
  'SCHEDULED_JOB',
  'SUBAGENT',
] as const;
export const AgentSpawnSourceSchema = z.enum(AGENT_SPAWN_SOURCES);
export type AgentSpawnSource = z.infer<typeof AgentSpawnSourceSchema>;

/** 同会话并发排队策略 */
export const SESSION_QUEUE_POLICIES = ['QUEUE_COALESCE', 'DEBOUNCE_COALESCE', 'REJECT'] as const;
export const SessionQueuePolicySchema = z.enum(SESSION_QUEUE_POLICIES);
export type SessionQueuePolicy = z.infer<typeof SessionQueuePolicySchema>;

/** 商家端轻量思考模式切换（唯一暴露给工作台用户的运行偏好） */
export const AGENT_THINKING_MODES = ['AUTO', 'DEEP'] as const;
export const AgentThinkingModeSchema = z.enum(AGENT_THINKING_MODES);
export type AgentThinkingMode = z.infer<typeof AgentThinkingModeSchema>;

/** 双通道输出合规策略（OFF：关闭对话流广告法自检，适用于内部经营顾问；外发工具仍强校验） */
export const AGENT_OUTPUT_COMPLIANCE_MODES = ['OFF', 'POST_AUDIT_ANNOTATE', 'BUFFER_BEFORE_SEND'] as const;
export const AgentOutputComplianceModeSchema = z.enum(AGENT_OUTPUT_COMPLIANCE_MODES);
export type AgentOutputComplianceMode = z.infer<typeof AgentOutputComplianceModeSchema>;

/** Agent 单轮执行状态 */
export const AGENT_RUN_STATUSES = ['RUNNING', 'COMPLETED', 'ABORTED', 'FAILED'] as const;
export const AgentRunStatusSchema = z.enum(AGENT_RUN_STATUSES);
export type AgentRunStatus = z.infer<typeof AgentRunStatusSchema>;

/** Agent 单轮终态结束原因（15 枚举，含挂起、暂停、异步派发、定时挂起与管理端强杀） */
export const AGENT_TURN_END_REASONS = [
  'COMPLETED',
  'USER_ABORTED',
  'ADMIN_KILLED',
  'BUDGET_EXCEEDED',
  'MAX_STEPS_EXCEEDED',
  'LOOP_DETECTED',
  'TOOL_FAILURE_CIRCUIT_OPEN',
  'MODEL_ERROR',
  'TIMEOUT',
  'INTERNAL_ERROR',
  'HITL_SUSPENDED',
  'AUTH_SUSPENDED',
  'TURN_PAUSED',
  'ASYNC_DISPATCHED',
  'TIMER_SCHEDULED',
] as const;
export const AgentTurnEndReasonSchema = z.enum(AGENT_TURN_END_REASONS);
export type AgentTurnEndReason = z.infer<typeof AgentTurnEndReasonSchema>;

/** 用户主动中止时机（仅 USER_ABORTED/TURN_PAUSED 时落库，与 client_disconnected 正交） */
export const AGENT_ABORT_TIMINGS = ['BEFORE_FIRST_TOKEN', 'DURING_STREAMING', 'DURING_TOOL', 'BETWEEN_STEPS'] as const;
export const AgentAbortTimingSchema = z.enum(AGENT_ABORT_TIMINGS);
export type AgentAbortTiming = z.infer<typeof AgentAbortTimingSchema>;

/** 第一层：系统内核硬钉死常量（禁止外部配置覆盖） */
export const AGENT_KERNEL_INVARIANTS = {
  SESSION_LOCK_TTL_MS: 30_000,
  SESSION_LOCK_RENEW_INTERVAL_MS: 10_000,
  SESSION_QUEUE_MAX_LENGTH: 5,
  SESSION_QUEUE_TTL_MS: 600_000,
  CANCEL_KEY_TTL_SECONDS: 300,
  DEFAULT_CONCURRENCY_FALLBACK: 2,
  IMMEDIATE_TITLE_MAX_CHARS: 24,
  DEFAULT_AGENT_CODE: 'orchestrator',
} as const;

/** 第三层：Agent Harness 声明式配置 + 系统硬天花板 */
export const AGENT_HARNESS_CEILINGS = {
  maxSteps: { default: 12, min: 1, max: 30 },
  maxRunCredits: { default: 500, min: 1, max: 5_000 },
  maxRunDurationMs: { default: 300_000, min: 10_000, max: 600_000 },
  consecutiveToolFailureLimit: { default: 3, min: 1, max: 5 },
  repeatToolCallThreshold: { default: 3, min: 2, max: 5 },
  toolTimeoutMs: { default: 10_000, min: 1_000, max: 60_000 },
  debounceMs: { default: 0, min: 0, max: 10_000 },
  keepRecentMessages: { default: 6, min: 2, max: 30 },
} as const;

export interface HarnessRunPolicyInput {
  readonly maxSteps?: number;
  readonly maxRunCredits?: number;
  readonly maxRunDurationMs?: number;
  readonly consecutiveToolFailureLimit?: number;
  readonly repeatToolCallThreshold?: number;
  readonly memoryEnabled?: boolean;
  readonly keepRecentMessages?: number;
  readonly sessionQueuePolicy?: SessionQueuePolicy;
  readonly debounceMs?: number;
  readonly outputComplianceMode?: AgentOutputComplianceMode;
  readonly thinkingMode?: AgentThinkingMode;
  /** 专项数字员工原生能力包装配清单（总管家留空保持全量 18 包语义） */
  readonly systemPackBindings?: readonly AgentSystemPackBinding[];
}

export interface ResolvedHarnessRunPolicy {
  readonly maxSteps: number;
  readonly maxRunCredits: number;
  readonly maxRunDurationMs: number;
  readonly consecutiveToolFailureLimit: number;
  readonly repeatToolCallThreshold: number;
  readonly memoryEnabled: boolean;
  readonly keepRecentMessages: number;
  readonly sessionQueuePolicy: SessionQueuePolicy;
  readonly debounceMs: number;
  readonly outputComplianceMode: AgentOutputComplianceMode;
  readonly thinkingMode: AgentThinkingMode;
  /** 专项数字员工原生能力包装配清单（未配置时省略该键，不强塞空数组破坏总管家全量包语义） */
  readonly systemPackBindings?: readonly AgentSystemPackBinding[];
}

function clampInt(val: number | undefined, spec: { readonly default: number; readonly min: number; readonly max: number }): number {
  if (val === undefined || !Number.isFinite(val)) return spec.default;
  return Math.min(spec.max, Math.max(spec.min, Math.trunc(val)));
}

function normalizeSystemPackBindings(
  bindings: readonly AgentSystemPackBinding[] | undefined,
): readonly AgentSystemPackBinding[] | undefined {
  if (bindings === undefined) return undefined;
  return bindings.map((b) => ({
    packCode: b.packCode,
    access: b.access ?? 'FULL',
    ...(b.access === 'TOOL_ALLOWLIST' && b.allowedToolNames?.length
      ? { allowedToolNames: [...new Set(b.allowedToolNames)] }
      : {}),
    ...(b.preload !== undefined ? { preload: b.preload } : {}),
  }));
}

/** 统一钳制函数：任何 Preset / 通道传参均受系统硬天花板保护，杜绝配错拖垮系统 */
export function resolveHarnessRunPolicy(input: HarnessRunPolicyInput = {}): ResolvedHarnessRunPolicy {
  const normalizedBindings = normalizeSystemPackBindings(input.systemPackBindings);
  return {
    maxSteps: clampInt(input.maxSteps, AGENT_HARNESS_CEILINGS.maxSteps),
    maxRunCredits: clampInt(input.maxRunCredits, AGENT_HARNESS_CEILINGS.maxRunCredits),
    maxRunDurationMs: clampInt(input.maxRunDurationMs, AGENT_HARNESS_CEILINGS.maxRunDurationMs),
    consecutiveToolFailureLimit: clampInt(
      input.consecutiveToolFailureLimit,
      AGENT_HARNESS_CEILINGS.consecutiveToolFailureLimit,
    ),
    repeatToolCallThreshold: clampInt(
      input.repeatToolCallThreshold,
      AGENT_HARNESS_CEILINGS.repeatToolCallThreshold,
    ),
    memoryEnabled: input.memoryEnabled ?? true,
    keepRecentMessages: clampInt(input.keepRecentMessages, AGENT_HARNESS_CEILINGS.keepRecentMessages),
    sessionQueuePolicy: input.sessionQueuePolicy ?? 'QUEUE_COALESCE',
    debounceMs: clampInt(input.debounceMs, AGENT_HARNESS_CEILINGS.debounceMs),
    outputComplianceMode: input.outputComplianceMode ?? 'POST_AUDIT_ANNOTATE',
    thinkingMode: input.thinkingMode ?? 'AUTO',
    // 未传时严格省略键（保持 undefined），不强塞空数组破坏 orchestrator 全量包语义
    ...(normalizedBindings !== undefined ? { systemPackBindings: normalizedBindings } : {}),
  };
}

/** 默认 11 项 Harness 运行策略常量 */
export const DEFAULT_HARNESS_RUN_POLICY: ResolvedHarnessRunPolicy = resolveHarnessRunPolicy({});

/** 钳制单个工具的超时时间（默认 10s，硬天花板 60s） */
export function clampAgentToolTimeoutMs(timeoutMs?: number): number {
  return clampInt(timeoutMs, AGENT_HARNESS_CEILINGS.toolTimeoutMs);
}

/** 投影到前端展示的工具调用摘要 */
export interface ProjectedSessionToolCall {
  readonly succeeded?: boolean;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: unknown;
}

/** 历史消息附件元数据投影（供工作台气泡展示人类可读文件名、缩略图与时长） */
export interface ProjectedMessageAttachment {
  readonly fileId: FileId;
  readonly fileName: string;
  readonly mimeType: string;
  readonly modality: ModalityKey | null;
  readonly sizeBytes: number;
  readonly durationSeconds?: number;
  readonly expired?: boolean;
}

/** 工作台单轮直选企业素材库上限（与本地附件 fileIds 独立计数） */
export const WORKBENCH_MAX_SELECTED_ASSETS = 6;
/** 工作台单轮企业素材直通视觉输入的最大图片数（按勾选顺序截断） */
export const WORKBENCH_MAX_VISION_ASSETS = 4;

/** 历史消息直选企业素材投影（供工作台气泡展示缩略图、标题与失效降级） */
export interface ProjectedMessageSelectedAsset {
  readonly assetId: AssetId;
  readonly title: string;
  readonly mediaType: AssetMediaType;
  readonly light: AssetComplianceStatus;
  readonly unavailableReason?: 'DELETED' | 'BLOCKED';
}

/** 面向前端详情页投影的结构化展示消息（SSOT） */
export interface ProjectedSessionMessage {
  readonly seq: number;
  readonly role: 'user' | 'assistant' | 'tool';
  /** 归属轮次 ID（源自 agent_events.turn_id，无 turnId 的历史旧消息保持 undefined/null 不跨轮合并） */
  readonly turnId?: AgentTurnId | null;
  /** 本轮服务端权威运行终态（供步骤轨终态与取消态待核算提示使用） */
  readonly turnStatus?: AgentTurnStatus;
  /** 本轮按 turnId 汇总的权威积分消耗（源自 agent_runs.consumed_credits） */
  readonly turnConsumedCredits?: number;
  /** 本轮是否仍存在未完成结算的运行记录（展示「费用结算中…」） */
  readonly turnCreditSettling?: boolean;
  readonly content: string;
  readonly thinking?: string;
  readonly fileIds?: readonly FileId[];
  readonly attachments?: readonly ProjectedMessageAttachment[];
  readonly selectedAssetIds?: readonly AssetId[];
  readonly selectedAssets?: readonly ProjectedMessageSelectedAsset[];
  readonly selectedSkillCodes?: readonly string[];
  readonly usagePoints?: number;
  readonly toolCalls?: readonly ProjectedSessionToolCall[];
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly a2uiSurfaces?: readonly A2UIV1Message[];
  readonly annotations?: readonly ComplianceAnnotationItem[];
  readonly createdAt: string;
}

/** L3 偏好记忆层 3 注入 Token 预算硬上限（升级为三段式 1500 Tokens） */
export const AGENT_MEMORY_TOKEN_BUDGET = 1_500;
/** 单用户活跃个人偏好软上限 */
export const AGENT_PERSONAL_MEMORY_SOFT_LIMIT = 20;
/** 对话流合规黑名单单次批量新增词数上限 */
export const COMPLIANCE_CHAT_BATCH_MAX_WORDS = 50;
/** 租户私有 Skill 单条正文字数上限与单租户最大条数 */
export const AGENT_PRIVATE_SKILL_MAX_CHARS = 8_000;
export const AGENT_PRIVATE_SKILL_MAX_COUNT = 50;
/** 4 维观测单次查询最大时间窗（天） */
export const AGENT_OBSERVABILITY_MAX_WINDOW_DAYS = 30;

/** 数字员工 Preset 主记录状态 */
export const AGENT_PRESET_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export const AgentPresetStatusSchema = z.enum(AGENT_PRESET_STATUSES);
export type AgentPresetStatus = z.infer<typeof AgentPresetStatusSchema>;

/** 数字员工 Preset 版本状态 */
export const AGENT_PRESET_VERSION_STATUSES = ['DRAFT', 'PUBLISHED', 'CANARY', 'ARCHIVED'] as const;
export const AgentPresetVersionStatusSchema = z.enum(AGENT_PRESET_VERSION_STATUSES);
export type AgentPresetVersionStatus = z.infer<typeof AgentPresetVersionStatusSchema>;

/** 三层 Skill 作用域 */
export const AGENT_SKILL_SCOPES = ['PLATFORM', 'INDUSTRY', 'TENANT'] as const;
export const AgentSkillScopeSchema = z.enum(AGENT_SKILL_SCOPES);
export type AgentSkillScope = z.infer<typeof AgentSkillScopeSchema>;

/** L3 偏好记忆三作用域（TENANT 品牌级 / STORE 门店级 / USER 个人级） */
export const TENANT_AGENT_MEMORY_SCOPES = ['TENANT', 'STORE', 'USER'] as const;
export const TenantAgentMemoryScopeSchema = z.enum(TENANT_AGENT_MEMORY_SCOPES);
export type TenantAgentMemoryScope = z.infer<typeof TenantAgentMemoryScopeSchema>;

/** L3 偏好记忆分类（含渐进授权状态记录） */
export const TENANT_AGENT_MEMORY_CATEGORIES = [
  'TONE',
  'TABOO',
  'HABIT',
  'PROFILE',
  'PROGRESSIVE_TRUST',
] as const;
export const TenantAgentMemoryCategorySchema = z.enum(TENANT_AGENT_MEMORY_CATEGORIES);
export type TenantAgentMemoryCategory = z.infer<typeof TenantAgentMemoryCategorySchema>;

/** L3 偏好记忆来源 */
export const TENANT_AGENT_MEMORY_SOURCE_TYPES = [
  'MANUAL',
  'HITL_EDIT',
  'PROGRESSIVE_TRUST',
  'CHAT_EXTRACTED',
] as const;
export const TenantAgentMemorySourceTypeSchema = z.enum(TENANT_AGENT_MEMORY_SOURCE_TYPES);
export type TenantAgentMemorySourceType = z.infer<typeof TenantAgentMemorySourceTypeSchema>;

/** 6 维结构化经营画像 SSOT 键名（前后端共享顺序、字数上限与 memory_key） */
export const BUSINESS_PROFILE_KEYS = [
  'industry',
  'mainProducts',
  'priceBand',
  'targetAudience',
  'brandTone',
  'businessKpi',
] as const;
export const BusinessProfileKeySchema = z.enum(BUSINESS_PROFILE_KEYS);
export type BusinessProfileKey = z.infer<typeof BusinessProfileKeySchema>;

export interface BusinessProfileDimensionMeta {
  readonly key: BusinessProfileKey;
  readonly memoryKey: string;
  readonly label: string;
  readonly maxLength: number;
  readonly placeholder: string;
}

export const BUSINESS_PROFILE_META: Readonly<Record<BusinessProfileKey, BusinessProfileDimensionMeta>> = {
  industry: {
    key: 'industry',
    memoryKey: 'profile.industry',
    label: '行业与品类',
    maxLength: 200,
    placeholder: '如：高端轻医美 / 现制茶饮连锁 / 亲子摄影工作室',
  },
  mainProducts: {
    key: 'mainProducts',
    memoryKey: 'profile.mainProducts',
    label: '主打产品与核心卖点',
    maxLength: 400,
    placeholder: '如：热玛吉与超光子抗衰套餐，院长亲诊、术前皮肤检测透明报价',
  },
  priceBand: {
    key: 'priceBand',
    memoryKey: 'profile.priceBand',
    label: '客单价区间',
    maxLength: 100,
    placeholder: '如：单次 800-1500 元，疗程卡 3000-8000 元',
  },
  targetAudience: {
    key: 'targetAudience',
    memoryKey: 'profile.targetAudience',
    label: '目标客群画像',
    maxLength: 300,
    placeholder: '如：25-42 岁一线城市注重抗衰与私密体验的女性职场人群',
  },
  brandTone: {
    key: 'brandTone',
    memoryKey: 'profile.brandTone',
    label: '品牌调性与表达风格',
    maxLength: 300,
    placeholder: '如：专业克制、温和有同理心，少用夸张营销感叹号',
  },
  businessKpi: {
    key: 'businessKpi',
    memoryKey: 'profile.businessKpi',
    label: '核心经营目标（KPI）',
    maxLength: 300,
    placeholder: '如：本季度重点提升小红书引流到店率与老客复购率',
  },
};

export const BUSINESS_PROFILE_DIMENSIONS: readonly BusinessProfileDimensionMeta[] = BUSINESS_PROFILE_KEYS.map(
  (key) => BUSINESS_PROFILE_META[key],
);

export type BusinessProfileFields = Readonly<Record<BusinessProfileKey, string | null>>;
export type BusinessProfileFieldSource = 'BRAND' | 'STORE' | 'EMPTY';

export interface BusinessProfileViewDto {
  readonly storeId: string | null;
  readonly storeName: string | null;
  readonly brandProfile: BusinessProfileFields;
  readonly storeProfile: BusinessProfileFields;
  readonly effectiveProfile: BusinessProfileFields;
  readonly fieldSources: Readonly<Record<BusinessProfileKey, BusinessProfileFieldSource>>;
  readonly lastUpdated: {
    readonly byUserId: string | null;
    readonly byName: string | null;
    readonly sourceType: TenantAgentMemorySourceType | null;
    readonly updatedAt: string | null;
  } | null;
  readonly canEditBrand: boolean;
  readonly canEditStore: boolean;
}

export interface MemoryTokenBreakdownDto {
  readonly profile: number;
  readonly team: number;
  readonly personal: number;
  readonly total: number;
  readonly budget: number;
}

/** 管理端实时熔断目标类型 */
export const AGENT_CIRCUIT_BREAKER_TARGETS = ['TENANT', 'AGENT_PRESET'] as const;
export const AgentCircuitBreakerTargetSchema = z.enum(AGENT_CIRCUIT_BREAKER_TARGETS);
export type AgentCircuitBreakerTarget = z.infer<typeof AgentCircuitBreakerTargetSchema>;

/** 商家端 Agent 会话列表项 DTO（SSOT） */
export interface AgentSessionDto {
  readonly id: SessionId;
  readonly storeId: string | null;
  readonly createdBy: string;
  readonly agentCode: string;
  /** 会话锁定的数字员工模板版本号（历史会话为 null） */
  readonly presetVersion?: number | null;
  /** 创建会话时若为 LITE 临时雇佣员工返回 true，提示前端首轮将弹出确认卡 */
  readonly tempHireRequired?: boolean;
  readonly title: string;
  readonly titleSource: AgentSessionTitleSource;
  readonly status: AgentSessionStatus;
  readonly visibilityScope: AgentSessionVisibility;
  readonly spawnSource: AgentSpawnSource;
  readonly eventCount: number;
  readonly lastEventSeq?: number;
  readonly lastRunId: string | null;
  readonly lastActiveAt: string;
  readonly archivedAt: string | null;
  readonly createdAt: string;
  /** 批量投影的可读名称、写权限与会话轨道状态（向后兼容可选） */
  readonly agentName?: string;
  readonly createdByName?: string;
  readonly storeName?: string | null;
  readonly canWrite?: boolean;
  readonly hasActiveRun?: boolean;
  readonly hasPendingApproval?: boolean;
}

/** 渐进授权规则可读投影 DTO（SSOT） */
export interface ProgressiveTrustViewDto {
  readonly id: string;
  readonly tenantId: string;
  readonly scope: TenantAgentMemoryScope;
  readonly storeId: string | null;
  readonly agentCode: string | null;
  readonly memoryKey: string;
  readonly actionType: string;
  readonly content: string;
  readonly consecutiveApprovedCount: number;
  readonly upgradedToAuto: boolean;
  readonly upgradedAt: string | null;
  readonly updatedAt: string;
  readonly agentName: string;
  readonly storeName: string | null;
  readonly actionLabel: string;
  readonly upgradedByName: string | null;
}

/** 商家端 Agent 会话详情 DTO（复用 Session 窗口快照与实时活跃/排队 Turn 视图，彻底移除 activeRunId） */
export interface AgentSessionDetailDto extends AgentSessionDto, Pick<import('./agent-durable.js').SessionSnapshotPayload, 'asyncInboxItems' | 'asyncInboxCount'> {
  readonly primaryThreadId: AgentThreadId | null;
  readonly snapshotSeq: number;
  readonly oldestSeq: number | null;
  readonly hasEarlier: boolean;
  readonly messages: readonly ProjectedSessionMessage[];
  readonly activeTurn: ActiveTurnViewDto | null;
  readonly queuedTurns: readonly QueuedTurnViewDto[];
}

/** 商家端发送消息回执 DTO（由 agent-durable.ts 定义并统一导出） */
export type { SendMessageReceiptDto } from './agent-durable.js';

/** 数字员工 Preset、11 项 Harness 策略强校验与 8 类内置工具字典 */
export * from './agent-preset.js';
