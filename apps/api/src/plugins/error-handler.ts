import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import {
  ApiResult,
  AppError,
  IdFactory,
  createChildSpanContext,
  parseOrCreateTraceparent,
  type OtelGenAiTracer,
  type TraceId,
  type W3CTraceContext,
} from '@lingshu/shared';

declare module 'fastify' {
  interface FastifyRequest {
    traceId: TraceId;
    traceContext: W3CTraceContext;
    parentSpanId?: string;
    requestStartedAtMs: number;
  }
}

export interface RegisterErrorAndTraceHooksOptions {
  readonly otelTracer?: OtelGenAiTracer;
}

/**
 * 全局链路追踪与统一异常处理插件：
 * 1. 注入 X-Trace-Id 与 W3C traceparent 并透传响应头；
 * 2. 若启用 OTel Tracer，自动记录非健康检查请求的 HTTP Span 并在停机时优雅刷盘；
 * 3. 捕获 AppError / ZodError / 未知系统错误，统一序列化为 ApiErrorResult；
 * 4. 未知系统异常严格脱敏（绝不泄露 SQL、表名或内部堆栈）。
 */
export function registerErrorAndTraceHooks(
  app: FastifyInstance,
  opts: RegisterErrorAndTraceHooksOptions = {},
): void {
  const otelTracer = opts.otelTracer;

  app.addHook('onRequest', async (req, reply) => {
    const incoming = req.headers['x-trace-id'];
    req.traceId = (typeof incoming === 'string' && incoming.trim().length > 0 ? incoming.trim() : IdFactory.trace()) as TraceId;
    reply.header('X-Trace-Id', req.traceId);

    const rawTraceparent = req.headers['traceparent'];
    const incomingHeader = typeof rawTraceparent === 'string' ? rawTraceparent : undefined;
    const parentOrRoot = parseOrCreateTraceparent(incomingHeader);
    // 若入站已带合法 traceparent，则派生本服务的子 Span，保留上游 spanId 作为 parentSpanId
    const hasValidIncoming = Boolean(incomingHeader && incomingHeader.trim().toLowerCase() === parentOrRoot.traceparent);
    req.parentSpanId = hasValidIncoming ? parentOrRoot.spanId : undefined;
    req.traceContext = hasValidIncoming ? createChildSpanContext(parentOrRoot) : parentOrRoot;
    req.requestStartedAtMs = Date.now();
    reply.header('traceparent', req.traceContext.traceparent);
  });

  if (otelTracer?.enabled) {
    app.addHook('onResponse', async (req, reply) => {
      if (req.url === '/healthz' || req.url === '/readyz') return;
      const routePattern = req.routeOptions?.url || req.url.split('?')[0] || '/';
      otelTracer.emitSpan({
        name: `${req.method} ${routePattern}`,
        traceContext: req.traceContext,
        parentSpanId: req.parentSpanId,
        startTimeMs: req.requestStartedAtMs ?? Date.now(),
        endTimeMs: Date.now(),
        status: reply.statusCode >= 500 ? 'ERROR' : 'OK',
        operationName: 'http.server',
        system: 'lingshu-api',
        tenantId: req.tenantContext?.tenantId,
        extraAttributes: {
          'http.method': req.method,
          'http.route': routePattern,
          'http.status_code': reply.statusCode,
          'lingshu.trace_id': req.traceId,
        },
      });
      void otelTracer.flush();
    });

    app.addHook('onClose', async () => {
      await otelTracer.flush();
    });
  }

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
