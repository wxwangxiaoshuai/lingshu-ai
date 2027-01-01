import {
  validateArgsByRawJsonSchema,
  type A2UIV1Message,
  type HitlLevel,
  type ToolRecoveryPolicy,
} from '@lingshu/shared';
import type { ToolExecutionOutcome, ToolSpec } from './types.js';

export function failOutcome(
  startedAt: number,
  errorCode: string,
  message: string,
  retryable: boolean,
): ToolExecutionOutcome {
  return {
    ok: false,
    output: JSON.stringify({ ok: false, errorCode, message, retryable }),
    durationMs: Date.now() - startedAt,
    spilled: false,
    errorCode,
  };
}

export function buildQuotaBlockedOutcome(
  startedAt: number,
  info: {
    readonly requiredPoints?: number;
    readonly availablePoints?: number;
    readonly blockReason?: string;
    readonly recoveryAction?: string;
    readonly a2uiCard?: A2UIV1Message;
    readonly message?: string;
  },
): ToolExecutionOutcome {
  const blockReason = info.blockReason ?? 'INSUFFICIENT_BALANCE';
  const errorCode =
    blockReason === 'SERVICE_UNAVAILABLE'
      ? 'BILLING_SERVICE_UNAVAILABLE'
      : blockReason === 'ACCOUNT_RESTRICTED'
        ? 'BILLING_ACCOUNT_RESTRICTED'
        : blockReason === 'RUN_BUDGET_EXCEEDED'
          ? 'BILLING_RUN_BUDGET_EXCEEDED'
          : blockReason === 'SINGLE_LIMIT_EXCEEDED'
            ? 'BILLING_SINGLE_LIMIT_EXCEEDED'
            : blockReason === 'DUPLICATE_CONFLICT'
              ? 'BILLING_DUPLICATE_CONFLICT'
              : 'BILLING_INSUFFICIENT_CREDITS';
  const msg = info.message ?? '可用积分不足。';
  const hasKnownPoints = typeof info.requiredPoints === 'number' && typeof info.availablePoints === 'number';
  return {
    ok: false,
    output: JSON.stringify({
      ok: false,
      errorCode,
      blockReason,
      ...(info.recoveryAction ? { recoveryAction: info.recoveryAction } : {}),
      ...(hasKnownPoints ? { requiredPoints: info.requiredPoints, availablePoints: info.availablePoints } : {}),
      message: msg,
      retryable: blockReason === 'SERVICE_UNAVAILABLE',
    }),
    durationMs: Date.now() - startedAt,
    spilled: false,
    errorCode,
    quotaBlocked: {
      ...(typeof info.requiredPoints === 'number' ? { requiredPoints: info.requiredPoints } : {}),
      ...(typeof info.availablePoints === 'number' ? { availablePoints: info.availablePoints } : {}),
      a2uiCard: info.a2uiCard,
      message: msg,
    },
  };
}

export function buildAuthSuspendedOutcome(
  startedAt: number,
  info: { readonly authRequestId: string; readonly a2uiCard: A2UIV1Message; readonly summary: string },
): ToolExecutionOutcome {
  return {
    ok: false,
    output: JSON.stringify({
      ok: false,
      errorCode: 'AUTH_SUSPENDED',
      authRequestId: info.authRequestId,
      message: info.summary,
      retryable: false,
    }),
    durationMs: Date.now() - startedAt,
    spilled: false,
    errorCode: 'AUTH_SUSPENDED',
    suspendedAuth: info,
  };
}

export function buildHitlSuspendedOutcome(
  startedAt: number,
  info: { readonly approvalId: string; readonly a2uiCard?: A2UIV1Message; readonly summary?: string },
): ToolExecutionOutcome {
  return {
    ok: false,
    output: JSON.stringify({
      ok: false,
      errorCode: 'HITL_SUSPENDED',
      approvalId: info.approvalId,
      message: info.summary ?? '该操作需人工审批确认后方可继续执行',
      retryable: false,
    }),
    durationMs: Date.now() - startedAt,
    spilled: false,
    errorCode: 'HITL_SUSPENDED',
    suspendedHitl: {
      approvalId: info.approvalId,
      a2uiCard: info.a2uiCard,
      summary: info.summary,
    },
  };
}

/** 鸭子类型识别运行期 401/Step-Up 授权异常，避免 agent-runtime 反向依赖 capability-hub（NFR-05） */
export function extractRuntimeAuthError(err: unknown): {
  readonly requiredScopes: readonly string[];
  readonly isStepUp: boolean;
} | null {
  if (!err || typeof err !== 'object') return null;
  const candidate = err as {
    isConnectorAuthRequired?: unknown;
    requiredScopes?: unknown;
    isStepUp?: unknown;
  };
  if (candidate.isConnectorAuthRequired !== true) return null;
  return {
    requiredScopes: Array.isArray(candidate.requiredScopes) ? (candidate.requiredScopes as string[]) : [],
    isStepUp: candidate.isStepUp === true,
  };
}

export function validateToolArgs(
  spec: ToolSpec,
  rawArgs: unknown,
): { readonly ok: true; readonly data: Record<string, unknown> } | { readonly ok: false; readonly message: string } {
  if (spec.rawJsonSchema) {
    const res = validateArgsByRawJsonSchema(spec.rawJsonSchema, rawArgs);
    return res.ok ? res : { ok: false, message: res.issues.join('; ') };
  }
  const parsed = spec.parameters.safeParse(rawArgs);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues.map((i) => i.message).join('; ') };
  }
  return { ok: true, data: (parsed.data ?? {}) as Record<string, unknown> };
}

/**
 * 无人值守主动任务只读白名单判定（D3 / BR-03）：
 * 显式白名单机制——缺省 isReadOnly 视为非只读，彻底杜绝 L1 写库工具与 L2/L3 写工具漏防。
 */
export function isAllowedInUnattendedReadOnlyMode(
  spec: ToolSpec,
  effectiveHitlLevel: HitlLevel,
): boolean {
  return (
    spec.isReadOnly === true &&
    effectiveHitlLevel === 'L1_AUTO' &&
    spec.isWriteExternal !== true
  );
}

/** 计算工具实际生效的崩溃恢复策略（写工具未显式配置或误配 SAFE_RETRY 视为非法） */
export function resolveEffectiveRecoveryPolicy(spec: ToolSpec): ToolRecoveryPolicy {
  if (spec.isWriteExternal) {
    if (!spec.recoveryPolicy || spec.recoveryPolicy === 'SAFE_RETRY') {
      throw new Error(
        `[ToolPlane 门禁] 外部写工具 "${spec.name}" 必须显式声明非 SAFE_RETRY 的 recoveryPolicy（IDEMPOTENT_REPLAY / VERIFY_BEFORE_RETRY / MANUAL_RECONCILE）`,
      );
    }
    return spec.recoveryPolicy;
  }
  return spec.recoveryPolicy ?? 'SAFE_RETRY';
}

/** 运行期安全解析崩溃恢复策略（写工具缺省或误配时保守降级为 MANUAL_RECONCILE） */
export function resolveFallbackRecoveryPolicy(spec: ToolSpec): ToolRecoveryPolicy {
  return spec.isWriteExternal
    ? (spec.recoveryPolicy && spec.recoveryPolicy !== 'SAFE_RETRY' ? spec.recoveryPolicy : 'MANUAL_RECONCILE')
    : (spec.recoveryPolicy ?? 'SAFE_RETRY');
}

export function isFatalDurableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return code === 'AGENT_TURN_FENCING_LOST' || code === 'AGENT_THREAD_STATE_CONFLICT';
}
