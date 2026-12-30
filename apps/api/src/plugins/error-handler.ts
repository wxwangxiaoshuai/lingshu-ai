import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import {
  ApiResult,
  AppError,
  IdFactory,
  createChildSpanContext,
  parseOrCreateTraceparent,
  type OpsAlertClient,
  type OtelGenAiTracer,
  type TraceId,
  type W3CTraceContext,
} from '@lingshu/shared';
import { TenantIsolationViolationError } from '@lingshu/db';

declare module 'fastify' {
  interface FastifyRequest {
    traceId: TraceId;
    traceContext: W3CTraceContext;
    parentSpanId?: string;
    requestStartedAtMs: number;
  }
}

export interface ServerErrorStatusInfo {
  readonly statusCode: number;
  readonly route: string;
  readonly method: string;
  readonly traceId: TraceId;
}

export interface RegisterErrorAndTraceHooksOptions {
  readonly otelTracer?: OtelGenAiTracer;
  /** 902 运维告警客户端：捕获 TenantIsolationViolationError 时立即触发 CRITICAL 告警 */
  readonly opsAlertClient?: OpsAlertClient;
  /** 902 onResponse 5xx 滑窗统计回调（覆盖路由内直返 500 不经 setErrorHandler 的场景） */
  readonly onServerErrorStatus?: (info: ServerErrorStatusInfo) => Promise<void> | void;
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
  const opsAlertClient = opts.opsAlertClient;
  const onServerErrorStatus = opts.onServerErrorStatus;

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

  if (otelTracer?.enabled || onServerErrorStatus) {
    app.addHook('onResponse', async (req, reply) => {
      const routePattern = req.routeOptions?.url || req.url.split('?')[0] || '/';
      if (reply.statusCode >= 500 && onServerErrorStatus) {
        void Promise.resolve(
          onServerErrorStatus({
            statusCode: reply.statusCode,
            route: routePattern,
            method: req.method,
            traceId: req.traceId ?? IdFactory.trace(),
          }),
        ).catch((err) => {
          req.log.warn({ err, route: routePattern }, 'ops_5xx_counter_hook_failed');
        });
      }

      if (!otelTracer?.enabled) return;
      if (req.url === '/healthz' || req.url === '/readyz') return;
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

    if (otelTracer?.enabled) {
      app.addHook('onClose', async () => {
        await otelTracer.flush();
      });
    }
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

    // 运行时多租户 SQL 熔断守卫：立即触发 CRITICAL 告警（无 Redis 仍告警），绝不向客户端泄露表名/SQL
    if (
      err instanceof TenantIsolationViolationError ||
      (err instanceof Error && err.name === 'TenantIsolationViolationError')
    ) {
      const routePattern = req.routeOptions?.url || req.url.split('?')[0] || '/';
      req.log.error(
        { traceId, route: routePattern, method: req.method, err },
        'tenant_isolation_violation_blocked',
      );
      if (opsAlertClient) {
        void opsAlertClient
          .notify({
            severity: 'CRITICAL',
            fingerprint: `api:rls_violation:${routePattern}`,
            title: '多租户 SQL 隔离熔断触发',
            module: 'apps/api',
            summary: `路由 ${req.method} ${routePattern} 触发运行时租户 SQL 守卫拦截`,
            details: {
              traceId,
              tenantId: req.tenantContext?.tenantId ?? 'unknown',
              route: routePattern,
            },
            suggestion: '立即按 traceId 排查对应 Repository 是否缺失 tenantWhere/tenantId 条件',
            dedupSeconds: 60,
          })
          .catch((alertErr) => {
            req.log.warn({ err: alertErr, traceId }, 'ops_alert_rls_notify_failed');
          });
      }
      const internalErr = AppError.internal();
      return reply.status(internalErr.httpStatus).send(ApiResult.fail(internalErr, traceId));
    }

    // 未预期系统异常：记录完整堆栈供排查，对外严格返回脱敏错误
    req.log.error({ traceId, err }, '未预期系统异常');
    const internalErr = AppError.internal();
    return reply.status(internalErr.httpStatus).send(ApiResult.fail(internalErr, traceId));
  });
}
