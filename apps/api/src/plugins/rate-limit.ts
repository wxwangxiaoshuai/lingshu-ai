import type { FastifyInstance } from 'fastify';
import { ApiResult, AppError, IdFactory, RedisKeys, type Logger } from '@lingshu/shared';
import type { RedisRateLimiter } from '@lingshu/redis';

export interface PublicRateLimitRule {
  readonly scope: string;
  readonly prefixes: readonly string[];
  readonly limit: number;
  readonly windowSeconds: number;
}

export interface RegisterPublicRateLimitOptions {
  readonly limiter?: RedisRateLimiter;
  readonly enabled: boolean;
  readonly logger: Logger;
  readonly rules?: readonly PublicRateLimitRule[];
}

/**
 * 902 公开高危入口 4 档限流策略（严格对齐真实路由前缀）：
 * - 短信验证码：10 req / 60s / IP
 * - 登录认证：30 req / 60s / IP
 * - 公开 GEO 与企微素材代理：60 req / 60s / IP
 * - 支付回调与外部 Webhook：300 req / 60s / IP
 */
export const DEFAULT_PUBLIC_RATE_LIMIT_RULES: readonly PublicRateLimitRule[] = [
  {
    scope: 'sms',
    prefixes: ['/api/v1/merchant/auth/sms/send'],
    limit: 10,
    windowSeconds: 60,
  },
  {
    scope: 'auth_login',
    prefixes: [
      '/api/v1/merchant/auth/login/',
      '/api/v1/merchant/auth/register',
      '/api/v1/merchant/auth/password/reset',
      '/api/v1/admin/auth/login',
    ],
    limit: 30,
    windowSeconds: 60,
  },
  {
    scope: 'public_content',
    prefixes: ['/api/v1/public/geo/', '/api/v1/public/wecom-media/', '/api/v1/public/invites/'],
    limit: 60,
    windowSeconds: 60,
  },
  {
    scope: 'public_webhook',
    prefixes: ['/api/v1/public/payments/', '/api/v1/webhooks/'],
    limit: 300,
    windowSeconds: 60,
  },
];

function stripQuery(url: string): string {
  const idx = url.indexOf('?');
  return idx >= 0 ? url.slice(0, idx) : url;
}

function matchRule(
  path: string,
  rules: readonly PublicRateLimitRule[],
): PublicRateLimitRule | undefined {
  return rules.find((rule) =>
    rule.prefixes.some((prefix) => path === prefix || path.startsWith(prefix)),
  );
}

/**
 * 注册基于 Redis 固定窗口的公开入口限流插件：
 * - 依赖受控 trustProxy 下的 req.ip 识别真实客户端 IP；
 * - 超限时返回标准 429 ApiResult（code = RATE_LIMITED）与 Retry-After 响应头；
 * - Redis 不可用或抛错时 fail-open 放行并记 warn 日志，绝不阻断主业务。
 */
export function registerPublicRateLimit(
  app: FastifyInstance,
  options: RegisterPublicRateLimitOptions,
): void {
  if (!options.enabled || !options.limiter) return;

  const limiter = options.limiter;
  const rules = options.rules ?? DEFAULT_PUBLIC_RATE_LIMIT_RULES;

  app.addHook('onRequest', async (req, reply) => {
    const path = stripQuery(req.url);
    const rule = matchRule(path, rules);
    if (!rule) return;

    const ip = (req.ip || 'unknown').trim();
    const bucket = Math.floor(Date.now() / (rule.windowSeconds * 1000));
    const key = RedisKeys.platformRateLimit(rule.scope, ip, bucket);

    try {
      const result = await limiter.consume(key, rule.limit, rule.windowSeconds);
      reply.header('X-RateLimit-Limit', String(result.limit));
      reply.header('X-RateLimit-Remaining', String(result.remaining));

      if (!result.allowed) {
        reply.header('Retry-After', String(result.retryAfterSeconds));
        const traceId = req.traceId ?? IdFactory.trace();
        const err = AppError.rateLimited('请求过于频繁，请稍后再试', {
          retryAfterSeconds: result.retryAfterSeconds,
          scope: rule.scope,
        });
        return reply.status(err.httpStatus).send(ApiResult.fail(err, traceId));
      }
    } catch (err) {
      // Redis 异常时 fail-open 放行，避免基础设施抖动导致全站不可用
      options.logger.warn(
        { err, scope: rule.scope, path, ip },
        'public_rate_limit_redis_unavailable_fail_open',
      );
    }
  });
}
