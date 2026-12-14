import type {
  A2UIV1Message,
  AgentRunId,
  AgentThreadId,
  AgentTurnId,
  DelegationMode,
  EvidenceRefItem,
  HandoffId,
  HandoffStatus,
  HandoffType,
  HitlApprovalId,
  SessionId,
  TenantContext,
} from '@lingshu/shared';

export interface DelegateSubtaskRequest {
  readonly toAgentCode: string;
  readonly goal: string;
  readonly contextSummary: string;
  readonly requestedMaxCredits?: number;
}

export interface SpawnedDelegationRef {
  readonly delegationId: string;
  readonly childThreadId: AgentThreadId;
  readonly childTurnId: AgentTurnId;
  readonly toAgentCode: string;
  readonly toAgentName: string;
  readonly goal: string;
  readonly maxRunCredits: number;
}

export type DispatchDelegationBatchResult =
  | {
      readonly ok: true;
      readonly mode: DelegationMode;
      readonly spawned: readonly SpawnedDelegationRef[];
    }
  | {
      readonly ok: false;
      readonly reason: 'INSUFFICIENT_CREDITS' | 'DEPTH_EXCEEDED' | 'CONCURRENCY_EXCEEDED' | 'AGENT_ACCESS_DENIED';
      readonly message: string;
      readonly quotaCard?: A2UIV1Message;
    };

/** 主/子 Thread 委派与回报端口（由 apps/agent-worker 注入 PG + Redis 实现） */
export interface DelegationDispatchPort {
  dispatchBatch(
    ctx: TenantContext,
    input: {
      readonly sessionId: SessionId;
      readonly parentThreadId: AgentThreadId;
      readonly parentTurnId: AgentTurnId;
      readonly parentRunId: AgentRunId;
      readonly parentStepSeq: number;
      readonly toolCallId: string;
      readonly parentFencingToken: number;
      readonly parentDepth: number;
      readonly parentAllowedTools: readonly string[];
      readonly remainingParentCredits: number;
      readonly mode: DelegationMode;
      readonly tasks: readonly DelegateSubtaskRequest[];
    },
  ): Promise<DispatchDelegationBatchResult>;

  /** 子 Thread 触发 HITL/OAuth 审批时，同事务顺延父 DELEGATION 账本 deadlineAt 至审批过期时间（BR-05） */
  extendParentDelegationDeadline(
    ctx: TenantContext,
    input: {
      readonly childThreadId: AgentThreadId;
      readonly newDeadlineAt: Date;
    },
  ): Promise<void>;

  /** 子 Turn 终态回报：SYNC_WAIT 走 signalTurn；ASYNC_DELEGATE 走空闲唤醒或 CAS 入 async_inbox */
  deliverChildOutcome(
    ctx: TenantContext,
    input: {
      readonly childThreadId: AgentThreadId;
      readonly childTurnId: AgentTurnId;
      readonly status: 'COMPLETED' | 'FAILED' | 'CANCELLED';
      readonly summary: string;
      readonly outputRefs?: Record<string, string>;
      readonly evidenceRefs?: readonly EvidenceRefItem[];
    },
  ): Promise<{
    readonly wakeSessionId?: SessionId;
    readonly wakeTurnId?: AgentTurnId;
    readonly bufferedToInbox: boolean;
  }>;
}

export interface InitiateHandoffToolInput {
  readonly sourceSessionId: SessionId;
  readonly sourceThreadId: AgentThreadId;
  readonly sourceTurnId: AgentTurnId;
  readonly fromAgentCode: string;
  readonly toAgentCode: string;
  readonly handoffType: HandoffType;
  readonly goal: string;
  readonly factsSummary: string;
  readonly constraints?: readonly string[];
  readonly expectedDeliverable: string;
  readonly refs?: Record<string, unknown>;
  readonly idempotencyKey: string;
}

export interface InitiateHandoffToolResult {
  readonly ok: boolean;
  readonly handoffId?: HandoffId;
  readonly status: HandoffStatus | 'SKIPPED_BY_JEV' | 'AGENT_ACCESS_DENIED' | 'INSUFFICIENT_CREDITS';
  readonly targetSessionId?: SessionId;
  readonly approvalId?: HitlApprovalId;
  readonly degradedToManual?: boolean;
  readonly message: string;
}

/** 跨会话 9 态防环 Handoff 端口（由 apps/agent-worker / apps/api 注入实现） */
export interface HandoffDispatchPort {
  initiateHandoff(ctx: TenantContext, input: InitiateHandoffToolInput): Promise<InitiateHandoffToolResult>;
}

/**
 * 并行子任务预算切分纯函数（防穿仓）：
 * 保证所有子任务预算之和严格 <= remainingParentCredits，每个子任务至少分配 >= 1（当剩余预算允许时）。
 */
export function allocateChildBudgets(
  remainingParentCredits: number,
  tasks: readonly Pick<DelegateSubtaskRequest, 'requestedMaxCredits'>[],
): number[] {
  const count = tasks.length;
  if (count === 0) return [];
  const safeRemaining = Math.max(0, Math.trunc(remainingParentCredits));
  if (safeRemaining === 0) return tasks.map(() => 0);

  const weights = tasks.map((t) =>
    t.requestedMaxCredits && Number.isFinite(t.requestedMaxCredits) && t.requestedMaxCredits > 0
      ? Math.trunc(t.requestedMaxCredits)
      : 100,
  );
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const allocations = weights.map((w) => Math.floor((safeRemaining * w) / totalWeight));
  let remainder = safeRemaining - allocations.reduce((a, b) => a + b, 0);
  for (let i = 0; i < allocations.length && remainder > 0; i += 1) {
    allocations[i] = allocations[i]! + 1;
    remainder -= 1;
  }
  return allocations;
}

/**
 * 子 Thread 权限严格交集收窄纯函数（BR-03）：
 * 子 Preset allowedTools ∩ 租户套餐工具 ∩ 父 Thread 当前可用工具（空数组表示未限制，仅对非空集合求交）
 */
export function intersectTools(
  childPresetTools: readonly string[],
  tenantPlanTools: readonly string[],
  parentAllowedTools: readonly string[],
): string[] {
  const sets: Set<string>[] = [];
  if (childPresetTools.length > 0) sets.push(new Set(childPresetTools));
  if (tenantPlanTools.length > 0) sets.push(new Set(tenantPlanTools));
  if (parentAllowedTools.length > 0) sets.push(new Set(parentAllowedTools));
  if (sets.length === 0) return [];

  const [first, ...rest] = sets;
  return [...first!].filter((tool) => rest.every((s) => s.has(tool)));
}
