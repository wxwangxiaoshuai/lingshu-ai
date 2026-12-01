import { describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';

describe('@lingshu/api M1 核心路由与统一协议集成测试', () => {
  it('GET /healthz 应返回标准 ApiResult.ok 并携带 X-Trace-Id', async () => {
    const app = await buildApp({ env: { NODE_ENV: 'test', LOG_LEVEL: 'silent', API_HOST: '127.0.0.1', API_PORT: 0, COOKIE_SECRET: 'test-cookie-secret-123456', KYB_PROVIDER: 'mock' } });
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-trace-id']).toBeTruthy();
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.data.status).toBe('ok');
    await app.close();
  });

  it('GET /readyz 应依据基础设施探针返回 200 或 503', async () => {
    const unhealthy = await buildApp({
      env: { NODE_ENV: 'test', LOG_LEVEL: 'silent', API_HOST: '127.0.0.1', API_PORT: 0, COOKIE_SECRET: 'test-cookie-secret-123456', KYB_PROVIDER: 'mock' },
      readinessCheck: async () => false,
    });
    const badRes = await unhealthy.inject({ method: 'GET', url: '/readyz' });
    expect(badRes.statusCode).toBe(503);
    expect(badRes.json().data.status).toBe('not_ready');
    await unhealthy.close();

    const healthy = await buildApp({
      env: { NODE_ENV: 'test', LOG_LEVEL: 'silent', API_HOST: '127.0.0.1', API_PORT: 0, COOKIE_SECRET: 'test-cookie-secret-123456', KYB_PROVIDER: 'mock' },
      readinessCheck: async () => true,
    });
    const okRes = await healthy.inject({ method: 'GET', url: '/readyz' });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().data.status).toBe('ready');
    await healthy.close();
  });

  it('KYB 提交应校验 2 次试错上限并在通过后标记 APPROVED', async () => {
    const app = await buildApp({ env: { NODE_ENV: 'test', LOG_LEVEL: 'silent', API_HOST: '127.0.0.1', API_PORT: 0, COOKIE_SECRET: 'test-cookie-secret-123456', KYB_PROVIDER: 'mock' } });
    const headers = { 'x-tenant-id': 'tn_test_1', 'x-user-id': 'usr_1', 'x-user-role': 'tenant_owner' };

    // 第一次四要素不匹配
    const fail1 = await app.inject({
      method: 'POST',
      url: '/api/v1/kyb/submit',
      headers,
      payload: { companyName: '测试公司', creditCode: 'FAIL123456', legalPersonName: '张三', huiyanToken: 'ok' },
    });
    expect(fail1.statusCode).toBe(200);
    expect(fail1.json().data.remainingFreeAttempts).toBe(1);

    // 第二次通过
    const okRes = await app.inject({
      method: 'POST',
      url: '/api/v1/kyb/submit',
      headers,
      payload: { companyName: '测试公司', creditCode: '91330100MA123456', legalPersonName: '张三', huiyanToken: 'ok' },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().data.status).toBe('APPROVED');
    await app.close();
  });

  it('管理端接口应校验 platform_admin 角色并返回 PagedResult', async () => {
    const app = await buildApp({ env: { NODE_ENV: 'test', LOG_LEVEL: 'silent', API_HOST: '127.0.0.1', API_PORT: 0, COOKIE_SECRET: 'test-cookie-secret-123456', KYB_PROVIDER: 'mock' } });

    // 普通商家越权访问应返回 403 AUTH_FORBIDDEN
    const denied = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/tenants',
      headers: { 'x-tenant-id': 'tn_1', 'x-user-id': 'usr_1', 'x-user-role': 'tenant_owner' },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe('AUTH_FORBIDDEN');

    // 平台管理员访问应返回标准分页结构
    const ok = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/tenants?page=1&pageSize=10',
      headers: { 'x-tenant-id': 'tn_platform', 'x-user-id': 'usr_admin', 'x-user-role': 'platform_admin' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.pagination.total).toBeGreaterThanOrEqual(2);
    await app.close();
  });

  it('单门店店员或店长无权提交 KYB 实名认证（仅 tenant_owner 可操作）', async () => {
    const app = await buildApp({ env: { NODE_ENV: 'test', LOG_LEVEL: 'silent', API_HOST: '127.0.0.1', API_PORT: 0, COOKIE_SECRET: 'test-cookie-secret-123456', KYB_PROVIDER: 'mock' } });
    const denied = await app.inject({
      method: 'POST',
      url: '/api/v1/kyb/submit',
      headers: { 'x-tenant-id': 'tn_test_1', 'x-user-id': 'usr_staff', 'x-user-role': 'store_manager' },
      payload: { companyName: '测试公司', creditCode: '91330100MA123456', legalPersonName: '张三', huiyanToken: 'ok' },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe('AUTH_FORBIDDEN');
    await app.close();
  });

  it('生产环境启动配置应拦截默认 COOKIE_SECRET 与缺失数据库连接串', () => {
    expect(() => loadEnv({ NODE_ENV: 'production' })).toThrow('环境变量校验失败');
    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        COOKIE_SECRET: 'prod-super-secure-cookie-secret-32chars-ok',
        DATABASE_URL: 'postgres://localhost/lingshu',
        REDIS_URL: 'redis://localhost:6379/0',
      }),
    ).not.toThrow();
  });
});
