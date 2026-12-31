import {
  AppError,
  DEFAULT_AGENT_CONNECTOR_POLICY,
  DEFAULT_AGENT_KB_POLICY,
  type A2UIV1Message,
  type AgentConnectorPolicy,
  type AgentInteractionMode,
  type AgentKbPolicy,
  type AgentRunId,
  type AgentSessionVisibility,
  type AgentSpawnSource,
  type AgentTurnEndReason,
  type AgentTurnId,
  type ConnectorAuthScope,
  type ConnectorOwnerScope,
  type FileId,
  type HandoffId,
  type HandoffPacket,
  type HarnessRunPolicyInput,
  type HitlLevel,
  type PermissionCode,
  type SessionId,
  type SkillCategory,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
} from '@lingshu/shared';
import type { HitlCheckpointRef } from '../core/hitl-types.js';
import type { ToolSpec } from '../core/types.js';

/** 无头后台唤醒端口（供 W2-6 Handoff、未来企微私域通道、job-worker 复用） */
export interface AgentSessionLauncherPort {
  launchHeadless(input: {
    readonly ctx: TenantContext;
    readonly sessionId?: SessionId;
    readonly agentCode?: string;
    readonly userMessage: string;
    readonly fileIds?: readonly FileId[];
    readonly visibilityScope?: AgentSessionVisibility;
    readonly spawnSource: AgentSpawnSource;
    /** 调用方自定义幂等键，缺失时按 headless:{runId} 兜底 */
    readonly idempotencyKey?: string;
    /** 首轮预置种子事件（如交接上下文/系统提示），追加于 turn/start 之前 */
    readonly seedEvents?: readonly {
      readonly type: 'plugin:lingshu/handoff-seed' | 'session/end-seed';
      readonly data: Record<string, unknown>;
      readonly ignorable?: true;
    }[];
    /** 是否向 Redis Stream 推送实时帧（默认 false） */
    readonly publishToStream?: boolean;
    readonly lineage?: {
      readonly parentSessionId?: SessionId;
      readonly rootSessionId?: SessionId;
      readonly rootTraceId?: TraceId;
      readonly handoffId?: HandoffId;
      readonly leadId?: string;
      readonly inheritedEventCount?: number;
    };
    readonly handoffPacket?: HandoffPacket;
    readonly policy?: HarnessRunPolicyInput;
  }): Promise<{
    readonly sessionId: SessionId;
    readonly runId: AgentRunId;
    readonly turnEndReason: AgentTurnEndReason;
    readonly finalText: string;
    readonly consumedCredits: number;
  }>;
}

/** HITL 工具前审批决策判别联合（H-02） */
export type HitlBeforeToolDecision =
  | { readonly decision: 'ALLOW' }
  | { readonly decision: 'DENY'; readonly reason?: string }
  | {
      readonly decision: 'SUSPEND_HITL';
      readonly approvalId: string;
      readonly a2uiCard?: A2UIV1Message;
      readonly summary?: string;
    };

/** 透传给 HitlGatePort 的动态连接器治理契约（P0-1：防止动态 L2/L3 工具绕过静态 Registry 审批） */
export interface DynamicToolGovernanceSnapshot {
  readonly connectorId: string;
  readonly rawToolName: string;
  readonly ownerScope: ConnectorOwnerScope;
  readonly authScope: ConnectorAuthScope;
  readonly hitlLevel: HitlLevel;
  readonly isWriteExternal: boolean;
  readonly requiredPermission?: PermissionCode;
  readonly meterKey?: string | null;
  readonly rawJsonSchema?: Record<string, unknown>;
  readonly allowAutoApproveOverride: boolean;
  readonly isHardRedline?: boolean;
}

