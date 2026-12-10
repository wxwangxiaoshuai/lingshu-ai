import {
  assertPermission,
  clampAgentToolTimeoutMs,
  type AgentRunId,
  type Logger,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';
import type { HitlGatePort } from '../ports/extension-ports.js';
import { spillToolResultIfNeeded } from './compaction.js';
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

/**
 * 通用 ToolPlane 治理管线（零业务域耦合）：
 * - pre-execute：RBAC 权限校验 -> Zod 入参校验 -> 合规前置检查 -> HITL 强拦截（H-02 绝不穿透执行）；
 * - execute：AbortSignal.any([runSignal, AbortSignal.timeout(clampedTimeoutMs)]) 分级超时；
 * - post-execute：脱敏 -> 超长 Spill 落盘 -> 错误降级包装回传模型。
 */
export function createCoreToolPlane(deps: ToolPlaneDeps) {
  const toolMap = new Map<string, ToolSpec>(deps.tools.map((t) => [t.name, t]));

  return {
    getToolDefinitions(allowedToolNames?: readonly string[]): CoreToolDefinition[] {
      const allowedSet = allowedToolNames ? new Set(allowedToolNames) : null;
      return deps.tools
        .filter((t) => !allowedSet || allowedSet.has(t.name))
        .map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        }));
    },

    getChatToolDefinitions(allowedToolNames?: readonly string[]): CoreToolDefinition[] {
      return this.getToolDefinitions(allowedToolNames);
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
    }): Promise<ToolExecutionOutcome> {
      const startedAt = Date.now();
      const spec = toolMap.get(input.toolName);
      if (!spec) {
        return {
          ok: false,
          output: JSON.stringify({
            ok: false,
            errorCode: 'TOOL_NOT_FOUND',
            message: `未注册的工具：${input.toolName}`,
            retryable: false,
          }),
          durationMs: Date.now() - startedAt,
          spilled: false,
          errorCode: 'TOOL_NOT_FOUND',
        };
      }

      try {
        if (spec.requiredPermission) {
          assertPermission(input.ctx, spec.requiredPermission);
        }

        const parsed = spec.parameters.safeParse(input.rawArgs);
        if (!parsed.success) {
          return {
            ok: false,
            output: JSON.stringify({
              ok: false,
              errorCode: 'TOOL_VALIDATION_FAILED',
              message: `工具参数校验失败：${parsed.error.issues.map((i) => i.message).join('; ')}`,
              retryable: true,
            }),
            durationMs: Date.now() - startedAt,
            spilled: false,
            errorCode: 'TOOL_VALIDATION_FAILED',
          };
        }

        if (spec.complianceCheckInput && deps.inputComplianceChecker) {
          const blocked = await deps.inputComplianceChecker.checkInputBlocked(
            input.ctx,
            JSON.stringify(parsed.data),
          );
          if (blocked) {
            return {
              ok: false,
              output: JSON.stringify({
                ok: false,
                errorCode: 'COMPLIANCE_BLOCKED',
                message: '工具入参触发内容合规拦截',
                retryable: false,
              }),
              durationMs: Date.now() - startedAt,
              spilled: false,
              errorCode: 'COMPLIANCE_BLOCKED',
            };
          }
        }

        // H-02：HITL 强拦截，SUSPEND_HITL 严禁穿透执行工具
        const hitlDecision = await deps.hitlGate.evaluateBeforeTool({
          ctx: input.ctx,
          sessionId: input.sessionId,
          runId: input.runId,
          agentCode: input.agentCode,
          toolCallId: input.toolCallId,
          toolName: spec.name,
          args: parsed.data,
        });
        if (hitlDecision.decision === 'DENY') {
          return {
            ok: false,
            output: JSON.stringify({
              ok: false,
              errorCode: 'TOOL_DENIED_BY_POLICY',
              message: hitlDecision.reason ?? '该工具调用被安全策略拒绝',
              retryable: false,
            }),
            durationMs: Date.now() - startedAt,
            spilled: false,
            errorCode: 'TOOL_DENIED_BY_POLICY',
          };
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
          {
            traceId: input.ctx.traceId,
            tenantId: input.ctx.tenantId,
            toolName: spec.name,
            durationMs,
            spilled: spilledRes.spilled,
          },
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
          {
            traceId: input.ctx.traceId,
            tenantId: input.ctx.tenantId,
            toolName: spec.name,
            errorCode,
            durationMs,
          },
          'Agent 工具执行失败，已降级回传模型',
        );

        return {
          ok: false,
          output: JSON.stringify({
            ok: false,
            errorCode,
            message,
            retryable: isTimeout ? true : Boolean(spec.retryable),
          }),
          durationMs,
          spilled: false,
          errorCode,
        };
      }
    },
  };
}

export type CoreToolPlane = ReturnType<typeof createCoreToolPlane>;
