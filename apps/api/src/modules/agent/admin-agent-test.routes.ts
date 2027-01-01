import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AgentThinkingModeSchema,
  AgentTurnIdSchema,
  AiAgentCodeSchema,
  ApiResult,
  AppError,
  HitlApprovalIdSchema,
  SessionIdSchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { AdminAgentTestService } from './admin-agent-test.service.js';
import type { AgentSseStreamHub } from './agent-sse-hub.js';
import { streamSessionDualTrack } from './agent-sse.gateway.js';

function parseOrThrow<TOut, TDef extends z.ZodTypeDef, TIn>(
  schema: z.ZodType<TOut, TDef, TIn>,
  raw: unknown,
): TOut {
  const res = schema.safeParse(raw);
  if (!res.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of res.error.issues) {
      const k = issue.path.join('.') || '_root';
      fieldErrors[k] = [...(fieldErrors[k] ?? []), issue.message];
    }
    throw AppError.validation(fieldErrors);
  }
  return res.data;
}

const DecideTestApprovalBodySchema = z.object({
  decision: z.enum(['APPROVED', 'APPROVED_WITH_EDITS', 'REJECTED']),
  reason: z.string().trim().max(300).optional(),
  editedArgs: z.record(z.unknown()).optional(),
  idempotencyKey: z.string().trim().min(8).max(128),
});

/** 注册管理端平台租户试跑与原位 HITL 审批物理独立路由（强制 admin.agent.manage） */
export function registerAdminAgentTestRoutes(
  app: FastifyInstance,
  deps: {
    readonly guards: AuthGuards;
    readonly testService: AdminAgentTestService;
    readonly sseHub?: AgentSseStreamHub;
  },
): void {
  const manageAuth = deps.guards.requireAdminAuth({ permission: 'admin.agent.manage' });

  app.get('/agent/presets/:agentCode/test-sessions', { preHandler: [manageAuth] }, async (req, reply) => {
    const { agentCode } = parseOrThrow(z.object({ agentCode: AiAgentCodeSchema }), req.params);
    const { presetVersion } = parseOrThrow(
      z.object({ presetVersion: z.coerce.number().int().positive().optional() }),
      req.query ?? {},
    );
    const data = await deps.testService.listTestSessions(req.tenantContext!, agentCode, presetVersion);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/presets/:agentCode/test-sessions', { preHandler: [manageAuth] }, async (req, reply) => {
    const { agentCode } = parseOrThrow(z.object({ agentCode: AiAgentCodeSchema }), req.params);
    const body = parseOrThrow(
      z.object({
        presetVersion: z.number().int().positive(),
        title: z.string().trim().max(120).optional(),
      }),
      req.body ?? {},
    );
    const data = await deps.testService.createTestSession(req.tenantContext!, agentCode, body);
    return reply.code(201).send(ApiResult.ok(data, req.traceId));
  });

  app.delete('/agent/presets/:agentCode/test-sessions/:sessionId', { preHandler: [manageAuth] }, async (req, reply) => {
    const { agentCode, sessionId } = parseOrThrow(
      z.object({ agentCode: AiAgentCodeSchema, sessionId: SessionIdSchema }),
      req.params,
    );
    const data = await deps.testService.deleteTestSession(req.tenantContext!, agentCode, sessionId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get(
    '/agent/presets/:agentCode/test-sessions/:sessionId/messages',
    { preHandler: [manageAuth] },
    async (req, reply) => {
      const { agentCode, sessionId } = parseOrThrow(
        z.object({ agentCode: AiAgentCodeSchema, sessionId: SessionIdSchema }),
        req.params,
      );
      const q = parseOrThrow(
        z.object({
          beforeSeq: z.coerce.number().int().min(0).optional(),
          limit: z.coerce.number().int().min(1).max(200).optional(),
        }),
        req.query ?? {},
      );
      const data = await deps.testService.getTestSessionMessages(req.tenantContext!, agentCode, sessionId, q);
      return reply.code(200).send(ApiResult.ok(data, req.traceId));
    },
  );

  app.post(
    '/agent/presets/:agentCode/test-sessions/:sessionId/messages',
    { preHandler: [manageAuth] },
    async (req, reply) => {
      const { agentCode, sessionId } = parseOrThrow(
        z.object({ agentCode: AiAgentCodeSchema, sessionId: SessionIdSchema }),
        req.params,
      );
      const body = parseOrThrow(
        z.object({
          content: z.string().trim().min(1).max(20_000),
          thinkingMode: AgentThinkingModeSchema.optional(),
          idempotencyKey: z.string().trim().min(8).max(128).optional(),
        }),
        req.body ?? {},
      );
      const data = await deps.testService.sendTestMessage(req.tenantContext!, agentCode, sessionId, body);
      return reply.code(202).send(ApiResult.ok(data, req.traceId));
    },
  );

  app.get(
    '/agent/presets/:agentCode/test-sessions/:sessionId/stream',
    { preHandler: [manageAuth] },
    async (req, reply) => {
      if (!deps.sseHub) {
        throw AppError.of({
          code: 'AGENT_WORKER_UNAVAILABLE',
          httpStatus: 503,
          message: 'SSE 流通道未就绪',
        });
      }
      const { agentCode, sessionId } = parseOrThrow(
        z.object({ agentCode: AiAgentCodeSchema, sessionId: SessionIdSchema }),
        req.params,
      );
      const query = parseOrThrow(z.object({ lastEventId: z.string().optional() }), req.query ?? {});
      const headerLastEventId = req.headers['last-event-id'];
      const lastEventIdRaw =
        (Array.isArray(headerLastEventId) ? headerLastEventId[0] : headerLastEventId) ?? query.lastEventId;

      const streamCallbacks = await deps.testService.prepareTestSessionStream(
        req.tenantContext!,
        agentCode,
        sessionId,
      );
      await streamSessionDualTrack({
        hub: deps.sseHub,
        req,
        reply,
        tenantId: streamCallbacks.tenantId,
        sessionId,
        lastEventIdRaw,
        loadLastEventSeq: streamCallbacks.loadLastEventSeq,
        loadSnapshot: streamCallbacks.loadSnapshot,
        loadEventsAfterSeq: streamCallbacks.loadEventsAfterSeq,
        verifyAccess: req.reverifyAuth,
      });
    },
  );

  app.post(
    '/agent/presets/:agentCode/test-turns/:turnId/cancel',
    { preHandler: [manageAuth] },
    async (req, reply) => {
      const { agentCode, turnId } = parseOrThrow(
        z.object({ agentCode: AiAgentCodeSchema, turnId: AgentTurnIdSchema }),
        req.params,
      );
      const data = await deps.testService.cancelTestTurn(req.tenantContext!, agentCode, turnId);
      return reply.code(200).send(ApiResult.ok(data, req.traceId));
    },
  );

  app.post(
    '/agent/presets/:agentCode/test-approvals/:approvalId/decide',
    { preHandler: [manageAuth] },
    async (req, reply) => {
      const { agentCode, approvalId } = parseOrThrow(
        z.object({ agentCode: AiAgentCodeSchema, approvalId: HitlApprovalIdSchema }),
        req.params,
      );
      const body = parseOrThrow(DecideTestApprovalBodySchema, req.body ?? {});
      const data = await deps.testService.decideTestApproval(req.tenantContext!, agentCode, approvalId, body);
      return reply.code(200).send(ApiResult.ok(data, req.traceId));
    },
  );
}
