import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  A2UIUserActionSchema,
  AGENT_SSE_INVARIANTS,
  AgentSessionStatusSchema,
  AgentSessionVisibilitySchema,
  AgentThinkingModeSchema,
  AgentThreadIdSchema,
  ApiResult,
  AppError,
  AssetIdSchema,
  ConnectorIdSchema,
  FileIdSchema,
  SessionIdSchema,
  ThreadIntakePolicySchema,
  WORKBENCH_MAX_SELECTED_ASSETS,
  WebSearchModeSchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { AgentSseStreamHub } from './agent-sse-hub.js';
import { streamSessionDualTrack } from './agent-sse.gateway.js';
import type { MerchantAgentService } from './agent.service.js';

const CreateSessionBodySchema = z.object({
  title: z.string().trim().min(1).max(100).optional(),
  visibilityScope: AgentSessionVisibilitySchema.optional(),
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

const GetCapabilitiesQuerySchema = z.object({
  agentCode: z.string().trim().min(1).max(64).optional(),
  sessionId: SessionIdSchema.optional(),
});

const AttachmentMetaSchema = z.object({
  fileId: FileIdSchema,
  declaredDurationSeconds: z.number().nonnegative().max(86_400).optional(),
});

const SendMessageBodySchema = z
  .object({
    content: z.string().trim().max(20_000).default(''),
    threadId: AgentThreadIdSchema.optional(),
    fileIds: z.array(FileIdSchema).max(10).optional(),
    selectedAssetIds: z
      .array(AssetIdSchema)
      .max(WORKBENCH_MAX_SELECTED_ASSETS, `单次对话最多选用 ${WORKBENCH_MAX_SELECTED_ASSETS} 项素材`)
      .optional(),
    attachmentMetas: z.array(AttachmentMetaSchema).max(10).optional(),
    selectedConnectorIds: z.array(ConnectorIdSchema).max(20).optional(),
    selectedSkillCodes: z.array(z.string().trim().min(1).max(64)).max(10).optional(),
    a2uiAction: A2UIUserActionSchema.optional(),
    thinkingMode: AgentThinkingModeSchema.optional(),
    webSearchMode: WebSearchModeSchema.optional(),
    clientRequestId: z.string().trim().min(4, 'clientRequestId 无效').max(128).optional(),
    idempotencyKey: z.string().trim().min(4, 'idempotencyKey 无效').max(128).optional(),
  })
  .refine(
    (v) =>
      v.content.trim().length > 0 ||
      (v.fileIds?.length ?? 0) > 0 ||
      (v.selectedAssetIds?.length ?? 0) > 0,
    '消息内容、附件和素材不能同时为空',
  )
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

  app.get('/agent/capabilities', { preHandler: [readAuth] }, async (req, reply) => {
    const query = parseOrThrow(GetCapabilitiesQuerySchema, req.query ?? {});
    const data = await deps.agentService.getCapabilities(req.tenantContext!, query);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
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

  app.post('/agent/sessions/:sessionId/plan/cancel', { preHandler: [writeAuth] }, async (req, reply) => {
    const { sessionId } = parseOrThrow(z.object({ sessionId: SessionIdSchema }), req.params);
    const body = parseOrThrow(
      z.object({
        planId: z.string().trim().min(1).max(64).optional(),
        reason: z.string().trim().max(200).optional(),
      }),
      req.body ?? {},
    );
    const data = await deps.agentService.cancelSessionPlan(req.tenantContext!, sessionId, body);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.delete('/agent/sessions/:sessionId', { preHandler: [writeAuth] }, async (req, reply) => {
    const { sessionId } = parseOrThrow(z.object({ sessionId: SessionIdSchema }), req.params);
    const data = await deps.agentService.deleteSession(req.tenantContext!, sessionId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/sessions/:sessionId/messages', { preHandler: [readAuth] }, async (req, reply) => {
    const { sessionId } = parseOrThrow(z.object({ sessionId: SessionIdSchema }), req.params);
    const query = parseOrThrow(
      z.object({
        beforeSeq: z.coerce.number().int().positive('beforeSeq 必须为正整数'),
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(AGENT_SSE_INVARIANTS.HISTORY_PAGE_MAX_LIMIT)
          .optional(),
      }),
      req.query ?? {},
    );
    const data = await deps.agentService.listSessionMessages(req.tenantContext!, sessionId, query);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/sessions/:sessionId/messages', { preHandler: [writeAuth] }, async (req, reply) => {
    const { sessionId } = parseOrThrow(z.object({ sessionId: SessionIdSchema }), req.params);
    const body = parseOrThrow(SendMessageBodySchema, req.body ?? {});
    const data = await deps.agentService.sendMessage(req.tenantContext!, sessionId, body);
    return reply.code(202).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/sessions/:sessionId/stream', { preHandler: [readAuth] }, async (req, reply) => {
    const { sessionId } = parseOrThrow(z.object({ sessionId: SessionIdSchema }), req.params);
    const query = parseOrThrow(
      z.object({
        threadId: AgentThreadIdSchema.optional(),
        lastEventId: z.string().optional(),
      }),
      req.query ?? {},
    );
    const headerLastEventId = req.headers['last-event-id'];
    const lastEventIdRaw =
      (Array.isArray(headerLastEventId) ? headerLastEventId[0] : headerLastEventId) ?? query.lastEventId;

    const ctx = req.tenantContext!;
    // 建连前先校验会话可见性（跨租户/不存在 404，无权 403）
    await deps.agentService.requireReadableSession(ctx, sessionId);

    const liveReaderCtx = async () => deps.agentService.resolveLiveReaderContext(ctx);

    await streamSessionDualTrack({
      hub: deps.sseHub,
      req,
      reply,
      tenantId: ctx.tenantId,
      sessionId,
      lastEventIdRaw,
      verifyAccess: async () => {
        if (req.reverifyAuth && !(await req.reverifyAuth())) return false;
        const liveCtx = await liveReaderCtx();
        if (!liveCtx) return false;
        await deps.agentService.requireReadableSession(liveCtx, sessionId);
        return true;
      },
      loadLastEventSeq: async () => {
        const liveCtx = await liveReaderCtx();
        if (!liveCtx) throw AppError.forbidden('您无权查看该会话');
        return deps.agentService.getSessionLastEventSeq(liveCtx, sessionId);
      },
      loadSnapshot: async () => {
        const liveCtx = await liveReaderCtx();
        if (!liveCtx) throw AppError.forbidden('您无权查看该会话');
        return deps.agentService.getSessionSnapshot(liveCtx, sessionId);
      },
      loadEventsAfterSeq: async (afterSeq, limit) => {
        const liveCtx = await liveReaderCtx();
        if (!liveCtx) throw AppError.forbidden('您无权查看该会话');
        return deps.agentService.loadCommittedFramesAfterSeq(liveCtx, sessionId, afterSeq, limit);
      },
      loadRedactionTokens: () => deps.agentService.listSessionRedactionTokens(ctx),
    });
  });
}
