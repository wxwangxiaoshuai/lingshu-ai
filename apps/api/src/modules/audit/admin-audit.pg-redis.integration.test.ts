import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  auditRepository,
  authRepository,
  createDbPool,
  desktopRepository,
  hitlApprovalRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  JOB_QUEUES,
  MERCHANT_CONTEXT_HEADER,
  PLATFORM_TENANT_ID,
  RedisKeys,
  SYSTEM_CREDIT_ACTOR_ID,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { requireTestEnv, requiredDatabaseUrl, assertTestPing } from '@lingshu/shared/test-env';
import { buildApp } from '../../app.js';
import { loadEnv, type ApiEnv } from '../../config/env.js';
import { hashPassword } from '../../infra/security/password.js';
import { seedCatalogAndPricing } from '../catalog-pricing/catalog-pricing.seed.js';

const live = requireTestEnv({ database: true, redis: true });
const logger = createLogger('admin-audit-it', 'silent');

function extractCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return first ? (first.split(';')[0] ?? '') : '';
}

describe('管理端审计日志 API（PG + Redis 真机）', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let app: FastifyInstance;
  let adminCookie = '';
  let merchantCookie = '';
  let merchantCtx = '';
  const adminMobile = `188${String(Date.now()).slice(-8)}`;
  const merchantMobile = `137${String(Date.now() + 5).slice(-8)}`;
  const memberMobile = `136${String(Date.now() + 9).slice(-8)}`;
  const tenantName = `918审计商家_${IdFactory.trace().slice(-6)}`;
  let tenantId: TenantId;
  let storeId = '';
  let adminUserId = '';
  let merchantUserId = '';
  let memberUserId = '';
  const deviceId = IdFactory.desktopDevice();
  const approvalId = IdFactory.hitlApproval();
  const meterKey = 'llm.deepseek.deepseek-chat';
  let originalMeterName = '';
  const fixtureIds: string[] = [];

  beforeAll(async () => {
    dbHandle = createDbPool({ connectionString: requiredDatabaseUrl(live), applicationName: 'admin-audit-it', logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: live.redisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
    const env: ApiEnv = loadEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      API_HOST: '127.0.0.1',
      API_PORT: '3000',
      COOKIE_SECRET: 'test-cookie-secret-admin-audit',
      SMS_PROVIDER: 'dev',
      SMS_DEV_FIXED_CODE: '123456',
      WECHAT_PAY_MODE: 'mock',
      TENCENT_COS_MODE: 'mock',
      DATABASE_URL: requiredDatabaseUrl(live),
      REDIS_URL: live.redisUrl!,
    });
    app = await buildApp({ env, db: dbHandle, redis: redisHandle });
    await app.ready();
    await seedCatalogAndPricing(dbHandle.db, logger);

    await authRepository.upsertPlatformAdmin(dbHandle.db, {
      mobile: adminMobile,
      displayName: '918审计管理员',
      passwordHash: await hashPassword('Admin@918123'),
    });
    const registered = await authRepository.registerMerchantAtomic(dbHandle.db, {
      mobile: merchantMobile,
      passwordHash: await hashPassword('Merchant@918'),
      companyName: tenantName,
      displayName: '审计商家主理人',
      industry: 'retail',
    });
    tenantId = registered.tenant.id as TenantId;
    storeId = registered.store.id;
    merchantUserId = registered.user.id;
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
    await app?.inject({
      method: 'POST',
      url: `/api/v1/admin/jobs/queues/${JOB_QUEUES.ASYNC_WORKLOAD}/resume`,
      headers: { cookie: adminCookie },
    }).catch(() => undefined);
    if (originalMeterName) {
      await app?.inject({
        method: 'PUT',
        url: `/api/v1/admin/pricing/meters/${meterKey}`,
        headers: { cookie: adminCookie },
        payload: { displayName: originalMeterName, changeNote: '918 测试还原' },
      }).catch(() => undefined);
    }
    await app?.close();
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.execute(`DELETE FROM audit_logs WHERE actor_user_id IN ('${adminUserId}', '${merchantUserId}', '${memberUserId}') OR target_id IN ('${deviceId}', '${approvalId}', '${memberUserId}')`);
      await tx.execute(`DELETE FROM hitl_approvals WHERE id = '${approvalId}'`);
      await tx.execute(`DELETE FROM desktop_devices WHERE id = '${deviceId}'`);
      await tx.execute(`DELETE FROM users WHERE mobile IN ('${adminMobile}', '${merchantMobile}', '${memberMobile}')`);
      await tx.execute(`DELETE FROM credit_accounts WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM stores WHERE tenant_id = '${tenantId}'`);
      await tx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
      if (fixtureIds.length > 0) {
        await tx.execute(`DELETE FROM audit_logs WHERE id IN (${fixtureIds.map((id) => `'${id}'`).join(',')})`);
      }
    });
    if (tenantId) await redisHandle.client.del(RedisKeys.creditAvail(tenantId));
    await redisHandle.close();
    await dbHandle.close();
  });

  it('AC-01/02/03/06：默认窗口、全量可见、筛选、详情脱敏、查阅不增行', async () => {
    const now = new Date();
    const old = new Date(now.getTime() - 10 * 24 * 3600 * 1000);
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      const platform = await auditRepository.append(tx, {
        tenantId: PLATFORM_TENANT_ID,
        actorUserId: adminUserId as UserId,
        action: 'credit.adjust',
        targetType: 'credit_account',
        targetId: tenantId,
        traceId: IdFactory.trace(),
        beforeSnapshot: {
          totalRemainingPoints: 10,
          password: 'Secret#1',
          mobile: '13800138000',
          note: '联系 13700137000',
          phoneMasked: '138****8000',
        },
        afterSnapshot: { totalRemainingPoints: 20, reason: '918核对' },
      });
      const merchant = await auditRepository.append(tx, {
        tenantId,
        actorUserId: merchantUserId as UserId,
        action: 'PENDING',
        targetType: 'member_password_notice',
        targetId: merchantUserId,
        traceId: IdFactory.trace(),
        afterSnapshot: { version: 'v1' },
      });
      const system = await auditRepository.append(tx, {
        tenantId: PLATFORM_TENANT_ID,
        actorUserId: SYSTEM_CREDIT_ACTOR_ID,
        action: 'custom.unknown.918',
        targetType: 'credit_account',
        targetId: tenantId,
        traceId: IdFactory.trace(),
      });
      fixtureIds.push(platform.id, merchant.id, system.id);
      await tx.execute(`UPDATE audit_logs SET created_at = '${old.toISOString()}' WHERE id = '${system.id}'`);
    });

    const started = Date.now();
    const list = await app.inject({ method: 'GET', url: '/api/v1/admin/audit-logs', headers: { cookie: adminCookie } });
    const elapsed = Date.now() - started;
    expect(list.statusCode).toBe(200);
    expect(elapsed).toBeLessThanOrEqual(800);
    const items = list.json().data.items as Array<{ id: string; actionLabel: string; tenant: { name: string }; actor: { name: string } }>;
    expect(items.some((row) => row.id === fixtureIds[0])).toBe(true);
    expect(items.some((row) => row.actionLabel === '密码通知待发送')).toBe(true);
    expect(items.some((row) => row.tenant.name === '平台')).toBe(true);
    expect(items.some((row) => row.id === fixtureIds[2])).toBe(false);

    const byName = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/audit-logs?q=${encodeURIComponent(tenantName)}`,
      headers: { cookie: adminCookie },
    });
    expect(byName.statusCode).toBe(200);
    expect((byName.json().data.items as Array<{ tenant: { id: string } }>).some((row) => row.tenant.id === tenantId)).toBe(true);

    const beforeCount = await withPlatformAdminTransaction(dbHandle.db, (tx) => auditRepository.countPlatform(tx));
    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/audit-logs/${fixtureIds[0]}`,
      headers: { cookie: adminCookie },
    });
    expect(detail.statusCode).toBe(200);
    const body = detail.json().data as { clientIp: string | null; raw: { before: Record<string, unknown> | null }; changes: unknown[] };
    expect(body.clientIp).toBeNull();
    expect(JSON.stringify(body)).not.toContain('Secret#1');
    expect(JSON.stringify(body)).not.toContain('13800138000');
    expect(JSON.stringify(body)).not.toContain('13700137000');
    expect(JSON.stringify(body)).toContain('138****8000');
    expect(body.raw.before?.phoneMasked).toBe('138****8000');
    expect(body.changes.length).toBeGreaterThan(0);
    const afterCount = await withPlatformAdminTransaction(dbHandle.db, (tx) => auditRepository.countPlatform(tx));
    expect(afterCount).toBe(beforeCount);
  });

  it('AC-04：未登录与商家会话不能读取审计', async () => {
    const anon = await app.inject({ method: 'GET', url: '/api/v1/admin/audit-logs' });
    expect(anon.statusCode).toBe(401);
    const merchant = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/audit-logs',
      headers: { cookie: merchantCookie, [MERCHANT_CONTEXT_HEADER]: merchantCtx },
    });
    expect([401, 403]).toContain(merchant.statusCode);
    expect(JSON.stringify(merchant.json())).not.toContain('audit-logs');
  });

  it('AC-05：登录、审批、改价、解绑、重置密码、暂停队列成功后各落一条', async () => {
    const beforeFailed = await withPlatformAdminTransaction(dbHandle.db, (tx) => auditRepository.countPlatform(tx));
    const failed = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/login',
      payload: { mobile: adminMobile, password: 'wrong-password' },
    });
    expect(failed.statusCode).toBeGreaterThanOrEqual(400);
    const afterFailed = await withPlatformAdminTransaction(dbHandle.db, (tx) => auditRepository.countPlatform(tx));
    expect(afterFailed).toBe(beforeFailed);
    const loginRows = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      auditRepository.listPlatform(tx, {
        from: new Date(Date.now() - 3600_000),
        to: new Date(Date.now() + 3600_000),
        action: 'auth.admin.login_succeeded',
        limit: 20,
        offset: 0,
      }),
    );
    expect(loginRows.rows.some((row) => row.actorUserId === adminUserId && row.clientIp)).toBe(true);
    expect(JSON.stringify(loginRows.rows.map((row) => row.afterSnapshot))).not.toContain(adminMobile);

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await hitlApprovalRepository.replacePendingAndCreate(tx, tenantId, {
        id: approvalId,
        sessionId: IdFactory.session(),
        runId: IdFactory.agentRun(),
        agentCode: 'orchestrator',
        actionType: 'content.publish',
        toolName: 'sys_publish',
        toolCallId: 'call_918',
        level: 'L2_INLINE_CONFIRM',
        requiredPermission: 'workspace.chat',
        title: '确认发布',
        summary: '918 审批夹具',
        originalArgs: {},
        requestedBy: merchantUserId as UserId,
        expiresAt: new Date(Date.now() + 3600_000),
      });
    });
    const decide = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/agent/approvals/${approvalId}/decide`,
      headers: { cookie: merchantCookie, [MERCHANT_CONTEXT_HEADER]: merchantCtx },
      payload: { decision: 'REJECTED', reason: '918驳回', idempotencyKey: 'idem-918-hitl' },
    });
    expect(decide.statusCode).toBe(200);
    const replay = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/agent/approvals/${approvalId}/decide`,
      headers: { cookie: merchantCookie, [MERCHANT_CONTEXT_HEADER]: merchantCtx },
      payload: { decision: 'REJECTED', reason: '918驳回', idempotencyKey: 'idem-918-hitl' },
    });
    expect(replay.statusCode).toBe(200);
    const hitlRows = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      auditRepository.listPlatform(tx, {
        from: new Date(Date.now() - 3600_000),
        to: new Date(Date.now() + 3600_000),
        action: 'hitl.approval.decided',
        keyword: { exactId: approvalId },
        limit: 20,
        offset: 0,
      }),
    );
    expect(hitlRows.total).toBe(1);

    const meter = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/pricing/meters/${meterKey}`,
      headers: { cookie: adminCookie },
    });
    originalMeterName = meter.json().data.displayName as string;
    const priced = await app.inject({
      method: 'PUT',
      url: `/api/v1/admin/pricing/meters/${meterKey}`,
      headers: { cookie: adminCookie },
      payload: { displayName: `${originalMeterName}`.slice(0, 60), changeNote: '918改价核对' },
    });
    expect(priced.statusCode).toBe(200);

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await desktopRepository.insertDevice(tx, tenantId, {
        id: deviceId,
        storeId,
        deviceName: '918前台电脑',
        platform: 'macos',
        osVersion: '15.2',
        appVersion: '0.1.0',
        tokenHash: 'hash_918_secret',
        status: 'ACTIVE',
        paused: false,
        boundByUserId: merchantUserId,
      });
    });
    const unbound = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/desktop/devices/${deviceId}/unbind`,
      headers: { cookie: merchantCookie, [MERCHANT_CONTEXT_HEADER]: merchantCtx },
    });
    expect(unbound.statusCode).toBe(200);

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/team/members',
      headers: { cookie: merchantCookie, [MERCHANT_CONTEXT_HEADER]: merchantCtx },
      payload: { displayName: '审计员工', mobile: memberMobile, storeId, role: 'store_manager' },
    });
    expect(created.statusCode).toBe(201);
    memberUserId = created.json().data.member.id as string;
    const reset = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/team/members/${memberUserId}/reset-password`,
      headers: { cookie: merchantCookie, [MERCHANT_CONTEXT_HEADER]: merchantCtx },
    });
    expect(reset.statusCode).toBe(200);
    const resetRows = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      auditRepository.listPlatform(tx, {
        from: new Date(Date.now() - 3600_000),
        to: new Date(Date.now() + 3600_000),
        action: 'team.member.password_reset',
        keyword: { exactId: memberUserId },
        limit: 20,
        offset: 0,
      }),
    );
    expect(resetRows.total).toBe(1);
    expect(JSON.stringify(resetRows.rows[0]?.afterSnapshot ?? {})).not.toMatch(/password|Admin@|Merchant@/i);

    const paused = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/jobs/queues/${JOB_QUEUES.ASYNC_WORKLOAD}/pause`,
      headers: { cookie: adminCookie },
    });
    expect(paused.statusCode).toBe(200);
    await app.inject({
      method: 'POST',
      url: `/api/v1/admin/jobs/queues/${JOB_QUEUES.ASYNC_WORKLOAD}/resume`,
      headers: { cookie: adminCookie },
    });

    const window = { from: new Date(Date.now() - 3600_000), to: new Date(Date.now() + 3600_000), limit: 20, offset: 0 };
    const pricedRows = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      auditRepository.listPlatform(tx, { ...window, action: 'pricing.meter.updated', keyword: { exactId: meterKey } }),
    );
    expect(pricedRows.total).toBeGreaterThanOrEqual(1);
    const unbindRows = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      auditRepository.listPlatform(tx, { ...window, action: 'desktop.device.unbind', keyword: { exactId: deviceId } }),
    );
    expect(unbindRows.total).toBe(1);
    expect(unbindRows.rows[0]?.afterSnapshot).toMatchObject({ deviceName: '918前台电脑' });
    const pauseRows = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      auditRepository.listPlatform(tx, { ...window, action: 'admin.jobs.queue.paused', keyword: { exactId: JOB_QUEUES.ASYNC_WORKLOAD } }),
    );
    expect(pauseRows.total).toBeGreaterThanOrEqual(1);

    const reconciled = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/credits/accounts/${tenantId}/reconcile`,
      headers: { cookie: adminCookie },
    });
    expect(reconciled.statusCode).toBe(200);
    const reconcileRows = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      auditRepository.listPlatform(tx, { ...window, action: 'credit.account.reconcile', keyword: { exactId: tenantId } }),
    );
    expect(reconcileRows.total).toBeGreaterThanOrEqual(1);
    expect(reconcileRows.rows[0]?.clientIp).toBeTruthy();
  });
});
