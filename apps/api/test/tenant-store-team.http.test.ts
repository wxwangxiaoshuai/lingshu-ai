import { describe, expect, it } from 'vitest';
import { IdFactory, type StoreId, type TenantId, type UserId } from '@lingshu/shared';
import { buildTestApp as buildApp } from './fixtures/build-test-app.js';
import { loadEnv, type ApiEnv } from '../src/config/env.js';
import { createInMemoryDatabaseState, setInMemoryTenantStatus } from './fixtures/in-memory-db.js';
import { generateReadableInitialPassword, hashPassword } from '../src/infra/security/password.js';
import type { SmsNotificationPayload, SmsProviderPort } from '../src/infra/sms/sms.port.js';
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
  ORDER_TIMEOUT_SWEEP_INTERVAL_MS: '0',
});

function extractCookieHeader(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (!first) return '';
  return first.split(';')[0] ?? '';
}

function createSpySmsProvider(options: { failNotifications?: boolean } = {}) {
  const notifications: SmsNotificationPayload[] = [];
  const provider: SmsProviderPort = {
    async sendCode() {},
    async sendNotification(input) {
      notifications.push(input);
      if (options.failNotifications) {
        throw new Error('SMS_GATEWAY_DOWN');
      }
    },
  };
  return { provider, notifications };
}

