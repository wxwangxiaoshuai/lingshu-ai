import { describe, expect, it } from 'vitest';
import { IdFactory, type StoreId, type TenantId, type UserId } from '@lingshu/shared';
import { buildApp as buildProdApp } from '../src/app.js';
import { buildTestApp as buildApp, closeTestApp } from './fixtures/build-test-app.js';
import { loadEnv, type ApiEnv } from '../src/config/env.js';
import {
  createInMemoryDatabaseState,
  seedInMemoryStore,
  seedInMemoryTenant,
  seedInMemoryUser,
  setInMemoryTenantStatus,
  setInMemoryUserStatus,
} from './fixtures/in-memory-db.js';
import { hashPassword } from '../src/infra/security/password.js';
import { createInMemorySessionStore } from './fixtures/in-memory-infra.js';
import { createInMemoryAuthDataStore } from './fixtures/stores/auth.in-memory.store.js';

const TEST_ENV: ApiEnv = loadEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  API_HOST: '127.0.0.1',
  API_PORT: '3000',
  COOKIE_SECRET: 'test-cookie-secret-123456',
  SMS_PROVIDER: 'dev',
  SMS_DEV_FIXED_CODE: '123456',
  WECHAT_PAY_MODE: 'mock',
  ORDER_SYNC_THROTTLE_MS: '5000',
});

function extractCookieHeader(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (!first) return '';
  return first.split(';')[0] ?? '';
}

