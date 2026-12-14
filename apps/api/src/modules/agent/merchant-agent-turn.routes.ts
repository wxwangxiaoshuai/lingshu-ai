import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AgentLedgerEntryIdSchema,
  AgentTurnCancelBodySchema,
  AgentTurnIdSchema,
  AgentTurnReconcileBodySchema,
  AgentTurnSteerBodySchema,
  ApiResult,
  AppError,
  FileIdSchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { AgentReconcileService } from './agent-reconcile.service.js';
import type { AgentTurnControlService } from './agent-turn-control.service.js';

const EditQueuedTurnBodySchema = z
  .object({
    text: z.string().trim().max(8000).default(''),
    fileIds: z.array(FileIdSchema).max(10).optional(),
  })
  .refine((v) => v.text.trim().length > 0 || (v.fileIds?.length ?? 0) > 0, '编辑后的消息内容与附件不能同时为空');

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

/** 注册商家端 Turn 运行中控制面与 L4 异常核实路由（7 端点，挂于 /api/v1/merchant） */
export function registerMerchantAgentTurnRoutes(
  app: FastifyInstance,
  deps: {
    readonly guards: AuthGuards;
    readonly turnControlService: AgentTurnControlService;
    readonly reconcileService: AgentReconcileService;
  },
): void {
  const writeAuth = deps.guards.requireMerchantAuth({ permission: 'workspace.chat', isWriteAction: true });

  app.post('/agent/turns/:turnId/steer', { preHandler: [writeAuth] }, async (req, reply) => {
    const { turnId } = parseOrThrow(z.object({ turnId: AgentTurnIdSchema }), req.params);
    const body = parseOrThrow(AgentTurnSteerBodySchema, req.body ?? {});
    const data = await deps.turnControlService.steerTurn(req.tenantContext!, turnId, body);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/turns/:turnId/pause', { preHandler: [writeAuth] }, async (req, reply) => {
    const { turnId } = parseOrThrow(z.object({ turnId: AgentTurnIdSchema }), req.params);
    const data = await deps.turnControlService.pauseTurn(req.tenantContext!, turnId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/turns/:turnId/resume', { preHandler: [writeAuth] }, async (req, reply) => {
    const { turnId } = parseOrThrow(z.object({ turnId: AgentTurnIdSchema }), req.params);
    const data = await deps.turnControlService.resumeTurn(req.tenantContext!, turnId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/turns/:turnId/cancel', { preHandler: [writeAuth] }, async (req, reply) => {
    const { turnId } = parseOrThrow(z.object({ turnId: AgentTurnIdSchema }), req.params);
    const body = parseOrThrow(AgentTurnCancelBodySchema, req.body ?? {});
    const data = await deps.turnControlService.cancelTurn(req.tenantContext!, turnId, body.reason);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/agent/turns/:turnId', { preHandler: [writeAuth] }, async (req, reply) => {
    const { turnId } = parseOrThrow(z.object({ turnId: AgentTurnIdSchema }), req.params);
    const body = parseOrThrow(EditQueuedTurnBodySchema, req.body ?? {});
    const data = await deps.turnControlService.editQueuedTurn(req.tenantContext!, turnId, body);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.delete('/agent/turns/:turnId', { preHandler: [writeAuth] }, async (req, reply) => {
    const { turnId } = parseOrThrow(z.object({ turnId: AgentTurnIdSchema }), req.params);
    const data = await deps.turnControlService.withdrawQueuedTurn(req.tenantContext!, turnId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/turns/:turnId/retry', { preHandler: [writeAuth] }, async (req, reply) => {
    const { turnId } = parseOrThrow(z.object({ turnId: AgentTurnIdSchema }), req.params);
    const data = await deps.turnControlService.retryFailedTurn(req.tenantContext!, turnId);
    return reply.code(202).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/turns/:turnId/reconcile/:entryId', { preHandler: [writeAuth] }, async (req, reply) => {
    const { turnId, entryId } = parseOrThrow(
      z.object({ turnId: AgentTurnIdSchema, entryId: AgentLedgerEntryIdSchema }),
      req.params,
    );
    const body = parseOrThrow(AgentTurnReconcileBodySchema, req.body ?? {});
    const data = await deps.reconcileService.decideReconcile(req.tenantContext!, turnId, entryId, body);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });
}
