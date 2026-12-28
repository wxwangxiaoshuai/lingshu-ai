import type { z } from 'zod';
import type {
  A2UIUserAction,
  A2UIV1Message,
  AgentAbortTiming,
  AgentLedgerEntryId,
  AgentOutputComplianceMode,
  AgentRunId,
  AgentThreadId,
  AgentTraceLink,
  AgentTurnEndReason,
  AgentTurnId,
  AppError,
  AssetId,
  CardStateEventPayload,
  ComplianceAnnotationItem,
  FileId,
  HandoffPacket,
  HarnessRunPolicyInput,
  MaterializeProgressItem,
  PermissionCode,
  ResolvedHarnessRunPolicy,
  SessionId,
  SystemCapabilityPackCode,
  TenantContext,
  TenantId,
  ToolRecoveryPolicy,
  WebSearchMode,
} from '@lingshu/shared';
import type { DynamicToolGovernanceSnapshot, HitlBeforeToolDecision } from '../ports/extension-ports.js';
import type { DurableCommitPort, LlmRecoveryPort, ToolVerifyInput, ToolVerifyResult } from './durable-types.js';
import type { TurnRecoveryOutcome } from './turn-recovery.js';
import type { RunCancelReason, ToolGovernanceMetadata } from './hitl-types.js';

export type CoreChatContentPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly imageUrl: string; readonly mimeType?: string }
  | { readonly type: 'audio'; readonly data: string; readonly format: 'wav' | 'mp3' | 'm4a' | 'ogg' | 'webm' }
  | { readonly type: 'video'; readonly videoUrl: string; readonly mimeType?: string }
  | { readonly type: 'file'; readonly fileUrl: string; readonly mimeType: string; readonly fileName?: string };

export interface CoreToolCall {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: unknown;
}

export interface CoreChatMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string | readonly CoreChatContentPart[];
  readonly cacheable?: boolean;
  readonly toolCalls?: readonly CoreToolCall[];
  readonly toolCallId?: string;
  readonly toolName?: string;
}

export interface CoreToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: z.ZodTypeAny;
  /** 外部连接器工具归一化后的原始 JSON Schema（D7 / P0-2） */
  readonly rawJsonSchema?: Record<string, unknown>;
}

/** 工具执行时透传的向后兼容上下文（供异步媒资绑定 executionId/approvalId、同轮来源累积等使用） */
export interface ToolExecuteContext {
  readonly turnId?: AgentTurnId;
  readonly executionId?: AgentLedgerEntryId;
  /** true 表示 946 无人值守主动巡检或后台无头 Turn，工具可据此区分实时工作台与离线入队 */
  readonly isHeadless?: boolean;
  readonly approvedHitlContext?: {
    readonly approvalId: string;
    readonly decidedBy: string;
    readonly decidedByRole: string;
  };
  /** 当前 Turn 作用域可变状态容器（供 web_search/web_fetch 累积去重来源、缓存动态估价等） */
  readonly turnState?: Map<string, unknown>;
}

/** 动态余额只读预检结果（供动态模型路由工具在 ToolPlane Step ① 最前置校验） */
export interface DynamicQuotaEstimateResult {
  readonly available: boolean;
  readonly unavailableReason?: string;
  readonly meterKey?: string;
  readonly estimatedPoints?: number;
  readonly quotaBlocked?: {
    readonly requiredPoints?: number;
    readonly availablePoints?: number;
    readonly a2uiCard?: A2UIV1Message;
    readonly message?: string;
  };
}

