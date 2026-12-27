import { z } from 'zod';
import type {
  AgentLedgerEntryId,
  AgentRunId,
  AgentThreadId,
  AgentTurnId,
  HandoffId,
  SessionId,
  TenantId,
  TraceId,
} from './ids.js';
import type {
  AgentLedgerEntryKind,
  AgentLedgerEntryStatus,
  AgentTurnStatus,
} from './agent-durable.js';
import type { HandoffStatus, HandoffType } from './hitl-handoff.js';

/** Multi-Agent 委派模式（批次顶层统一声明，禁同批混用） */
export const DELEGATION_MODES = ['SYNC_WAIT', 'ASYNC_DELEGATE'] as const;
export const DelegationModeSchema = z.enum(DELEGATION_MODES);
export type DelegationMode = z.infer<typeof DelegationModeSchema>;

/** Dry-Run Fork 沙箱证据复现模式 */
export const FORK_EVIDENCE_MODES = ['PINNED_EVIDENCE', 'LIVE_REQUERY'] as const;
export const ForkEvidenceModeSchema = z.enum(FORK_EVIDENCE_MODES);
export type ForkEvidenceMode = z.infer<typeof ForkEvidenceModeSchema>;

/** L5 多员工委派、异步收件箱与 Fork 沙箱硬不变量（SSOT） */
export const AGENT_DELEGATION_INVARIANTS = {
  /** 最大委派嵌套深度（0=主Thread, 1=子员工, 2=孙员工） */
  MAX_DEPTH: 2,
  /** 单 Turn 最大并发在途子任务数 */
  MAX_CONCURRENT_CHILDREN: 5,
  /** 每个子任务预检最低积分估算 */
  MIN_CHILD_ESTIMATE_CREDITS: 10,
  /** 父 Thread 异步收件箱最大缓存条数 */
  ASYNC_INBOX_MAX_ITEMS: 20,
  /** Fork 沙箱单次最大推演步数 */
  FORK_MAX_STEPS: 6,
  /** Fork 沙箱单次最长执行耗时（ms） */
  FORK_TIMEOUT_MS: 60_000,
} as const;

/** 不可变证据固定条目（落库于 agent_ledger_entries.evidence_refs_json.pinnedEvidences） */
export const EvidenceRefItemSchema = z.object({
  sourceType: z.enum(['KB_DOCUMENT', 'TENANT_RECORD', 'EXTERNAL_CONNECTOR', 'ATTACHMENT']),
  sourceId: z.string().min(1).max(128),
  sourceTitle: z.string().min(1).max(200),
  versionOrHash: z.string().min(1).max(64),
  snippetDigest: z.string().max(300),
  capturedAt: z.string().datetime(),
  spillFileId: z.string().optional(),
});
export type EvidenceRefItem = z.infer<typeof EvidenceRefItemSchema>;

/** 异步委派待汇总收件箱项（持久化于父 Thread agent_thread_states[namespace='async_inbox']） */
export const AsyncInboxItemSchema = z.object({
  delegationId: z.string().min(1),
  childThreadId: z.string().min(1),
  childTurnId: z.string().min(1),
  agentCode: z.string().min(1),
  agentName: z.string().min(1),
  status: z.enum(['COMPLETED', 'FAILED', 'CANCELLED']),
  summary: z.string().max(2000),
  outputRefs: z.record(z.string(), z.string()).optional(),
  evidenceCount: z.number().int().min(0),
  completedAt: z.string().datetime(),
});
export type AsyncInboxItem = z.infer<typeof AsyncInboxItemSchema>;

/** async_inbox/updated 事件与 SSE 载荷 */
export interface AsyncInboxUpdatedEventPayload {
  readonly threadId: AgentThreadId;
  readonly count: number;
  readonly items: readonly AsyncInboxItem[];
}

/** 商家端 TaskGraph 单步视图 DTO（隐藏 runId/threadId/堆栈，depth=2 压平为单行） */
export interface MerchantTaskGraphStepDto {
  readonly delegationId: string;
  readonly agentCode: string;
  readonly agentName: string;
  readonly goal: string;
  readonly mode: DelegationMode;
  readonly status: 'QUEUED' | 'RUNNING' | 'WAITING_APPROVAL' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  readonly durationMs: number | null;
  readonly consumedCredits: number;
  readonly resultSummary: string | null;
  readonly failureReasonZh: string | null;
  readonly nestedSummary: string | null;
  readonly pendingApprovalId: string | null;
  readonly canRetry: boolean;
  readonly canCancel: boolean;
  readonly evidenceCount: number;
}

