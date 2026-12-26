import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  authRepository,
  createDbPool,
  desktopRepository,
  storeRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import { createLogger, IdFactory, RedisKeys, type TenantId } from '@lingshu/shared';
import { requireTestEnv, requiredDatabaseUrl, assertTestPing } from '@lingshu/shared/test-env';
import { buildApp } from '../../app.js';
import { loadEnv, type ApiEnv } from '../../config/env.js';
import { hashPassword } from '../../infra/security/password.js';
import { createAdminDesktopService } from './admin-desktop.service.js';

const live = requireTestEnv({ database: true, redis: true });
const DB_URL = requiredDatabaseUrl(live);
const REDIS_URL = live.redisUrl!;
const logger = createLogger('admin-desktop-it', 'silent');

function extractCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return first ? (first.split(';')[0] ?? '') : '';
}

describe('管理端桌面端与节点 API（PG + Redis 真机）', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let app: FastifyInstance;
  let adminCookie: string;
  let merchantCookie: string;
  const adminMobile = `188${String(Date.now()).slice(-8)}`;
  const merchantMobile = `139${String(Date.now() + 3).slice(-8)}`;
  const tenantA = IdFactory.tenant();
  const tenantB = IdFactory.tenant();
  const storeA = IdFactory.store();
  const onlineDevice = IdFactory.desktopDevice();
  const offlineDevice = IdFactory.desktopDevice();
  const pausedDevice = IdFactory.desktopDevice();
  const revokedDevice = IdFactory.desktopDevice();
  const slotOnline = IdFactory.desktopSlot();
  const slotNeedHuman = IdFactory.desktopSlot();
  const queuedExec = IdFactory.desktopExecution();
  const runningExec = IdFactory.desktopExecution();
  const geoExec = IdFactory.desktopExecution();
  const trackedRedisKeys: string[] = [];
  let merchantTenantId: TenantId | undefined;
  let baselineActive = 0;
  let baselineOnline = 0;

  beforeAll(async () => {
    dbHandle = createDbPool({ connectionString: DB_URL, applicationName: 'admin-desktop-it', logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: REDIS_URL, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');

    const env: ApiEnv = loadEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      API_HOST: '127.0.0.1',
      API_PORT: '3000',
      COOKIE_SECRET: 'test-cookie-secret-admin-desktop',
      SMS_PROVIDER: 'dev',
      SMS_DEV_FIXED_CODE: '123456',
      WECHAT_PAY_MODE: 'mock',
      TENCENT_COS_MODE: 'mock',
      DATABASE_URL: DB_URL,
      REDIS_URL,
    });
    app = await buildApp({ env, db: dbHandle, redis: redisHandle });
    await app.ready();

    await authRepository.upsertPlatformAdmin(dbHandle.db, {
      mobile: adminMobile,
      displayName: '919运维管理员',
      passwordHash: await hashPassword('Admin@919123'),
    });
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/login',
      payload: { mobile: adminMobile, password: 'Admin@919123' },
    });
    expect(adminLogin.statusCode).toBe(200);
    adminCookie = extractCookie(adminLogin.headers['set-cookie']);

    const registered = await authRepository.registerMerchantAtomic(dbHandle.db, {
      mobile: merchantMobile,
      passwordHash: await hashPassword('Merchant@919'),
      companyName: `919隔离商家_${IdFactory.trace().slice(-6)}`,
      displayName: '普通商家',
      industry: 'retail',
    });
    merchantTenantId = registered.tenant.id as TenantId;
    const merchantLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/login/password',
      payload: { mobile: merchantMobile, password: 'Merchant@919' },
    });
    expect(merchantLogin.statusCode).toBe(200);
    merchantCookie = extractCookie(merchantLogin.headers['set-cookie']);

    const baseline = await createAdminDesktopService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
    }).getFleetSummary();
    baselineActive = baseline.activeCount;
    baselineOnline = baseline.onlineCount;

    await withTenantTransaction(dbHandle.db, tenantA, async (tx) => {
      await tenantRepository.create(tx, { id: tenantA, name: '青禾便利店', industry: 'retail' });
      await storeRepository.create(tx, { id: storeA, tenantId: tenantA, name: '总店' });
      await desktopRepository.insertDevice(tx, tenantA, {
        id: onlineDevice,
        storeId: storeA,
        deviceName: '前台电脑',
        platform: 'macos',
        osVersion: '15.2',
        appVersion: '0.1.0',
        tokenHash: 'hash_online_secret',
        status: 'ACTIVE',
        paused: false,
        boundByUserId: 'usr_a',
      });
      await desktopRepository.insertDevice(tx, tenantA, {
        id: pausedDevice,
        deviceName: '后仓电脑',
        platform: 'windows',
        osVersion: '11',
        appVersion: '0.1.0',
        tokenHash: 'hash_paused_secret',
        status: 'ACTIVE',
        paused: true,
        boundByUserId: 'usr_a',
      });
      await desktopRepository.insertDevice(tx, tenantA, {
        id: revokedDevice,
        deviceName: '已切断电脑',
        platform: 'macos',
        osVersion: '15.2',
        appVersion: '0.1.0',
        tokenHash: 'hash_revoked_secret',
        status: 'REVOKED',
        paused: false,
        boundByUserId: 'usr_a',
      });
      await desktopRepository.insertSlot(tx, tenantA, {
        id: slotOnline,
        deviceId: onlineDevice,
        storeId: storeA,
        platform: 'zhihu',
        accountLabel: '知乎主号',
        purpose: 'CONTENT_PUBLISH',
        health: 'LOGIN_EXPIRED',
      });
      await desktopRepository.enqueueOfflineExecution(tx, tenantA, {
        id: queuedExec,
        deviceId: onlineDevice,
        idempotencyKey: `idem:${queuedExec}`,
        maxQueuePerDevice: 20,
        queuedExpiresAt: new Date(Date.now() + 86_400_000),
        payload: {
          id: queuedExec,
          deviceId: onlineDevice,
          slotId: slotOnline,
          idempotencyKey: `idem:${queuedExec}`,
          actionCode: 'zhihu.article',
          dispatchMode: 'OFFLINE_DEFERRED',
          status: 'QUEUED_OFFLINE',
          taskTitle: '离线待发图文',
          argsJson: { secret: 'should-not-leak' },
        },
      });
      await desktopRepository.claimSlotForDispatch(
        tx,
        tenantA,
        {
          id: runningExec,
          deviceId: onlineDevice,
          slotId: slotOnline,
          idempotencyKey: `idem:${runningExec}`,
          actionCode: 'web.probe',
          dispatchMode: 'SYNC_REALTIME',
          taskTitle: '网页探测',
          argsJson: { url: 'https://example.com' },
        },
        new Date(),
      );
    });

    await withTenantTransaction(dbHandle.db, tenantB, async (tx) => {
      await tenantRepository.create(tx, { id: tenantB, name: '山海茶铺', industry: 'local_food' });
      await desktopRepository.insertDevice(tx, tenantB, {
        id: offlineDevice,
        deviceName: '吧台电脑',
        platform: 'macos',
        osVersion: '14.5',
        appVersion: '0.2.0',
        tokenHash: 'hash_offline_secret',
        status: 'ACTIVE',
        paused: false,
        boundByUserId: 'usr_b',
      });
      await desktopRepository.insertSlot(tx, tenantB, {
        id: slotNeedHuman,
        deviceId: offlineDevice,
        platform: 'douyin',
        accountLabel: '抖音号',
        purpose: 'GEO_PROBE',
        health: 'NEED_HUMAN',
      });
    });

    const onlineKey = RedisKeys.desktopOnline(tenantA, onlineDevice);
    const pausedKey = RedisKeys.desktopOnline(tenantA, pausedDevice);
    trackedRedisKeys.push(onlineKey, pausedKey, RedisKeys.desktopRevoked(tenantA, onlineDevice));
    await redisHandle.client.set(onlineKey, JSON.stringify({ instanceId: 'it-admin-desktop' }), 'EX', 65);
    await redisHandle.client.set(pausedKey, JSON.stringify({ instanceId: 'it-admin-desktop' }), 'EX', 65);
  });

  afterAll(async () => {
    await app?.close();
    if (trackedRedisKeys.length > 0) await redisHandle.client.del(...trackedRedisKeys).catch(() => {});
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.execute(`DELETE FROM desktop_executions WHERE tenant_id IN ('${tenantA}', '${tenantB}')`);
      await tx.execute(`DELETE FROM desktop_slots WHERE tenant_id IN ('${tenantA}', '${tenantB}')`);
      await tx.execute(`DELETE FROM desktop_devices WHERE tenant_id IN ('${tenantA}', '${tenantB}')`);
      await tx.execute(`DELETE FROM audit_logs WHERE tenant_id IN ('${tenantA}', '${tenantB}')`);
      await tx.execute(`DELETE FROM stores WHERE tenant_id IN ('${tenantA}', '${tenantB}')`);
      await tx.execute(`DELETE FROM tenants WHERE id IN ('${tenantA}', '${tenantB}')`);
      await tx.execute(`DELETE FROM users WHERE mobile IN ('${adminMobile}', '${merchantMobile}')`);
      if (merchantTenantId) {
        await tx.execute(`DELETE FROM users WHERE tenant_id = '${merchantTenantId}'`);
        await tx.execute(`DELETE FROM stores WHERE tenant_id = '${merchantTenantId}'`);
        await tx.execute(`DELETE FROM tenants WHERE id = '${merchantTenantId}'`);
      }
    });
    await redisHandle.close();
    await dbHandle.close();
  });

  it('AC-01/02/06：大盘计数、检索与概览口径一致', async () => {
    const fleet = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/desktop/fleet-summary',
      headers: { cookie: adminCookie },
    });
    expect(fleet.statusCode).toBe(200);
    const summary = fleet.json().data;
    expect(summary.activeCount).toBe(baselineActive + 3);
    expect(summary.onlineCount).toBe(baselineOnline + 2);
    expect(summary.onlineCount + summary.offlineCount).toBe(summary.activeCount);
    expect(summary.queuedTaskCount).toBeGreaterThanOrEqual(1);
    expect(summary.loginExpiredSlotCount).toBeGreaterThanOrEqual(1);
    expect(summary.needHumanSlotCount).toBeGreaterThanOrEqual(1);

    const overview = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/overview',
      headers: { cookie: adminCookie },
    });
    expect(overview.json().data.onlineDesktopNodes).toBe(summary.onlineCount);
    expect(overview.json().data.offlineDesktopNodes).toBe(summary.offlineCount);

    const byTenant = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/desktop/devices?q=青禾便利店',
      headers: { cookie: adminCookie },
    });
    const tenantHit = byTenant.json().data.items.find((row: { id: string }) => row.id === onlineDevice);
    expect(tenantHit.deviceName).toBe('前台电脑');
    expect(tenantHit.tenantName).toBe('青禾便利店');
    expect(byTenant.json().data.items.some((row: { id: string }) => row.id === revokedDevice)).toBe(false);

    const byId = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/desktop/devices?q=${revokedDevice}`,
      headers: { cookie: adminCookie },
    });
    expect(byId.json().data.items[0]?.id).toBe(revokedDevice);

    const offline = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/desktop/devices?status=offline',
      headers: { cookie: adminCookie },
    });
    expect(offline.json().data.items.every((row: { online: boolean }) => row.online === false)).toBe(true);
  });

  it('AC-03：详情脱敏且不含任务原文', async () => {
    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/desktop/devices/${onlineDevice}`,
      headers: { cookie: adminCookie },
    });
    expect(detail.statusCode).toBe(200);
    const body = JSON.stringify(detail.json());
    expect(body).not.toContain('tokenHash');
    expect(body).not.toContain('hash_online_secret');
    expect(body).not.toContain('argsJson');
    expect(body).not.toContain('resultJson');
    expect(body).not.toContain('should-not-leak');
    expect(detail.json().data.slots[0].healthLabel).toBe('待登录');
    expect(detail.json().data.recentExecutions.length).toBeGreaterThan(0);
  });

  it('AC-05：未登录与商家会话不能访问，原因不合法返回 422', async () => {
    const anon = await app.inject({ method: 'GET', url: '/api/v1/admin/desktop/fleet-summary' });
    expect(anon.statusCode).toBe(401);
    const merchant = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/desktop/devices',
      headers: { cookie: merchantCookie },
    });
    expect([401, 403]).toContain(merchant.statusCode);
    const badReason = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/desktop/devices/${onlineDevice}/force-unbind`,
      headers: { cookie: adminCookie },
      payload: { reason: '短' },
    });
    expect(badReason.statusCode).toBe(422);
  });

  it('AC-04/TC-11：紧急解绑切断心跳、收口任务并写商家审计，重复提交幂等', async () => {
    await withTenantTransaction(dbHandle.db, tenantA, async (tx) => {
      await desktopRepository.enqueueOfflineExecution(tx, tenantA, {
        id: geoExec,
        deviceId: pausedDevice,
        idempotencyKey: `idem:${geoExec}`,
        maxQueuePerDevice: 20,
        queuedExpiresAt: new Date(Date.now() + 86_400_000),
        payload: {
          id: geoExec,
          deviceId: pausedDevice,
          idempotencyKey: `idem:${geoExec}`,
          actionCode: 'geo.probe.doubao',
          dispatchMode: 'OFFLINE_DEFERRED',
          status: 'QUEUED_OFFLINE',
          taskTitle: 'AI 搜店实测',
          argsJson: { probeResultId: 'gpr_demo' },
        },
      });
    });

    const kicked: string[] = [];
    const sub = redisHandle.client.duplicate();
    await sub.subscribe(RedisKeys.desktopInstanceChannel('it-admin-desktop'));
    sub.on('message', (_channel, message) => kicked.push(message));

    const geoSettled: string[] = [];
    const service = createAdminDesktopService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
      enqueueGeoDesktopSettled: async (payload) => {
        geoSettled.push(payload.terminalClass);
      },
    });

    const first = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/desktop/devices/${onlineDevice}/force-unbind`,
      headers: { cookie: adminCookie },
      payload: { reason: '电脑遗失，商家申请紧急切断' },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().data.alreadyRevoked).toBe(false);
    expect(await redisHandle.client.get(RedisKeys.desktopOnline(tenantA, onlineDevice))).toBeNull();
    expect(await redisHandle.client.get(RedisKeys.desktopRevoked(tenantA, onlineDevice))).toBe('1');

    const queued = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      desktopRepository.findExecutionById(tx, tenantA, queuedExec),
    );
    const running = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      desktopRepository.findExecutionById(tx, tenantA, runningExec),
    );
    expect(queued?.status).toBe('CANCELLED');
    expect(running?.status).toBe('RECONCILE_REQUIRED');

    const second = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/desktop/devices/${onlineDevice}/force-unbind`,
      headers: { cookie: adminCookie },
      payload: { reason: '电脑遗失，商家申请紧急切断' },
    });
    expect(second.json().data.alreadyRevoked).toBe(true);

    const geoRes = await service.forceUnbind({
      deviceId: pausedDevice,
      reason: '员工离职，紧急切断后仓电脑',
      actorUserId: IdFactory.user(),
      traceId: IdFactory.trace(),
    });
    expect(geoRes.cancelledCount).toBeGreaterThanOrEqual(1);
    expect(geoSettled).toContain('CANCELLED');

    await new Promise((r) => setTimeout(r, 80));
    expect(kicked.some((msg) => msg.includes(onlineDevice) && msg.includes('KICK'))).toBe(true);
    await sub.quit().catch(() => sub.disconnect());

    const audit = await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      const result = await tx.execute(
        `SELECT tenant_id, action, after_snapshot FROM audit_logs WHERE target_id = '${onlineDevice}' AND action = 'admin.desktop.force_unbind'`,
      );
      return result;
    });
    const auditRows = (audit as unknown as { rows?: Array<Record<string, unknown>> }).rows ?? (audit as unknown as Array<Record<string, unknown>>);
    expect(JSON.stringify(auditRows)).toContain(tenantA);
    expect(JSON.stringify(auditRows)).toContain('电脑遗失');
    expect(JSON.stringify(auditRows)).not.toContain('hash_online_secret');
  });
});
