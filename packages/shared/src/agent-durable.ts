import { z } from 'zod';
import {
  AgentLedgerEntryIdSchema,
  AgentTurnIdSchema,
  UserIdSchema,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnId,
  type FileId,
  type SessionId,
  type UserId,
} from './ids.js';

/** Agent 对话分支 Thread 状态 */
export const AGENT_THREAD_STATUSES = ['ACTIVE', 'COMPLETED', 'ARCHIVED'] as const;
export const AgentThreadStatusSchema = z.enum(AGENT_THREAD_STATUSES);
export type AgentThreadStatus = z.infer<typeof AgentThreadStatusSchema>;

/** Agent 持久任务 Turn 状态（8 态，L1+L2 核心使用 QUEUED/RUNNING/WAITING/COMPLETED/FAILED，其余供 L3 协议位预留） */
export const AGENT_TURN_STATUSES = [
  'QUEUED',
  'RUNNING',
  'WAITING',
  'PAUSED',
  'CANCELLING',
  'COMPLETED',
  'CANCELLED',
  'FAILED',
] as const;
export const AgentTurnStatusSchema = z.enum(AGENT_TURN_STATUSES);
export type AgentTurnStatus = z.infer<typeof AgentTurnStatusSchema>;

/** Agent 统一执行账本条目类型（5 态） */
export const AGENT_LEDGER_ENTRY_KINDS = [
  'LLM_STEP',
  'TOOL_CALL',
  'WAIT_SIGNAL',
  'DELEGATION',
  'COMPACTION',
] as const;
export const AgentLedgerEntryKindSchema = z.enum(AGENT_LEDGER_ENTRY_KINDS);
export type AgentLedgerEntryKind = z.infer<typeof AgentLedgerEntryKindSchema>;

/** Agent 统一执行账本条目状态（7 态） */
export const AGENT_LEDGER_ENTRY_STATUSES = [
  'PLANNED',
  'DISPATCHED',
  'WAITING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'NEEDS_RECONCILE',
] as const;
export const AgentLedgerEntryStatusSchema = z.enum(AGENT_LEDGER_ENTRY_STATUSES);
export type AgentLedgerEntryStatus = z.infer<typeof AgentLedgerEntryStatusSchema>;

/** 工具崩溃恢复副作用核实级别（4 级） */
export const TOOL_RECOVERY_POLICIES = [
  'SAFE_RETRY',
  'IDEMPOTENT_REPLAY',
  'VERIFY_BEFORE_RETRY',
  'MANUAL_RECONCILE',
] as const;
export const ToolRecoveryPolicySchema = z.enum(TOOL_RECOVERY_POLICIES);
export type ToolRecoveryPolicy = z.infer<typeof ToolRecoveryPolicySchema>;

/** Thread 消息受理排队策略（2 态：工作台独立排队 / 私域防抖合并） */
export const THREAD_IN_FLIGHT_POLICIES = ['SEPARATE_QUEUE', 'COALESCE_NEXT'] as const;
export const ThreadInFlightPolicySchema = z.enum(THREAD_IN_FLIGHT_POLICIES);
export type ThreadInFlightPolicy = z.infer<typeof ThreadInFlightPolicySchema>;

/** Durable Runtime L1+L2 内核不变量常量（SSOT） */
export const AGENT_DURABLE_INVARIANTS = {
  /** Turn 租约 TTL：30 秒 */
  LEASE_TTL_MS: 30_000,
  /** Turn 租约心跳续租周期：10 秒 */
  LEASE_RENEW_INTERVAL_MS: 10_000,
  /** PG 兜底轮询周期：2.5 秒 */
  FALLBACK_POLL_INTERVAL_MS: 2_500,
  /** 崩溃接管默认最大重试次数（毒丸保护） */
  DEFAULT_TURN_MAX_RETRIES: 3,
  /** 大 Payload COS Spill 阈值（UTF-8 字节数：64KB） */
  PAYLOAD_SPILL_THRESHOLD_BYTES: 65_536,
  /** 私域防抖默认窗口（ms） */
  COALESCE_DEFAULT_DEBOUNCE_MS: 2_500,
  /** 私域防抖默认最长窗口（ms） */
  COALESCE_DEFAULT_MAX_DEBOUNCE_MS: 6_000,
  /** 单 Turn 最多合并片段数 */
  COALESCE_MAX_SEGMENTS: 10,
  /** 单 Turn 合并最大累计字符数 */
  COALESCE_MAX_CHARS: 8_000,
  /** COS 异步冷归档静默阈值：30 分钟 */
  COLD_ARCHIVE_IDLE_MS: 30 * 60 * 1_000,
  /** 统一 Wait Deadline 守护任务单批扫描上限 */
  WAIT_DEADLINE_SWEEP_BATCH_SIZE: 200,
} as const;