/** HITL 人工审批门禁入参 */
export interface HitlEvaluateInput {
  readonly ctx: TenantContext;
  readonly sessionId: SessionId;
  readonly runId: AgentRunId;
  readonly turnId?: AgentTurnId;
  readonly agentCode: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: unknown;
  /** 动态连接器工具治理快照（优先于静态 toolGovernanceRegistry 读取，P0-1） */
  readonly toolGovernance?: DynamicToolGovernanceSnapshot;
  /** 当前 Preset 动作级 HITL 覆写与挂起检查点引用 */
  readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
  readonly checkpointRef?: HitlCheckpointRef;
}

/** 预留给 W2-5b（971）HITL 人工审批门禁挂点 */
export interface HitlGatePort {
  evaluateBeforeTool(input: HitlEvaluateInput): Promise<HitlBeforeToolDecision>;
}

/** 数字员工人设解析结果（DR-11：统一 number 版本号，补齐四元策略与动作级 HITL 覆写） */
export interface ResolvedAgentPreset {
  readonly agentCode: string;
  readonly presetVersion: number;
  readonly interactionMode?: AgentInteractionMode;
  readonly prompt: string;
  readonly allowedTools: readonly string[];
  readonly connectorPolicy?: AgentConnectorPolicy;
  readonly kbPolicy?: AgentKbPolicy;
  readonly delegateTargetCodes?: readonly string[] | null;
  readonly handoffTargetCodes?: readonly string[] | null;
  readonly boundSkillCodes?: readonly string[] | null;
  readonly harnessPolicy?: HarnessRunPolicyInput;
  readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
  readonly modelProfileKey?: string;
}

/** 数字员工人设解析挂点 */
export interface PresetResolverPort {
  resolve(
    ctx: TenantContext,
    agentCode: string,
    opts?: { readonly pinnedVersion?: number },
  ): Promise<ResolvedAgentPreset>;
  /** 可选白名单/存在性校验（供会话创建入口校验 agentCode 合法性） */
  exists?(ctx: TenantContext, agentCode: string): Promise<boolean>;
}

/** 技能可见范围解析参数（P0-2 / BR-06：白名单 + 行业专项换装 + 租户私有归属 + system_ops 隔离） */
export interface SkillResolveOptions {
  /** 当前数字员工编码（用于匹配 INDUSTRY 技能的 targetAgentCodes 自动换装） */
  readonly agentCode?: string;
  /** null/undefined = 自动发现全部可见技能（如总管家）；string[] = 官方显式白名单 */
  readonly boundSkillCodes?: readonly string[] | null;
  /** 门店在 tenant_agent_bindings 中归属给当前员工的私有技能 code */
  readonly tenantAssignedSkillCodes?: readonly string[];
  /** 是否为 AI 经营总管家（仅总管家可发现/加载 category='system_ops' 技能） */
  readonly isOrchestrator?: boolean;
}

/** 技能正文精简视图（供首轮预载与 scoped skill_load 复用） */
export interface LoadedAgentSkillContent {
  readonly skillCode: string;
  readonly scope: 'PLATFORM' | 'INDUSTRY' | 'TENANT';
  readonly category: SkillCategory;
  readonly title: string;
  readonly content: string;
  readonly requiredConnectors: readonly string[];
  readonly requiredTools: readonly string[];
  readonly requiredSystemPacks?: readonly string[];
}

/** 三层 Skill 目录注入挂点 */
export interface SkillCatalogPort {
  buildCatalogSummary(
    ctx: TenantContext,
    agentCode: string,
    opts?: SkillResolveOptions,
  ): Promise<string | undefined>;
  loadSkillContent?(
    ctx: TenantContext,
    skillCode: string,
    opts?: SkillResolveOptions,
  ): Promise<LoadedAgentSkillContent | null>;
  loadSkillsContentBatch?(
    ctx: TenantContext,
    skillCodes: readonly string[],
    opts?: SkillResolveOptions,
  ): Promise<LoadedAgentSkillContent[]>;
}

