import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createLogger, type OpsAlertClient, type OpsAlertPayload } from '@lingshu/shared';
import { TenantIsolationViolationError } from '@lingshu/db';
import { createRedisClient, createRedisRateLimiter, type RedisHandle } from '@lingshu/redis';
import { loadEnv, resolveRateLimitEnabled, resolveTrustProxy } from '../config/env.js';
import { registerErrorAndTraceHooks } from './error-handler.js';
import { registerPublicRateLimit } from './rate-limit.js';
import { registerSecurityHeaders } from './security-headers.js';

type RedisClient = RedisHandle['client'];

const PROD_VALID_ENV: Record<string, string> = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://user:pass@postgres:5432/lingshu_ai',
  REDIS_URL: 'redis://redis:6379/0',
  COOKIE_SECRET: 'prod-cookie-secret-must-be-at-least-32-chars!',
  KYB_ID_HASH_SALT: 'prod-kyb-id-hash-salt-16-chars',
  MODEL_CREDENTIAL_SECRET: 'prod-model-credential-secret-at-least-32-chars!',
  AGENT_INTERNAL_TOKEN: 'prod-agent-internal-token-at-least-32-chars!',
  CORS_ALLOWED_ORIGINS: 'https://merchant.cyjhub.com,https://admin.cyjhub.com',
  GEO_PUBLIC_BASE_URL: 'https://geo.cyjhub.com',
  WECOM_PUBLIC_MEDIA_BASE_URL: 'https://merchant.cyjhub.com',
  WECOM_SIDEBAR_STATE_SECRET: 'prod-wecom-sidebar-state-secret-32-chars-min',
  WECOM_PUBLIC_MEDIA_SECRET: 'prod-wecom-public-media-secret-32-chars-min',
  SMS_PROVIDER: 'aliyun',
  ALIYUN_SMS_ACCESS_KEY_ID: 'ak',
  ALIYUN_SMS_ACCESS_KEY_SECRET: 'sk',
  ALIYUN_SMS_SIGN_NAME: '畅营家',
  ALIYUN_SMS_TEMPLATE_CODE: 'SMS_1',
};

describe('API 生产配置强校验与 trustProxy 解析 (AC-01)', () => {
  it('合法生产配置通过且默认 trustProxy 仅信任 1 跳、rateLimitEnabled=true', () => {
    const env = loadEnv(PROD_VALID_ENV);
    const tp = resolveTrustProxy(env);
    expect(typeof tp).toBe('function');
    if (typeof tp === 'function') {
      expect(tp('172.18.0.2', 0)).toBe(true);
      expect(tp('203.0.113.10', 1)).toBe(false);
    }
    expect(resolveRateLimitEnabled(env)).toBe(true);
  });

  it('生产环境拦截缺省、通配 *、localhost 的 CORS_ALLOWED_ORIGINS', () => {
    const missing = { ...PROD_VALID_ENV };
    delete missing.CORS_ALLOWED_ORIGINS;
    expect(() => loadEnv(missing)).toThrow(/CORS_ALLOWED_ORIGINS/);
    expect(() => loadEnv({ ...PROD_VALID_ENV, CORS_ALLOWED_ORIGINS: '*' })).toThrow(/CORS_ALLOWED_ORIGINS/);
    expect(() => loadEnv({ ...PROD_VALID_ENV, CORS_ALLOWED_ORIGINS: 'http://localhost:5173' })).toThrow(
      /CORS_ALLOWED_ORIGINS/,
    );
  });

  it('生产环境拦截短于 32 位的企微侧边栏/公开素材密钥与非法告警 Webhook URL', () => {
    expect(() => loadEnv({ ...PROD_VALID_ENV, WECOM_SIDEBAR_STATE_SECRET: 'short' })).toThrow(
      /WECOM_SIDEBAR_STATE_SECRET/,
    );
    expect(() => loadEnv({ ...PROD_VALID_ENV, WECOM_PUBLIC_MEDIA_SECRET: 'short' })).toThrow(
      /WECOM_PUBLIC_MEDIA_SECRET/,
    );
    expect(() =>
      loadEnv({ ...PROD_VALID_ENV, OPS_ALERT_WECOM_WEBHOOK_URL: 'https://evil.example.com/hook' }),
    ).toThrow(/OPS_ALERT_WECOM_WEBHOOK_URL/);
    expect(() =>
      loadEnv({
        ...PROD_VALID_ENV,
        OPS_ALERT_WECOM_WEBHOOK_URL: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=validkey1234',
      }),
    ).not.toThrow();
  });

  it('正确解析 API_TRUST_PROXY 跳数、false 与 CIDR 列表', () => {
    expect(resolveTrustProxy(loadEnv({ NODE_ENV: 'test' }))).toBe(false);
    const oneHop = resolveTrustProxy(loadEnv({ NODE_ENV: 'test', API_TRUST_PROXY: '1' }));
    expect(typeof oneHop).toBe('function');
    if (typeof oneHop === 'function') {
      expect(oneHop('172.18.0.2', 0)).toBe(true);
      expect(oneHop('203.0.113.10', 1)).toBe(false);
    }
    expect(resolveTrustProxy(loadEnv({ NODE_ENV: 'test', API_TRUST_PROXY: 'false' }))).toBe(false);
    expect(
      resolveTrustProxy(loadEnv({ NODE_ENV: 'test', API_TRUST_PROXY: 'loopback,172.16.0.0/12' })),
    ).toEqual(['loopback', '172.16.0.0/12']);
  });
});