export interface ToolSpec<TParams extends z.ZodTypeAny = z.ZodTypeAny> extends ToolGovernanceMetadata {
  readonly name: string;
  readonly displayName?: string;
  readonly description: string;
  readonly parameters: TParams;
  readonly rawJsonSchema?: Record<string, unknown>;
  readonly requiredPermission?: PermissionCode;
  /** 可选工具级最低套餐要求（在 Pack 剪枝阶段剔除低档位不可用工具，并在执行前二次兜底） */
  readonly minPlanCode?: import('@lingshu/shared').PlanCode;
  /** 可选角色白名单（如仅限 tenant_owner 的系统工具），在能力包剪枝与 ToolPlane Step 4 双重生效 */
  readonly allowedRoles?: readonly TenantContext['role'][];
  /** 可选只读前置业务守卫（在 ToolPlane Step 4、HITL 挂起前执行，拦截对象级越权避免先建垃圾审批单） */
  beforeHitlGuard?(ctx: TenantContext, args: z.infer<TParams>): Promise<void>;
  /** 可选单轮最大调用次数上限（基于当前 Turn 的 tool/result 耐久事件流统计，无状态防刷） */
  readonly maxCallsPerTurn?: number;
  /** 可选动态余额只读预检（ToolPlane Step ① 优先调用，替代静态 meterKey 供动态模型路由使用） */
  resolveDynamicQuotaEstimate?(ctx: TenantContext, rawArgs: unknown): Promise<DynamicQuotaEstimateResult>;
  readonly timeoutMs?: number;
  readonly retryable?: boolean;
  /** 无人值守只读安全红线显式白名单标记：仅标注 true 且 L1_AUTO 且非外部写的工具允许在无人值守模式下运行 */
  readonly isReadOnly?: boolean;
  readonly complianceCheckInput?: boolean;
  readonly connectorId?: string;
  /** 可选：从运行时工具入参动态解析连接器 ID（供 sys_connector_request_oauth 复用 ToolPlane 步骤 ⑤ SUSPEND_AUTH） */
  readonly resolveDynamicConnectorId?: (args: Record<string, unknown>) => string | undefined;
  readonly rawToolName?: string;
  readonly meterKey?: string | null;
  /** 计量实扣归属：TOOL_PLANE（默认）由 ToolPlane Hold/Commit；DOWNSTREAM_SERVICE 仅在 Step 1 只读预检，由下游服务唯一扣费防双扣 */
  readonly billingOwnership?: 'TOOL_PLANE' | 'DOWNSTREAM_SERVICE';
  /** 归属的系统能力包代码（由 prunePacksForContext 自动打标，供跨 Worker 恢复重装） */
  readonly systemPackCode?: SystemCapabilityPackCode;
  readonly dynamicGovernance?: DynamicToolGovernanceSnapshot;
  /** 崩溃恢复副作用核实级别（D6：isWriteExternal=true 的工具严禁缺省或声明为 SAFE_RETRY） */
  readonly recoveryPolicy?: ToolRecoveryPolicy;
  /** 执行模式：SYNC（默认）或 ASYNC_HANDS（派发后落 WAITING 释放 Worker 并发槽） */
  readonly executionMode?: 'SYNC' | 'ASYNC_HANDS';
  /** 异步 Hands 工具默认等待超时（ms，缺省 15m） */
  readonly defaultTimeoutMs?: number;
  /** L3 VERIFY_BEFORE_RETRY 专用：向上游查证原 executionId 执行终态 */
  verifyHandler?(ctx: TenantContext, input: ToolVerifyInput): Promise<ToolVerifyResult>;
  execute(
    ctx: TenantContext,
    args: z.infer<TParams>,
    signal: AbortSignal,
    execCtx?: ToolExecuteContext,
  ): Promise<unknown>;
}

export interface ToolExecutionOutcome {
  readonly ok: boolean;
  readonly output: string;
  readonly durationMs: number;
  readonly spilled: boolean;
  readonly spillFileId?: FileId;
  readonly errorCode?: string;
  readonly chargedPoints?: number;
  /** 服务端工具产出的受信任 lingshu.business A2UI 业务卡帧（由 step-loop-tools 统一推流并落盘） */
  readonly emittedA2uiCards?: readonly A2UIV1Message[];
  readonly suspendedHitl?: {
    readonly approvalId: string;
    readonly a2uiCard?: A2UIV1Message;
    readonly summary?: string;
  };
  readonly suspendedAuth?: {
    readonly authRequestId: string;
    readonly a2uiCard: A2UIV1Message;
    readonly summary: string;
  };
  readonly asyncDispatched?: {
    readonly externalJobId?: string;
    readonly billingHoldId?: string | null;
    readonly timeoutMs?: number;
    readonly evidenceRefs?: Record<string, unknown>;
    readonly a2uiCard?: A2UIV1Message;
    readonly cardStateUpdate?: CardStateEventPayload;
  };
  readonly timerScheduled?: {
    readonly scheduledWakeAtIso: string;
    readonly summary?: string;
  };
  readonly quotaBlocked?: {
    readonly requiredPoints?: number;
    readonly availablePoints?: number;
    readonly a2uiCard?: A2UIV1Message;
    readonly message?: string;
  };
}

