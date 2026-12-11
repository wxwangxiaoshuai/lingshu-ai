import { timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  A2UIUserActionSchema,
  AgentOutputComplianceModeSchema,
  AgentRunIdSchema,
  AgentThinkingModeSchema,
  ConnectorAuthRequestIdSchema,
  FileIdSchema,
  HitlApprovalIdSchema,
  PlanCodeSchema,
  SessionIdSchema,
  SessionQueuePolicySchema,
  StoreIdSchema,
  TenantIdSchema,
  TraceIdSchema,
  UserIdSchema,
  UserRoleSchema,
  type Logger,
} from '@lingshu/shared';
import type { ForkSandboxRunResult } from '@lingshu/agent-runtime';

export const HitlResumeContextSchema = z.object({
  approvalId: HitlApprovalIdSchema,
  actionType: z.string().min(1),
  decision: z.enum(['APPROVED', 'APPROVED_WITH_EDITS', 'REJECTED']),
  toolName: z.string().min(1).optional(),
  toolCallId: z.string().min(1).optional(),
  selectedConnectorIds: z.array(z.string().min(1)).max(20).optional(),
  connectorId: z.string().min(1).optional(),
  rawToolName: z.string().min(1).optional(),
  effectiveArgs: z.record(z.unknown()).optional(),
  rejectionReason: z.string().max(2000).optional(),
  requestedBy: z.string().min(1),
  decidedBy: z.string().min(1),
  decidedByRole: z.enum(['tenant_owner', 'store_manager', 'store_operator']),
  originalUserText: z.string().optional(),
  originalFileIds: z.array(FileIdSchema).optional(),
});

export const AuthResumeContextSchema = z.object({
  authRequestId: ConnectorAuthRequestIdSchema,
  connectorId: z.string().min(1),
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
  rawToolName: z.string().min(1),
  toolArgs: z.record(z.unknown()).default({}),
  checkpointRef: z.record(z.unknown()).nullable().optional(),
});

export const RunDispatchPayloadSchema = z
  .object({
    runId: AgentRunIdSchema,
    sessionId: SessionIdSchema,
    tenantId: TenantIdSchema,
    storeId: StoreIdSchema.optional(),
    userId: UserIdSchema,
    role: UserRoleSchema,
    traceId: TraceIdSchema,
    agentCode: z.string().min(1).default('orchestrator'),
    presetVersion: z.number().int().positive().optional(),
    userText: z.string(),
    fileIds: z.array(FileIdSchema).default([]),
    selectedConnectorIds: z.array(z.string().min(1)).max(20).optional(),
    selectedSkillCodes: z.array(z.string().trim().min(1).max(64)).max(10).optional(),
    a2uiAction: A2UIUserActionSchema.optional(),
    resumeContext: HitlResumeContextSchema.optional(),
    authResumeContext: AuthResumeContextSchema.optional(),
    entitlements: z
      .object({
        planCode: PlanCodeSchema.optional(),
        cloudConcurrencyLimit: z.number().int().positive().optional(),
        canExecuteActiveAiTasks: z.boolean().optional(),
        allowTempHire: z.boolean().optional(),
        enabledAgents: z.array(z.string()).optional(),
        customEnabledAgentsOverride: z.boolean().optional(),
      })
      .optional(),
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
    /** 停机转派时为 true，目标 Worker 直接接管已持有写锁与并发槽的 nextRunId */
    alreadyLocked: z.boolean().optional(),
  })
  .superRefine((val, ctx) => {
    if (!val.resumeContext && !val.authResumeContext && val.userText.trim().length < 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['userText'],
        message: '普通对话 userText 不能为空',
      });
    }
  });

export type RunDispatchPayload = z.infer<typeof RunDispatchPayloadSchema>;

export const ForkSandboxPayloadSchema = z.object({
  traceId: TraceIdSchema,
  adminUserId: UserIdSchema,
  sourceTenantId: TenantIdSchema,
  sessionId: SessionIdSchema,
  fromStepIndex: z.number().int().min(0),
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
 * 原生 node:http 内网服务端（零额外 HTTP 框架依赖）：
 * - GET /healthz（存活探针）
 * - GET /readyz（就绪探针）
 * - POST /internal/runs/dispatch（202 Accepted 异步派发）
 * - POST /internal/runs/fork（Dry-Run 沙箱同步复现）
 */
export async function startAgentWorkerInternalServer(deps: {
  readonly host: string;
  readonly port: number;
  readonly internalToken: string;
  readonly isReady: () => Promise<boolean>;
  readonly canAccept: () => boolean;
  readonly inFlightCount: () => number;
  readonly onDispatch: (payload: RunDispatchPayload) => void;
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

      if (req.method === 'POST' && urlPath === '/internal/runs/dispatch') {
        if (!checkAuth(req, res)) return;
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
          sendJson(res, 422, { ok: false, code: 'VALIDATION_FAILED', message: '派发参数校验失败' });
          return;
        }
        deps.onDispatch(parsed.data);
        sendJson(res, 202, { ok: true, accepted: true, runId: parsed.data.runId });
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
