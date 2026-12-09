import {
  AppError,
  type AgentOutputComplianceMode,
  type AgentRunId,
  type AgentThinkingMode,
  type FileId,
  type Logger,
  type SessionId,
  type SessionQueuePolicy,
  type StoreId,
  type TenantId,
  type TraceId,
  type UserId,
  type UserRole,
} from '@lingshu/shared';

export interface AgentWorkerDispatchRequest {
  readonly runId: AgentRunId;
  readonly sessionId: SessionId;
  readonly tenantId: TenantId;
  readonly storeId?: StoreId;
  readonly userId: UserId;
  readonly role: UserRole;
  readonly traceId: TraceId;
  readonly agentCode: string;
  readonly userText: string;
  readonly fileIds: readonly FileId[];
  readonly policy?: {
    readonly maxSteps?: number;
    readonly maxRunCredits?: number;
    readonly maxRunDurationMs?: number;
    readonly sessionQueuePolicy?: SessionQueuePolicy;
    readonly outputComplianceMode?: AgentOutputComplianceMode;
    readonly thinkingMode?: AgentThinkingMode;
  };
}

export interface AgentWorkerClient {
  dispatchRun(req: AgentWorkerDispatchRequest): Promise<void>;
}

/** API -> agent-worker 内网 HTTP POST (202 Accepted) 派发客户端 */
export function createAgentWorkerHttpClient(deps: {
  readonly internalUrl: string;
  readonly internalToken: string;
  readonly logger: Logger;
  readonly timeoutMs?: number;
}): AgentWorkerClient {
  const baseUrl = deps.internalUrl.replace(/\/+$/, '');
  const timeoutMs = deps.timeoutMs ?? 5_000;

  return {
    async dispatchRun(req) {
      let res: Response;
      try {
        res = await fetch(`${baseUrl}/internal/runs/dispatch`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-internal-token': deps.internalToken,
          },
          body: JSON.stringify(req),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        deps.logger.error(
          { err, traceId: req.traceId, tenantId: req.tenantId, runId: req.runId },
          '派发 Agent Run 至 agent-worker 网络失败',
        );
        throw AppError.of({
          code: 'AGENT_WORKER_UNAVAILABLE',
          httpStatus: 503,
          message: 'AI 执行服务暂时不可用，请稍后重试',
          retryable: true,
        });
      }

      if (res.status !== 202) {
        const body = await res.text().catch(() => '');
        deps.logger.error(
          { status: res.status, body: body.slice(0, 200), traceId: req.traceId, runId: req.runId },
          'agent-worker 拒绝接收 Run 派发',
        );
        throw AppError.of({
          code: 'AGENT_WORKER_UNAVAILABLE',
          httpStatus: 503,
          message: 'AI 执行服务当前繁忙，请稍后重试',
          retryable: true,
        });
      }
    },
  };
}
