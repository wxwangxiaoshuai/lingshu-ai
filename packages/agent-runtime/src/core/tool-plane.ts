import { LeaseError } from '@lingshu/shared';
import {
  AppError,
  isConnectorFailure,
  validateArgsByRawJsonSchema,
  assertPermission,
  clampAgentToolTimeoutMs,
  formatAgentToolStepLabel,
  PLATFORM_TENANT_ID,
  type A2UIV1Message,
  type AgentLedgerEntryId,
  type AgentRunId,
  type AgentTurnId,
  type HitlLevel,
  type HoldId,
  type Logger,
  type SessionId,
  type TenantContext,
  type ToolRecoveryPolicy,
} from '@lingshu/shared';
import type {
  HitlGatePort,
  ToolAuthGatePort,
  ToolBillingGatePort,
} from '../ports/extension-ports.js';
import { isAsyncHandsDispatchMarker, isTimerScheduledMarker } from '../ports/hands-dispatch.port.js';
import { isToolA2uiResultMarker } from './system-capability-pack.js';
import { spillToolResultIfNeeded } from './compaction.js';
import type { ToolBeforeExecuteMeta, ToolVerifyResult } from './durable-types.js';
import type { DryRunInterceptRecord, HitlCheckpointRef } from './hitl-types.js';
import type {
  CoreToolDefinition,
  InputComplianceChecker,
  SpillStoragePort,
  ToolExecutionOutcome,
  ToolSpec,
} from './types.js';

export type AgentToolSpec = ToolSpec;

export interface ToolPlaneDeps {
  readonly tools: readonly ToolSpec[];
  readonly inputComplianceChecker?: InputComplianceChecker;
  readonly hitlGate: HitlGatePort;
  readonly toolAuthGate?: ToolAuthGatePort;
  readonly toolBillingGate?: ToolBillingGatePort;
  readonly spillStorage?: SpillStoragePort;
  readonly spillThresholdChars?: number;
  readonly logger: Logger;
}

function failOutcome(startedAt: number, errorCode: string, message: string, retryable: boolean): ToolExecutionOutcome {
  return {
    ok: false,
    output: JSON.stringify({ ok: false, errorCode, message, retryable }),
    durationMs: Date.now() - startedAt,
    spilled: false,
    errorCode,
  };
}

