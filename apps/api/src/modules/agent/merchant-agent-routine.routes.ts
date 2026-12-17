import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type {
  ProactiveRoutineExecutor,
  ProactiveRoutineService,
} from '@lingshu/core-domains/agent-ops';
import {
  ApiResult,
  AppError,
  CreateProactiveRoutineInputSchema,
  ListProactiveRoutinesQuerySchema,
  ProactiveBroadcastItemIdSchema,
  ProactiveRoutineIdSchema,
  UpdateProactiveRoutineInputSchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';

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

const RoutineIdParamSchema = z.object({
  routineId: ProactiveRoutineIdSchema,
});

const PauseRoutineBodySchema = z
  .object({
    reason: z.string().trim().max(200).optional(),
  })
  .default({});

const ListRunsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(20).default(5),
});

const ListBroadcastsQuerySchema = z.object({
  cursor: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const MarkReadBodySchema = z
  .object({
    upToId: ProactiveBroadcastItemIdSchema.optional(),
  })
  .default({});

export interface MerchantAgentRoutineRoutesDeps {
  readonly guards: AuthGuards;
  readonly routineService: ProactiveRoutineService;
  readonly routineExecutor: ProactiveRoutineExecutor;
}

/** 商家端主动托管任务与纯净「管家播报」收件箱 REST 路由（Feature 946） */
export function registerMerchantAgentRoutineRoutes(
  app: FastifyInstance,
  deps: MerchantAgentRoutineRoutesDeps,
): void {
  const chatReadAuth = deps.guards.requireMerchantAuth({
    permission: 'workspace.chat',
    allowFrozenReadonly: true,
  });
  const chatWriteAuth = deps.guards.requireMerchantAuth({
    permission: 'workspace.chat',
    isWriteAction: true,
  });

  app.get('/agent/routines', { preHandler: [chatReadAuth] }, async (req) => {
    const q = parseOrThrow(ListProactiveRoutinesQuerySchema, req.query ?? {});
    const data = await deps.routineService.listRoutines(req.tenantContext!, q.scopeFilter);
    return ApiResult.ok(data, req.tenantContext!.traceId);
  });

  app.post('/agent/routines', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const body = parseOrThrow(CreateProactiveRoutineInputSchema, req.body ?? {});
    const data = await deps.routineService.createRoutine(req.tenantContext!, body);
    return reply.code(201).send(ApiResult.ok(data, req.tenantContext!.traceId));
  });

  app.patch('/agent/routines/:routineId', { preHandler: [chatWriteAuth] }, async (req) => {
    const { routineId } = parseOrThrow(RoutineIdParamSchema, req.params);
    const body = parseOrThrow(UpdateProactiveRoutineInputSchema, req.body ?? {});
    const data = await deps.routineService.updateRoutine(req.tenantContext!, routineId, body);
    return ApiResult.ok(data, req.tenantContext!.traceId);
  });

  app.post('/agent/routines/:routineId/pause', { preHandler: [chatWriteAuth] }, async (req) => {
    const { routineId } = parseOrThrow(RoutineIdParamSchema, req.params);
    const body = parseOrThrow(PauseRoutineBodySchema, req.body ?? {});
    const routine = await deps.routineService.pauseRoutine(req.tenantContext!, routineId, body.reason);
    return ApiResult.ok({ routine }, req.tenantContext!.traceId);
  });

  app.post('/agent/routines/:routineId/resume', { preHandler: [chatWriteAuth] }, async (req) => {
    const { routineId } = parseOrThrow(RoutineIdParamSchema, req.params);
    const routine = await deps.routineService.resumeRoutine(req.tenantContext!, routineId);
    return ApiResult.ok({ routine }, req.tenantContext!.traceId);
  });

  app.post('/agent/routines/:routineId/test-run', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const { routineId } = parseOrThrow(RoutineIdParamSchema, req.params);
    const data = await deps.routineExecutor.testRunRoutine(req.tenantContext!, routineId);
    const statusCode = data.mode === 'ASYNC_DISPATCHED' ? 202 : 200;
    return reply.code(statusCode).send(ApiResult.ok(data, req.tenantContext!.traceId));
  });

  app.delete('/agent/routines/:routineId', { preHandler: [chatWriteAuth] }, async (req) => {
    const { routineId } = parseOrThrow(RoutineIdParamSchema, req.params);
    await deps.routineService.deleteRoutine(req.tenantContext!, routineId);
    return ApiResult.ok({ deleted: true }, req.tenantContext!.traceId);
  });

  app.get('/agent/routines/:routineId/runs', { preHandler: [chatReadAuth] }, async (req) => {
    const { routineId } = parseOrThrow(RoutineIdParamSchema, req.params);
    const q = parseOrThrow(ListRunsQuerySchema, req.query ?? {});
    const items = await deps.routineService.listRoutineRuns(req.tenantContext!, routineId, q.limit);
    return ApiResult.ok({ items }, req.tenantContext!.traceId);
  });

  app.get('/agent/broadcasts/summary', { preHandler: [chatReadAuth] }, async (req) => {
    const data = await deps.routineService.getBroadcastSummary(req.tenantContext!);
    return ApiResult.ok(data, req.tenantContext!.traceId);
  });

  app.get('/agent/broadcasts', { preHandler: [chatReadAuth] }, async (req) => {
    const q = parseOrThrow(ListBroadcastsQuerySchema, req.query ?? {});
    const data = await deps.routineService.listBroadcasts(req.tenantContext!, q);
    return ApiResult.ok(data, req.tenantContext!.traceId);
  });

  app.post('/agent/broadcasts/mark-read', { preHandler: [chatWriteAuth] }, async (req) => {
    const body = parseOrThrow(MarkReadBodySchema, req.body ?? {});
    const data = await deps.routineService.markBroadcastsRead(req.tenantContext!, body.upToId);
    return ApiResult.ok(data, req.tenantContext!.traceId);
  });
}
