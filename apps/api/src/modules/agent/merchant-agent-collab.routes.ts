import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AgentTurnIdSchema,
  ApiResult,
  AppError,
  DelegationActionBodySchema,
  HandoffIdSchema,
  SessionIdSchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { AgentDelegationService } from './agent-delegation.service.js';
import type { AgentHandoffService } from './agent-handoff.service.js';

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

/** 商家端多 Agent 协同委派与跨会话交接路由（挂于 /api/v1/merchant） */
export function registerMerchantAgentCollabRoutes(
  app: FastifyInstance,
  deps: {
    readonly guards: AuthGuards;
    readonly delegationService: AgentDelegationService;
    readonly handoffService: AgentHandoffService;
  },
): void {
  const auth = deps.guards.requireMerchantAuth({ permission: 'workspace.chat' });

  app.get('/agent/sessions/:sessionId/turns/:turnId/task-graph', { preHandler: [auth] }, async (req, reply) => {
    const { sessionId, turnId } = parseOrThrow(
      z.object({ sessionId: SessionIdSchema, turnId: AgentTurnIdSchema }),
      req.params,
    );
    const data = await deps.delegationService.getTurnTaskGraph(req.tenantContext!, sessionId, turnId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/delegations/:delegationId/retry', { preHandler: [auth] }, async (req, reply) => {
    const { delegationId } = parseOrThrow(z.object({ delegationId: z.string().trim().min(1).max(64) }), req.params);
    const body = parseOrThrow(DelegationActionBodySchema, req.body ?? {});
    const data = await deps.delegationService.retryDelegation(req.tenantContext!, delegationId, body.idempotencyKey);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/delegations/:delegationId/cancel', { preHandler: [auth] }, async (req, reply) => {
    const { delegationId } = parseOrThrow(z.object({ delegationId: z.string().trim().min(1).max(64) }), req.params);
    const body = parseOrThrow(DelegationActionBodySchema, req.body ?? {});
    const data = await deps.delegationService.cancelDelegation(
      req.tenantContext!,
      delegationId,
      body.idempotencyKey,
      body.reason,
    );
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/handoffs/:handoffId', { preHandler: [auth] }, async (req, reply) => {
    const { handoffId } = parseOrThrow(z.object({ handoffId: HandoffIdSchema }), req.params);
    const data = await deps.handoffService.getHandoffView(req.tenantContext!, handoffId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });
}