export interface LlmUsageStats {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheHitTokens: number;
  readonly chargedPoints: number;
}

export type LlmStreamChunk =
  | { readonly type: 'reasoning-delta'; readonly delta: string }
  | { readonly type: 'text-delta'; readonly delta: string }
  | { readonly type: 'tool-call'; readonly toolCall: CoreToolCall }
  | { readonly type: 'finish'; readonly usage: LlmUsageStats };

export interface LlmStreamPort {
  stream(
    ctx: TenantContext,
    input: {
      readonly profileKey: string;
      readonly idempotencyKey: string;
      readonly messages: readonly CoreChatMessage[];
      readonly tools: readonly CoreToolDefinition[];
      readonly enableThinking?: boolean;
      readonly reasoningEffort?: 'high';
      readonly agentTrace?: AgentTraceLink;
      readonly affinityKey?: string;
      readonly signal: AbortSignal;
    },
  ): AsyncIterable<LlmStreamChunk>;

  summarize?(
    ctx: TenantContext,
    input: {
      readonly profileKey: string;
      readonly idempotencyKey: string;
      readonly systemPrompt: string;
      readonly userPrompt: string;
      readonly maxOutputTokens?: number;
    },
  ): Promise<{ readonly text: string; readonly usage: LlmUsageStats }>;
}

export interface LingshuSessionHeader {
  readonly version: 4;
  readonly id: SessionId;
  readonly createdAt: number;
  readonly isSeeded: boolean;
  readonly parentSession?: SessionId;
  readonly rootSession?: SessionId;
  readonly agentPreset?: string;
}

export interface LingshuSessionEvent {
  readonly type:
    | 'user/message'
    | 'user/steer'
    | 'attachment/materialized'
    | 'assistant/message'
    | 'tool/call'
    | 'tool/result'
    | 'turn/start'
    | 'turn/end'
    | 'turn/state_changed'
    | 'turn/error'
    | 'card/state_updated'
    | 'step/start'
    | 'step/end'
    | 'compaction/summary'
    | 'session/title'
    | 'session/end-seed'
    | 'a2ui/surface'
    | 'system/timer_fired'
    | 'plugin:lingshu/compliance-annotate'
    | 'plugin:lingshu/handoff-seed'
    | 'plugin:lingshu/hitl-suspended'
    | 'plugin:lingshu/hitl-resumed'
    | 'plugin:lingshu/auth-suspended'
    | 'plugin:lingshu/auth-resumed'
    | 'plugin:lingshu/reconcile-required';
  readonly seq: number;
  readonly time: number;
  readonly turnId?: AgentTurnId | null;
  readonly data: Record<string, unknown>;
  readonly ignorable?: true;
  readonly surfaceOp?: 'append' | { readonly op: 'replace'; readonly startSeq: number; readonly endSeq: number };
  readonly sourceEventSeqs?: readonly number[];
}

export interface LoadedSessionArchive {
  readonly header: LingshuSessionHeader;
  readonly inheritedEventCount: number;
  readonly events: LingshuSessionEvent[];
  readonly archiveVersion: number;
  readonly archiveFileId: FileId | null;
}

