import { timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  AgentOutputComplianceModeSchema,
  AgentRunIdSchema,
  AgentThinkingModeSchema,
  FileIdSchema,
  SessionIdSchema,
  SessionQueuePolicySchema,
  StoreIdSchema,
  TenantIdSchema,
  TraceIdSchema,
  UserIdSchema,
  UserRoleSchema,
  type Logger,
} from '@lingshu/shared';

export const RunDispatchPayloadSchema = z.object({
  runId: AgentRunIdSchema,
  sessionId: SessionIdSchema,
  tenantId: TenantIdSchema,
  storeId: StoreIdSchema.optional(),
  userId: UserIdSchema,
  role: UserRoleSchema,
  traceId: TraceIdSchema,
  agentCode: z.string().min(1).default('orchestrator'),
  userText: z.string().min(1),
  fileIds: z.array(FileIdSchema).default([]),
  policy: z
    .object({
      maxSteps: z.number().int().optional(),
      maxRunCredits: z.number().int().optional(),
      maxRunDurationMs: z.number().int().optional(),
      sessionQueuePolicy: SessionQueuePolicySchema.optional(),
      outputComplianceMode: AgentOutputComplianceModeSchema.optional(),
      thinkingMode: AgentThinkingModeSchema.optional(),
    })
    .optional(),
  /** F-02：停机转派时为 true，目标 Worker 直接接管已持有写锁与并发槽的 nextRunId */
  alreadyLocked: z.boolean().optional(),
});

export type RunDispatchPayload = z.infer<typeof RunDispatchPayloadSchema>;

function verifyInternalToken(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.byteLength !== b.byteLength) return false;
  return timingSafeEqual(a, b);
}

async function readJsonBody(req: IncomingMessage, maxBytes = 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new Error('BODY_TOO_LARGE');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

export interface AgentWorkerInternalServer {
  readonly port: number;
  close(): Promise<void>;
}

/**
 * 原生 node:http 内网服务端（零额外 HTTP 框架依赖）：
 * - GET /healthz（零外部依赖存活探针）
 * - GET /readyz（探活 PG + Redis + 在途容量 + 非 draining）
 * - POST /internal/runs/dispatch（常量时间 X-Internal-Token 校验 + 202 Accepted 异步接收）
 */
export async function startAgentWorkerInternalServer(deps: {
  readonly host: string;
  readonly port: number;
  readonly internalToken: string;
  readonly isReady: () => Promise<boolean>;
  readonly canAccept: () => boolean;
  readonly inFlightCount: () => number;
  readonly onDispatch: (payload: RunDispatchPayload) => void;
  readonly logger: Logger;
}): Promise<AgentWorkerInternalServer> {
  const server = http.createServer((req, res) => {
    void (async () => {
      const urlPath = (req.url ?? '/').split('?')[0];

      if (req.method === 'GET' && urlPath === '/healthz') {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === 'GET' && urlPath === '/readyz') {
        const ready = await deps.isReady().catch(() => false);
        sendJson(res, ready ? 200 : 503, { ok: ready, inFlight: deps.inFlightCount() });
        return;
      }

      if (req.method === 'POST' && urlPath === '/internal/runs/dispatch') {
        const tokenHeader = req.headers['x-internal-token'];
        const token = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader;
        if (!verifyInternalToken(token, deps.internalToken)) {
          sendJson(res, 401, { ok: false, code: 'AUTH_UNAUTHORIZED', message: '内网令牌无效' });
          return;
        }
        if (!deps.canAccept()) {
          sendJson(res, 503, { ok: false, code: 'AGENT_WORKER_UNAVAILABLE', message: 'Worker 过载或正在停机排空' });
          return;
        }
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch {
          sendJson(res, 400, { ok: false, code: 'VALIDATION_FAILED', message: '请求体 JSON 无效' });
          return;
        }
        const parsed = RunDispatchPayloadSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 422, {
            ok: false,
            code: 'VALIDATION_FAILED',
            message: '派发参数校验失败',
          });
          return;
        }
        deps.onDispatch(parsed.data);
        sendJson(res, 202, { ok: true, accepted: true, runId: parsed.data.runId });
        return;
      }

      sendJson(res, 404, { ok: false, code: 'RESOURCE_NOT_FOUND', message: 'Not Found' });
    })().catch((err) => {
      deps.logger.error({ err }, 'agent-worker 内网请求处理异常');
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, code: 'SYS_INTERNAL_ERROR', message: 'Internal Error' });
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(deps.port, deps.host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : deps.port;

  return {
    port: actualPort,
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