/** 租户级员工能力绑定查询窄端口（供运行时获取 boundKbIds、boundConnectorIds 与 assignedSkillCodes） */
export interface TenantAgentBindingSnapshot {
  readonly boundKbIds: readonly string[];
  readonly boundConnectorIds?: readonly string[] | null;
  readonly assignedSkillCodes: readonly string[];
  readonly pinnedSkillCodes: readonly string[];
}

/** 运行期员工外部连接器三态作用域 */
export interface AgentConnectorScope {
  readonly isOrchestrator: boolean;
  readonly boundConnectorIds: readonly string[] | null;
}

export interface TenantAgentBindingPort {
  findByAgentCode(tenantId: TenantId, agentCode: string): Promise<TenantAgentBindingSnapshot | null>;
}

/** 预留给 W2-5b（971）L3 长期记忆注入挂点 */
export interface MemorySlotPort {
  buildMemorySummary(ctx: TenantContext, agentCode: string): Promise<string | undefined>;
}

/** 租户与门店静态画像查询端口（H-10：注入层 3 缓存稳定前缀） */
export interface TenantProfileSnapshot {
  readonly tenantId: TenantId;
  readonly tenantName?: string;
  readonly industry?: string;
  readonly storeId?: StoreId;
  readonly storeName?: string;
}

export interface TenantProfilePort {
  getProfile(tenantId: TenantId, storeId?: StoreId): Promise<TenantProfileSnapshot>;
}

/** 能力中台动态连接器与工具解析窄端口（D1 / NFR-05：替代旧 McpToolProvider，零外部协议耦合） */
export interface CapabilityProviderPort {
  buildCatalogSummary(
    ctx: TenantContext,
    allowedConnectorIds?: readonly string[],
    connectorPolicy?: AgentConnectorPolicy,
    agentScope?: AgentConnectorScope,
  ): Promise<string>;
  resolveConnectorTools(
    ctx: TenantContext,
    connectorIdsOrSlugs: readonly string[],
    allowedConnectorIds?: readonly string[],
    connectorPolicy?: AgentConnectorPolicy,
    agentScope?: AgentConnectorScope,
  ): Promise<{
    readonly tools: readonly ToolSpec[];
    readonly missingConnectors: readonly string[];
    readonly blockedByPolicyConnectors?: readonly string[];
  }>;
  resolveToolsForSkill(
    ctx: TenantContext,
    requiredConnectors: readonly string[],
    requiredTools: readonly string[],
    allowedConnectorIds?: readonly string[],
    connectorPolicy?: AgentConnectorPolicy,
    agentScope?: AgentConnectorScope,
  ): Promise<{
    readonly tools: readonly ToolSpec[];
    readonly missingConnectors: readonly string[];
    readonly blockedByPolicyConnectors?: readonly string[];
  }>;
  resolveSingleTool(ctx: TenantContext, connectorId: string, rawToolName: string): Promise<ToolSpec | null>;
}

/** 工具执行前/运行期 401 授权门禁窄端口 */
export type ToolAuthCheckDecision =
  | { readonly decision: 'READY' }
  | {
      readonly decision: 'SUSPEND_AUTH';
      readonly authRequestId: string;
      readonly a2uiCard: A2UIV1Message;
      readonly summary: string;
    };

