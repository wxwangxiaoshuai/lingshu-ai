import {
  AppError,
  assertPermission,
  clampAgentToolTimeoutMs,
  formatAgentToolStepLabel,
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
import type { ToolBeforeExecuteMeta, ToolVerifyResult } from './durable-types.js';
import type { DryRunInterceptRecord, HitlCheckpointRef } from './hitl-types.js';
import type {
  CoreToolDefinition,
  InputComplianceChecker,
  SpillStoragePort,
  ToolExecutionOutcome,
  ToolSpec,
} from './types.js';
import {
  buildHitlSuspendedOutcome,
  failOutcome,
  isAllowedInUnattendedReadOnlyMode,
  resolveEffectiveRecoveryPolicy,
  resolveFallbackRecoveryPolicy,
  validateToolArgs,
} from './tool-plane.outcomes.js';
import {
  enrichHitlCheckpointRef,
  mapApprovedToolExecutionError,
  mapToolExecutionError,
  runAuthPreCheckGate,
  runPrecheckQuotaGate,
} from './tool-plane.gates.js';
import { executeWithBillingAndResilience } from './tool-plane.execution.js';

export { isAllowedInUnattendedReadOnlyMode, resolveEffectiveRecoveryPolicy } from './tool-plane.outcomes.js';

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
      return spec ? resolveFallbackRecoveryPolicy(spec) : 'MANUAL_RECONCILE';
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
        // ① 逾额只读预检最前置（BR-09）
        const quotaBlocked = await runPrecheckQuotaGate({
          spec,
          ctx: input.ctx,
          argsForEstimate: input.rawArgs,
          remainingRunCredits: input.remainingRunCredits,
          dryRun: input.dryRun,
          toolBillingGate: deps.toolBillingGate,
          startedAt,
        });
        if (quotaBlocked) return quotaBlocked;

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

        const enrichedCheckpointRef = enrichHitlCheckpointRef(spec, input.checkpointRef);

        // ⑤ Auth Pre-Check（早于 HITL，缺凭证或刷新失败直接 SUSPEND_AUTH）
        const authSuspended = await runAuthPreCheckGate({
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
          toolAuthGate: deps.toolAuthGate,
          startedAt,
        });
        if (authSuspended) return authSuspended;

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
            return buildHitlSuspendedOutcome(startedAt, hitlDecision);
          }
        }

        // ⑦ ALLOW 后对可代批工具补执行 RBAC 校验
        if (spec.delegatable && spec.requiredPermission && !skipSandboxReadonlyPerm) {
          assertPermission(input.ctx, spec.requiredPermission);
        }

        // ⑧~⑩ 公共执行尾链（Hold -> Execute / 401 退费挂起 -> Commit + Spill）
        return await executeWithBillingAndResilience(deps, {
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
        return mapToolExecutionError({
          err,
          spec,
          ctx: input.ctx,
          startedAt,
          hasQualificationCheck: Boolean(input.checkQualification),
          logger: deps.logger,
        });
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
        // ① 审批后复核付费工具余额，防止审批等待期间穿仓
        const quotaBlocked = await runPrecheckQuotaGate({
          spec,
          ctx: input.ctx,
          argsForEstimate: validated.data,
          remainingRunCredits: input.remainingRunCredits,
          toolBillingGate: deps.toolBillingGate,
          startedAt,
        });
        if (quotaBlocked) return quotaBlocked;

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
        // ⑤ 审批等待期间 OAuth Token 可能失效，重新检查凭证就绪态
        const authSuspended = await runAuthPreCheckGate({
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
          toolAuthGate: deps.toolAuthGate,
          startedAt,
        });
        if (authSuspended) return authSuspended;

        return await executeWithBillingAndResilience(deps, {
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
        return mapApprovedToolExecutionError({
          err,
          startedAt,
          hasQualificationCheck: Boolean(input.checkQualification),
        });
      }
    },
  };
}

export type CoreToolPlane = ReturnType<typeof createCoreToolPlane>;