function buildQuotaBlockedOutcome(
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

function buildAuthSuspendedOutcome(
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

/** 鸭子类型识别运行期 401/Step-Up 授权异常，避免 agent-runtime 反向依赖 capability-hub（NFR-05） */
function extractRuntimeAuthError(err: unknown): {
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

function validateToolArgs(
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

function isFatalDurableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return code === 'AGENT_TURN_FENCING_LOST' || code === 'AGENT_THREAD_STATE_CONFLICT';
}

/**
 * 10 步统一无状态 ToolPlane 治理管线（P0-1 / P0-2 / P0-3 / P1-1 / BR-09 / D6）：
 * ① 逾额只读预检最前置 → ② Dry-Run → ③ 入参校验（rawJsonSchema/Zod）→ ④ 非可代批 RBAC & 合规
 * → ⑤ Auth Pre-Check → ⑥ HITL（透传动态治理快照）→ ⑦ 可代批 RBAC
 * → ⑧ 985 Billing Hold（恢复期复用 existingBillingHoldId）→ ⑧.5 onBeforeExecute 账本 DISPATCHED 落盘
 * → ⑨ 执行 + 401/失败退费 → ⑩ 结算实扣 + Spill
 * 严禁将租户动态工具写入单例 toolMap，均通过每次调用的 dynamicTools 参数无状态传入。
 */
export function createCoreToolPlane(deps: ToolPlaneDeps) {
  // D6 注册期 Fail-Fast：写工具严禁缺省或声明为 SAFE_RETRY
  for (const spec of deps.tools) {
    resolveEffectiveRecoveryPolicy(spec);
  }
  const toolMap = new Map<string, ToolSpec>(deps.tools.map((t) => [t.name, t]));

  function resolveSpec(toolName: string, dynamicTools?: ReadonlyMap<string, ToolSpec>): ToolSpec | undefined {
    return dynamicTools?.get(toolName) ?? toolMap.get(toolName);
  }

  /** 公共执行尾链（步骤 ⑧ Hold → ⑧.5 onBeforeExecute → ⑨ Execute/401 退费挂起 → ⑩ Commit + Spill），供 executeTool 与 executeApprovedTool 复用 */
  async function executeWithBillingAndResilience(params: {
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
  }): Promise<ToolExecutionOutcome> {
    const { spec, ctx, startedAt } = params;
    const effectiveRecoveryPolicy = spec.isWriteExternal
      ? (spec.recoveryPolicy && spec.recoveryPolicy !== 'SAFE_RETRY' ? spec.recoveryPolicy : 'MANUAL_RECONCILE')
      : (spec.recoveryPolicy ?? 'SAFE_RETRY');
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
        if (!await deps.toolBillingGate.claimWriteDispatch(ctx, activeHoldId, idemScope)) {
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
            ctx, activeHoldId, idemScope, runtimeAuthErr ? 'RUNTIME_AUTH_REQUIRED' : 'CONNECTOR_TOOL_FAILED',
          );
        }
      } else if (activeHoldId && deps.toolBillingGate) {
        await deps.toolBillingGate
          .releaseHold(ctx, {
            holdId: activeHoldId,
            idempotencyKey: releaseIdemKey,
            reason: runtimeAuthErr ? 'RUNTIME_AUTH_REQUIRED' : 'TOOL_EXECUTION_FAILED',
            // 运行期鉴权失败或明确失败均无应收费用。
            forceCancel: runtimeAuthErr || (err instanceof AppError && err.code === 'CONNECTOR_TOOL_FAILED')
              ? true : undefined,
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

  return {
    getToolDefinitions(allowedToolNames?: readonly string[]): CoreToolDefinition[] {
      const allowedSet = allowedToolNames ? new Set(allowedToolNames) : null;
      return deps.tools
        .filter((t) => !allowedSet || allowedSet.has(t.name))
        .map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
          ...(t.rawJsonSchema ? { rawJsonSchema: t.rawJsonSchema } : {}),
        }));
    },

    getChatToolDefinitions(allowedToolNames?: readonly string[]): CoreToolDefinition[] {
      return this.getToolDefinitions(allowedToolNames);
    },

    hasStaticTool(toolName: string): boolean {
      return toolMap.has(toolName);
    },

    /** 解析工具中文可读名称（COPY-02 严禁暴露英文函数名） */
    getDisplayName(toolName: string, dynamicTools?: ReadonlyMap<string, ToolSpec>): string {
      const spec = resolveSpec(toolName, dynamicTools);
      if (spec?.displayName && spec.displayName.trim().length > 0) {
        return spec.displayName.trim();
      }
      return formatAgentToolStepLabel(toolName);
    },

    /** 解析异步工具默认超时（ms） */
    getDefaultTimeoutMs(toolName: string, dynamicTools?: ReadonlyMap<string, ToolSpec>): number | undefined {
      return resolveSpec(toolName, dynamicTools)?.defaultTimeoutMs;
    },

    /** 解析工具的崩溃恢复策略（未找到默认保守降级 MANUAL_RECONCILE） */
    getRecoveryPolicy(toolName: string, dynamicTools?: ReadonlyMap<string, ToolSpec>): ToolRecoveryPolicy {
      const spec = resolveSpec(toolName, dynamicTools);
      if (!spec) return 'MANUAL_RECONCILE';
      return spec.isWriteExternal
        ? (spec.recoveryPolicy && spec.recoveryPolicy !== 'SAFE_RETRY' ? spec.recoveryPolicy : 'MANUAL_RECONCILE')
        : (spec.recoveryPolicy ?? 'SAFE_RETRY');
    },

    /** L3 VERIFY_BEFORE_RETRY：调用工具自定义核实接口（未实现/超时/异常降级 UNREACHABLE） */
    async verifyExecution(
      ctx: TenantContext,
      input: {
        readonly toolName: string;
        readonly executionId: AgentLedgerEntryId;
        readonly toolCallId: string;
        readonly rawArgs: Record<string, unknown>;
        readonly signal: AbortSignal;
        readonly dynamicTools?: ReadonlyMap<string, ToolSpec>;
      },
    ): Promise<ToolVerifyResult> {
      const spec = resolveSpec(input.toolName, input.dynamicTools);
      if (!spec?.verifyHandler) {
        return { status: 'UNREACHABLE', reason: 'TOOL_VERIFY_HANDLER_MISSING' };
      }
      try {
        const timeoutMs = clampAgentToolTimeoutMs(spec.timeoutMs);
        const combinedSignal = AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMs)]);
        return await spec.verifyHandler(ctx, {
          executionId: input.executionId,
          toolCallId: input.toolCallId,
          rawArgs: input.rawArgs,
          signal: combinedSignal,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message.slice(0, 160) : 'VERIFY_HANDLER_ERROR';
        return { status: 'UNREACHABLE', reason: msg };
      }
    },

    /** L3 VERIFY=COMPLETED 时直接结算账本中保留的既有 billingHoldId */
    async commitExistingHold(
      ctx: TenantContext,
      input: { readonly holdId: string; readonly idempotencyKey: string },
    ): Promise<{ readonly chargedPoints: number }> {
      if (!deps.toolBillingGate) return { chargedPoints: 0 };
      return deps.toolBillingGate.commitHold(ctx, input);
    },

    /** 解析指定工具的完整声明（供 engine-prepare 无人值守白名单过滤使用） */
    getToolSpec(toolName: string, dynamicTools?: ReadonlyMap<string, ToolSpec>): ToolSpec | undefined {
      return resolveSpec(toolName, dynamicTools);
    },

    /** 判断某工具是否为潜在 L2/L3 HITL 候选（支持无状态动态工具表） */
    isPotentialHitlTool(
      toolName: string,
      hitlActionOverrides?: Readonly<Record<string, HitlLevel>>,
      dynamicTools?: ReadonlyMap<string, ToolSpec>,
    ): boolean {
      const spec = resolveSpec(toolName, dynamicTools);
      if (!spec) return false;
      const override = spec.actionType ? hitlActionOverrides?.[spec.actionType] : undefined;
      const effectiveLevel = override ?? spec.dynamicGovernance?.hitlLevel ?? spec.hitlLevel ?? 'L1_AUTO';
      return effectiveLevel !== 'L1_AUTO';
    },

    async executeTool(input: {
      readonly ctx: TenantContext;
      readonly sessionId: SessionId;
      readonly runId: AgentRunId;
      readonly turnId?: AgentTurnId;
      readonly agentCode: string;
      readonly toolCallId: string;
      readonly toolName: string;
      readonly rawArgs: unknown;
      readonly runSignal: AbortSignal;
      readonly dryRun?: boolean;
      readonly isHeadless?: boolean;
      readonly unattendedReadOnlyMode?: boolean;
      readonly remainingRunCredits?: number;
      readonly dynamicTools?: ReadonlyMap<string, ToolSpec>;
      readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
      readonly checkpointRef?: HitlCheckpointRef;
      readonly executionId?: AgentLedgerEntryId;
      readonly existingBillingHoldId?: HoldId;
      /** 已完成人工审批签注时跳过步骤 ⑥ HITL 评估（原位恢复路径） */
      readonly approvedHitlContext?: {
        readonly approvalId: string;
        readonly decidedBy: string;
        readonly decidedByRole: string;
      };
      /** 当前 Turn 已完成工具调用次数映射（基于 tool/result 耐久事件流统计，供 maxCallsPerTurn 无状态防刷） */
      readonly turnToolCallCounts?: ReadonlyMap<string, number>;
      /** 当前 Turn 作用域可变状态容器 */
      readonly turnState?: Map<string, unknown>;
      readonly checkQualification?: () => Promise<void>;
      readonly onBeforeExecute?: (meta: ToolBeforeExecuteMeta) => Promise<void>;
      readonly onDryRunIntercept?: (record: DryRunInterceptRecord) => void;
    }): Promise<ToolExecutionOutcome> {
      const startedAt = Date.now();
      const spec = resolveSpec(input.toolName, input.dynamicTools);
      if (!spec) {
        return failOutcome(startedAt, 'TOOL_NOT_FOUND', `未注册的工具：${input.toolName}`, false);
      }

      try {
        // ① 逾额只读预检最前置（BR-09：零审批、零授权、零外调快速拦截；动态路由工具优先走 resolveDynamicQuotaEstimate）
        if (!input.dryRun && input.ctx.tenantId !== PLATFORM_TENANT_ID) {
          if (spec.resolveDynamicQuotaEstimate) {
            const dyn = await spec.resolveDynamicQuotaEstimate(input.ctx, input.rawArgs);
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
              input.remainingRunCredits !== undefined &&
              dyn.estimatedPoints > input.remainingRunCredits
            ) {
              return buildQuotaBlockedOutcome(startedAt, {
                requiredPoints: dyn.estimatedPoints,
                availablePoints: input.remainingRunCredits,
                message: `单轮预算不足（预计需 ${dyn.estimatedPoints} 点，本轮剩余 ${input.remainingRunCredits} 点）`,
              });
            }
          } else if (spec.meterKey && deps.toolBillingGate) {
            const pre = await deps.toolBillingGate.preCheckQuota({
              ctx: input.ctx,
              meterKey: spec.meterKey,
              toolDisplayName: spec.displayName ?? spec.name,
              remainingRunCredits: input.remainingRunCredits ?? Number.MAX_SAFE_INTEGER,
            });
            if (!pre.allowed) {
              return buildQuotaBlockedOutcome(startedAt, pre);
            }
          }
        }

        // ② Fork 沙箱 Dry-Run 拦截所有外部写工具
        if (input.dryRun && spec.isWriteExternal) {
          const message = `[DRY_RUN_INTERCEPTED] 沙箱模式已拦截外部写工具 ${spec.name}，未产生实际外部副作用`;
          input.onDryRunIntercept?.({
            toolCallId: input.toolCallId,
            toolName: spec.name,
            actionType: spec.actionType,
            args: input.rawArgs,
            message,
          });
          return {
            ok: true,
            output: JSON.stringify({ ok: true, dryRunIntercepted: true, toolName: spec.name, message }),
            durationMs: Date.now() - startedAt,
            spilled: false,
          };
        }

        // ③ 入参校验（动态工具走 rawJsonSchema 校验，内置工具走 Zod）
        const validated = validateToolArgs(spec, input.rawArgs);
        if (!validated.ok) {
          return failOutcome(startedAt, 'TOOL_VALIDATION_FAILED', `工具参数校验失败：${validated.message}`, true);
        }

        // ④ 非可代批工具前置 RBAC & 无人值守只读硬闸门 & 合规检查
        if (input.unattendedReadOnlyMode === true) {
          const override = spec.actionType ? input.hitlActionOverrides?.[spec.actionType] : undefined;
          const effectiveLevel: HitlLevel =
            override ?? spec.dynamicGovernance?.hitlLevel ?? spec.hitlLevel ?? 'L1_AUTO';
          if (!isAllowedInUnattendedReadOnlyMode(spec, effectiveLevel)) {
            return failOutcome(
              startedAt,
              'TOOL_DENIED_BY_POLICY',
              '当前为无人值守主动任务模式，仅允许只读分析工具，禁止任何写操作或审批挂起；请改为在播报中输出文字建议。',
              false,
            );
          }
        }
        const skipSandboxReadonlyPerm =
          input.dryRun === true &&
          input.ctx.role === 'platform_admin' &&
          !spec.isWriteExternal &&
          spec.requiredPermission === 'workspace.chat';
        if (spec.requiredPermission && !spec.delegatable && !skipSandboxReadonlyPerm) {
          assertPermission(input.ctx, spec.requiredPermission);
        }
        if (spec.allowedRoles && spec.allowedRoles.length > 0 && !spec.allowedRoles.includes(input.ctx.role)) {
          throw AppError.forbidden('当前账号角色无权执行该操作');
        }
        // 单轮工具频控防刷（基于当前 Turn 耐久 tool/result 事件流统计，无独立内存计数器）
        if (spec.maxCallsPerTurn !== undefined && input.turnToolCallCounts) {
          const usedCalls = input.turnToolCallCounts.get(spec.name) ?? 0;
          if (usedCalls >= spec.maxCallsPerTurn) {
            return failOutcome(
              startedAt,
              'TOOL_TURN_RATE_LIMITED',
              `本轮「${spec.displayName ?? spec.name}」调用已达上限（${spec.maxCallsPerTurn} 次），请基于已有结果直接总结回复`,
              false,
            );
          }
        }
        if (spec.beforeHitlGuard && !input.dryRun) {
          await spec.beforeHitlGuard(input.ctx, validated.data);
        }
        if (spec.complianceCheckInput && deps.inputComplianceChecker) {
          const blocked = await deps.inputComplianceChecker.checkInputBlocked(
            input.ctx,
            JSON.stringify(validated.data),
          );
          if (blocked) {
            return failOutcome(startedAt, 'COMPLIANCE_BLOCKED', '工具入参触发内容合规拦截', false);
          }
        }

        const enrichedCheckpointRef: HitlCheckpointRef | undefined = input.checkpointRef
          ? {
              ...input.checkpointRef,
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
            }
          : undefined;

        // ⑤ Auth Pre-Check（早于 HITL，缺凭证或刷新失败直接 SUSPEND_AUTH；支持静态 connectorId 或动态解析）
        const targetConnectorId = spec.connectorId ?? spec.resolveDynamicConnectorId?.(validated.data);
        if (targetConnectorId && !input.dryRun && deps.toolAuthGate) {
          const authRes = await deps.toolAuthGate.ensureCredentialReady({
            ctx: input.ctx,
            sessionId: input.sessionId,
            runId: input.runId,
            turnId: input.turnId,
            agentCode: input.agentCode,
            connectorId: targetConnectorId,
            toolCallId: input.toolCallId,
            toolName: spec.name,
            rawToolName: spec.rawToolName ?? spec.name,
            args: validated.data,
            isHeadless: input.isHeadless ?? false,
            checkpointRef: enrichedCheckpointRef,
          });
          if (authRes.decision === 'SUSPEND_AUTH') {
            return buildAuthSuspendedOutcome(startedAt, authRes);
          }
        }

        // ⑥ HITL 门禁评估（透传 spec.dynamicGovernance，封堵动态 L2/L3 绕过审批 P0-1；已审批恢复跳过）
        if (!input.dryRun && !input.approvedHitlContext) {
          const hitlDecision = await deps.hitlGate.evaluateBeforeTool({
            ctx: input.ctx,
            sessionId: input.sessionId,
            runId: input.runId,
            turnId: input.turnId,
            agentCode: input.agentCode,
            toolCallId: input.toolCallId,
            toolName: spec.name,
            args: validated.data,
            toolGovernance: spec.dynamicGovernance,
            hitlActionOverrides: input.hitlActionOverrides,
            checkpointRef: enrichedCheckpointRef,
          });
          if (hitlDecision.decision === 'DENY') {
            return failOutcome(
              startedAt,
              'TOOL_DENIED_BY_POLICY',
              hitlDecision.reason ?? '该工具调用被安全策略拒绝',
              false,
            );
          }
          if (hitlDecision.decision === 'SUSPEND_HITL') {
            return {
              ok: false,
              output: JSON.stringify({
                ok: false,
                errorCode: 'HITL_SUSPENDED',
                approvalId: hitlDecision.approvalId,
                message: hitlDecision.summary ?? '该操作需人工审批确认后方可继续执行',
                retryable: false,
              }),
              durationMs: Date.now() - startedAt,
              spilled: false,
              errorCode: 'HITL_SUSPENDED',
              suspendedHitl: {
                approvalId: hitlDecision.approvalId,
                a2uiCard: hitlDecision.a2uiCard,
                summary: hitlDecision.summary,
              },
            };
          }
        }

        // ⑦ ALLOW 后对可代批工具补执行 RBAC 校验
        if (spec.delegatable && spec.requiredPermission && !skipSandboxReadonlyPerm) {
          assertPermission(input.ctx, spec.requiredPermission);
        }

        // ⑧~⑩ 公共执行尾链（Hold -> Execute / 401 退费挂起 -> Commit + Spill）
        return await executeWithBillingAndResilience({
          spec,
          ctx: input.ctx,
          sessionId: input.sessionId,
          runId: input.runId,
          turnId: input.turnId,
          agentCode: input.agentCode,
          toolCallId: input.toolCallId,
          args: validated.data,
          dryRun: input.dryRun,
          isHeadless: input.isHeadless,
          checkpointRef: enrichedCheckpointRef,
          executionId: input.executionId,
          existingBillingHoldId: input.existingBillingHoldId,
          approvedHitlContext: input.approvedHitlContext,
          turnState: input.turnState,
          checkQualification: input.checkQualification,
          onBeforeExecute: input.onBeforeExecute,
          runSignal: input.runSignal,
          startedAt,
        });
      } catch (err) {
        if (isFatalDurableError(err) || input.checkQualification && err instanceof LeaseError) throw err;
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
        deps.logger.warn(
          { traceId: input.ctx.traceId, tenantId: input.ctx.tenantId, toolName: spec.name, errorCode, durationMs },
          'Agent 工具执行失败，已降级回传模型',
        );
        return failOutcome(startedAt, errorCode, message, !spec.isWriteExternal && (isTimeout || Boolean(spec.retryable)));
      }
    },

    /** 审批通过后执行工具（P0-3：与 executeTool 复用同一余额预检、Auth 检查与 ⑧~⑩ 计费/401/Spill 尾链） */
    async executeApprovedTool(input: {
      readonly ctx: TenantContext;
      readonly requestedBy: string;
      readonly toolName: string;
      readonly args: unknown;
      readonly signal: AbortSignal;
      readonly sessionId?: SessionId;
      readonly runId?: AgentRunId;
      readonly turnId?: AgentTurnId;
      readonly agentCode?: string;
      readonly toolCallId?: string;
      readonly remainingRunCredits?: number;
      readonly isHeadless?: boolean;
      readonly dynamicTools?: ReadonlyMap<string, ToolSpec>;
      readonly checkpointRef?: HitlCheckpointRef;
      readonly executionId?: AgentLedgerEntryId;
      readonly existingBillingHoldId?: HoldId;
      readonly checkQualification?: () => Promise<void>;
      readonly onBeforeExecute?: (meta: ToolBeforeExecuteMeta) => Promise<void>;
    }): Promise<ToolExecutionOutcome> {
      const startedAt = Date.now();
      const spec = resolveSpec(input.toolName, input.dynamicTools);
      if (!spec) {
        return failOutcome(startedAt, 'TOOL_NOT_FOUND', `未注册的工具：${input.toolName}`, false);
      }
      try {
        const validated = validateToolArgs(spec, input.args);
        if (!validated.ok) {
          return failOutcome(startedAt, 'TOOL_VALIDATION_FAILED', `审批后工具参数校验失败：${validated.message}`, false);
        }
        // ① 审批后复核付费工具余额（同时覆盖静态 meterKey 与动态 resolveDynamicQuotaEstimate），防止审批等待期间穿仓
        if (input.ctx.tenantId !== PLATFORM_TENANT_ID) {
          if (spec.resolveDynamicQuotaEstimate) {
            const dyn = await spec.resolveDynamicQuotaEstimate(input.ctx, validated.data);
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
              input.remainingRunCredits !== undefined &&
              dyn.estimatedPoints > input.remainingRunCredits
            ) {
              return buildQuotaBlockedOutcome(startedAt, {
                requiredPoints: dyn.estimatedPoints,
                availablePoints: input.remainingRunCredits,
                message: `单轮预算不足（预计需 ${dyn.estimatedPoints} 点，本轮剩余 ${input.remainingRunCredits} 点）`,
              });
            }
          } else if (spec.meterKey && deps.toolBillingGate) {
            const pre = await deps.toolBillingGate.preCheckQuota({
              ctx: input.ctx,
              meterKey: spec.meterKey,
              toolDisplayName: spec.displayName ?? spec.name,
              remainingRunCredits: input.remainingRunCredits ?? Number.MAX_SAFE_INTEGER,
            });
            if (!pre.allowed) {
              return buildQuotaBlockedOutcome(startedAt, pre);
            }
          }
        }
        if (spec.requiredPermission) {
          assertPermission(input.ctx, spec.requiredPermission);
        }
        if (spec.allowedRoles && spec.allowedRoles.length > 0 && !spec.allowedRoles.includes(input.ctx.role)) {
          throw AppError.forbidden('当前账号角色无权执行该操作');
        }
        if (spec.complianceCheckInput && deps.inputComplianceChecker) {
          const blocked = await deps.inputComplianceChecker.checkInputBlocked(
            input.ctx,
            JSON.stringify(validated.data),
          );
          if (blocked) {
            return failOutcome(startedAt, 'COMPLIANCE_BLOCKED', '审批后工具入参触发内容合规拦截', false);
          }
        }
        if (spec.beforeHitlGuard) {
          await spec.beforeHitlGuard(input.ctx, validated.data);
        }
        const toolCallId = input.toolCallId ?? `approved_${Date.now()}`;
        // ⑤ 审批等待期间 OAuth Token 可能失效，重新检查凭证就绪态（同时覆盖静态与动态连接器）
        const effectiveConnectorId = spec.connectorId ?? spec.resolveDynamicConnectorId?.(validated.data);
        if (effectiveConnectorId && deps.toolAuthGate && input.sessionId && input.runId) {
          const authRes = await deps.toolAuthGate.ensureCredentialReady({
            ctx: input.ctx,
            sessionId: input.sessionId,
            runId: input.runId,
            turnId: input.turnId,
            agentCode: input.agentCode ?? 'orchestrator',
            connectorId: effectiveConnectorId,
            toolCallId,
            toolName: spec.name,
            rawToolName: spec.rawToolName ?? spec.name,
            args: validated.data,
            isHeadless: input.isHeadless ?? false,
            checkpointRef: input.checkpointRef,
          });
          if (authRes.decision === 'SUSPEND_AUTH') {
            return buildAuthSuspendedOutcome(startedAt, authRes);
          }
        }
        return await executeWithBillingAndResilience({
          spec,
          ctx: input.ctx,
          sessionId: input.sessionId,
          runId: input.runId,
          turnId: input.turnId,
          agentCode: input.agentCode,
          toolCallId,
          args: validated.data,
          isHeadless: input.isHeadless,
          checkpointRef: input.checkpointRef,
          executionId: input.executionId,
          existingBillingHoldId: input.existingBillingHoldId,
          checkQualification: input.checkQualification,
          onBeforeExecute: input.onBeforeExecute,
          runSignal: input.signal,
          startedAt,
        });
      } catch (err) {
        if (isFatalDurableError(err) || input.checkQualification && err instanceof LeaseError) throw err;
        if (err instanceof AppError && err.code === 'COMPLIANCE_UNAVAILABLE') {
          return failOutcome(startedAt, err.code, err.message, err.retryable);
        }
        const message = err instanceof Error ? err.message.slice(0, 200) : '审批后工具执行异常';
        return failOutcome(startedAt, 'TOOL_EXECUTION_FAILED', message, false);
      }
    },
  };
}

export type CoreToolPlane = ReturnType<typeof createCoreToolPlane>;
