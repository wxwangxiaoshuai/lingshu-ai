import { timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  AgentThinkingModeSchema,
  AgentThreadIdSchema,
  AgentTurnIdSchema,
  AppError,
  ForkEvidenceModeSchema,
  SessionIdSchema,
  TenantIdSchema,
  TraceIdSchema,
  UserIdSchema,
  type Logger,
} from '@lingshu/shared';
import type { ForkSandboxRunResult } from '@lingshu/agent-runtime';

export const ForkSandboxPayloadSchema = z.object({
  traceId: TraceIdSchema,
  adminUserId: UserIdSchema,
  sourceTenantId: TenantIdSchema,
  sessionId: SessionIdSchema,
  turnId: AgentTurnIdSchema.optional(),
  threadId: AgentThreadIdSchema.optional(),
  fromStepSeq: z.number().int().min(0).optional(),
  fromStepIndex: z.number().int().min(0).optional(),
  evidenceMode: ForkEvidenceModeSchema.optional().default('PINNED_EVIDENCE'),
  presetVersion: z.number().int().positive().optional(),
  thinkingMode: AgentThinkingModeSchema.optional(),
  overrideUserText: z.string().max(4000).optional(),
});

export type ForkSandboxPayload = z.infer<typeof ForkSandboxPayloadSchema>;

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
    if (total > maxBytes) throw new Error('BODY_TOO_LARGE');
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
 * 原生 node:http 内网服务端（CHG-02：已删除 POST /internal/runs/dispatch）：
 * - GET /healthz（存活探针）
 * - GET /readyz（就绪探针，返回当前租约执行中 inFlight 数）
 * - POST /internal/runs/fork（管理端 Dry-Run 沙箱同步复现）
 */
export async function startAgentWorkerInternalServer(deps: {
  readonly host: string;
  readonly port: number;
  readonly internalToken: string;
  readonly isReady: () => Promise<boolean>;
  readonly inFlightCount: () => number;
  readonly onFork?: (payload: ForkSandboxPayload) => Promise<ForkSandboxRunResult>;
  readonly logger: Logger;
}): Promise<AgentWorkerInternalServer> {
  const checkAuth = (req: IncomingMessage, res: ServerResponse): boolean => {
    const tokenHeader = req.headers['x-internal-token'];
    const token = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader;
    if (!verifyInternalToken(token, deps.internalToken)) {
      sendJson(res, 401, { ok: false, code: 'AUTH_UNAUTHORIZED', message: '内网令牌无效' });
      return false;
    }
    return true;
  };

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

      if (req.method === 'POST' && urlPath === '/internal/runs/fork') {
        if (!checkAuth(req, res)) return;
        if (!deps.onFork) {
          sendJson(res, 503, { ok: false, code: 'AGENT_WORKER_UNAVAILABLE', message: 'Fork 沙箱未启用' });
          return;
        }
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch {
          sendJson(res, 400, { ok: false, code: 'VALIDATION_FAILED', message: '请求体 JSON 无效' });
          return;
        }
        const parsed = ForkSandboxPayloadSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 422, { ok: false, code: 'VALIDATION_FAILED', message: 'Fork 沙箱参数校验失败' });
          return;
        }
        const result = await deps.onFork(parsed.data);
        sendJson(res, 200, { ok: true, data: result });
        return;
      }

      sendJson(res, 404, { ok: false, code: 'RESOURCE_NOT_FOUND', message: 'Not Found' });
    })().catch((err) => {
      deps.logger.error({ err }, 'agent-worker 内网请求处理异常');
      if (!res.headersSent) {
        if (err instanceof AppError) {
          sendJson(res, err.httpStatus, { ok: false, code: err.code, message: err.message });
        } else {
          sendJson(res, 500, { ok: false, code: 'SYS_INTERNAL_ERROR', message: 'Internal Error' });
        }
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