export interface ToolAuthGatePort {
  ensureCredentialReady(input: {
    readonly ctx: TenantContext;
    readonly sessionId: SessionId;
    readonly runId: AgentRunId;
    readonly turnId?: AgentTurnId;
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
    readonly turnId?: AgentTurnId;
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

/** 952 AC-23/24：计费/配额阻断精细分类，避免把预算不足或服务故障误报为缺钱 */
export type BillingBlockReason =
  | 'INSUFFICIENT_BALANCE'
  | 'RUN_BUDGET_EXCEEDED'
  | 'QUOTA_EXHAUSTED'
  | 'ACCOUNT_RESTRICTED'
  | 'SINGLE_LIMIT_EXCEEDED'
  | 'DUPLICATE_CONFLICT'
  | 'SERVICE_UNAVAILABLE';

/** 985 官方付费工具最前置逾额预检与原子预冻结窄端口（BR-09 / P1-1 / BR-11） */
export interface ToolQuotaPreCheckResult {
  readonly allowed: boolean;
  readonly requiredPoints?: number;
  readonly availablePoints?: number;
  readonly blockReason?: BillingBlockReason;
  readonly recoveryAction?: string;
  readonly a2uiCard?: A2UIV1Message;
  readonly message?: string;
}

export interface ToolBillingGatePort {
  claimWriteDispatch?(ctx: TenantContext, holdId: string | null, actionId: string): Promise<boolean>;
  releaseConfirmedFailure?(ctx: TenantContext, holdId: string, actionId: string, reason: string): Promise<void>;

  preCheckQuota(input: {
    readonly ctx: TenantContext;
    readonly meterKey: string;
    readonly toolDisplayName: string;
    readonly remainingRunCredits: number;
  }): Promise<ToolQuotaPreCheckResult>;

  holdCredits(input: {
    readonly ctx: TenantContext;
    readonly meterKey: string;
    readonly idempotencyKey: string;
    readonly connectorId: string;
    readonly rawToolName: string;
    readonly toolName: string;
  }): Promise<
    | { readonly ok: true; readonly holdId: string; readonly estimatedPoints: number }
    | {
        readonly ok: false;
        readonly requiredPoints?: number;
        readonly availablePoints?: number;
        readonly blockReason?: BillingBlockReason;
        readonly recoveryAction?: string;
        readonly a2uiCard?: A2UIV1Message;
        readonly message?: string;
      }
  >;

  commitHold(
    ctx: TenantContext,
    input: { readonly holdId: string; readonly idempotencyKey: string },
  ): Promise<{ readonly chargedPoints: number }>;

  releaseHold(
    ctx: TenantContext,
    input: {
      readonly holdId: string;
      readonly idempotencyKey: string;
      readonly reason: string;
      readonly forceCancel?: boolean;
    },
  ): Promise<void>;
}

/** 预留给后续轻量代码沙箱执行器的抽象端口（W2-5a 仅契约零容器） */
export interface SandboxExecutorPort {
  execute(
    ctx: TenantContext,
    req: { readonly language: string; readonly code: string; readonly timeoutMs: number },
    signal: AbortSignal,
  ): Promise<unknown>;
}

/** 预留给 W2-6 跨 Agent 线索交接总线挂点 */
export interface HandoffBusPort {
  dispatchHandoff(ctx: TenantContext, packet: HandoffPacket): Promise<{ readonly handoffId: HandoffId }>;
}

/** 预留给 W2-6 子智能体派发挂点 */
export interface SubagentPort {
  spawnSubagent(
    ctx: TenantContext,
    input: { readonly parentSessionId: SessionId; readonly agentCode: string; readonly prompt: string },
  ): Promise<{ readonly childSessionId: SessionId }>;
}

export const DEFAULT_PLATFORM_BASELINE_PROMPT = [
  '你是畅营家企业级智能经营助手，服务于中国中小企业商家。',
  '必须遵守广告法与平台合规红线，严禁输出违禁极限词、虚假承诺或泄露租户隐私信息。',
  '回答应专业、清晰、可执行；需要引用企业知识、读取长文档附件或核验合规风险时优先调用可用工具。',
  '面向商家的最终回复严禁输出内部 ID（如文档/切片/门店/成员/审批编号）、内部工具标识或协议错误原文；引用企业资料仅写文档标题与可用章节/页码。',
  '引用本轮 kb_search 或 web_search 返回的事实依据时，请在对应句末追加紧凑引用标记 [kb:N] 或 [web:N]（N 必须严格取自工具返回的 refIndex 编号，严禁编造不存在的编号或输出内部 ID）。',
  '调用 L2/L3 需审批确认的工具时，只要目标参数齐全请直接调用以弹出交互审批卡，不要先发文字二次追问确认；缺少必填参数时仅简短补问缺项。',
].join('\n');

export const DEFAULT_ORCHESTRATOR_PROMPT = [
  '当前角色：畅营家 AI 经营总管家（orchestrator）。',
  '职责：理解商家经营诉求，调度知识库检索、附件阅读、合规校验与系统能力包工具，给出结构化、可直接落地的经营建议与文案方案。',
  '交互纪律：L2/L3 需确认工具参数齐全直接调用弹出审批卡，不要先文字确认；查询团队加入申请调用 sys_store_team 的 sys_team_list_join_requests，勿用 sys_approval_list；无邀请权限角色发起邀请时直接回复「当前角色不能生成邀请链接，请联系老板处理」。',
].join('\n');

export function createNoopHitlGatePort(): HitlGatePort {
  return {
    async evaluateBeforeTool() {
      return { decision: 'ALLOW' };
    },
  };
}

export function createDefaultPresetResolverPort(): PresetResolverPort {
  return {
    async resolve(_ctx, agentCode) {
      return {
        agentCode: agentCode || 'orchestrator',
        presetVersion: 1,
        interactionMode: (agentCode || 'orchestrator') === 'orchestrator' ? 'orchestrator_hub' : 'orchestrator_delegated',
        prompt: DEFAULT_ORCHESTRATOR_PROMPT,
        allowedTools: ['kb_search', 'compliance_check', 'compliance_rewrite', 'read_attachment', 'skill_load'],
        connectorPolicy: DEFAULT_AGENT_CONNECTOR_POLICY,
        kbPolicy: DEFAULT_AGENT_KB_POLICY,
        modelProfileKey: 'chat.standard',
      };
    },
    async exists(_ctx, agentCode) {
      return agentCode === 'orchestrator';
    },
  };
}

export function createNoopSkillCatalogPort(): SkillCatalogPort {
  return {
    async buildCatalogSummary() {
      return undefined;
    },
  };
}

export function createNoopMemorySlotPort(): MemorySlotPort {
  return {
    async buildMemorySummary() {
      return undefined;
    },
  };
}

export function createFallbackTenantProfilePort(): TenantProfilePort {
  return {
    async getProfile(tenantId, storeId) {
      return { tenantId, ...(storeId ? { storeId } : {}) };
    },
  };
}

export function createNoopCapabilityProviderPort(): CapabilityProviderPort {
  return {
    async buildCatalogSummary() {
      return '';
    },
    async resolveConnectorTools() {
      return { tools: [], missingConnectors: [] };
    },
    async resolveToolsForSkill() {
      return { tools: [], missingConnectors: [] };
    },
    async resolveSingleTool() {
      return null;
    },
  };
}

export function createNoopToolAuthGatePort(): ToolAuthGatePort {
  return {
    async ensureCredentialReady() {
      return { decision: 'READY' };
    },
    async handleRuntimeAuthError() {
      throw AppError.of({
        code: 'CONNECTOR_AUTH_REQUIRED',
        httpStatus: 401,
        message: '连接器授权门禁未装配',
      });
    },
  };
}

export function createNoopToolBillingGatePort(): ToolBillingGatePort {
  return {
    async preCheckQuota() {
      return { allowed: true, requiredPoints: 0, availablePoints: Number.MAX_SAFE_INTEGER };
    },
    async holdCredits() {
      return { ok: true, holdId: '', estimatedPoints: 0 };
    },
    async commitHold() {
      return { chargedPoints: 0 };
    },
    async releaseHold() {
      return;
    },
  };
}

export function createNoopSandboxExecutorPort(): SandboxExecutorPort {
  return {
    async execute() {
      throw AppError.of({
        code: 'VALIDATION_FAILED',
        httpStatus: 422,
        message: '代码沙箱执行器尚未启用',
      });
    },
  };
}