export interface ArchiveStorePort {
  loadSessionArchive(tenantId: TenantId, sessionId: SessionId): Promise<LoadedSessionArchive>;
  saveSessionCheckpoint(
    ctx: TenantContext,
    input: {
      readonly sessionId: SessionId;
      readonly runId: AgentRunId;
      readonly header: LingshuSessionHeader;
      readonly inheritedEventCount: number;
      readonly events: readonly LingshuSessionEvent[];
      readonly expectedVersion: number;
      readonly previousArchiveFileId?: FileId | null;
      readonly skipLockCheck?: boolean;
    },
  ): Promise<{ readonly saved: boolean; readonly nextVersion: number; readonly archiveFileId?: FileId }>;
}

export interface StreamSinkPort {
  emitStepUpdate(payload: {
    readonly step: string;
    readonly status: 'running' | 'done' | 'failed';
    readonly summary?: string;
    readonly details?: readonly MaterializeProgressItem[];
  }): Promise<void>;
  emitThinking(delta: string): Promise<void>;
  emitText(delta: string): Promise<void>;
  emitA2ui(message: A2UIV1Message): Promise<void>;
  emitCardState?(payload: CardStateEventPayload): Promise<void>;
  emitComplianceAnnotate(annotations: readonly ComplianceAnnotationItem[]): Promise<void>;
}

export interface OutputPipelineInstance {
  pushModelText(rawDelta: string): Promise<void>;
  getAccumulatedPlainText(): string;
  getCollectedA2uiSurfaces(): readonly A2UIV1Message[];
  drainStepSnapshot(): Promise<{ readonly plainText: string; readonly a2uiSurfaces: readonly A2UIV1Message[] }>;
  finalize(): Promise<{
    readonly finalPlainText: string;
    readonly a2uiSurfaces: readonly A2UIV1Message[];
    readonly annotations: readonly ComplianceAnnotationItem[];
    readonly complianceFallbackApplied: boolean;
  }>;
}

export type OutputPipelineFactory = (input: {
  readonly ctx: TenantContext;
  readonly mode: AgentOutputComplianceMode;
  readonly sink: StreamSinkPort;
}) => OutputPipelineInstance;

export interface InputComplianceChecker {
  checkInputBlocked(ctx: TenantContext, serializedInput: string): Promise<boolean>;
}

export interface SpillStoragePort {
  saveSpill(ctx: TenantContext, input: { readonly toolName: string; readonly toolCallId: string; readonly content: string }): Promise<FileId>;
}

export interface AttachmentResolverPort {
  resolve(ctx: TenantContext, fileIds: readonly FileId[]): Promise<{
    readonly userImages: readonly { readonly imageUrl: string; readonly mimeType: string }[];
    readonly documentAttachments: readonly { readonly fileId: string; readonly fileName: string; readonly mimeType: string }[];
  }>;
}

export interface RunCoordinationPort {
  isCancelled(tenantId: TenantId, runId: AgentRunId): Promise<boolean>;
  getCancelReason?(tenantId: TenantId, runId: AgentRunId): Promise<RunCancelReason | null>;
}

export interface RunMetricsRecorderPort {
  completeRun(
    tenantId: TenantId,
    runId: AgentRunId,
    metrics: {
      readonly status: 'COMPLETED' | 'ABORTED' | 'FAILED';
      readonly turnEndReason: AgentTurnEndReason;
      readonly abortTiming: AgentAbortTiming | null;
      readonly stepCount: number;
      readonly ttftMs: number | null;
      readonly firstStepMs: number | null;
      readonly totalDurationMs: number;
      readonly toolCallCount: number;
      readonly toolSuccessCount: number;
      readonly toolErrorCount: number;
      readonly toolTotalMs: number;
      readonly inputTokens: number;
      readonly outputTokens: number;
      readonly cacheHitTokens: number;
      readonly cacheHitRateBps: number;
      readonly consumedCredits: number;
      readonly wastedCredits: number;
      readonly wastedCreditRatioBps: number;
      readonly errorCode: string | null;
    },
  ): Promise<void>;
}

export interface ResolvedSelectedAssetsResult {
  /** 结构化企业素材清单上下文文本（含 assetId、标题、标签、摘要与 WARNING 合规提醒） */
  readonly contextBlock: string | null;
  /** 支持视觉能力时，按勾选顺序直通注入的图片列表（最多前 4 张） */
  readonly visionImages: readonly { readonly imageUrl: string; readonly mimeType: string }[];
}