describe('安全响应头、公开入口限流与错误告警钩子 (AC-02 / AC-05)', () => {
  it('安全响应头默认 DENY、显式豁免企微侧边栏与公开素材、GEO 实例 SAMEORIGIN、生产 HTTPS 下发 HSTS', async () => {
    const mainApp = Fastify({ logger: false });
    registerSecurityHeaders(mainApp, { defaultFrameOptions: 'DENY', isProduction: true });
    mainApp.get('/api/v1/health', async () => ({ ok: true }));
    mainApp.get('/api/v1/wecom-sidebar/bootstrap', async () => ({ ok: true }));
    mainApp.get('/api/v1/public/wecom-media/img1', async () => ({ ok: true }));

    const rNormal = await mainApp.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { 'x-forwarded-proto': 'https' },
    });
    expect(rNormal.headers['x-content-type-options']).toBe('nosniff');
    expect(rNormal.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(rNormal.headers['x-dns-prefetch-control']).toBe('off');
    expect(rNormal.headers['x-frame-options']).toBe('DENY');
    expect(rNormal.headers['strict-transport-security']).toContain('max-age=31536000');

    const rSidebar = await mainApp.inject({ method: 'GET', url: '/api/v1/wecom-sidebar/bootstrap' });
    expect(rSidebar.headers['x-frame-options']).toBeUndefined();
    expect(rSidebar.headers['x-content-type-options']).toBe('nosniff');

    const rMedia = await mainApp.inject({ method: 'GET', url: '/api/v1/public/wecom-media/img1' });
    expect(rMedia.headers['x-frame-options']).toBeUndefined();

    const geoApp = Fastify({ logger: false });
    registerSecurityHeaders(geoApp, {
      defaultFrameOptions: 'SAMEORIGIN',
      isProduction: false,
      frameExemptPrefixes: [],
    });
    geoApp.get('/directory', async () => '<html>ok</html>');
    const rGeo = await geoApp.inject({ method: 'GET', url: '/directory' });
    expect(rGeo.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(rGeo.headers['strict-transport-security']).toBeUndefined();

    await mainApp.close();
    await geoApp.close();
  });

  it('error-handler 捕获 TenantIsolationViolationError 立即告警且 onResponse 覆盖路由直返 500', async () => {
    const notified: OpsAlertPayload[] = [];
    const opsAlertClient: OpsAlertClient = {
      async notify(payload) {
        notified.push(payload);
        return { delivered: true, reason: 'sent' };
      },
    };
    const serverErrors: Array<{ statusCode: number; route: string }> = [];

    const app = Fastify({ logger: false });
    registerErrorAndTraceHooks(app, {
      opsAlertClient,
      onServerErrorStatus: ({ statusCode, route }) => {
        serverErrors.push({ statusCode, route });
      },
    });
    app.get('/rls-boom', async () => {
      throw new TenantIsolationViolationError({
        reason: 'MISSING_TENANT_FILTER',
        tableName: 'leads',
        sqlSnippet: 'SELECT * FROM leads',
        tenantId: 'ten_test' as never,
      });
    });
    app.get('/direct-500', async (_req, reply) => {
      return reply.status(500).send({ ok: false });
    });

    const r1 = await app.inject({ method: 'GET', url: '/rls-boom' });
    expect(r1.statusCode).toBe(500);
    expect(r1.body).not.toContain('leads'); // 严禁暴露表名
    expect(notified.some((n) => n.severity === 'CRITICAL' && n.fingerprint.includes('rls_violation'))).toBe(
      true,
    );

    const r2 = await app.inject({ method: 'GET', url: '/direct-500' });
    expect(r2.statusCode).toBe(500);
    expect(serverErrors.some((e) => e.route === '/direct-500' && e.statusCode === 500)).toBe(true);

    await app.close();
  });
});