/** 商家端 Turn 级 TaskGraph DTO */
export interface MerchantTaskGraphDto {
  readonly sessionId: SessionId;
  readonly turnId: AgentTurnId;
  readonly mode: DelegationMode;
  readonly totalCount: number;
  readonly completedCount: number;
  readonly steps: readonly MerchantTaskGraphStepDto[];
  readonly updatedAt: string;
}

/** 管理端 TaskGraph 树节点 DTO（完整技术观测视角，敏感信息已脱敏） */
export interface AdminTaskGraphStepDto {
  readonly entryId: AgentLedgerEntryId;
  readonly stepSeq: number;
  readonly entryKind: AgentLedgerEntryKind;
  readonly toolName: string | null;
  readonly toolCallId?: string | null;
  readonly status: AgentLedgerEntryStatus;
  readonly errorCode: string | null;
  readonly evidenceCount: number;
  readonly pinnedEvidences: readonly EvidenceRefItem[];
  readonly durationMs: number | null;
  readonly inputSummary?: string;
  readonly resultSummary?: string;
}

export interface AdminTaskGraphNodeDto {
  readonly threadId: AgentThreadId;
  readonly parentThreadId: AgentThreadId | null;
  readonly depth: number;
  readonly agentCode: string;
  readonly agentName: string;
  readonly turnId: AgentTurnId;
  readonly runIds: readonly AgentRunId[];
  readonly traceId: TraceId;
  readonly status: AgentTurnStatus;
  readonly totalDurationMs: number;
  readonly consumedCredits: number;
  readonly steps: readonly AdminTaskGraphStepDto[];
  readonly children: readonly AdminTaskGraphNodeDto[];
}

/** 管理端会话列表项 DTO（批量补齐可读名称，禁止裸 ID 替代业务名） */
export interface AdminAgentSessionListItemDto {
  readonly sessionId: SessionId;
  readonly tenantId: TenantId;
  readonly tenantName: string;
  readonly storeId: string | null;
  readonly storeName: string | null;
  readonly createdBy: string;
  readonly creatorName: string;
  readonly agentCode: string;
  readonly agentName: string;
  readonly title: string;
  readonly status: string;
  readonly spawnSource: string;
  readonly eventCount: number;
  readonly delegationCount: number;
  readonly handoffCount: number;
  readonly hasError: boolean;
  readonly hasActiveRun: boolean;
  readonly lastTraceId: string | null;
  readonly lastActiveAt: string;
  readonly createdAt: string;
}

/** Dry-Run Fork 沙箱写操作拦截记录 */
export interface DryRunInterceptRecord {
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly reason: string;
  readonly estimatedCredits: number;
}

/** LIVE_REQUERY 证据差异项 */
export interface ForkEvidenceDiffItem {
  readonly toolName: string;
  readonly hasChanges: boolean;
  readonly addedIds: readonly string[];
  readonly removedIds: readonly string[];
  readonly changedIds: readonly string[];
}

/** PINNED_EVIDENCE 命中降级提示 */
export interface PinnedEvidenceNotice {
  readonly toolName: string;
  readonly matchMode: 'TOOL_LEVEL_FALLBACK' | 'PINNED_MISS_EMPTY';
  readonly count: number;
}

/** 管理端交接血缘摘要 DTO */
export interface AdminHandoffLineageItemDto {
  readonly handoffId: HandoffId;
  readonly sourceSessionId: SessionId | null;
  readonly targetSessionId: SessionId | null;
  readonly fromAgentCode: string;
  readonly fromAgentName: string;
  readonly toAgentCode: string;
  readonly toAgentName: string;
  readonly handoffType: HandoffType;
  readonly status: HandoffStatus;
  readonly hopCount: number;
  readonly createdAt: string;
  readonly completedAt: string | null;
}

/** 商家端补跑/取消单条子任务请求体 */
export const DelegationActionBodySchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
  reason: z.string().trim().max(200).optional(),
});
export type DelegationActionBody = z.infer<typeof DelegationActionBodySchema>;
