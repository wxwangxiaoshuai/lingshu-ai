import type { ForkSandboxRunInput, ForkSandboxRunResult } from '@lingshu/agent-runtime';
import { AppError, type Logger } from '@lingshu/shared';

export interface AgentWorkerClient {
  forkSandbox(req: ForkSandboxRunInput): Promise<ForkSandboxRunResult>;
}

/** API -> agent-worker 内网 Dry-Run Fork 沙箱客户端（CHG-02：已删除 HTTP dispatchRun） */
export function createAgentWorkerHttpClient(deps: {
  readonly internalUrl: string;
  readonly internalToken: string;
  readonly logger: Logger;
  readonly timeoutMs?: number;
}): AgentWorkerClient {
  const baseUrl = deps.internalUrl.replace(/\/+$/, '');

  return {
    async forkSandbox(req) {
      let res: Response;
      try {
        res = await fetch(`${baseUrl}/internal/runs/fork`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-internal-token': deps.internalToken,
          },
          body: JSON.stringify(req),
          signal: AbortSignal.timeout(65_000),
        });
      } catch (err) {
        deps.logger.error({ err, traceId: req.traceId, sessionId: req.sessionId }, '调用 agent-worker Fork 沙箱失败');
        throw AppError.of({
          code: 'AGENT_WORKER_UNAVAILABLE',
          httpStatus: 503,
          message: 'Fork 沙箱执行服务暂时不可用，请稍后重试',
          retryable: true,
        });
      }
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        let parsedErr: { code?: string; message?: string } | null = null;
        try {
          parsedErr = JSON.parse(body) as { code?: string; message?: string };
        } catch {
          parsedErr = null;
        }
        if (res.status === 422 && parsedErr?.code) {
          throw AppError.of({
            code: parsedErr.code as never,
            httpStatus: 422,
            message: parsedErr.message ?? 'Fork 沙箱请求被拒绝',
          });
        }
        throw AppError.of({
          code: 'AGENT_WORKER_UNAVAILABLE',
          httpStatus: 503,
          message: `Fork 沙箱执行失败（HTTP ${res.status}）`,
          detail: body.slice(0, 200),
        });
      }
      const json = (await res.json()) as { ok: boolean; data: ForkSandboxRunResult };
      return json.data;
    },
  };
}
