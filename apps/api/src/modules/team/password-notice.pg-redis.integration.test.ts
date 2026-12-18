import { expect, it, vi } from 'vitest';
import { authRepository, createDbPool, deleteCapabilityTestFixtures } from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import { createLogger, IdFactory, type TenantId, type UserId } from '@lingshu/shared';
import { buildApp } from '../../app.js';
import { loadEnv } from '../../config/env.js';
import { createRedisSessionStore } from '../../infra/session/session.store.js';
import { createDevFixedSmsAdapter } from '../../infra/sms/sms.port.js';
import { requireTestEnv, assertTestPing } from '@lingshu/shared/test-env';

const url = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;
it('改密后原会话失效，刷新保留失败提示，迟到回执不覆盖新通知', async () => {
    requireTestEnv({ database: true, redis: true });
  const db = createDbPool(url!);
  const logger = createLogger('team-notice-test', 'silent');
  const redis = createRedisClient({ url: redisUrl!, purpose: 'general', logger });
  try {
    await assertTestPing(await db.ping(), 'PostgreSQL');
    await assertTestPing(await redis.ping(), 'Redis');
  } catch (err) {
    await db.close();
    await redis.close();
    throw err;
  }
  const sessions = createRedisSessionStore(redis.client);
  const sms = createDevFixedSmsAdapter(logger);
  const send = vi.spyOn(sms, 'sendNotification');
  const env = loadEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent', COOKIE_SECRET: 'test-cookie-secret-123456',
    SMS_PROVIDER: 'dev', SMS_DEV_FIXED_CODE: '123456', WECHAT_PAY_MODE: 'mock' });
  const app = await buildApp({ db, redis, env, sessionStore: sessions, smsProvider: sms });
  const suffix = Date.now().toString().slice(-8);
  const tenant = await authRepository.registerMerchantAtomic(db.db, {
    mobile: '139' + suffix, passwordHash: 'test_hash_only', industry: 'retail',
    companyName: IdFactory.trace(), displayName: '测试主理人',
  });
  const tenantId = tenant.tenant.id as TenantId;
  const users = [tenant.user.id as UserId];
  try {
    const owner = await sessions.createSession({ tenantId, userId: users[0]!, role: 'tenant_owner', scope: 'merchant' });
    const headers = { cookie: 'ls_sid=' + owner.sid };
    const path = '/api/v1/merchant/team/members';
    const mobile = '138' + suffix;
    const created = await app.inject({ method: 'POST', url: path, headers,
      payload: { displayName: '员工甲', mobile, storeId: tenant.store.id, role: 'store_manager' } });
    expect(created.statusCode).toBe(201);
    const id: UserId = created.json().data.member.id;
    users.push(id);
    const login = await app.inject({ method: 'POST', url: '/api/v1/merchant/auth/login/password',
      payload: { mobile, password: send.mock.calls[0]![0].params.password } });
    expect(login.statusCode).toBe(200);
    const cookie = login.cookies.find(c => c.name === 'ls_sid')!;
    const me = () => app.inject({ method: 'GET', url: '/api/v1/merchant/auth/me', headers: { cookie: 'ls_sid=' + cookie.value } });
    expect((await me()).statusCode).toBe(200);
    const reset = () => app.inject({ method: 'POST', url: path + '/' + id + '/reset-password', headers });
    const notice = async () => (await app.inject({ method: 'GET', url: path, headers })).json()
      .data.items.find((m: { id: string }) => m.id === id)?.passwordNotice;
    // 即使缓存删除失败，鉴权仍按数据库当前凭据拦截旧会话。
    vi.spyOn(sessions, 'revokeUserSessions').mockRejectedValueOnce(new Error('缓存暂不可用'));
    send.mockRejectedValueOnce(new Error('通知失败'));
    expect((await reset()).json().data.smsSent).toBe(false);
    expect((await me()).statusCode).toBe(401);
    expect(await notice()).toBe('FAILED');
    let signal!: () => void;
    let fail!: (error: Error) => void;
    const started = new Promise<void>(resolve => { signal = resolve; });
    const delayed = new Promise<void>((_, reject) => { fail = reject; });
    send.mockImplementationOnce(() => { signal(); return delayed; });
    const previous = reset().then(r => r.statusCode);
    await started;
    try {
      expect(await notice()).toBe('PENDING');
      expect((await reset()).statusCode).toBe(200);
    } finally {
      fail(new Error('迟到失败'));
      await previous;
    }
    expect(await notice()).toBe('SENT');
  } finally {
    try {
      await sessions.revokeUsersSessions('merchant', users);
      await deleteCapabilityTestFixtures(db.db, ['audit_logs', 'users', 'stores', 'tenants'].map(table =>
        ({ table, column: table === 'tenants' ? 'id' : 'tenant_id', value: tenantId })));
    } finally {
      await app.close();
      await redis.close();
      await db.close();
    }
  }
}, 20000);
