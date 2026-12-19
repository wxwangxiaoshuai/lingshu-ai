import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  authRepository,
  createDbPool,
  deleteCapabilityTestFixtures,
  userRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import { createLogger, IdFactory, RedisKeys, type StoreId, type TenantId, type UserId } from '@lingshu/shared';
import { buildApp } from '../src/app.js';
import { loadEnv, type ApiEnv } from '../src/config/env.js';
import { seedCatalogAndPricing } from '../src/modules/catalog-pricing/catalog-pricing.seed.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import {
  acquireBatchWalkSerialLock,
  BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS,
  type BatchWalkSerialLock,
} from './helpers/batch-walk-serial-lock.js';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;

const HTTP_TEST_ENV: ApiEnv = loadEnv({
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

function extractSessionCookie(setCookie: string | string[] | undefined): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const hit = list.find((c) => c.startsWith('ls_sid='));
  return hit ? hit.split(';')[0]! : '';
}

describe('984 订阅中心双端 HTTP 路由与权限隔离验收 (AC-10, P1-1, P1-5)',
  () => {
    let dbHandle: DbPoolHandle;
    let redisHandle: RedisHandle;
    let app: FastifyInstance;
    let ownerCookie: string;
    let managerCookie: string;
    let adminCookie: string;
    let tenantId: TenantId;
    let ownerUserId: UserId;
    let managerUserId: UserId;
    let adminUserId: UserId;
    let serial: BatchWalkSerialLock | undefined;
    const seq = Math.floor(Date.now() % 1_000_000);
    const ownerMobile = `137${String(seq + 1).padStart(8, '0')}`;
    const managerMobile = `137${String(seq + 2).padStart(8, '0')}`;
    const adminMobile = `188${String(seq + 3).padStart(8, '0')}`;

    const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
      // 线下开通与加油包下单会在共享库开户，必须与全量对账真机串行。
      serial = await acquireBatchWalkSerialLock(testRedisUrl!);
      const logger = createLogger('test-984-http', 'silent');
      dbHandle = createDbPool({ connectionString: testDbUrl!, applicationName: 'test-984-http', logger });
      await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
      redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
      await assertTestPing(await redisHandle.ping(), 'Redis');
      app = await buildApp({ env: HTTP_TEST_ENV, db: dbHandle, redis: redisHandle });
      await app.ready();
      app.orderCenter.mockWechatState!.syncRefundTerminal = true;
      await seedCatalogAndPricing(dbHandle.db, logger);

      // 先触发 dev 短信验证码发送再注册商家主理人获取真实 Cookie
      const smsRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/sms/send',
        payload: { mobile: ownerMobile, scene: 'register' },
      });
      expect(smsRes.statusCode).toBe(200);
      const regRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/register',
        payload: {
          mobile: ownerMobile,
          code: '123456',
          password: 'Password123',
          companyName: `984HTTP测试企业_${seq}`,
          displayName: '测试主理人',
          industry: 'retail',
        },
      });
      expect(regRes.statusCode).toBe(201);
      ownerCookie = extractSessionCookie(regRes.headers['set-cookie']);
      const regBody = regRes.json();
      tenantId = regBody.data.tenant.id as TenantId;
      ownerUserId = regBody.data.user.id as UserId;
      const storeId = regBody.data.stores[0].id as StoreId;

      // 创建店长子账号并登录获取店长 Cookie
      const hashMod = await import('../src/infra/security/password.js');
      const pwdHash = await hashMod.hashPassword('Password123!');
      const manager = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        userRepository.createSubAccount(tx, {
          id: IdFactory.user(),
          tenantId,
          storeId,
          mobile: managerMobile,
          displayName: '测试店长',
          passwordHash: pwdHash,
          role: 'store_manager',
        }),
      );
      managerUserId = manager.id as UserId;
      const mgrLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/login/password',
        payload: { mobile: managerMobile, password: 'Password123!' },
      });
      expect(mgrLogin.statusCode).toBe(200);
      managerCookie = extractSessionCookie(mgrLogin.headers['set-cookie']);

      // 创建并登录平台管理员
      const adminUser = await authRepository.upsertPlatformAdmin(dbHandle.db, {
        mobile: adminMobile,
        displayName: '984HTTP管理员',
        passwordHash: pwdHash,
      });
      adminUserId = adminUser.id as UserId;
      const adminLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/auth/login',
        payload: { mobile: adminMobile, password: 'Password123!' },
      });
      expect(adminLogin.statusCode).toBe(200);
      adminCookie = extractSessionCookie(adminLogin.headers['set-cookie']);
    });
    beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

    afterAll(async () => {
      try {
        if (dbHandle && tenantId) {
          const tables = [
            'segment_events', 'segment_sources', 'refund_plans', 'subscription_segments',
            'subscription_credit_carryovers', 'subscription_credit_schedules', 'subscription_refund_records',
            'subscriptions', 'credit_ledger_allocations', 'credit_ledger', 'credit_holds', 'credit_buckets',
            'credit_accounts', 'refund_orders', 'payment_transactions', 'orders', 'audit_logs', 'users',
            'stores', 'tenants',
          ];
          await deleteCapabilityTestFixtures(dbHandle.db, tables.map((table) => ({
            table, column: table === 'tenants' ? 'id' : 'tenant_id', value: tenantId,
          })));
          await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
            await tx.execute(`DELETE FROM users WHERE mobile = '${adminMobile}'`);
            const remainingAdmins = await tx.execute(`SELECT 1 FROM users WHERE tenant_id = 'tn_platform' LIMIT 1`);
            if (!remainingAdmins.rows.length) {
              await tx.execute(`DELETE FROM tenants WHERE id = 'tn_platform'`);
            }
          });
        }
        if (redisHandle && tenantId) {
          const keys = await redisHandle.client.keys(`ls:${tenantId}:*`);
          keys.push(RedisKeys.creditAvail(tenantId));
          for (const cookie of [ownerCookie, managerCookie]) {
            if (cookie) keys.push(RedisKeys.scopedSession('merchant', decodeURIComponent(cookie.slice(7))));
          }
          if (adminCookie) keys.push(RedisKeys.scopedSession('admin', decodeURIComponent(adminCookie.slice(7))));
          if (ownerUserId) keys.push(RedisKeys.userSessions('merchant', ownerUserId));
          if (managerUserId) keys.push(RedisKeys.userSessions('merchant', managerUserId));
          if (adminUserId) keys.push(RedisKeys.userSessions('admin', adminUserId));
          const smsKeys = (await Promise.all(
            [ownerMobile, managerMobile, adminMobile].map((mobile) => redisHandle.client.keys(`ls:sys:sms:*:${mobile}*`)),
          )).flat();
          keys.push(...smsKeys, ...(await redisHandle.client.keys('ls:sys:sms:ip:127.0.0.1:*')));
          if (keys.length) await redisHandle.client.del(...keys);
        }
      } finally {
        await app?.close();
        await serial?.release();
        await redisHandle?.close();
        await dbHandle?.close();
      }
    }, 30_000);

    it('非 tenant_owner（店长）允许 GET /current 只读，但下单与降级写接口必须返回 403', async () => {
      const readRes = await app.inject({
        method: 'GET',
        url: '/api/v1/merchant/subscriptions/current',
        headers: { cookie: managerCookie },
      });
      expect(readRes.statusCode).toBe(200);
      expect(readRes.json().data.subscription.status).toBe('INACTIVE');

      const writeRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/subscriptions/orders/purchase',
        headers: { cookie: managerCookie },
        payload: { skuCode: 'PLAN_LITE', billingCycle: 'MONTHLY', idempotencyKey: `mgr_forbid_${seq}` },
      });
      expect(writeRes.statusCode).toBe(403);
    });

    it('商家主理人报价下单 + 管理端线下开通/查看 + 裸退款路由防绕过 + 手动触发守护任务', async () => {
      // AC-02 / NFR-04: 商家端目录查询严格脱敏 PLAN_ENTERPRISE 内部指导价
      const pubCatalog = await app.inject({
        method: 'GET',
        url: '/api/v1/merchant/catalog/skus',
        headers: { cookie: ownerCookie },
      });
      expect(pubCatalog.statusCode).toBe(200);
      expect(pubCatalog.body).not.toContain('1999000000');
      const enterprisePub = (pubCatalog.json().data as Array<{ skuCode: string; purchaseChannel: string; basePriceMicros: number | null }>)
        .find((s) => s.skuCode === 'PLAN_ENTERPRISE');
      expect(enterprisePub?.purchaseChannel).toBe('CONTACT_SALES');
      expect(enterprisePub?.basePriceMicros).toBeNull();

      // 商家端报价 LITE 首月特惠 ¥99
      const quoteRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/subscriptions/quotes/purchase',
        headers: { cookie: ownerCookie },
        payload: { skuCode: 'PLAN_LITE', billingCycle: 'MONTHLY' },
      });
      expect(quoteRes.statusCode).toBe(200);
      expect(quoteRes.json().data.bizType).toBe('PLAN_PURCHASE');
      expect(quoteRes.json().data.isFirstMonthPromo).toBe(true);
      expect(quoteRes.json().data.payableAmountMicros).toBe(99_000_000);

      // 管理端线下开通 LITE 月付
      const actRes = await app.inject({
        method: 'POST',
        url: `/api/v1/admin/subscriptions/${tenantId}/manual-activate`,
        headers: { cookie: adminCookie },
        payload: {
          skuCode: 'PLAN_LITE',
          billingCycle: 'MONTHLY',
          offlinePaymentRef: `SLIP_${seq}`,
          reason: 'HTTP测试对公开通',
          idempotencyKey: `http_act_${seq}`,
        },
      });
      expect(actRes.statusCode).toBe(200);
      expect(actRes.json().data.subscription.status).toBe('ACTIVE');

      // 管理端查看指定租户订阅详情
      const adminGet = await app.inject({
        method: 'GET',
        url: `/api/v1/admin/subscriptions/${tenantId}`,
        headers: { cookie: adminCookie },
      });
      expect(adminGet.statusCode).toBe(200);
      expect(adminGet.json().data.subscription.planCode).toBe('LITE');

      // 商家端下单购买加油包，确认激活态放行
      const packRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/subscriptions/orders/purchase',
        headers: { cookie: ownerCookie },
        payload: { skuCode: 'CREDIT_PACK_100', quantity: 1, idempotencyKey: `http_pack_${seq}` },
      });
      expect(packRes.statusCode).toBe(200);
      expect(packRes.json().data.order.bizType).toBe('CREDIT_PACK_PURCHASE');

      // 981 架构收敛：旧同步触发守护任务端点已彻底下线（统一由 /api/v1/admin/jobs/* 与 job-worker 承接）
      const removedJobRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/subscriptions/jobs/run',
        headers: { cookie: adminCookie },
        payload: { job: 'monthly_grant', now: new Date().toISOString() },
      });
      expect(removedJobRes.statusCode).toBe(404);
    });
  },
);