describe('@lingshu/api 997 认证、短信、Session 与多租户鉴权测试', () => {
  it('GET /healthz 与 /readyz 探针应返回标准响应', async () => {
    const app = await buildApp({ env: TEST_ENV, readinessCheck: async () => true });
    const h = await app.inject({ method: 'GET', url: '/healthz' });
    expect(h.statusCode).toBe(200);
    expect(h.headers['x-trace-id']).toBeTruthy();
    expect(h.json().data.status).toBe('ok');

    const r = await app.inject({ method: 'GET', url: '/readyz' });
    expect(r.statusCode).toBe(200);
    expect(r.json().data.status).toBe('ready');
    await closeTestApp(app);
  });

  it('AC-01 & NFR-04：生产环境 Fail-Fast 应拦截 dev 短信与缺失凭证', () => {
    expect(() => loadEnv({ NODE_ENV: 'production' })).toThrow('环境变量校验失败');
    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        COOKIE_SECRET: 'prod-super-secure-cookie-secret-32chars-ok',
        DATABASE_URL: 'postgres://localhost/lingshu',
        REDIS_URL: 'redis://localhost:6379/0',
        SMS_PROVIDER: 'dev',
      }),
    ).toThrow('环境变量校验失败');
    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        COOKIE_SECRET: 'prod-super-secure-cookie-secret-32chars-ok',
        DATABASE_URL: 'postgres://localhost/lingshu',
        REDIS_URL: 'redis://localhost:6379/0',
        SMS_PROVIDER: 'aliyun',
        ALIYUN_SMS_ACCESS_KEY_ID: 'ak_id',
        ALIYUN_SMS_ACCESS_KEY_SECRET: 'ak_secret',
        ALIYUN_SMS_SIGN_NAME: '灵枢AI',
        ALIYUN_SMS_TEMPLATE_CODE: 'SMS_123456',
        KYB_ID_HASH_SALT: 'prod-kyb-id-hash-salt-123456',
        MODEL_CREDENTIAL_SECRET: 'prod-model-credential-secret-at-least-32-chars!',
        AGENT_INTERNAL_TOKEN: 'prod-agent-internal-token-at-least-32-chars!',
      }),
    ).not.toThrow();
  });

  it('AC-01：短信发送 60s 冷却限流与连续输错 5 次立即作废', async () => {
    const app = await buildApp({ env: TEST_ENV });

    const s1 = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/sms/send',
      payload: { mobile: '13800138001', scene: 'register' },
    });
    expect(s1.statusCode).toBe(200);
    expect(s1.json().data.cooldownSeconds).toBe(60);

    // 60s 内重复发送被限流
    const s2 = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/sms/send',
      payload: { mobile: '13800138001', scene: 'register' },
    });
    expect(s2.statusCode).toBe(429);
    expect(s2.json().error.code).toBe('AUTH_SMS_RATE_LIMITED');

    // 连续输错 5 次验证码
    for (let i = 0; i < 5; i += 1) {
      const bad = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/register',
        payload: {
          mobile: '13800138001',
          code: '000000',
          password: 'Password123',
          companyName: '测试餐饮',
          displayName: '张三',
          industry: 'local_food',
        },
      });
      expect(bad.statusCode).toBe(422);
      expect(bad.json().error.code).toBe('AUTH_SMS_INVALID');
    }

    // 第 6 次即便输正确固定码也已作废
    const afterMax = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile: '13800138001',
        code: '123456',
        password: 'Password123',
        companyName: '测试餐饮',
        displayName: '张三',
        industry: 'local_food',
      },
    });
    expect(afterMax.statusCode).toBe(422);
    expect(afterMax.json().error.code).toBe('AUTH_SMS_INVALID');
    await closeTestApp(app);
  });

  it('AC-02 & AC-03 & AC-10：商家自助注册、重复注册拦截、免 KYB 建门店与直播外呼按需 KYB 拦截', async () => {
    const memState = createInMemoryDatabaseState();
    const app = await buildApp({ env: TEST_ENV, inMemoryDb: memState });

    await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/sms/send',
      payload: { mobile: '13800138002', scene: 'register' },
    });

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile: '13800138002',
        code: '123456',
        password: 'Password123',
        companyName: '悦享轻食',
        displayName: '李四',
        industry: 'local_food',
      },
    });
    expect(reg.statusCode).toBe(201);
    const cookie = extractCookieHeader(reg.headers['set-cookie']);
    expect(cookie).toContain('ls_sid=');
    const regData = reg.json().data;
    expect(regData.tenant.status).toBe('INACTIVE');
    expect(regData.tenant.planCode).toBe('TRIAL');
    expect(regData.stores).toHaveLength(1);
    expect(regData.stores[0].name).toBe('悦享轻食（总店）');
    expect(regData.user.role).toBe('tenant_owner');

    // AC-03：重复手机号请求 register 验证码返回 409
    const dupSms = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/sms/send',
      payload: { mobile: '13800138002', scene: 'register' },
    });
    expect(dupSms.statusCode).toBe(409);
    expect(dupSms.json().error.code).toBe('RESOURCE_CONFLICT');

    // 默认 TRIAL 防滥用软上限为 3 家门店（已有总店），INACTIVE 租户可免 KYB 再建 2 家，第 4 家命中 QUOTA_EXCEEDED
    for (const storeName of ['悦享轻食（滨江店）', '悦享轻食（西湖店）']) {
      const okStore = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/stores',
        headers: { cookie },
        payload: { name: storeName, city: '杭州' },
      });
      expect(okStore.statusCode).toBe(201);
    }

    const overQuota = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/stores',
      headers: { cookie },
      payload: { name: '悦享轻食（超限店）', city: '杭州' },
    });
    expect(overQuota.statusCode).toBe(403);
    expect(overQuota.json().error.code).toBe('QUOTA_EXCEEDED');

    memState.tenants.get(regData.tenant.id as TenantId)!.entitlementsSnapshot = {
      planCode: 'PRO',
      maxStores: 50,
      maxSubAccounts: 200,
    };

    // AC-10：INACTIVE 租户配额充足时可正常新增门店（基础经营能力免 KYB）
    const createStore = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/stores',
      headers: { cookie },
      payload: { name: '悦享轻食（拱墅店）', city: '杭州' },
    });
    expect(createStore.statusCode).toBe(201);
    expect(createStore.json().data.store.name).toBe('悦享轻食（拱墅店）');

    // AC-10：INACTIVE 租户触发实名准入接口返回 403 TENANT_UNVERIFIED + COMPLETE_KYB；旧 reach 占位路径返回 404
    const reachOld = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/reach/access-check',
      headers: { cookie },
      payload: { capability: 'outbound_call' },
    });
    expect(reachOld.statusCode).toBe(404);

    const kybCheck = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/kyb/verification-check',
      headers: { cookie },
    });
    expect(kybCheck.statusCode).toBe(403);
    expect(kybCheck.json().error.code).toBe('TENANT_UNVERIFIED');
    expect(kybCheck.json().error.action).toBe('COMPLETE_KYB');

    // 已移除的占位 billing 与旧 pricing 接口均返回 404
    const oldBillingPlans = await app.inject({ method: 'GET', url: '/api/v1/public/billing/plans' });
    expect(oldBillingPlans.statusCode).toBe(404);
    const oldRateCards = await app.inject({ method: 'GET', url: '/api/v1/admin/pricing/rate-cards' });
    expect(oldRateCards.statusCode).toBe(404);

    // 993 正交门禁验证：仅当 tenants.kybStatus === 'APPROVED' 时放行（即使商业态仍为 INACTIVE）
    const tenantRec = memState.tenants.get(regData.tenant.id as TenantId);
    if (tenantRec) tenantRec.kybStatus = 'APPROVED';
    const kybVerified = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/kyb/verification-check',
      headers: { cookie },
    });
    expect(kybVerified.statusCode).toBe(200);
    expect(kybVerified.json().data).toEqual({ verified: true });
    await closeTestApp(app);
  });

  it('AC-04 & AC-05：密码/短信双模式登录与找回密码自动踢出旧会话', async () => {
    const app = await buildApp({ env: TEST_ENV });

    await app.inject({ method: 'POST', url: '/api/v1/merchant/auth/sms/send', payload: { mobile: '13800138003', scene: 'register' } });
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile: '13800138003',
        code: '123456',
        password: 'OldPassword1',
        companyName: '星辰美业',
        displayName: '王五',
        industry: 'beauty_health',
      },
    });
    const oldCookie = extractCookieHeader(reg.headers['set-cookie']);

    // 错误密码返回 401 AUTH_INVALID_CREDENTIALS
    const badPwd = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/password',
      payload: { mobile: '13800138003', password: 'WrongPassword1' },
    });
    expect(badPwd.statusCode).toBe(401);
    expect(badPwd.json().error.code).toBe('AUTH_INVALID_CREDENTIALS');

    // 短信验证码登录成功
    await app.inject({ method: 'POST', url: '/api/v1/merchant/auth/sms/send', payload: { mobile: '13800138003', scene: 'login' } });
    const smsLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/sms',
      payload: { mobile: '13800138003', code: '123456' },
    });
    expect(smsLogin.statusCode).toBe(200);
    const smsCookie = extractCookieHeader(smsLogin.headers['set-cookie']);

    // 找回密码并自动踢出所有旧会话
    await app.inject({ method: 'POST', url: '/api/v1/merchant/auth/sms/send', payload: { mobile: '13800138003', scene: 'reset_password' } });
    const reset = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/password/reset',
      payload: { mobile: '13800138003', code: '123456', newPassword: 'NewPassword2' },
    });
    expect(reset.statusCode).toBe(200);
    expect(reset.json().data.revokedSessions).toBeGreaterThanOrEqual(2);

    // 旧会话立即失效
    const expired1 = await app.inject({ method: 'GET', url: '/api/v1/merchant/auth/me', headers: { cookie: oldCookie } });
    expect(expired1.statusCode).toBe(401);
    expect(expired1.json().error.code).toBe('AUTH_SESSION_EXPIRED');

    const expired2 = await app.inject({ method: 'GET', url: '/api/v1/merchant/auth/me', headers: { cookie: smsCookie } });
    expect(expired2.statusCode).toBe(401);

    // 旧密码不可登录，新密码可登录
    const oldLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/password',
      payload: { mobile: '13800138003', password: 'OldPassword1' },
    });
    expect(oldLogin.statusCode).toBe(401);

    const newLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/password',
      payload: { mobile: '13800138003', password: 'NewPassword2' },
    });
    expect(newLogin.statusCode).toBe(200);
    await closeTestApp(app);
  });

  it('AC-06 & AC-08 & AC-13：移除开发态 Header 注入、双端严格隔离与管理员强踢审计', async () => {
    const dataStore = createInMemoryAuthDataStore();
    const adminPwdHash = await hashPassword('AdminPass123');
    await dataStore.upsertPlatformAdmin({
      mobile: '13900139000',
      displayName: '系统超管',
      passwordHash: adminPwdHash,
    });

    const app = await buildApp({ env: TEST_ENV, inMemoryDb: dataStore.state, authDataStore: dataStore });

    // AC-13：仅伪造开发态 Header 请求管理端接口必须返回 401
    const spoofed = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/tenants',
      headers: { 'x-tenant-id': 'tn_platform', 'x-user-id': 'usr_admin', 'x-user-role': 'platform_admin' },
    });
    expect(spoofed.statusCode).toBe(401);
    expect(spoofed.json().error.code).toBe('AUTH_UNAUTHORIZED');

    // 注册 1 个商家
    await app.inject({ method: 'POST', url: '/api/v1/merchant/auth/sms/send', payload: { mobile: '13800138004', scene: 'register' } });
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile: '13800138004',
        code: '123456',
        password: 'MerchantPass1',
        companyName: '青山生态农庄',
        displayName: '赵六',
        industry: 'culture_tourism',
      },
    });
    const merchantCookie = extractCookieHeader(reg.headers['set-cookie']);
    const tenantId = reg.json().data.tenant.id as TenantId;
    const merchantUserId = reg.json().data.user.id as UserId;

    // AC-06 & P2-1：错误密码跨端登录统一返回 401（防枚举），正确密码跨端返回 403
    const wrongPwdCross = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/password',
      payload: { mobile: '13900139000', password: 'WrongPassword1' },
    });
    expect(wrongPwdCross.statusCode).toBe(401);

    const adminToMerchant = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/password',
      payload: { mobile: '13900139000', password: 'AdminPass123' },
    });
    expect(adminToMerchant.statusCode).toBe(403);

    const merchantToAdmin = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/login',
      payload: { mobile: '13800138004', password: 'MerchantPass1' },
    });
    expect(merchantToAdmin.statusCode).toBe(403);

    // 商家 Cookie 访问管理端接口 -> 401（Redis scope 物理隔离）
    const crossScope1 = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/tenants',
      headers: { cookie: merchantCookie },
    });
    expect(crossScope1.statusCode).toBe(401);

    // 管理员正常登录管理端
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/login',
      payload: { mobile: '13900139000', password: 'AdminPass123' },
    });
    expect(adminLogin.statusCode).toBe(200);
    const adminCookie = extractCookieHeader(adminLogin.headers['set-cookie']);

    // 管理端 Cookie 访问商家接口 -> 401
    const crossScope2 = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/auth/me',
      headers: { cookie: adminCookie },
    });
    expect(crossScope2.statusCode).toBe(401);

    // AC-13：管理端查询租户列表返回真实注册的租户
    const tenantsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/tenants?page=1&pageSize=10',
      headers: { cookie: adminCookie },
    });
    expect(tenantsRes.statusCode).toBe(200);
    expect(tenantsRes.json().data.items.some((t: { id: string }) => t.id === tenantId)).toBe(true);

    // AC-08：管理端租户级与用户级强踢均收敛至 /api/v1/admin/auth/*，旧路径返回 404
    const oldUserKickRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/users/${merchantUserId}/kick`,
      headers: { cookie: adminCookie },
      payload: { reason: '旧路径检查' },
    });
    expect(oldUserKickRes.statusCode).toBe(404);

    const userKickRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/auth/users/${merchantUserId}/kick`,
      headers: { cookie: adminCookie },
      payload: { reason: '单账号风控巡检' },
    });
    expect(userKickRes.statusCode).toBe(200);
    expect(userKickRes.json().data.revokedSessions).toBe(1);
    expect(dataStore.auditLogs.some((a) => a.action === 'auth.user.kick' && a.targetId === merchantUserId)).toBe(true);

    // 重新登录商家会话后验证租户级强踢
    const reloginMerchant = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/password',
      payload: { mobile: '13800138004', password: 'MerchantPass1' },
    });
    const refreshedMerchantCookie = extractCookieHeader(reloginMerchant.headers['set-cookie']);

    const oldKickRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/tenants/${tenantId}/kick`,
      headers: { cookie: adminCookie },
      payload: { reason: '旧路径检查' },
    });
    expect(oldKickRes.statusCode).toBe(404);

    const kickRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/auth/tenants/${tenantId}/kick`,
      headers: { cookie: adminCookie },
      payload: { reason: '风控巡检测试' },
    });
    expect(kickRes.statusCode).toBe(200);
    expect(kickRes.json().data.revokedSessions).toBe(1);
    expect(dataStore.auditLogs.some((a) => a.action === 'auth.tenant.kick' && a.targetId === tenantId)).toBe(true);

    // 验证管理端概览接口归位 platform-overview 后仍正常返回
    const overviewRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/overview',
      headers: { cookie: adminCookie },
    });
    expect(overviewRes.statusCode).toBe(200);
    expect(overviewRes.json().data.activeTenants).toBeGreaterThanOrEqual(1);

    const afterKick = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/auth/me',
      headers: { cookie: refreshedMerchantCookie },
    });
    expect(afterKick.statusCode).toBe(401);
    expect(afterKick.json().error.code).toBe('AUTH_SESSION_EXPIRED');

    await closeTestApp(app);
  });

  it('AC-07：单账号最多 5 个并发活跃会话，第 6 次登录 FIFO 挤出第 1 个会话', async () => {
    const sessionStore = createInMemorySessionStore();
    const app = await buildApp({ env: TEST_ENV, sessionStore });

    await app.inject({ method: 'POST', url: '/api/v1/merchant/auth/sms/send', payload: { mobile: '13800138005', scene: 'register' } });
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile: '13800138005',
        code: '123456',
        password: 'Password123',
        companyName: '并发测试企业',
        displayName: '测试员',
        industry: 'retail',
      },
    });
    const cookies: string[] = [extractCookieHeader(reg.headers['set-cookie'])];

    // 再登录 5 次（总计 6 个会话）
    for (let i = 0; i < 5; i += 1) {
      const login = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/login/password',
        payload: { mobile: '13800138005', password: 'Password123' },
      });
      expect(login.statusCode).toBe(200);
      cookies.push(extractCookieHeader(login.headers['set-cookie']));
    }

    // 第 1 个会话已被挤出
    const firstRes = await app.inject({ method: 'GET', url: '/api/v1/merchant/auth/me', headers: { cookie: cookies[0]! } });
    expect(firstRes.statusCode).toBe(401);
    expect(firstRes.json().error.code).toBe('AUTH_SESSION_EXPIRED');

    // 第 2~6 个会话全部存活
    for (let i = 1; i < cookies.length; i += 1) {
      const okRes = await app.inject({ method: 'GET', url: '/api/v1/merchant/auth/me', headers: { cookie: cookies[i]! } });
      expect(okRes.statusCode).toBe(200);
    }
    await closeTestApp(app);
  });

  it('AC-09 & AC-11：X-Store-Id 门店切换越权拦截、账号禁用与租户只读冻结拦截', async () => {
    const memState = createInMemoryDatabaseState();
    const dataStore = createInMemoryAuthDataStore(memState);
    const pwdHash = await hashPassword('Password123');

    const tenantA = IdFactory.tenant();
    const tenantB = IdFactory.tenant();
    const storeA1 = IdFactory.store();
    const storeA2 = IdFactory.store();
    const storeB1 = IdFactory.store();

    seedInMemoryTenant(memState, { id: tenantA, name: '企业 A', industry: 'retail', status: 'ACTIVE', createdAt: new Date() });
    seedInMemoryTenant(memState, { id: tenantB, name: '企业 B', industry: 'retail', status: 'ACTIVE', createdAt: new Date() });
    seedInMemoryStore(memState, { id: storeA1, tenantId: tenantA, name: 'A 总店', city: '', address: '', status: 'ACTIVE', createdAt: new Date() });
    seedInMemoryStore(memState, { id: storeA2, tenantId: tenantA, name: 'A 分店', city: '', address: '', status: 'ACTIVE', createdAt: new Date() });
    seedInMemoryStore(memState, { id: storeB1, tenantId: tenantB, name: 'B 总店', city: '', address: '', status: 'ACTIVE', createdAt: new Date() });

    const ownerId = IdFactory.user();
    const opId = IdFactory.user();
    seedInMemoryUser(memState, {
      id: ownerId,
      tenantId: tenantA,
      storeId: storeA1,
      mobile: '13800138010',
      displayName: '老板',
      passwordHash: pwdHash,
      role: 'tenant_owner',
      status: 'ACTIVE',
      createdAt: new Date(),
    });
    seedInMemoryUser(memState, {
      id: opId,
      tenantId: tenantA,
      storeId: storeA1,
      mobile: '13800138011',
      displayName: '运营',
      passwordHash: pwdHash,
      role: 'store_operator',
      status: 'ACTIVE',
      createdAt: new Date(),
    });

    const app = await buildApp({ env: TEST_ENV, inMemoryDb: dataStore.state, authDataStore: dataStore });

    const ownerLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/password',
      payload: { mobile: '13800138010', password: 'Password123' },
    });
    const ownerCookie = extractCookieHeader(ownerLogin.headers['set-cookie']);

    const opLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/password',
      payload: { mobile: '13800138011', password: 'Password123' },
    });
    const opCookie = extractCookieHeader(opLogin.headers['set-cookie']);

    // 1) tenant_owner 切换本租户分店 S2 -> 通过
    const ownerSwitchOk = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/auth/me',
      headers: { cookie: ownerCookie, 'x-store-id': storeA2 },
    });
    expect(ownerSwitchOk.statusCode).toBe(200);
    expect(ownerSwitchOk.json().data.currentStoreId).toBe(storeA2);

    // 2) tenant_owner 越权访问他租户门店 B1 -> 403
    const ownerCrossTenant = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/auth/me',
      headers: { cookie: ownerCookie, 'x-store-id': storeB1 },
    });
    expect(ownerCrossTenant.statusCode).toBe(403);

    // 3) store_operator 越权切换至非绑定门店 S2 -> 403
    const opCrossStore = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/auth/me',
      headers: { cookie: opCookie, 'x-store-id': storeA2 },
    });
    expect(opCrossStore.statusCode).toBe(403);

    // 4) AC-11：FROZEN_READONLY 允许读，写操作返回 403 TENANT_FROZEN_READONLY
    setInMemoryTenantStatus(memState, tenantA, 'FROZEN_READONLY');
    const frozenRead = await app.inject({ method: 'GET', url: '/api/v1/merchant/auth/me', headers: { cookie: ownerCookie } });
    expect(frozenRead.statusCode).toBe(200);

    const frozenWrite = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/stores',
      headers: { cookie: ownerCookie },
      payload: { name: '冻结期门店' },
    });
    expect(frozenWrite.statusCode).toBe(403);
    expect(frozenWrite.json().error.code).toBe('TENANT_FROZEN_READONLY');

    // 5) AC-11：DISABLED 账号返回 403 AUTH_ACCOUNT_DISABLED
    setInMemoryUserStatus(memState, opId as UserId, 'DISABLED');
    const disabledReq = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/auth/me',
      headers: { cookie: opCookie, 'x-store-id': storeA1 as StoreId },
    });
    expect(disabledReq.statusCode).toBe(403);
    expect(disabledReq.json().error.code).toBe('AUTH_ACCOUNT_DISABLED');

    await closeTestApp(app);
  });

  it('P1-1：活跃会话超过 1/4 TTL 后应同步刷新浏览器 Cookie Max-Age', async () => {
    let fakeNow = Date.now();
    const sessionStore = createInMemorySessionStore(() => fakeNow);
    const app = await buildApp({ env: TEST_ENV, sessionStore });

    await app.inject({ method: 'POST', url: '/api/v1/merchant/auth/sms/send', payload: { mobile: '13800138020', scene: 'register' } });
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile: '13800138020',
        code: '123456',
        password: 'Password123',
        companyName: '续期测试企业',
        displayName: '测试员',
        industry: 'retail',
      },
    });
    const cookie = extractCookieHeader(reg.headers['set-cookie']);

    // 刚登录时请求不重复下发 Set-Cookie
    const resImmediate = await app.inject({ method: 'GET', url: '/api/v1/merchant/auth/me', headers: { cookie } });
    expect(resImmediate.statusCode).toBe(200);
    expect(resImmediate.headers['set-cookie']).toBeUndefined();

    // 推进 2 天（超过 7 天 TTL 的 1/4），再次请求应下发新 Set-Cookie 刷新 Max-Age
    fakeNow += 2 * 24 * 3600 * 1000;
    const resRenewed = await app.inject({ method: 'GET', url: '/api/v1/merchant/auth/me', headers: { cookie } });
    expect(resRenewed.statusCode).toBe(200);
    expect(extractCookieHeader(resRenewed.headers['set-cookie'])).toContain('ls_sid=');

    await closeTestApp(app);
  });

  it('商家注册时应拒绝同名企业（忽略首尾空格与大小写）且不提前消耗短信验证码', async () => {
    const app = await buildApp({ env: TEST_ENV });

    // 先注册首家企业
    await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/sms/send',
      payload: { mobile: '13800138030', scene: 'register' },
    });
    const firstReg = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile: '13800138030',
        code: '123456',
        password: 'Password123',
        companyName: 'LingShu 美业旗舰店',
        displayName: '王一',
        industry: 'beauty_health',
      },
    });
    expect(firstReg.statusCode).toBe(201);

    // 另一手机号尝试注册同名企业（带首尾空格与不同大小写）-> 409 TENANT_NAME_CONFLICT
    await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/sms/send',
      payload: { mobile: '13800138031', scene: 'register' },
    });
    const dupReg = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile: '13800138031',
        code: '123456',
        password: 'Password123',
        companyName: '  lingshu 美业旗舰店  ',
        displayName: '王二',
        industry: 'beauty_health',
      },
    });
    expect(dupReg.statusCode).toBe(409);
    expect(dupReg.json().error.code).toBe('TENANT_NAME_CONFLICT');

    // 原验证码未被消耗，更换企业名后可直接注册成功
    const retryReg = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile: '13800138031',
        code: '123456',
        password: 'Password123',
        companyName: '灵枢美业二店',
        displayName: '王二',
        industry: 'beauty_health',
      },
    });
    expect(retryReg.statusCode).toBe(201);

    await closeTestApp(app);
  });

  it('989 AC-3：生产 buildApp 缺少真实 PG/Redis 且未显式注入 Port 时启动期 Fail-Fast', async () => {
    await expect(buildProdApp({ env: TEST_ENV })).rejects.toThrow(/缺少 Redis 连接|缺少 PostgreSQL 连接/);
  });
});
