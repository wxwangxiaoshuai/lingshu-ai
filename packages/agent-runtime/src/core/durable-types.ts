import type {
  AgentLedgerEntryId,
  AgentLedgerEntryKind,
  AgentLedgerEntryStatus,
  AgentRunId,
  AgentThreadId,
  AgentTurnId,
  FileId,
  HoldId,
  SessionId,
  TenantContext,
  TenantId,
  ToolRecoveryPolicy,
  WaitKind,
} from '@lingshu/shared';
import type { AgentLedgerEntryRow, AgentThreadStateRow, TurnControlSnapshot } from '@lingshu/db';
import type { CoreToolCall, LingshuSessionEvent } from './types.js';

/** 超过 64KB 阈值的载荷在 PG 中存放的 COS Spill 指针结构 */
export interface SpilledPayloadRef {
  readonly __spilled: true;
  readonly fileId: FileId;
  readonly byteLength: number;
  readonly preview: string;
}

export function isSpilledPayloadRef(value: unknown): value is SpilledPayloadRef {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return v['__spilled'] === true && typeof v['fileId'] === 'string';
}

export interface NewDurableEvent {
  readonly type: LingshuSessionEvent['type'];
  readonly payload: Record<string, unknown>;
  readonly ignorable?: boolean;
  readonly surfaceOp?: LingshuSessionEvent['surfaceOp'];
}

export interface DurableLedgerMutation {
  readonly entryId: AgentLedgerEntryId;
  /** 若提供 create，则在事务内先幂等创建账本条目（如 DISPATCHED / WAITING 落盘） */
  readonly create?: {
    readonly stepSeq: number;
    readonly entryKind: AgentLedgerEntryKind;
    readonly idempotencyKey: string;
    readonly status: 'PLANNED' | 'DISPATCHED' | 'WAITING' | 'COMPLETED';
    readonly recoveryPolicy?: ToolRecoveryPolicy | null;
    readonly billingHoldId?: string | null;
    readonly toolCallId?: string | null;
    readonly toolName?: string | null;
    readonly waitKind?: WaitKind | null;
    readonly signalKey?: string | null;
    readonly deadlineAt?: Date | null;
    readonly inputHash?: string | null;
    readonly inputJson?: Record<string, unknown> | null;
    readonly evidenceRefsJson?: Record<string, unknown> | null;
  };
  readonly status?: AgentLedgerEntryStatus;
  readonly billingHoldId?: string | null;
  readonly waitKind?: WaitKind | null;
  readonly signalKey?: string | null;
  readonly deadlineAt?: Date | null;
  readonly resultJson?: Record<string, unknown> | null;
  readonly evidenceRefsJson?: Record<string, unknown> | null;
  /** 将 applied_at_event_seq 绑定到本次提交的 events[index] 分配的 seq */
  readonly bindAppliedToEventIndex?: number;
  /** 显式写入 applied_at_event_seq（如 temp_hire 准入通过无新事件时直接绑定已有 seq） */
  readonly explicitAppliedAtEventSeq?: number;
}

export interface DurableThreadStateMutation {
  readonly namespace: string;
  readonly schemaVersion?: number;
  readonly expectedRevision: number;
  readonly stateJson: Record<string, unknown>;
}

export interface DurableEventPayloadPatch {
  readonly seq: number;
  readonly patch: Record<string, unknown>;
}

export interface DurableMilestoneCommitInput {
  readonly guard?: import('@lingshu/redis').LeaseGuard;
  readonly sessionId: SessionId;
  readonly threadId: AgentThreadId;
  readonly turnId: AgentTurnId;
  readonly runId: AgentRunId;
  readonly fencingToken: number;
  readonly events: readonly NewDurableEvent[];
  readonly eventPayloadPatches?: readonly DurableEventPayloadPatch[];
  readonly ledgerMutations: readonly DurableLedgerMutation[];
  readonly threadStateMutations?: readonly DurableThreadStateMutation[];
}

