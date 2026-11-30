import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { ApiResult, AppError, IdFactory, type TraceId } from '@lingshu/shared';

declare module 'fastify' {
  interface FastifyRequest {
    traceId: TraceId;
  }
}

/**
 * 全局链路追踪与统一异常处理插件：
 * 1. 注入 X-Trace-Id 并透传响应头；
 * 2. 捕获 AppError / ZodError / 未知系统错误，统一序列化为 ApiErrorResult；
 * 3. 未知系统异常严格脱敏（绝不泄露 SQL、表名或内部堆栈）。
 */
export function registerErrorAndTraceHooks(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    const incoming = req.headers['x-trace-id'];
    req.traceId = (typeof incoming === 'string' && incoming.trim().length > 0 ? incoming.trim() : IdFactory.trace()) as TraceId;
    reply.header('X-Trace-Id', req.traceId);
  });

  app.setErrorHandler((err, req, reply) => {
    const traceId = req.traceId ?? IdFactory.trace();

    if (err instanceof AppError) {
      req.log.warn({ traceId, code: err.code, detail: err.detail }, err.message);
      return reply.status(err.httpStatus).send(ApiResult.fail(err, traceId));
    }

    if (err instanceof ZodError) {
      const fieldErrors: Record<string, string[]> = {};
      for (const issue of err.issues) {
        const key = issue.path.join('.') || '_root';
        fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message];
      }
      const validationErr = AppError.validation(fieldErrors);
      req.log.warn({ traceId, fieldErrors }, '请求参数 Zod 校验失败');
      return reply.status(validationErr.httpStatus).send(ApiResult.fail(validationErr, traceId));
    }

    // 未预期系统异常：记录完整堆栈供排查，对外严格返回脱敏错误
    req.log.error({ traceId, err }, '未预期系统异常');
    const internalErr = AppError.internal();
    return reply.status(internalErr.httpStatus).send(ApiResult.fail(internalErr, traceId));
  });
}