const redisUrl = process.env.TEST_REDIS_URL;

describe.skipIf(!redisUrl)('公开入口限流与 trustProxy 真机 Redis 集成测试 (AC-02)', () => {
  let handle: RedisHandle;
  let redis: RedisClient;
  const scopePrefix = `test_api_rl_${randomUUID().slice(0, 8)}`;

  beforeAll(() => {
    handle = createRedisClient({
      url: redisUrl!,
      purpose: 'general',
      logger: createLogger('api-rl-test', 'error'),
    });
    redis = handle.client;
  });

  afterAll(async () => {
    const keys = await redis.keys(`ls:platform:ratelimit:${scopePrefix}:*`);
    if (keys.length > 0) {
      await redis.del(...keys);
    }
    await handle.close();
  });

  it('受控 trustProxy=1 按真实客户端 IP 限流、伪造多跳 X-Forwarded-For 不可绕过、超限返回 429 RATE_LIMITED', async () => {
    const app = Fastify({
      logger: false,
      trustProxy: resolveTrustProxy(loadEnv({ NODE_ENV: 'test', API_TRUST_PROXY: '1' })),
    });
    const logger = createLogger('api-rl-test', 'error');
    registerPublicRateLimit(app, {
      limiter: createRedisRateLimiter(redis),
      enabled: true,
      logger,
      rules: [
        {
          scope: scopePrefix,
          prefixes: ['/api/v1/merchant/auth/sms/send'],
          limit: 2,
          windowSeconds: 60,
        },
      ],
    });
    app.post('/api/v1/merchant/auth/sms/send', async (req) => ({ ok: true, ip: req.ip }));

    // 同一真实客户端 IP（203.0.113.10）连续请求：即使伪造前置 XFF 也不得绕过
    const req1 = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/sms/send',
      remoteAddress: '172.18.0.2',
      headers: { 'x-forwarded-for': '1.1.1.1, 203.0.113.10' },
    });
    expect(req1.statusCode).toBe(200);
    expect((req1.json() as { ip: string }).ip).toBe('203.0.113.10');

    const req2 = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/sms/send',
      remoteAddress: '172.18.0.2',
      headers: { 'x-forwarded-for': '2.2.2.2, 203.0.113.10' },
    });
    expect(req2.statusCode).toBe(200);

    const req3 = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/sms/send',
      remoteAddress: '172.18.0.2',
      headers: { 'x-forwarded-for': '3.3.3.3, 203.0.113.10' },
    });
    expect(req3.statusCode).toBe(429);
    expect(Number(req3.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    const body3 = req3.json() as { ok: boolean; error: { code: string }; traceId: string };
    expect(body3.ok).toBe(false);
    expect(body3.error.code).toBe('RATE_LIMITED');
    expect(body3.traceId).toBeTruthy();

    // 另一真实 IP（203.0.113.11）独立计数不受影响
    const reqOther = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/sms/send',
      remoteAddress: '172.18.0.2',
      headers: { 'x-forwarded-for': '203.0.113.11' },
    });
    expect(reqOther.statusCode).toBe(200);
    expect((reqOther.json() as { ip: string }).ip).toBe('203.0.113.11');

    await app.close();
  });

  it('Redis 异常时 fail-open 放行不阻断请求', async () => {
    const app = Fastify({ logger: false });
    const warn = vi.fn();
    registerPublicRateLimit(app, {
      limiter: {
        async consume() {
          throw new Error('redis timeout');
        },
      },
      enabled: true,
      logger: { warn } as never,
      rules: [{ scope: 'broken', prefixes: ['/api/v1/public/geo/'], limit: 1, windowSeconds: 60 }],
    });
    app.post('/api/v1/public/geo/leads', async () => ({ ok: true }));

    const res = await app.inject({ method: 'POST', url: '/api/v1/public/geo/leads' });
    expect(res.statusCode).toBe(200);
    expect(warn).toHaveBeenCalledTimes(1);
    await app.close();
  });
});