export interface SelectedAssetResolverPort {
  resolve(params: {
    readonly ctx: TenantContext;
    readonly assetIds: readonly AssetId[];
    readonly supportsVision: boolean;
    readonly maxVisionImages: number;
  }): Promise<ResolvedSelectedAssetsResult>;
}

export interface ExecuteAgentRunInput {
  readonly collaboration?: {
    readonly delegation: import('../ports/delegation-handoff.port.js').DelegationDispatchPort;
    readonly handoff: import('../ports/delegation-handoff.port.js').HandoffDispatchPort;
    readonly parentThreadId: AgentThreadId | null;
    readonly depth: number;
  };
  readonly ctx: TenantContext;
  readonly sessionId: SessionId;
  readonly runId: AgentRunId;
  readonly threadId?: AgentThreadId;
  readonly turnId?: AgentTurnId;
  readonly fencingToken?: number;
  readonly retryCount?: number;
  readonly isTakeover?: boolean;
  readonly durableStore?: DurableCommitPort;
  readonly llmRecovery?: LlmRecoveryPort;
  readonly preRecoveredOutcome?: TurnRecoveryOutcome;
  readonly agentCode?: string;
  readonly presetVersion?: number;
  readonly dryRun?: boolean;
  readonly selectedConnectorIds?: readonly string[];
  readonly selectedSkillCodes?: readonly string[];
  readonly a2uiAction?: A2UIUserAction;
  readonly isHeadless?: boolean;
  /** 无人值守主动托管只读模式：双层白名单剪枝 + Step 4 硬拦截所有非只读工具与写能力包 */
  readonly unattendedReadOnlyMode?: boolean;
  /** 商家端本轮联网搜索三态开关（AUTO/ON/OFF，缺省按 AUTO） */
  readonly webSearchMode?: WebSearchMode;
  readonly userText: string;
  readonly fileIds?: readonly FileId[];
  readonly selectedAssetIds?: readonly AssetId[];
  readonly policy?: HarnessRunPolicyInput;
  readonly streamTtlSeconds?: number;
  readonly streamMaxLen?: number;
  readonly publishToStream?: boolean;
  readonly skipLockCheck?: boolean;
  readonly leaseGuard?: import('@lingshu/redis').LeaseGuard;
  readonly externalAbortSignal?: AbortSignal;
  readonly handoffPacket?: HandoffPacket;
  readonly seedEvents?: readonly {
    readonly type: 'plugin:lingshu/handoff-seed' | 'session/end-seed';
    readonly data: Record<string, unknown>;
    readonly ignorable?: true;
  }[];
  readonly streamSinkOverride?: StreamSinkPort;
}

export interface ExecuteAgentRunResult {
  readonly runId: AgentRunId;
  readonly sessionId: SessionId;
  readonly status: 'COMPLETED' | 'ABORTED' | 'FAILED';
  readonly turnEndReason: AgentTurnEndReason;
  readonly abortTiming: AgentAbortTiming | null;
  readonly finalText: string;
  readonly consumedCredits: number;
  readonly stepCount: number;
  readonly stablePrefixHash: string;
  readonly errorCode?: string | null;
  readonly appError?: AppError;
  readonly hitlApprovalId?: string;
  readonly authRequestId?: string;
}

export type BeforeToolDecision = HitlBeforeToolDecision;

export interface PendingToolCall {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: unknown;
}

export interface RunScope {
  readonly runId: AgentRunId;
  readonly sessionId: SessionId;
  readonly tenantContext: TenantContext;
  readonly policy: ResolvedHarnessRunPolicy;
  readonly abortController: AbortController;
  readonly signal: AbortSignal;
  isLockLost(): boolean;
  isUserAborted(): boolean;
  isAdminKilled(): boolean;
  abortWithReason(reason: 'USER_ABORTED' | 'ADMIN_KILLED' | 'RUN_TIMEOUT' | 'LOCK_LOST' | 'PARENT_ABORTED'): void;
  dispose(): void;
}
