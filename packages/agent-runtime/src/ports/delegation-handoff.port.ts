import {
  PLATFORM_TENANT_ID,
  type A2UIV1Message,
  type AgentRunId,
  type AgentThreadId,
  type AgentTurnId,
  type DelegationMode,
  type EvidenceRefItem,
  type HandoffId,
  type HandoffStatus,
  type HandoffType,
  type HitlApprovalId,
  type HitlLevel,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';
import type { PresetResolverPort } from './extension-ports.js';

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
      readonly parentAgentCode?: string;
      readonly delegateTargetCodes?: readonly string[] | null;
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
  readonly handoffTargetCodes?: readonly string[] | null;
  readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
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

/**
 * 协同目标 4 步统一校验函数（BR-04：delegate 与 handoff 共用同一顺序）：
 * 1. 防自调
 * 2. 父版本白名单（null 不限，非空数组严格白名单）
 * 3. 目标员工启用且存在已发布正式版
 * 4. 商业租户套餐权益校验（平台试跑 PLATFORM_TENANT_ID 跳过）
 */
export async function validateCollaborationTarget(input: {
  readonly ctx: TenantContext;
  readonly parentAgentCode: string;
  readonly parentWhitelist: readonly string[] | null | undefined;
  readonly targetAgentCode: string;
  readonly presetResolver?: PresetResolverPort;
  readonly checkCommercialAccess?: (
    ctx: TenantContext,
    code: string,
  ) => Promise<{ readonly allowed: boolean; readonly reason?: string }>;
}): Promise<{ readonly allowed: true } | { readonly allowed: false; readonly reason: string }> {
  if (input.targetAgentCode === input.parentAgentCode) {
    return { allowed: false, reason: '不允许协同调用数字员工自身' };
  }
  if (input.parentWhitelist !== null && input.parentWhitelist !== undefined) {
    if (!input.parentWhitelist.includes(input.targetAgentCode)) {
      return {
        allowed: false,
        reason: `目标数字员工 ${input.targetAgentCode} 不在当前版本的协同白名单内`,
      };
    }
  }
  if (input.presetResolver?.exists) {
    const exists = await input.presetResolver.exists(input.ctx, input.targetAgentCode);
    if (!exists) {
      return {
        allowed: false,
        reason: `目标数字员工 ${input.targetAgentCode} 已停用或尚无已发布正式版`,
      };
    }
  }
  if (input.ctx.tenantId !== PLATFORM_TENANT_ID && input.checkCommercialAccess) {
    const access = await input.checkCommercialAccess(input.ctx, input.targetAgentCode);
    if (!access.allowed) {
      return { allowed: false, reason: access.reason ?? '当前套餐无权调用该目标数字员工' };
    }
  }
  return { allowed: true };
}
