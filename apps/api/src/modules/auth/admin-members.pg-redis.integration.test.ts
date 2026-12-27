import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { authRepository, createDbPool, withPlatformAdminTransaction, type DbPoolHandle } from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import { createLogger, IdFactory, MERCHANT_CONTEXT_HEADER, type TenantId } from '@lingshu/shared';
import { requireTestEnv, requiredDatabaseUrl, assertTestPing } from '@lingshu/shared/test-env';
import { buildApp } from '../../app.js';
import { loadEnv, type ApiEnv } from '../../config/env.js';
import { hashPassword } from '../../infra/security/password.js';

const live = requireTestEnv({ database: true, redis: true });
const logger = createLogger('admin-members-it', 'silent');

function extractCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return first ? (first.split(';')[0] ?? '') : '';
}

describe('管理端成员管理 API（PG + Redis 真机）', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let app: FastifyInstance;
  let adminCookie = '';
  let merchantCookie = '';
  let merchantCtx = '';
  const adminMobile = `187${String(Date.now()).slice(-8)}`;
  const createdMobile = `186${String(Date.now() + 3).slice(-8)}`;
  const merchantMobile = `135${String(Date.now() + 7).slice(-8)}`;
  const tenantName = `成员管理商家_${IdFactory.trace().slice(-6)}`;
  let tenantId: TenantId;
  let adminUserId = '';
  let createdUserId = '';
  let createdPassword = '';

  beforeAll(async () => {
    dbHandle = createDbPool({ connectionString: requiredDatabaseUrl(live), applicationName: 'admin-members-it', logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: live.redisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
    const env: ApiEnv = loadEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      API_HOST: '127.0.0.1',
      API_PORT: '3000',
      COOKIE_SECRET: 'test-cookie-secret-admin-members',
      SMS_PROVIDER: 'dev',
      SMS_DEV_FIXED_CODE: '123456',
      WECHAT_PAY_MODE: 'mock',
      TENCENT_COS_MODE: 'mock',
      DATABASE_URL: requiredDatabaseUrl(live),
      REDIS_URL: live.redisUrl!,
    });
    app = await buildApp({ env, db: dbHandle, redis: redisHandle });
    await app.ready();

    await authRepository.upsertPlatformAdmin(dbHandle.db, {
      mobile: adminMobile,
      displayName: '成员管理测试管理员',
      passwordHash: await hashPassword('Admin@918123'),
    });
    const registered = await authRepository.registerMerchantAtomic(dbHandle.db, {
      mobile: merchantMobile,
      passwordHash: await hashPassword('Merchant@918'),
      companyName: tenantName,
      displayName: '成员管理商家主理人',
      industry: 'retail',
    });
    tenantId = registered.tenant.id as TenantId;

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/login',
      payload: { mobile: adminMobile, password: 'Admin@918123' },
    });
    expect(adminLogin.statusCode).toBe(200);
    adminCookie = extractCookie(adminLogin.headers['set-cookie']);
    const merchantLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/password',
      payload: { mobile: merchantMobile, password: 'Merchant@918' },
    });
    expect(merchantLogin.statusCode).toBe(200);
    merchantCookie = extractCookie(merchantLogin.headers['set-cookie']);
    merchantCtx = String(merchantLogin.headers[MERCHANT_CONTEXT_HEADER] ?? '');

    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      const found = await tx.execute(`SELECT id FROM users WHERE mobile = '${adminMobile}'`);
      const rows = (found as unknown as { rows?: Array<{ id: string }> }).rows ?? [];
      adminUserId = rows[0]?.id ?? '';
    });
  });

  afterAll(async () => {
    await app?.close();
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.execute(
        `DELETE FROM audit_logs WHERE actor_user_id IN ('${adminUserId}', '${createdUserId}') OR target_id IN ('${adminUserId}', '${createdUserId}')`,
      );
      await tx.execute(`DELETE FROM users WHERE mobile IN ('${adminMobile}', '${createdMobile}', '${merchantMobile}')`);
      await tx.execute(`DELETE FROM credit_accounts WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM stores WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
    });
    await redisHandle.close();
    await dbHandle.close();
  });

  it('商家会话不能访问成员接口，列表不回传完整手机号', async () => {
    const denied = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/members',
      headers: { cookie: merchantCookie, [MERCHANT_CONTEXT_HEADER]: merchantCtx },
    });
    expect(denied.statusCode).toBeGreaterThanOrEqual(401);

    const listed = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/members?q=${encodeURIComponent('成员管理测试管理员')}`,
      headers: { cookie: adminCookie },
    });
    expect(listed.statusCode).toBe(200);
    const body = listed.json() as { data: { items: Array<{ displayName: string; mobileMasked: string; isSelf: boolean }> } };
    const self = body.data.items.find((item) => item.displayName === '成员管理测试管理员');
    expect(self?.isSelf).toBe(true);
    expect(self?.mobileMasked).toMatch(/^\d{3}\*{4}\d{4}$/);
    expect(JSON.stringify(body)).not.toContain(adminMobile);
  });

  it('可创建、登录、停用、启用并重置密码，且不能停用自己', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/members',
      headers: { cookie: adminCookie },
      payload: { displayName: '新同事', mobile: createdMobile },
    });
    expect(created.statusCode).toBe(200);
    const createdBody = created.json() as {
      data: { member: { id: string; mobileMasked: string }; initialPassword: string };
    };
    createdUserId = createdBody.data.member.id;
    createdPassword = createdBody.data.initialPassword;
    expect(createdBody.data.member.mobileMasked).not.toBe(createdMobile);
    expect(createdPassword.length).toBeGreaterThanOrEqual(8);

    const memberLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/login',
      payload: { mobile: createdMobile, password: createdPassword },
    });
    expect(memberLogin.statusCode).toBe(200);
    const memberCookie = extractCookie(memberLogin.headers['set-cookie']);

    const disableSelf = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/members/${adminUserId}/disable`,
      headers: { cookie: adminCookie },
    });
    expect(disableSelf.statusCode).toBe(403);

    const disabled = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/members/${createdUserId}/disable`,
      headers: { cookie: adminCookie },
    });
    expect(disabled.statusCode).toBe(200);

    const blockedLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/login',
      payload: { mobile: createdMobile, password: createdPassword },
    });
    expect(blockedLogin.statusCode).toBeGreaterThanOrEqual(400);

    const staleMe = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/auth/me',
      headers: { cookie: memberCookie },
    });
    expect(staleMe.statusCode).toBeGreaterThanOrEqual(401);

    const enabled = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/members/${createdUserId}/enable`,
      headers: { cookie: adminCookie },
    });
    expect(enabled.statusCode).toBe(200);

    const reset = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/members/${createdUserId}/reset-password`,
      headers: { cookie: adminCookie },
    });
    expect(reset.statusCode).toBe(200);
    const nextPassword = (reset.json() as { data: { initialPassword: string } }).data.initialPassword;
    const oldLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/login',
      payload: { mobile: createdMobile, password: createdPassword },
    });
    expect(oldLogin.statusCode).toBeGreaterThanOrEqual(400);
    const newLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/login',
      payload: { mobile: createdMobile, password: nextPassword },
    });
    expect(newLogin.statusCode).toBe(200);

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/members',
      headers: { cookie: adminCookie },
      payload: { displayName: '重复手机号', mobile: createdMobile },
    });
    expect(duplicate.statusCode).toBe(409);
  });
});