/** 6 类统一挂起等待类型（L3 Wait/Signal 单一真源） */
export const AGENT_WAIT_KINDS = [
  'HITL_APPROVAL',
  'OAUTH_AUTH',
  'ASYNC_TOOL_HANDS',
  'SUBAGENT',
  'MANUAL_RECONCILE',
  'TIMER',
] as const;
export type WaitKind = (typeof AGENT_WAIT_KINDS)[number];
export const WaitKindSchema = z.enum(AGENT_WAIT_KINDS);

/** 6 类 Wait 默认截止时间与取消核实超时常量（ms） */
export const WAIT_DEFAULT_DEADLINE_MS = {
  HITL_APPROVAL: 24 * 60 * 60 * 1_000,
  OAUTH_AUTH: 24 * 60 * 60 * 1_000,
  MANUAL_RECONCILE: 72 * 60 * 60 * 1_000,
  ASYNC_TOOL_HANDS: 15 * 60 * 1_000,
  SUBAGENT: 15 * 60 * 1_000,
  CANCEL_VERIFY_TIMEOUT_MS: 30 * 1_000,
} as const;

/** 统一外部唤醒信号键构造器（与 agent_ledger_entries.signal_key 对齐） */
export const SignalKeys = {
  hitl: (approvalId: string) => `hitl:${approvalId}` as const,
  auth: (authRequestId: string) => `auth:${authRequestId}` as const,
  exec: (executionId: AgentLedgerEntryId) => `exec:${executionId}` as const,
  subagent: (delegationId: string) => `subagent:${delegationId}` as const,
  reconcile: (entryId: AgentLedgerEntryId) => `reconcile:${entryId}` as const,
  timer: (entryId: AgentLedgerEntryId) => `timer:${entryId}` as const,
} as const;

/** L4 异常核实三态裁决枚举 */
export const RECONCILE_DECISIONS = ['CONFIRMED_DONE', 'RETRY', 'ABORT'] as const;
export type ReconcileDecision = (typeof RECONCILE_DECISIONS)[number];
export const ReconcileDecisionSchema = z.enum(RECONCILE_DECISIONS);

/** 运行中 Steer 纠偏指令项（持久化在 agent_turns.pending_steers_json） */
export const PendingSteerItemSchema = z.object({
  steerId: z.string().min(1).max(64),
  text: z.string().min(1).max(4000),
  actorUserId: UserIdSchema,
  createdAt: z.string().datetime(),
});
export type PendingSteerItem = z.infer<typeof PendingSteerItemSchema>;

/** Brain-Hands 异步执行状态枚举 */
export const HANDS_EXECUTION_STATUSES = [
  'ACCEPTED',
  'RUNNING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'NOT_FOUND',
] as const;
export type HandsExecutionStatus = (typeof HANDS_EXECUTION_STATUSES)[number];
export const HandsExecutionStatusSchema = z.enum(HANDS_EXECUTION_STATUSES);

/** 桌面端 Hands WSS 异步/查证/取消协议载荷契约 */
export interface HandsWsDispatchPayload {
  readonly executionId: AgentLedgerEntryId;
  readonly turnId: AgentTurnId;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly timeoutMs: number;
  readonly idempotencyKey: string;
}

export interface HandsWsAckPayload {
  readonly executionId: AgentLedgerEntryId;
  readonly accepted: boolean;
  readonly externalJobId?: string;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface HandsWsResultPayload {
  readonly executionId: AgentLedgerEntryId;
  readonly idempotencyKey: string;
  readonly status: 'COMPLETED' | 'FAILED' | 'CANCELLED';
  readonly output?: string;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly evidenceRefs?: Record<string, unknown>;
}

export interface HandsWsQueryPayload {
  readonly executionId: AgentLedgerEntryId;
}

export interface HandsWsCancelPayload {
  readonly executionId: AgentLedgerEntryId;
  readonly reason?: string;
}

export interface HandsWsMessagePayloads {
  readonly 'hands.dispatch': HandsWsDispatchPayload;
  readonly 'hands.ack': HandsWsAckPayload;
  readonly 'hands.result': HandsWsResultPayload;
  readonly 'hands.query': HandsWsQueryPayload;
  readonly 'hands.cancel': HandsWsCancelPayload;
}

/** 运行中控制面 Redis Pub/Sub 消息载荷 */
export interface AgentTurnControlSignal {
  readonly action: 'CANCEL' | 'PAUSE' | 'STEER';
  readonly reason?: string;
}

export const AgentTurnReconcileBodySchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(64),
  decision: ReconcileDecisionSchema,
  externalRef: z.string().trim().max(120).optional(),
  note: z.string().trim().max(500).optional(),
});
export type AgentTurnReconcileBody = z.infer<typeof AgentTurnReconcileBodySchema>;