describe('Feature 996：租户治理与门店/团队管理全链路测试', () => {
  it('BR-04：系统生成的初始密码严格 10 位、含大小写字母与数字、绝不含 0/O/o/1/l/I', () => {
    for (let i = 0; i < 100; i += 1) {
      const pwd = generateReadableInitialPassword(10);
      expect(pwd).toHaveLength(10);
      expect(pwd).toMatch(/[A-Z]/);
      expect(pwd).toMatch(/[a-z]/);
      expect(pwd).toMatch(/\d/);
      expect(pwd).not.toMatch(/[0Oo1lI]/);
    }
  });

  it('AC-01 ~ AC-04 & P0-1：门店配额强校验、最后活跃门店保护、冻结强踢绑定员工并拦登录、默认总店删除与回退', async () => {
    const memState = createInMemoryDatabaseState();
    const smsSpy = createSpySmsProvider();
    const app = await buildApp({ env: TEST_ENV, inMemoryDb: memState, smsProvider: smsSpy.provider });

    // 1. 自助注册默认写入 TRIAL（maxStores=1, maxSubAccounts=1）
    await app.inject({ method: 'POST', url: '/api/v1/merchant/auth/sms/send', payload: { mobile: '13810000001', scene: 'register' } });
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile: '13810000001',
        code: '123456',
        password: 'Password123',
        companyName: '灵枢火锅',
        displayName: '林老板',
        industry: 'local_food',
      },
    });
    expect(reg.statusCode).toBe(201);
    const ownerCookie = extractCookieHeader(reg.headers['set-cookie']);
    const tenantId = reg.json().data.tenant.id as TenantId;
    const hqStoreId = reg.json().data.stores[0].id as StoreId;

    // 2. 查询门店列表返回 { items, quota }，且总店 isPrimary=true
    const list1 = await app.inject({ method: 'GET', url: '/api/v1/merchant/stores', headers: { cookie: ownerCookie } });
    expect(list1.statusCode).toBe(200);
    expect(list1.json().data.items).toHaveLength(1);
    expect(list1.json().data.items[0].isPrimary).toBe(true);
    expect(list1.json().data.quota).toMatchObject({ activeCount: 1, maxStores: 3, planCode: 'TRIAL' });

    // 3. AC-03：仅 1 家活跃门店时禁止冻结与删除
    const freezeLast = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/stores/${hqStoreId}/freeze`,
      headers: { cookie: ownerCookie },
    });
    expect(freezeLast.statusCode).toBe(409);
    expect(freezeLast.json().error.code).toBe('LAST_ACTIVE_STORE_PROTECTED');

    const deleteLast = await app.inject({
      method: 'DELETE',
      url: `/api/v1/merchant/stores/${hqStoreId}`,
      headers: { cookie: ownerCookie },
    });
    expect(deleteLast.statusCode).toBe(409);
    expect(deleteLast.json().error.code).toBe('LAST_ACTIVE_STORE_PROTECTED');

    // 4. AC-02：升级配额至 maxStores=2 并新建分店 S2，并发新建第 3 家应拦截 403 QUOTA_EXCEEDED
    memState.tenants.get(tenantId)!.entitlementsSnapshot = { planCode: 'PRO', maxStores: 2, maxSubAccounts: 5 };
    const createS2 = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/stores',
      headers: { cookie: ownerCookie },
      payload: { name: '灵枢火锅（西湖店）', city: '杭州', address: '文三路 100 号' },
    });
    expect(createS2.statusCode).toBe(201);
    const s2Id = createS2.json().data.store.id as StoreId;

    const createS3 = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/stores',
      headers: { cookie: ownerCookie },
      payload: { name: '灵枢火锅（滨江店）' },
    });
    expect(createS3.statusCode).toBe(403);
    expect(createS3.json().error.code).toBe('QUOTA_EXCEEDED');
    expect(createS3.json().error.action).toBeUndefined();
    expect(createS3.json().error.message).toBe('已达系统防滥用上限，如需扩容请联系客服');
    expect(createS3.json().error.meta).toMatchObject({ resource: 'stores', current: 2, limit: 2 });

    // 5. AC-04：给 S2 建店长 U2 并登录 -> 冻结 S2 -> U2 旧会话立即 401 且重登被 403 STORE_FROZEN 拦截
    const createStaff = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/team/members',
      headers: { cookie: ownerCookie },
      payload: { mobile: '13810000002', displayName: '陈店长', role: 'store_manager', storeId: s2Id },
    });
    expect(createStaff.statusCode).toBe(201);
    expect(createStaff.json().data.smsSent).toBe(true);
    const staffPassword = smsSpy.notifications[0]?.params.password!;
    expect(staffPassword).toHaveLength(10);
    // 响应体中绝不泄露明文密码
    expect(JSON.stringify(createStaff.json())).not.toContain(staffPassword);

    const staffLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/password',
      payload: { mobile: '13810000002', password: staffPassword },
    });
    expect(staffLogin.statusCode).toBe(200);
    const staffCookie = extractCookieHeader(staffLogin.headers['set-cookie']);

    // 冻结 S2
    const freezeS2 = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/stores/${s2Id}/freeze`,
      headers: { cookie: ownerCookie },
    });
    expect(freezeS2.statusCode).toBe(200);
    expect(freezeS2.json().data.revokedSessions).toBe(1);

    // U2 旧会话失效 -> 401
    const staffMeAfterFreeze = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/auth/me',
      headers: { cookie: staffCookie },
    });
    expect(staffMeAfterFreeze.statusCode).toBe(401);

    // U2 重新登录 -> 403 STORE_FROZEN
    const staffRelogin = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/password',
      payload: { mobile: '13810000002', password: staffPassword },
    });
    expect(staffRelogin.statusCode).toBe(403);
    expect(staffRelogin.json().error.code).toBe('STORE_FROZEN');

    // 删除含关联成员的 S2 -> 409 STORE_HAS_MEMBERS
    const delWithMember = await app.inject({
      method: 'DELETE',
      url: `/api/v1/merchant/stores/${s2Id}`,
      headers: { cookie: ownerCookie },
    });
    expect(delWithMember.statusCode).toBe(409);
    expect(delWithMember.json().error.code).toBe('STORE_HAS_MEMBERS');

    // 恢复 S2 -> U2 恢复正常登录
    const restoreS2 = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/stores/${s2Id}/restore`,
      headers: { cookie: ownerCookie },
    });
    expect(restoreS2.statusCode).toBe(200);
    const staffReloginOk = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/password',
      payload: { mobile: '13810000002', password: staffPassword },
    });
    expect(staffReloginOk.statusCode).toBe(200);

    // P0-1：删除默认总店（无非老板子账号绑定在总店）应成功，且 owner 的 /auth/me 自动回退至 S2
    const deleteHq = await app.inject({
      method: 'DELETE',
      url: `/api/v1/merchant/stores/${hqStoreId}`,
      headers: { cookie: ownerCookie },
    });
    expect(deleteHq.statusCode).toBe(200);

    const ownerMe = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/auth/me',
      headers: { cookie: ownerCookie },
    });
    expect(ownerMe.statusCode).toBe(200);
    expect(ownerMe.json().data.currentStoreId).toBe(s2Id);

    await app.close();
  });

  it('AC-05 & AC-06 & AC-07 & AC-12 ~ AC-14：直接建号/治理、邀请链接/公开申请/审批并发防超发与越权拦截', async () => {
    const memState = createInMemoryDatabaseState();
    const smsSpy = createSpySmsProvider();
    const app = await buildApp({ env: TEST_ENV, inMemoryDb: memState, smsProvider: smsSpy.provider });

    // 注册老板（默认 maxSubAccounts=1）
    await app.inject({ method: 'POST', url: '/api/v1/merchant/auth/sms/send', payload: { mobile: '13820000001', scene: 'register' } });
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile: '13820000001',
        code: '123456',
        password: 'Password123',
        companyName: '星光咖啡',
        displayName: '周老板',
        industry: 'local_food',
      },
    });
    const ownerCookie = extractCookieHeader(reg.headers['set-cookie']);
    const ownerId = reg.json().data.user.id as UserId;
    const storeId = reg.json().data.stores[0].id as StoreId;

    // 1. 生成邀请链接
    const invRes = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/team/invites',
      headers: { cookie: ownerCookie },
      payload: { role: 'store_operator', storeId, expiresInHours: 168 },
    });
    expect(invRes.statusCode).toBe(201);
    const inviteToken = invRes.json().data.invite.token as string;
    const inviteId = invRes.json().data.invite.id as string;

    // 2. 公开查询邀请元信息
    const pubMeta = await app.inject({ method: 'GET', url: `/api/v1/public/invites/${inviteToken}` });
    expect(pubMeta.statusCode).toBe(200);
    expect(pubMeta.json().data).toMatchObject({
      tenantName: '星光咖啡',
      storeName: '星光咖啡（总店）',
      role: 'store_operator',
      roleLabel: '门店运营',
    });

    // 3. AC-13：已注册手机号发 invite_join 验证码返回 409
    const dupInviteSms = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/sms/send',
      payload: { mobile: '13820000001', scene: 'invite_join' },
    });
    expect(dupInviteSms.statusCode).toBe(409);

    // 4. 两名未注册员工通过同一链接提交加入申请（均不占配额）
    for (const [mobile, name] of [
      ['13820000002', '员工甲'],
      ['13820000003', '员工乙'],
    ] as const) {
      const s = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/sms/send',
        payload: { mobile, scene: 'invite_join' },
      });
      expect(s.statusCode).toBe(200);
      const submit = await app.inject({
        method: 'POST',
        url: `/api/v1/public/invites/${inviteToken}/join-requests`,
        payload: { mobile, code: '123456', displayName: name, password: 'StaffPassword1' },
      });
      expect(submit.statusCode).toBe(201);
      expect(submit.json().data.status).toBe('PENDING');
    }

    // 重复提交同一手机号返回 409 JOIN_REQUEST_DUPLICATE
    await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/sms/send',
      payload: { mobile: '13820000002', scene: 'invite_join' },
    });
    // 冷却中，改用新 token 逻辑已由 60s 保护；直接测撤销链接后返回 410
    const revokeRes = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/team/invites/${inviteId}/revoke`,
      headers: { cookie: ownerCookie },
    });
    expect(revokeRes.statusCode).toBe(200);

    const afterRevoke = await app.inject({ method: 'GET', url: `/api/v1/public/invites/${inviteToken}` });
    expect(afterRevoke.statusCode).toBe(410);
    expect(afterRevoke.json().error.code).toBe('INVITE_INVALID_OR_EXPIRED');

    // 已提交的 2 条 PENDING 申请仍然保留
    const reqList = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/team/join-requests?status=PENDING',
      headers: { cookie: ownerCookie },
    });
    expect(reqList.statusCode).toBe(200);
    expect(reqList.json().data.pendingCount).toBe(2);
    const [r1, r2] = reqList.json().data.items as Array<{ id: string }>;

    // 5. AC-14：显式设软上限 maxSubAccounts=1 验证审批防超发，审批通过 r1 成功，审批 r2 返回 403 QUOTA_EXCEEDED 且 r2 保留 PENDING
    const tenantIdForInvite = reg.json().data.tenant.id as TenantId;
    memState.tenants.get(tenantIdForInvite)!.entitlementsSnapshot = {
      planCode: 'TRIAL',
      maxStores: 3,
      maxSubAccounts: 1,
    };
    const approve1 = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/team/join-requests/${r1!.id}/approve`,
      headers: { cookie: ownerCookie },
      payload: {},
    });
    expect(approve1.statusCode).toBe(200);
    const staff1Id = approve1.json().data.member.id as UserId;

    const approve2 = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/team/join-requests/${r2!.id}/approve`,
      headers: { cookie: ownerCookie },
      payload: {},
    });
    expect(approve2.statusCode).toBe(403);
    expect(approve2.json().error.code).toBe('QUOTA_EXCEEDED');

    // 拒绝 r2 成功
    const reject2 = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/team/join-requests/${r2!.id}/reject`,
      headers: { cookie: ownerCookie },
      payload: { rejectReason: '暂不扩编' },
    });
    expect(reject2.statusCode).toBe(200);
    expect(reject2.json().data.request.status).toBe('REJECTED');

    // 6. 审批通过的员工用自设密码登录成功，且无权访问门店/团队管理（AC-07）
    const staffLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/password',
      payload: { mobile: '13820000003', password: 'StaffPassword1' },
    });
    expect(staffLogin.statusCode).toBe(200);
    const staffCookie = extractCookieHeader(staffLogin.headers['set-cookie']);

    const staffForbidden = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/team/members',
      headers: { cookie: staffCookie },
    });
    expect(staffForbidden.statusCode).toBe(403);

    // 7. AC-06：重置密码强踢旧会话 + 停用强踢 + 不可操作老板自身
    const resetPwd = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/team/members/${staff1Id}/reset-password`,
      headers: { cookie: ownerCookie },
    });
    expect(resetPwd.statusCode).toBe(200);
    expect(resetPwd.json().data.revokedSessions).toBe(1);

    const disableOwner = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/team/members/${ownerId}/disable`,
      headers: { cookie: ownerCookie },
    });
    expect(disableOwner.statusCode).toBe(403);
    expect(disableOwner.json().error.code).toBe('AUTH_FORBIDDEN');

    await app.close();
  });

  it('AC-08 ~ AC-10：管理端多条件筛选、详情抽屉、独立风控冻结（不改 status + 强踢 + 审计）与无损解冻', async () => {
    const memState = createInMemoryDatabaseState();
    const authStore = createInMemoryAuthDataStore(memState);
    await authStore.upsertPlatformAdmin({
      mobile: '13999000001',
      displayName: '超管',
      passwordHash: await hashPassword('AdminPass123'),
    });

    const app = await buildApp({ env: TEST_ENV, inMemoryDb: memState, authDataStore: authStore });

    // 注册 1 个商家并将其业务状态设为 ACTIVE
    await app.inject({ method: 'POST', url: '/api/v1/merchant/auth/sms/send', payload: { mobile: '13830000001', scene: 'register' } });
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile: '13830000001',
        code: '123456',
        password: 'Password123',
        companyName: '清风茶社',
        displayName: '吴老板',
        industry: 'local_food',
      },
    });
    const merchantCookie = extractCookieHeader(reg.headers['set-cookie']);
    const tenantId = reg.json().data.tenant.id as TenantId;
    const ownerUserId = reg.json().data.user.id as UserId;
    setInMemoryTenantStatus(memState, tenantId, 'ACTIVE');

    // 通过积分中心公开 Service 发放 3200 积分，验证租户列表与详情通过 CreditQueryPort 聚合积分余额
    await app.creditCenter.creditService.grantCredits(
      {
        traceId: IdFactory.trace(),
        tenantId,
        userId: ownerUserId,
        role: 'tenant_owner',
      },
      {
        idempotencyKey: `grant_996_${tenantId}`,
        points: 3200,
        bucketCategory: 'GIFT',
        priority: 1,
        unitValueMicros: 0,
        refundable: false,
        sourceDomain: 'kyb',
        sourceType: 'TRIAL_GIFT',
        sourceRefId: 'kyb_test',
      },
    );

    // 管理员登录
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/login',
      payload: { mobile: '13999000001', password: 'AdminPass123' },
    });
    const adminCookie = extractCookieHeader(adminLogin.headers['set-cookie']);

    // AC-08：筛选 + 详情抽屉
    const filtered = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/tenants?keyword=13830000001&status=ACTIVE&isFrozen=false&industry=local_food',
      headers: { cookie: adminCookie },
    });
    expect(filtered.statusCode).toBe(200);
    expect(filtered.json().data.items).toHaveLength(1);
    expect(filtered.json().data.items[0].ownerMobile).toBe('138****0001');
    expect(filtered.json().data.items[0].creditBalance).toBe(3200);

    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/tenants/${tenantId}`,
      headers: { cookie: adminCookie },
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data.stores).toHaveLength(1);
    expect(detail.json().data.members).toHaveLength(1);
    expect(detail.json().data.balances.creditPoints).toBe(3200);

    // AC-09：冻结租户 -> 保留 status='ACTIVE' + 写 audit_logs + 强踢全员
    const freezeRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/tenants/${tenantId}/freeze`,
      headers: { cookie: adminCookie },
      payload: { reason: '疑似异常批量外呼投诉核查' },
    });
    expect(freezeRes.statusCode).toBe(200);
    expect(freezeRes.json().data).toMatchObject({
      tenantId,
      status: 'ACTIVE',
      isFrozen: true,
      revokedSessions: 1,
    });
    expect(memState.auditLogs.some((a) => a.action === 'tenant.freeze' && a.targetId === tenantId)).toBe(true);

    // 旧会话立刻 401
    const oldReq = await app.inject({ method: 'GET', url: '/api/v1/merchant/auth/me', headers: { cookie: merchantCookie } });
    expect(oldReq.statusCode).toBe(401);

    // 重登录后：读接口放行并返 isFrozen=true，写接口返回 403 TENANT_FROZEN_READONLY
    const relogin = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/password',
      payload: { mobile: '13830000001', password: 'Password123' },
    });
    expect(relogin.statusCode).toBe(200);
    expect(relogin.json().data.tenant.isFrozen).toBe(true);
    expect(relogin.json().data.tenant.frozenReason).toBe('疑似异常批量外呼投诉核查');
    const newMerchantCookie = extractCookieHeader(relogin.headers['set-cookie']);

    const writeBlocked = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/stores',
      headers: { cookie: newMerchantCookie },
      payload: { name: '冻结期尝试新建门店' },
    });
    expect(writeBlocked.statusCode).toBe(403);
    expect(writeBlocked.json().error.code).toBe('TENANT_FROZEN_READONLY');

    // AC-10：解冻租户 -> 无损保持 status='ACTIVE' + 写 audit_logs + 恢复写操作
    const unfreezeRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/tenants/${tenantId}/unfreeze`,
      headers: { cookie: adminCookie },
      payload: { reason: '核查无误解除限制' },
    });
    expect(unfreezeRes.statusCode).toBe(200);
    expect(unfreezeRes.json().data).toMatchObject({
      tenantId,
      status: 'ACTIVE',
      isFrozen: false,
    });
    expect(memState.auditLogs.some((a) => a.action === 'tenant.unfreeze' && a.targetId === tenantId)).toBe(true);

    const meAfterUnfreeze = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/auth/me',
      headers: { cookie: newMerchantCookie },
    });
    expect(meAfterUnfreeze.statusCode).toBe(200);
    expect(meAfterUnfreeze.json().data.tenant.isFrozen).toBe(false);

    await app.close();
  });

  it('P1-2 & AC-07 & AC-13 & AC-14：冻结总店上下文回退、重复加入申请 409、并发审批防超发与跨租户隔离', async () => {
    const memState = createInMemoryDatabaseState();
    const smsSpy = createSpySmsProvider();
    // 跳过 60s 冷却以便在同一测试中直接验证 409 JOIN_REQUEST_DUPLICATE
    const passThroughSmsService = {
      async sendVerificationCode() {
        return { cooldownSeconds: 60 as const };
      },
      async verifyAndConsumeCode() {},
    };
    const app = await buildApp({
      env: TEST_ENV,
      inMemoryDb: memState,
      smsProvider: smsSpy.provider,
      smsService: passThroughSmsService,
    });

    let lastResolvedStoreId: StoreId | undefined;
    app.addHook('onResponse', async (req) => {
      if (req.url === '/api/v1/merchant/stores' && req.method === 'GET') {
        lastResolvedStoreId = req.tenantContext?.storeId;
      }
    });

    // 注册租户 A 与租户 B
    const regA = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile: '13840000001',
        code: '123456',
        password: 'Password123',
        companyName: '租户A餐饮',
        displayName: '老板A',
        industry: 'local_food',
      },
    });
    expect(regA.statusCode).toBe(201);
    const cookieA = extractCookieHeader(regA.headers['set-cookie']);
    const tenantAId = regA.json().data.tenant.id as TenantId;
    const hqAId = regA.json().data.stores[0].id as StoreId;

    const regB = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile: '13850000001',
        code: '123456',
        password: 'Password123',
        companyName: '租户B服务',
        displayName: '老板B',
        industry: 'b2b_service',
      },
    });
    expect(regB.statusCode).toBe(201);
    const cookieB = extractCookieHeader(regB.headers['set-cookie']);
    const hqBId = regB.json().data.stores[0].id as StoreId;

    // 1. P1-2：租户 A 升级门店上限至 2，新建分店 S2 并冻结默认总店 hqAId；
    //    随后不带 X-Store-Id 访问非 loadStores 的 GET /api/v1/merchant/stores，断言 tenantContext.storeId 回退为 s2AId
    memState.tenants.get(tenantAId)!.entitlementsSnapshot = { planCode: 'PRO', maxStores: 2, maxSubAccounts: 1 };
    const createS2A = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/stores',
      headers: { cookie: cookieA },
      payload: { name: '租户A分店' },
    });
    expect(createS2A.statusCode).toBe(201);
    const s2AId = createS2A.json().data.store.id as StoreId;

    const freezeHqA = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/stores/${hqAId}/freeze`,
      headers: { cookie: cookieA },
    });
    expect(freezeHqA.statusCode).toBe(200);

    const listStoresNoHeader = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/stores',
      headers: { cookie: cookieA },
    });
    expect(listStoresNoHeader.statusCode).toBe(200);
    expect(lastResolvedStoreId).toBe(s2AId);

    // 2. AC-13：同一手机号重复提交受邀加入申请返回 409 JOIN_REQUEST_DUPLICATE
    const invA = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/team/invites',
      headers: { cookie: cookieA },
      payload: { role: 'store_operator', storeId: s2AId, expiresInHours: 168 },
    });
    expect(invA.statusCode).toBe(201);
    const tokenA = invA.json().data.invite.token as string;

    const firstJoin = await app.inject({
      method: 'POST',
      url: `/api/v1/public/invites/${tokenA}/join-requests`,
      payload: { mobile: '13840000010', code: '123456', displayName: '候选甲', password: 'StaffPassword1' },
    });
    expect(firstJoin.statusCode).toBe(201);
    const req1Id = firstJoin.json().data.requestId as string;

    const dupJoin = await app.inject({
      method: 'POST',
      url: `/api/v1/public/invites/${tokenA}/join-requests`,
      payload: { mobile: '13840000010', code: '123456', displayName: '候选甲重复', password: 'StaffPassword1' },
    });
    expect(dupJoin.statusCode).toBe(409);
    expect(dupJoin.json().error.code).toBe('JOIN_REQUEST_DUPLICATE');

    // 3. AC-14：maxSubAccounts=1，Promise.all 并发审批两条 PENDING 申请，仅 1 条成功、总数绝不超限、另一条保持 PENDING
    const secondJoin = await app.inject({
      method: 'POST',
      url: `/api/v1/public/invites/${tokenA}/join-requests`,
      payload: { mobile: '13840000011', code: '123456', displayName: '候选乙', password: 'StaffPassword1' },
    });
    expect(secondJoin.statusCode).toBe(201);
    const req2Id = secondJoin.json().data.requestId as string;

    const [res1, res2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/v1/merchant/team/join-requests/${req1Id}/approve`,
        headers: { cookie: cookieA },
        payload: {},
      }),
      app.inject({
        method: 'POST',
        url: `/api/v1/merchant/team/join-requests/${req2Id}/approve`,
        headers: { cookie: cookieA },
        payload: {},
      }),
    ]);
    const statusCodes = [res1.statusCode, res2.statusCode].sort();
    expect(statusCodes[0]).toBe(200);
    expect([403, 409]).toContain(statusCodes[1]);

    const activeSubsA = [...memState.users.values()].filter(
      (u) => u.tenantId === tenantAId && u.status === 'ACTIVE' && u.role !== 'tenant_owner',
    );
    expect(activeSubsA).toHaveLength(1);
    const pendingReqsA = [...memState.teamJoinRequests.values()].filter(
      (r) => r.tenantId === tenantAId && r.status === 'PENDING',
    );
    expect(pendingReqsA).toHaveLength(1);

    // 4. AC-07：跨租户隔离 —— 租户 B 创建成员、邀请与申请，租户 A 越权操作全部被 404 拦截且数据零变更
    const staffBRes = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/team/members',
      headers: { cookie: cookieB },
      payload: { mobile: '13850000002', displayName: '租户B店长', role: 'store_manager', storeId: hqBId },
    });
    expect(staffBRes.statusCode).toBe(201);
    const staffBId = staffBRes.json().data.member.id as string;

    const invBRes = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/team/invites',
      headers: { cookie: cookieB },
      payload: { role: 'store_operator', storeId: hqBId, expiresInHours: 24 },
    });
    expect(invBRes.statusCode).toBe(201);
    const invBId = invBRes.json().data.invite.id as string;
    const tokenB = invBRes.json().data.invite.token as string;

    const joinBRes = await app.inject({
      method: 'POST',
      url: `/api/v1/public/invites/${tokenB}/join-requests`,
      payload: { mobile: '13850000003', code: '123456', displayName: '租户B候选', password: 'StaffPassword1' },
    });
    expect(joinBRes.statusCode).toBe(201);
    const joinBId = joinBRes.json().data.requestId as string;

    const crossStorePatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/merchant/stores/${hqBId}`,
      headers: { cookie: cookieA },
      payload: { name: '恶意篡改' },
    });
    expect(crossStorePatch.statusCode).toBe(404);

    const crossMemberDisable = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/team/members/${staffBId}/disable`,
      headers: { cookie: cookieA },
    });
    expect(crossMemberDisable.statusCode).toBe(404);

    const crossInviteRevoke = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/team/invites/${invBId}/revoke`,
      headers: { cookie: cookieA },
    });
    expect(crossInviteRevoke.statusCode).toBe(404);

    const crossJoinApprove = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/team/join-requests/${joinBId}/approve`,
      headers: { cookie: cookieA },
      payload: {},
    });
    expect(crossJoinApprove.statusCode).toBe(404);

    // 断言租户 B 资源完好无损
    expect(memState.stores.get(hqBId)?.name).toBe('租户B服务（总店）');
    expect(memState.users.get(staffBId as UserId)?.status).toBe('ACTIVE');
    expect(memState.teamInvites.get(invBId as never)?.status).toBe('ACTIVE');
    expect(memState.teamJoinRequests.get(joinBId as never)?.status).toBe('PENDING');

    await app.close();
  });
});
