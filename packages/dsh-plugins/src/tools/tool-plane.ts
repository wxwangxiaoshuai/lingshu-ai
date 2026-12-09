import type { z } from 'zod';
import {
  assertPermission,
  clampAgentToolTimeoutMs,
  type FileId,
  type Logger,
  type PermissionCode,
  type TenantContext,
} from '@lingshu/shared';
import type { ComplianceGuardService } from '@lingshu/compliance';
import type { FileService } from '@lingshu/core-domains/file';
import type { ChatToolDefinition } from '@lingshu/model-runtime';
import { spillToolResultIfNeeded } from '../context/compaction.js';
import type { HitlGatePort } from '../ports/extension-ports.js';

export interface AgentToolSpec<TParams extends z.ZodTypeAny = z.ZodTypeAny> {
  readonly name: string;
  readonly description: string;
  readonly parameters: TParams;
  readonly requiredPermission?: PermissionCode;
  readonly timeoutMs?: number;
  readonly retryable?: boolean;
  /** 是否在 pre-execute 对文本入参执行 980 合规检查 */
  readonly complianceCheckInput?: boolean;
  execute(ctx: TenantContext, args: z.infer<TParams>, signal: AbortSignal): Promise<unknown>;
}

export interface ToolExecutionOutcome {
  readonly ok: boolean;
  readonly output: string;
  readonly durationMs: number;
  readonly spilled: boolean;
  readonly spillFileId?: FileId;
  readonly errorCode?: string;
}

export interface ToolPlaneDeps {
  readonly tools: readonly AgentToolSpec[];
  readonly complianceGuard?: ComplianceGuardService;
  readonly hitlGate: HitlGatePort;
  readonly fileService?: FileService;
  readonly spillThresholdChars?: number;
  readonly logger: Logger;
}

/**
 * Tool Plane 统一治理管线：
 * - pre-execute：RBAC 权限校验 -> Zod 入参校验 -> 980 合规前置检查 -> HITL 门禁挂点；
 * - execute：AbortSignal.any([runSignal, AbortSignal.timeout(clampedTimeoutMs)]) 分级超时；
 * - post-execute：脱敏 -> 超长 Spill 落盘 993 COS -> 错误降级包装回传模型（不杀停 Run）。
 */
export function createToolPlane(deps: ToolPlaneDeps) {
  const toolMap = new Map<string, AgentToolSpec>(deps.tools.map((t) => [t.name, t]));

  return {
    getChatToolDefinitions(allowedToolNames?: readonly string[]): ChatToolDefinition[] {
      const allowedSet = allowedToolNames ? new Set(allowedToolNames) : null;
      return deps.tools
        .filter((t) => !allowedSet || allowedSet.has(t.name))
        .map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        }));
    },

    async executeTool(input: {
      readonly ctx: TenantContext;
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
        // 1. RBAC 权限校验
        if (spec.requiredPermission) {
          assertPermission(input.ctx, spec.requiredPermission);
        }

        // 2. Zod 强类型入参校验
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

        // 3. 980 合规前置检查（按需开启）
        if (spec.complianceCheckInput && deps.complianceGuard) {
          const check = await deps.complianceGuard.checkFields(input.ctx, {
            channel: 'GENERAL',
            text: JSON.stringify(parsed.data),
          });
          if (check.decision === 'BLOCK') {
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

        // 4. HITL 门禁挂点（W2-5a 默认 ALLOW，W2-5b 接管挂起恢复）
        const hitlDecision = await deps.hitlGate.evaluateBeforeTool(
          input.ctx,
          spec.name,
          parsed.data,
        );
        if (hitlDecision === 'DENY') {
          return {
            ok: false,
            output: JSON.stringify({
              ok: false,
              errorCode: 'TOOL_DENIED_BY_POLICY',
              message: '该工具调用被安全策略拒绝',
              retryable: false,
            }),
            durationMs: Date.now() - startedAt,
            spilled: false,
            errorCode: 'TOOL_DENIED_BY_POLICY',
          };
        }

        // 5. 分级超时执行
        const timeoutMs = clampAgentToolTimeoutMs(spec.timeoutMs);
        const combinedSignal = AbortSignal.any([input.runSignal, AbortSignal.timeout(timeoutMs)]);
        const rawResult = await spec.execute(input.ctx, parsed.data, combinedSignal);
        const serialized = typeof rawResult === 'string' ? rawResult : JSON.stringify(rawResult);

        // 6. post-execute 脱敏 + 微观 Spill
        const spilledRes = await spillToolResultIfNeeded({
          ctx: input.ctx,
          fileService: deps.fileService,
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

export type ToolPlane = ReturnType<typeof createToolPlane>;
