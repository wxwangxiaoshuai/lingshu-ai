import {
  AppError,
  isConnectorFailure,
  clampAgentToolTimeoutMs,
  PLATFORM_TENANT_ID,
  type AgentLedgerEntryId,
  type AgentRunId,
  type AgentTurnId,
  type HoldId,
  type Logger,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';
import type { ToolAuthGatePort, ToolBillingGatePort } from '../ports/extension-ports.js';
import { isAsyncHandsDispatchMarker, isTimerScheduledMarker } from '../ports/hands-dispatch.port.js';
import { isToolA2uiResultMarker } from './system-capability-pack.js';
import { spillToolResultIfNeeded } from './compaction.js';
import type { ToolBeforeExecuteMeta } from './durable-types.js';
import type { HitlCheckpointRef } from './hitl-types.js';
import type { SpillStoragePort, ToolExecutionOutcome, ToolSpec } from './types.js';
import {
  buildAuthSuspendedOutcome,
  buildQuotaBlockedOutcome,
  extractRuntimeAuthError,
  resolveFallbackRecoveryPolicy,
} from './tool-plane.outcomes.js';

export interface ToolExecutionDeps {
  readonly toolAuthGate?: ToolAuthGatePort;
  readonly toolBillingGate?: ToolBillingGatePort;
  readonly spillStorage?: SpillStoragePort;
  readonly spillThresholdChars?: number;
  readonly logger: Logger;
}

export interface ExecuteWithBillingParams {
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
  readonly executionId?: AgentLedgerEntryId;
  readonly existingBillingHoldId?: HoldId;
  readonly approvedHitlContext?: {
    readonly approvalId: string;
    readonly decidedBy: string;
    readonly decidedByRole: string;
  };
  readonly turnState?: Map<string, unknown>;
  readonly checkQualification?: () => Promise<void>;
  readonly onBeforeExecute?: (meta: ToolBeforeExecuteMeta) => Promise<void>;
  readonly runSignal: AbortSignal;
  readonly startedAt: number;
}

/** 公共执行尾链（步骤 ⑧ Hold → ⑧.5 onBeforeExecute → ⑨ Execute/401 退费挂起 → ⑩ Commit + Spill），供 executeTool 与 executeApprovedTool 复用 */
export async function executeWithBillingAndResilience(
  deps: ToolExecutionDeps,
  params: ExecuteWithBillingParams,
): Promise<ToolExecutionOutcome> {
  const { spec, ctx, startedAt } = params;
  const effectiveRecoveryPolicy = resolveFallbackRecoveryPolicy(spec);
  const idemScope = params.executionId ?? `${params.runId ?? 'direct'}:${params.toolCallId}`;
  const holdIdemKey = params.executionId ? `tool_hold:${params.executionId}` : `tool:${idemScope}`;
  const commitIdemKey = `tool_commit:${idemScope}`;
  const releaseIdemKey = `tool_release:${idemScope}`;

  let activeHoldId: string | null = params.existingBillingHoldId ?? null;
  let createdFreshHold = false;

  // ⑧ 985 原子预冻结 Hold（恢复期传入 existingBillingHoldId 或 billingOwnership='DOWNSTREAM_SERVICE' 时跳过，零二次预冻结/零双重扣费）
  const shouldBillInToolPlane =
    Boolean(spec.meterKey) &&
    spec.billingOwnership !== 'DOWNSTREAM_SERVICE' &&
    !params.dryRun &&
    ctx.tenantId !== PLATFORM_TENANT_ID &&
    Boolean(deps.toolBillingGate);
  if (!activeHoldId && shouldBillInToolPlane && spec.meterKey && deps.toolBillingGate) {
    const hold = await deps.toolBillingGate.holdCredits({
      ctx,
      meterKey: spec.meterKey,
      idempotencyKey: holdIdemKey,
      connectorId: spec.connectorId ?? spec.name,
      rawToolName: spec.rawToolName ?? spec.name,
      toolName: spec.name,
    });
    if (!hold.ok) {
      return buildQuotaBlockedOutcome(startedAt, hold);
    }
    activeHoldId = hold.holdId || null;
    createdFreshHold = Boolean(activeHoldId);
  }

  // ⑧.5 P0-3：在调用 spec.execute() 前同步落盘 TOOL_CALL(DISPATCHED, billingHoldId)
  if (params.onBeforeExecute && params.executionId) {
    try {
      await params.onBeforeExecute({
        executionId: params.executionId,
        billingHoldId: (activeHoldId as HoldId | null) ?? null,
        recoveryPolicy: effectiveRecoveryPolicy,
      });
    } catch (beforeErr) {
      if (createdFreshHold && activeHoldId && deps.toolBillingGate) {
        await deps.toolBillingGate
          .releaseHold(ctx, {
            holdId: activeHoldId,
            idempotencyKey: releaseIdemKey,
            reason: 'LEDGER_DISPATCH_ABORTED',
            forceCancel: true,
          })
          .catch(() => {});
      }
      throw beforeErr;
    }
  }

  let qualificationFailed = false;
  const verify = async () => {
    try {
      await params.checkQualification?.();
    } catch (error) {
      qualificationFailed = true;
      throw error;
    }
  };
  const timeoutMs = clampAgentToolTimeoutMs(spec.timeoutMs);
  const combinedSignal = AbortSignal.any([params.runSignal, AbortSignal.timeout(timeoutMs)]);

  try {
    // 先以冻结单领取一次外发权，再发请求。重复动作交回执路径处理。
    if (spec.connectorId && spec.isWriteExternal && deps.toolBillingGate?.claimWriteDispatch) {
      await verify();
      if (!(await deps.toolBillingGate.claimWriteDispatch(ctx, activeHoldId, idemScope))) {
        throw AppError.conflict('写工具已领取派发，等待核对原结果');
      }
    }
    // ⑨ 执行工具（透传可选第 4 参数 ToolExecuteContext）
    await verify();
    const rawResult = await spec.execute(ctx, params.args, combinedSignal, {
      turnId: params.turnId,
      executionId: params.executionId,
      isHeadless: params.isHeadless,
      approvedHitlContext: params.approvedHitlContext,
      turnState: params.turnState,
    });
    // 只识别连接器回传的结构化失败，不从普通工具正文推断执行状态。
    if (spec.connectorId && isConnectorFailure(rawResult)) {
      throw AppError.of({ code: rawResult.reason, httpStatus: 422, message: '连接器工具执行失败' });
    }
    // 异步 Hands 派发：不在此处同步 commitHold，由 Hands 终态回调或核实闭环结算/释放
    if (isAsyncHandsDispatchMarker(rawResult)) {
      return {
        ok: true,
        output: JSON.stringify({ status: 'ASYNC_DISPATCHED', externalJobId: rawResult.externalJobId }),
        durationMs: Date.now() - startedAt,
        spilled: false,
        asyncDispatched: {
          externalJobId: rawResult.externalJobId,
          billingHoldId: rawResult.billingHoldId !== undefined ? rawResult.billingHoldId : activeHoldId,
          timeoutMs: rawResult.timeoutMs ?? spec.defaultTimeoutMs,
          evidenceRefs: rawResult.evidenceRefs,
          ...(rawResult.a2uiCard ? { a2uiCard: rawResult.a2uiCard } : {}),
          ...(rawResult.cardStateUpdate ? { cardStateUpdate: rawResult.cardStateUpdate } : {}),
        },
      };
    }
    // 定时器挂起：不在此处同步 commitHold，交由 step-loop-tools 落 WAITING(TIMER)
    if (isTimerScheduledMarker(rawResult)) {
      return {
        ok: true,
        output: JSON.stringify({ status: 'TIMER_SCHEDULED', scheduledWakeAtIso: rawResult.scheduledWakeAtIso }),
        durationMs: Date.now() - startedAt,
        spilled: false,
        timerScheduled: {
          scheduledWakeAtIso: rawResult.scheduledWakeAtIso,
          summary: rawResult.summary,
        },
      };
    }
    // 剥离 ToolA2uiResultMarker：__a2uiSurfaces 走受信任通道下发，仅将 data 序列化给模型
    const emittedA2uiCards = isToolA2uiResultMarker(rawResult) ? rawResult.__a2uiSurfaces : undefined;
    const payloadForModel = isToolA2uiResultMarker(rawResult) ? rawResult.data : rawResult;

    // P0-4（BR-10 / AC-20）：业务拒绝必须先于 commitHold 判定，命中即释放冻结，失败净扣零
    const businessRejected =
      typeof payloadForModel === 'object' &&
      payloadForModel !== null &&
      (payloadForModel as { readonly ok?: unknown }).ok === false;
    if (businessRejected && activeHoldId && deps.toolBillingGate) {
      await verify();
      if (spec.connectorId && spec.isWriteExternal && deps.toolBillingGate.claimWriteDispatch) {
        await deps.toolBillingGate.releaseConfirmedFailure?.(ctx, activeHoldId, idemScope, 'CONNECTOR_TOOL_FAILED');
      } else {
        await deps.toolBillingGate.releaseHold(ctx, {
          holdId: activeHoldId,
          idempotencyKey: releaseIdemKey,
          reason: 'TOOL_BUSINESS_REJECTED',
          forceCancel: true,
        });
      }
    }
    // ⑩ 结算实扣 + 超长 Spill
    let chargedPoints = 0;
    if (!businessRejected && activeHoldId && deps.toolBillingGate) {
      await verify();
      const settled = await deps.toolBillingGate.commitHold(ctx, {
        holdId: activeHoldId,
        idempotencyKey: commitIdemKey,
      });
      chargedPoints = settled.chargedPoints;
    }
    const serialized = typeof payloadForModel === 'string' ? payloadForModel : JSON.stringify(payloadForModel);
    const spilledRes = await spillToolResultIfNeeded({
      ctx,
      spillStorage: deps.spillStorage,
      toolName: spec.name,
      toolCallId: params.toolCallId,
      rawOutput: serialized,
      thresholdChars: deps.spillThresholdChars,
      logger: deps.logger,
    });
    const durationMs = Date.now() - startedAt;
    if (businessRejected) {
      const rec = payloadForModel as Record<string, unknown>;
      const errorCode =
        typeof rec.errorCode === 'string'
          ? rec.errorCode
          : typeof rec.reason === 'string'
            ? rec.reason
            : typeof rec.status === 'string'
              ? rec.status
              : 'TOOL_BUSINESS_REJECTED';
      deps.logger.warn(
        {
          traceId: ctx.traceId,
          tenantId: ctx.tenantId,
          toolName: spec.name,
          errorCode,
          durationMs,
        },
        'Agent 工具业务拒绝执行',
      );
      return {
        ok: false,
        output: spilledRes.content,
        durationMs,
        spilled: spilledRes.spilled,
        spillFileId: spilledRes.spillFileId,
        chargedPoints,
        errorCode,
      };
    }
    deps.logger.info(
      {
        traceId: ctx.traceId,
        tenantId: ctx.tenantId,
        toolName: spec.name,
        durationMs,
        spilled: spilledRes.spilled,
        chargedPoints,
      },
      'Agent 工具执行成功',
    );
    return {
      ok: true,
      output: spilledRes.content,
      durationMs,
      spilled: spilledRes.spilled,
      spillFileId: spilledRes.spillFileId,
      chargedPoints,
      ...(emittedA2uiCards && emittedA2uiCards.length > 0 ? { emittedA2uiCards } : {}),
    };
  } catch (err) {
    if (qualificationFailed) throw err;
    const runtimeAuthErr = extractRuntimeAuthError(err);
    const confirmedFailure = runtimeAuthErr || (err instanceof AppError && err.code === 'CONNECTOR_TOOL_FAILED');
    // 必须先尽力幂等释放本轮创建的积分预冻结，再做租约校验，防止工具超时期间失权导致 Hold 泄漏卡冻
    if (spec.connectorId && spec.isWriteExternal && activeHoldId && deps.toolBillingGate?.claimWriteDispatch) {
      if (confirmedFailure) {
        await deps.toolBillingGate.releaseConfirmedFailure?.(
          ctx,
          activeHoldId,
          idemScope,
          runtimeAuthErr ? 'RUNTIME_AUTH_REQUIRED' : 'CONNECTOR_TOOL_FAILED',
        );
      }
    } else if (activeHoldId && deps.toolBillingGate) {
      await deps.toolBillingGate
        .releaseHold(ctx, {
          holdId: activeHoldId,
          idempotencyKey: releaseIdemKey,
          reason: runtimeAuthErr ? 'RUNTIME_AUTH_REQUIRED' : 'TOOL_EXECUTION_FAILED',
          // 运行期鉴权失败或明确失败均无应收费用。
          forceCancel:
            runtimeAuthErr || (err instanceof AppError && err.code === 'CONNECTOR_TOOL_FAILED') ? true : undefined,
        })
        .catch((relErr) => {
          deps.logger.error(
            { err: relErr, traceId: ctx.traceId, tenantId: ctx.tenantId, holdId: activeHoldId },
            '工具失败后释放 985 积分预冻结失败',
          );
        });
    }
    await verify();

    if (
      runtimeAuthErr &&
      spec.connectorId &&
      !params.dryRun &&
      deps.toolAuthGate &&
      params.sessionId &&
      params.runId
    ) {
      const suspended = await deps.toolAuthGate.handleRuntimeAuthError({
        ctx,
        sessionId: params.sessionId,
        runId: params.runId,
        turnId: params.turnId,
        agentCode: params.agentCode ?? 'orchestrator',
        connectorId: spec.connectorId,
        toolCallId: params.toolCallId,
        toolName: spec.name,
        rawToolName: spec.rawToolName ?? spec.name,
        args: params.args,
        isHeadless: params.isHeadless ?? false,
        requiredScopes: runtimeAuthErr.requiredScopes,
        isStepUp: runtimeAuthErr.isStepUp,
        checkpointRef: params.checkpointRef,
      });
      return buildAuthSuspendedOutcome(startedAt, suspended);
    }
    throw err;
  }
}
