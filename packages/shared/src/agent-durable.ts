import { z } from 'zod';
import type { AgentThreadId, AgentTurnId, FileId, SessionId, UserId } from './ids.js';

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