export const AgentTurnSteerBodySchema = z.object({
  steerId: z.string().trim().min(1).max(64),
  text: z.string().trim().min(1).max(4000),
});
export type AgentTurnSteerBody = z.infer<typeof AgentTurnSteerBodySchema>;

export const AgentTurnCancelBodySchema = z
  .object({
    reason: z.string().trim().max(200).optional(),
  })
  .default({});
export type AgentTurnCancelBody = z.infer<typeof AgentTurnCancelBodySchema>;

/** 保留引用以防未用告警 */
export const _AgentDurableSchemasRef = {
  AgentLedgerEntryIdSchema,
  AgentTurnIdSchema,
} as const;

/** Thread 受理与防抖合并策略配置 */
export interface ThreadIntakePolicy {
  readonly debounceWindowMs: number;
  readonly maxDebounceMs: number;
  readonly inFlightPolicy: ThreadInFlightPolicy;
  readonly maxCoalesceSegments: number;
  readonly maxCoalesceChars: number;
}

export const ThreadIntakePolicySchema = z.object({
  debounceWindowMs: z.number().int().min(0).max(60_000),
  maxDebounceMs: z.number().int().min(0).max(120_000),
  inFlightPolicy: ThreadInFlightPolicySchema,
  maxCoalesceSegments: z.number().int().min(1).max(50).default(AGENT_DURABLE_INVARIANTS.COALESCE_MAX_SEGMENTS),
  maxCoalesceChars: z.number().int().min(100).max(100_000).default(AGENT_DURABLE_INVARIANTS.COALESCE_MAX_CHARS),
});

/** 商家端工作台默认受理策略：立即独立排队，不合并 */
export const WORKBENCH_DEFAULT_INTAKE_POLICY: ThreadIntakePolicy = {
  debounceWindowMs: 0,
  maxDebounceMs: 0,
  inFlightPolicy: 'SEPARATE_QUEUE',
  maxCoalesceSegments: AGENT_DURABLE_INVARIANTS.COALESCE_MAX_SEGMENTS,
  maxCoalesceChars: AGENT_DURABLE_INVARIANTS.COALESCE_MAX_CHARS,
};

/** 私域渠道默认受理策略：2.5s/6s 防抖合并，上限 10 条 / 8000 字 */
export const PRIVATE_DOMAIN_DEFAULT_INTAKE_POLICY: ThreadIntakePolicy = {
  debounceWindowMs: AGENT_DURABLE_INVARIANTS.COALESCE_DEFAULT_DEBOUNCE_MS,
  maxDebounceMs: AGENT_DURABLE_INVARIANTS.COALESCE_DEFAULT_MAX_DEBOUNCE_MS,
  inFlightPolicy: 'COALESCE_NEXT',
  maxCoalesceSegments: AGENT_DURABLE_INVARIANTS.COALESCE_MAX_SEGMENTS,
  maxCoalesceChars: AGENT_DURABLE_INVARIANTS.COALESCE_MAX_CHARS,
};

/** Turn 合并输入片段结构 */
export interface TurnInputSegment {
  readonly clientRequestId: string;
  readonly content: string;
  readonly fileIds: readonly FileId[];
  readonly receivedAtIso: string;
  readonly triggeredBy: UserId;
}

/** 商家端发送消息目标态回执 DTO（SSOT · CHG-02） */
export interface SendMessageReceiptDto {
  readonly sessionId: SessionId;
  readonly threadId: AgentThreadId;
  readonly turnId: AgentTurnId;
  /** 受理返回 'QUEUED'（命中已受理幂等键则返回当前实际状态） */
  readonly status: AgentTurnStatus;
  /** ISO-8601，工作台为 now，私域防抖为窗口截止时间 */
  readonly scheduledAt: string;
  /** true 表示合并进了已有未封口防抖 Turn */
  readonly coalesced: boolean;
  /** 当前 Turn 已合并片段数（1..10） */
  readonly segmentCount: number;
}
