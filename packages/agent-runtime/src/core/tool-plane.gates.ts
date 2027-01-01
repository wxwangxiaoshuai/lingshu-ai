import {
  AppError,
  LeaseError,
  PLATFORM_TENANT_ID,
  type AgentRunId,
  type AgentTurnId,
  type Logger,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';
import type { ToolAuthGatePort, ToolBillingGatePort } from '../ports/extension-ports.js';
import type { HitlCheckpointRef } from './hitl-types.js';
import type { ToolExecutionOutcome, ToolSpec } from './types.js';
import {
  buildAuthSuspendedOutcome,
  buildQuotaBlockedOutcome,
  failOutcome,
  isFatalDurableError,
} from './tool-plane.outcomes.js';

/**
 * ① 逾额只读预检门禁（BR-09：零审批、零授权、零外调快速拦截；动态路由工具优先走 resolveDynamicQuotaEstimate）。
 * 同时复用于 executeTool（入参校验前）与 executeApprovedTool（审批后复核防穿仓）。
 */
export async function runPrecheckQuotaGate(params: {
  readonly spec: ToolSpec;
  readonly ctx: TenantContext;
  readonly argsForEstimate: unknown;
  readonly remainingRunCredits?: number;
  readonly dryRun?: boolean;
  readonly toolBillingGate?: ToolBillingGatePort;
  readonly startedAt: number;
}): Promise<ToolExecutionOutcome | null> {
  const { spec, ctx, startedAt } = params;
  if (params.dryRun || ctx.tenantId === PLATFORM_TENANT_ID) {
    return null;
  }
  if (spec.resolveDynamicQuotaEstimate) {
    const dyn = await spec.resolveDynamicQuotaEstimate(ctx, params.argsForEstimate);
    if (!dyn.available) {
      return failOutcome(
        startedAt,
        'TOOL_SERVICE_UNAVAILABLE',
        dyn.unavailableReason ?? '当前生成服务暂不可用，请稍后重试',
        false,
      );
    }
    if (dyn.quotaBlocked) {
      return buildQuotaBlockedOutcome(startedAt, dyn.quotaBlocked);
    }
    if (
      dyn.estimatedPoints !== undefined &&
      params.remainingRunCredits !== undefined &&
      dyn.estimatedPoints > params.remainingRunCredits
    ) {
      return buildQuotaBlockedOutcome(startedAt, {
        requiredPoints: dyn.estimatedPoints,
        availablePoints: params.remainingRunCredits,
        message: `单轮预算不足（预计需 ${dyn.estimatedPoints} 点，本轮剩余 ${params.remainingRunCredits} 点）`,
      });
    }
    return null;
  }
  if (spec.meterKey && params.toolBillingGate) {
    const pre = await params.toolBillingGate.preCheckQuota({
      ctx,
      meterKey: spec.meterKey,
      toolDisplayName: spec.displayName ?? spec.name,
      remainingRunCredits: params.remainingRunCredits ?? Number.MAX_SAFE_INTEGER,
    });
    if (!pre.allowed) {
      return buildQuotaBlockedOutcome(startedAt, pre);
    }
  }
  return null;
}

/**
 * ⑤ Auth Pre-Check 门禁（早于 HITL 或审批后复检；支持静态 connectorId 或动态解析，缺凭证/刷新失败直接 SUSPEND_AUTH）。
 */
export async function runAuthPreCheckGate(params: {
  readonly spec: ToolSpec;
  readonly ctx: TenantContext;
  readonly sessionId?: SessionId;
  readonly runId?: AgentRunId;
  readonly turnId?: AgentTurnId;
  readonly agentCode?: string;
  readonly toolCallId: string;
  readonly args: Record<string, unknown>;
  readonly dryRun?: boolean;
  readonly isHeadless?: boolean;
  readonly checkpointRef?: HitlCheckpointRef;
  readonly toolAuthGate?: ToolAuthGatePort;
  readonly startedAt: number;
}): Promise<ToolExecutionOutcome | null> {
  const { spec } = params;
  const targetConnectorId = spec.connectorId ?? spec.resolveDynamicConnectorId?.(params.args);
  if (!targetConnectorId || params.dryRun || !params.toolAuthGate || !params.sessionId || !params.runId) {
    return null;
  }
  const authRes = await params.toolAuthGate.ensureCredentialReady({
    ctx: params.ctx,
    sessionId: params.sessionId,
    runId: params.runId,
    turnId: params.turnId,
    agentCode: params.agentCode ?? 'orchestrator',
    connectorId: targetConnectorId,
    toolCallId: params.toolCallId,
    toolName: spec.name,
    rawToolName: spec.rawToolName ?? spec.name,
    args: params.args,
    isHeadless: params.isHeadless ?? false,
    checkpointRef: params.checkpointRef,
  });
  if (authRes.decision === 'SUSPEND_AUTH') {
    return buildAuthSuspendedOutcome(params.startedAt, authRes);
  }
  return null;
}

/** 补充工具级合规通道与动态治理元数据至 HITL 恢复检查点引用 */
export function enrichHitlCheckpointRef(
  spec: ToolSpec,
  checkpointRef?: HitlCheckpointRef,
): HitlCheckpointRef | undefined {
  if (!checkpointRef) return undefined;
  return {
    ...checkpointRef,
    complianceChannel: spec.complianceChannel,
    ...(spec.dynamicGovernance
      ? {
          connectorId: spec.dynamicGovernance.connectorId,
          rawToolName: spec.dynamicGovernance.rawToolName,
          ownerScope: spec.dynamicGovernance.ownerScope,
          authScope: spec.dynamicGovernance.authScope,
          rawJsonSchema: spec.dynamicGovernance.rawJsonSchema,
          allowAutoApproveOverride: spec.dynamicGovernance.allowAutoApproveOverride,
        }
      : {}),
  };
}

/** 统一映射 executeTool 捕获的异常（致命耐久错误与租约失权直接上抛，业务/超时错误降级回传模型） */
export function mapToolExecutionError(params: {
  readonly err: unknown;
  readonly spec: ToolSpec;
  readonly ctx: TenantContext;
  readonly startedAt: number;
  readonly hasQualificationCheck: boolean;
  readonly logger: Logger;
}): ToolExecutionOutcome {
  const { err, spec, ctx, startedAt, hasQualificationCheck, logger } = params;
  if (isFatalDurableError(err) || (hasQualificationCheck && err instanceof LeaseError)) {
    throw err;
  }
  if (err instanceof AppError) {
    if (err.code === 'CONNECTOR_TOOL_FAILED') {
      return failOutcome(startedAt, 'TOOL_EXECUTION_FAILED', err.message, false);
    }
    if (err.code === 'COMPLIANCE_UNAVAILABLE') {
      return failOutcome(startedAt, err.code, err.message, err.retryable);
    }
    if (err.httpStatus === 403 || err.httpStatus === 404 || err.httpStatus === 409 || err.httpStatus === 422) {
      return failOutcome(startedAt, err.code, err.message, false);
    }
  }
  const durationMs = Date.now() - startedAt;
  const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
  const errorCode = isTimeout ? 'TOOL_TIMEOUT' : 'TOOL_EXECUTION_FAILED';
  const message = isTimeout
    ? `工具 ${spec.name} 执行超时`
    : err instanceof Error
      ? err.message.slice(0, 200)
      : '工具执行异常';
  logger.warn(
    { traceId: ctx.traceId, tenantId: ctx.tenantId, toolName: spec.name, errorCode, durationMs },
    'Agent 工具执行失败，已降级回传模型',
  );
  return failOutcome(startedAt, errorCode, message, !spec.isWriteExternal && (isTimeout || Boolean(spec.retryable)));
}

/** 统一映射 executeApprovedTool 捕获的异常 */
export function mapApprovedToolExecutionError(params: {
  readonly err: unknown;
  readonly startedAt: number;
  readonly hasQualificationCheck: boolean;
}): ToolExecutionOutcome {
  const { err, startedAt, hasQualificationCheck } = params;
  if (isFatalDurableError(err) || (hasQualificationCheck && err instanceof LeaseError)) {
    throw err;
  }
  if (err instanceof AppError && err.code === 'COMPLIANCE_UNAVAILABLE') {
    return failOutcome(startedAt, err.code, err.message, err.retryable);
  }
  const message = err instanceof Error ? err.message.slice(0, 200) : '审批后工具执行异常';
  return failOutcome(startedAt, 'TOOL_EXECUTION_FAILED', message, false);
}
