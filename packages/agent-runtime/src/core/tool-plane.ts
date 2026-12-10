import {
  assertPermission,
  clampAgentToolTimeoutMs,
  type AgentRunId,
  type HitlLevel,
  type Logger,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';
import type { HitlGatePort } from '../ports/extension-ports.js';
import { spillToolResultIfNeeded } from './compaction.js';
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

/**
 * 通用 ToolPlane 治理管线（零业务域耦合，对齐 DR-10 执行顺序）：
 * 1. dryRun && isWriteExternal 拦截 -> 返回模拟回执（Fork 沙箱保护）
 * 2. Zod 参数校验
 * 3. 非可代批工具（!spec.delegatable）前置 RBAC assertPermission
 * 4. 合规前置检查
 * 5. hitlGate.evaluateBeforeTool（返回 SUSPEND_HITL 严禁穿透）
 * 6. ALLOW 后对可代批工具补执行 assertPermission（BR-04 渐进授权降级 L1 仍校验权限）
 * 7. 执行 spec.execute + Spill
 */
export function createCoreToolPlane(deps: ToolPlaneDeps) {
  const toolMap = new Map<string, ToolSpec>(deps.tools.map((t) => [t.name, t]));

  return {
    getToolDefinitions(allowedToolNames?: readonly string[]): CoreToolDefinition[] {
      const allowedSet = allowedToolNames ? new Set(allowedToolNames) : null;
      return deps.tools
        .filter((t) => !allowedSet || allowedSet.has(t.name))
        .map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
    },

    getChatToolDefinitions(allowedToolNames?: readonly string[]): CoreToolDefinition[] {
      return this.getToolDefinitions(allowedToolNames);
    },

    /** 判断某工具是否为潜在 L2/L3 HITL 候选（供单步多工具先执行全部 L1 再按序评估 HITL） */
    isPotentialHitlTool(
      toolName: string,
      hitlActionOverrides?: Readonly<Record<string, HitlLevel>>,
    ): boolean {
      const spec = toolMap.get(toolName);
      if (!spec) return false;
      const override = spec.actionType ? hitlActionOverrides?.[spec.actionType] : undefined;
      const effectiveLevel = override ?? spec.hitlLevel ?? 'L1_AUTO';
      return effectiveLevel !== 'L1_AUTO';
    },

    async executeTool(input: {
      readonly ctx: TenantContext;
      readonly sessionId: SessionId;
      readonly runId: AgentRunId;
      readonly agentCode: string;
      readonly toolCallId: string;
      readonly toolName: string;
      readonly rawArgs: unknown;
      readonly runSignal: AbortSignal;
      readonly dryRun?: boolean;
      readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
      readonly checkpointRef?: HitlCheckpointRef;
      readonly onDryRunIntercept?: (record: DryRunInterceptRecord) => void;
    }): Promise<ToolExecutionOutcome> {
      const startedAt = Date.now();
      const spec = toolMap.get(input.toolName);
      if (!spec) {
        return failOutcome(startedAt, 'TOOL_NOT_FOUND', `未注册的工具：${input.toolName}`, false);
      }

      try {
        // 1. Fork 沙箱 Dry-Run 拦截所有外部写工具（BR-10）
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

        // 2. Zod 参数校验
        const parsed = spec.parameters.safeParse(input.rawArgs);
        if (!parsed.success) {
          return failOutcome(
            startedAt,
            'TOOL_VALIDATION_FAILED',
            `工具参数校验失败：${parsed.error.issues.map((i) => i.message).join('; ')}`,
            true,
          );
        }

        // 3. 非可代批工具前置 RBAC 校验；可代批 L2/L3 工具跳过前置 403 交由 HITL 门禁挂起待上级代批（DR-10）
        //    Fork 沙箱以 platform_admin 复现时，放行只读内置工具的商家侧 workspace.chat 校验
        const skipSandboxReadonlyPerm =
          input.dryRun === true &&
          input.ctx.role === 'platform_admin' &&
          !spec.isWriteExternal &&
          spec.requiredPermission === 'workspace.chat';
        if (spec.requiredPermission && !spec.delegatable && !skipSandboxReadonlyPerm) {
          assertPermission(input.ctx, spec.requiredPermission);
        }

        // 4. 合规前置检查
        if (spec.complianceCheckInput && deps.inputComplianceChecker) {
          const blocked = await deps.inputComplianceChecker.checkInputBlocked(
            input.ctx,
            JSON.stringify(parsed.data),
          );
          if (blocked) {
            return failOutcome(startedAt, 'COMPLIANCE_BLOCKED', '工具入参触发内容合规拦截', false);
          }
        }

        // 5. HITL 门禁评估（SUSPEND_HITL 严禁穿透执行；Fork 沙箱 Dry-Run 跳过落库避免产生审批脏数据）
        if (!input.dryRun) {
          const hitlDecision = await deps.hitlGate.evaluateBeforeTool({
            ctx: input.ctx,
            sessionId: input.sessionId,
            runId: input.runId,
            agentCode: input.agentCode,
            toolCallId: input.toolCallId,
            toolName: spec.name,
            args: parsed.data,
            hitlActionOverrides: input.hitlActionOverrides,
            checkpointRef: input.checkpointRef
              ? { ...input.checkpointRef, complianceChannel: spec.complianceChannel }
              : undefined,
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

        // 6. ALLOW 放行后，若为可代批工具补执行 RBAC 校验（如渐进授权降级 L1 时仍严守权限边界）
        if (spec.delegatable && spec.requiredPermission && !skipSandboxReadonlyPerm) {
          assertPermission(input.ctx, spec.requiredPermission);
        }

        // 7. 执行工具 + 超长 Spill
        const timeoutMs = clampAgentToolTimeoutMs(spec.timeoutMs);
        const combinedSignal = AbortSignal.any([input.runSignal, AbortSignal.timeout(timeoutMs)]);
        const rawResult = await spec.execute(input.ctx, parsed.data, combinedSignal);
        const serialized = typeof rawResult === 'string' ? rawResult : JSON.stringify(rawResult);
        const spilledRes = await spillToolResultIfNeeded({
          ctx: input.ctx,
          spillStorage: deps.spillStorage,
          toolName: spec.name,
          toolCallId: input.toolCallId,
          rawOutput: serialized,
          thresholdChars: deps.spillThresholdChars,
          logger: deps.logger,
        });
        const durationMs = Date.now() - startedAt;
        deps.logger.info(
          { traceId: input.ctx.traceId, tenantId: input.ctx.tenantId, toolName: spec.name, durationMs, spilled: spilledRes.spilled },
          'Agent 工具执行成功',
        );
        return {
          ok: true,
          output: spilledRes.content,
          durationMs,
          spilled: spilledRes.spilled,
          spillFileId: spilledRes.spillFileId,
        };
      } catch (err) {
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
        return failOutcome(startedAt, errorCode, message, isTimeout ? true : Boolean(spec.retryable));
      }
    },

    /** 审批通过后以审批人权限背书直接执行工具（双审计：requestedBy + decidedBy） */
    async executeApprovedTool(input: {
      readonly ctx: TenantContext;
      readonly requestedBy: string;
      readonly toolName: string;
      readonly args: unknown;
      readonly signal: AbortSignal;
    }): Promise<ToolExecutionOutcome> {
      const startedAt = Date.now();
      const spec = toolMap.get(input.toolName);
      if (!spec) {
        return failOutcome(startedAt, 'TOOL_NOT_FOUND', `未注册的工具：${input.toolName}`, false);
      }
      try {
        if (spec.requiredPermission) {
          assertPermission(input.ctx, spec.requiredPermission);
        }
        const parsed = spec.parameters.safeParse(input.args);
        if (!parsed.success) {
          return failOutcome(
            startedAt,
            'TOOL_VALIDATION_FAILED',
            `审批后工具参数校验失败：${parsed.error.issues.map((i) => i.message).join('; ')}`,
            false,
          );
        }
        const timeoutMs = clampAgentToolTimeoutMs(spec.timeoutMs);
        const combinedSignal = AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMs)]);
        const rawResult = await spec.execute(input.ctx, parsed.data, combinedSignal);
        const serialized = typeof rawResult === 'string' ? rawResult : JSON.stringify(rawResult);
        const durationMs = Date.now() - startedAt;
        deps.logger.info(
          {
            traceId: input.ctx.traceId,
            tenantId: input.ctx.tenantId,
            toolName: spec.name,
            requestedBy: input.requestedBy,
            decidedBy: input.ctx.userId,
            decidedByRole: input.ctx.role,
            durationMs,
          },
          'HITL 审批通过后工具执行成功（双审计）',
        );
        return { ok: true, output: serialized, durationMs, spilled: false };
      } catch (err) {
        const message = err instanceof Error ? err.message.slice(0, 200) : '审批后工具执行异常';
        return failOutcome(startedAt, 'TOOL_EXECUTION_FAILED', message, false);
      }
    },
  };
}

export type CoreToolPlane = ReturnType<typeof createCoreToolPlane>;