export interface DurableMilestoneCommitResult {
  readonly assignedSeqs: readonly number[];
  readonly updatedRevisions: Readonly<Record<string, number>>;
}

export interface LoadedPgContext {
  readonly coveredUntilSeq: number;
  readonly compactionSummaryText: string | null;
  readonly events: readonly LingshuSessionEvent[];
  readonly threadStates: readonly AgentThreadStateRow[];
}

/** 里程碑三表原子提交与 PG 热状态读取端口 */
export interface DurableCommitPort {
  commitMilestone(
    ctx: TenantContext,
    input: DurableMilestoneCommitInput,
  ): Promise<DurableMilestoneCommitResult>;

  loadContextFromPg(
    ctx: TenantContext,
    input: { readonly sessionId: SessionId; readonly threadId: AgentThreadId },
  ): Promise<LoadedPgContext>;

  listTurnLedgerEntries(tenantId: TenantId, turnId: AgentTurnId): Promise<readonly AgentLedgerEntryRow[]>;

  hasTurnEventType(tenantId: TenantId, turnId: AgentTurnId, eventType: string): Promise<boolean>;

  hasChildThreadForDelegation(tenantId: TenantId, delegationId: string): Promise<boolean>;

  getThreadState(
    tenantId: TenantId,
    threadId: AgentThreadId,
    namespace: string,
  ): Promise<AgentThreadStateRow | null>;

  listThreadStates(tenantId: TenantId, threadId: AgentThreadId): Promise<readonly AgentThreadStateRow[]>;

  resolveSpilledPayload(
    tenantId: TenantId,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;

  /** Step 边界原子读取控制面状态（Cancel / Pause）并消费 pending_steers_json */
  checkTurnControlAndConsumeSteers?(
    ctx: TenantContext,
    input: { readonly turnId: AgentTurnId; readonly fencingToken: number },
  ): Promise<TurnControlSnapshot>;
}

/** D7 / P0-1：模型调用明文存证恢复查询端口 */
export interface RecoveredLlmResponsePayload {
  readonly text: string;
  readonly reasoningText?: string;
  readonly toolCalls?: readonly CoreToolCall[];
  readonly object?: unknown;
}

export type LlmRecoveryLookupResult =
  | {
      readonly state: 'SUCCEEDED';
      readonly responsePayload: RecoveredLlmResponsePayload;
      readonly holdId?: string | null;
    }
  | {
      readonly state: 'NOT_COMPLETED';
      readonly unsettledHoldId?: string | null;
      /** 是否存在已派发证据（有 invocation 日志或已绑定冻结）；已派发失联不得回写成可重放 FAILED */
      readonly dispatched?: boolean;
    };

export interface LlmRecoveryPort {
  lookupByIdempotencyKey(tenantId: TenantId, idempotencyKey: string): Promise<LlmRecoveryLookupResult>;
  markStaleHoldUnknown?(ctx: TenantContext, holdId: string, reason: string): Promise<void>;
}

/** L3 VERIFY_BEFORE_RETRY 工具核实返回契约 */
export type ToolVerifyResult =
  | { readonly status: 'COMPLETED'; readonly output: string; readonly actualPoints?: number }
  | { readonly status: 'RUNNING' }
  | { readonly status: 'NOT_FOUND' }
  | { readonly status: 'UNREACHABLE'; readonly reason?: string };

export interface ToolVerifyInput {
  readonly executionId: AgentLedgerEntryId;
  readonly toolCallId: string;
  readonly rawArgs: Record<string, unknown>;
  readonly signal: AbortSignal;
}

/** ToolPlane 步骤 ⑧ → ⑨ 间织入回调入参（P0-3） */
export interface ToolBeforeExecuteMeta {
  readonly executionId: AgentLedgerEntryId;
  readonly billingHoldId: HoldId | null;
  readonly recoveryPolicy: ToolRecoveryPolicy;
}
