import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  A2UIUserActionSchema,
  AgentRunIdSchema,
  AgentSessionStatusSchema,
  AgentSessionVisibilitySchema,
  AgentThinkingModeSchema,
  AgentThreadIdSchema,
  ApiResult,
  AppError,
  ConnectorIdSchema,
  FileIdSchema,
  SessionIdSchema,
  ThreadIntakePolicySchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { AgentSseStreamHub } from './agent-sse-hub.js';
import { streamRunFromRedis } from './agent-sse.gateway.js';
import type { MerchantAgentService } from './agent.service.js';

const CreateSessionBodySchema = z.object({
  title: z.string().trim().min(1).max(100).optional(),
  visibilityScope: AgentSessionVisibilitySchema.optional(),
  agentCode: z.string().trim().min(1).max(64).optional(),
  intakePolicy: ThreadIntakePolicySchema.optional(),
});

const ListSessionsQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  status: AgentSessionStatusSchema.optional(),
  keyword: z.string().trim().min(1).max(100).optional(),
  includeStoreShared: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

const UpdateSessionBodySchema = z
  .object({
    title: z.string().trim().min(1).max(100).optional(),
    visibilityScope: AgentSessionVisibilitySchema.optional(),
  })
  .refine((v) => v.title !== undefined || v.visibilityScope !== undefined, '至少提供一项更新字段');

const SendMessageBodySchema = z
  .object({
    content: z.string().trim().min(1, '消息内容不能为空').max(20_000),
    threadId: AgentThreadIdSchema.optional(),
    fileIds: z.array(FileIdSchema).max(10).optional(),
    selectedConnectorIds: z.array(ConnectorIdSchema).max(20).optional(),
    selectedSkillCodes: z.array(z.string().trim().min(1).max(64)).max(10).optional(),
    a2uiAction: A2UIUserActionSchema.optional(),
    thinkingMode: AgentThinkingModeSchema.optional(),
    clientRequestId: z.string().trim().min(4, 'clientRequestId 无效').max(128).optional(),
    idempotencyKey: z.string().trim().min(4, 'idempotencyKey 无效').max(128).optional(),
  })
  .refine((v) => Boolean(v.clientRequestId || v.idempotencyKey), '必须提供 clientRequestId 或 idempotencyKey');

function parseOrThrow<TOut, TDef extends z.ZodTypeDef, TIn>(
  schema: z.ZodType<TOut, TDef, TIn>,
  raw: unknown,
): TOut {
  const res = schema.safeParse(raw);
  if (!res.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of res.error.issues) {
      const key = issue.path.join('.') || '_root';
      fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message];
    }
    throw AppError.validation(fieldErrors);
  }
  return res.data;
}

/** 注册商家端 Agent 会话管理、多模态发消息、共享 Hub SSE 续流与取消路由 */
export function registerMerchantAgentRoutes(
  app: FastifyInstance,
  deps: {
    readonly guards: AuthGuards;
    readonly agentService: MerchantAgentService;
    readonly sseHub: AgentSseStreamHub;
  },
): void {
  const writeAuth = deps.guards.requireMerchantAuth({ permission: 'workspace.chat' });
  const readAuth = deps.guards.requireMerchantAuth({
    permission: 'workspace.chat',
    allowFrozenReadonly: true,
  });

  app.post('/agent/sessions', { preHandler: [writeAuth] }, async (req, reply) => {
    const body = parseOrThrow(CreateSessionBodySchema, req.body ?? {});
    const data = await deps.agentService.createSession(req.tenantContext!, body);
    return reply.code(201).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/sessions', { preHandler: [readAuth] }, async (req, reply) => {
    const query = parseOrThrow(ListSessionsQuerySchema, req.query ?? {});
    const data = await deps.agentService.listSessions(req.tenantContext!, query);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/sessions/:sessionId', { preHandler: [readAuth] }, async (req, reply) => {
    const { sessionId } = parseOrThrow(z.object({ sessionId: SessionIdSchema }), req.params);
    const data = await deps.agentService.getSessionDetail(req.tenantContext!, sessionId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/agent/sessions/:sessionId', { preHandler: [writeAuth] }, async (req, reply) => {
    const { sessionId } = parseOrThrow(z.object({ sessionId: SessionIdSchema }), req.params);
    const body = parseOrThrow(UpdateSessionBodySchema, req.body ?? {});
    const data = await deps.agentService.updateSession(req.tenantContext!, sessionId, body);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/sessions/:sessionId/archive', { preHandler: [writeAuth] }, async (req, reply) => {
    const { sessionId } = parseOrThrow(z.object({ sessionId: SessionIdSchema }), req.params);
    const data = await deps.agentService.archiveSession(req.tenantContext!, sessionId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/sessions/:sessionId/unarchive', { preHandler: [writeAuth] }, async (req, reply) => {
    const { sessionId } = parseOrThrow(z.object({ sessionId: SessionIdSchema }), req.params);
    const data = await deps.agentService.unarchiveSession(req.tenantContext!, sessionId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.delete('/agent/sessions/:sessionId', { preHandler: [writeAuth] }, async (req, reply) => {
    const { sessionId } = parseOrThrow(z.object({ sessionId: SessionIdSchema }), req.params);
    const data = await deps.agentService.deleteSession(req.tenantContext!, sessionId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/sessions/:sessionId/messages', { preHandler: [writeAuth] }, async (req, reply) => {
    const { sessionId } = parseOrThrow(z.object({ sessionId: SessionIdSchema }), req.params);
    const body = parseOrThrow(SendMessageBodySchema, req.body ?? {});
    const data = await deps.agentService.sendMessage(req.tenantContext!, sessionId, body);
    return reply.code(202).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/runs/:runId/stream', { preHandler: [readAuth] }, async (req, reply) => {
    const { runId } = parseOrThrow(z.object({ runId: AgentRunIdSchema }), req.params);
    const query = parseOrThrow(z.object({ lastEventId: z.string().optional() }), req.query ?? {});
    const headerLastEventId = req.headers['last-event-id'];
    const lastEventId =
      (Array.isArray(headerLastEventId) ? headerLastEventId[0] : headerLastEventId) ?? query.lastEventId;

    const ctx = req.tenantContext!;
    const { run } = await deps.agentService.getRunForStream(ctx, runId);

    await streamRunFromRedis({
      hub: deps.sseHub,
      req,
      reply,
      tenantId: ctx.tenantId,
      runId,
      runStatus: run.status,
      lastEventId,
      onClientUnexpectedDisconnect: () => deps.agentService.markClientDisconnected(ctx, runId),
    });
  });

  app.post('/agent/runs/:runId/cancel', { preHandler: [writeAuth] }, async (req, reply) => {
    const { runId } = parseOrThrow(z.object({ runId: AgentRunIdSchema }), req.params);
    const data = await deps.agentService.cancelRun(req.tenantContext!, runId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });
}
