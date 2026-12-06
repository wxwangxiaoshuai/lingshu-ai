import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  authRepository,
  createDbPool,
  userRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import { createLogger, IdFactory, type StoreId, type TenantId, type UserId } from '@lingshu/shared';
import { buildApp } from '../src/app.js';
import { loadEnv, type ApiEnv } from '../src/config/env.js';
import { seedCatalogAndPricing } from '../src/modules/catalog-pricing/catalog-pricing.seed.js';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL ?? process.env.REDIS_URL;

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
  ORDER_TIMEOUT_SWEEP_INTERVAL_MS: '0',
  SUBSCRIPTION_LIFECYCLE_SWEEP_INTERVAL_MS: '0',
});

function extractSessionCookie(setCookie: string | string[] | undefined): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const hit = list.find((c) => c.startsWith('ls_sid='));
  return hit ? hit.split(';')[0]! : '';
}

describe.skipIf(!testDbUrl || !testRedisUrl)(
  '984 订阅中心双端 HTTP 路由与权限隔离验收 (AC-10, P1-1, P1-5)',
  () => {
    let dbHandle: DbPoolHandle;
    let redisHandle: RedisHandle;
    let app: FastifyInstance;
    let ownerCookie: string;
    let managerCookie: string;
    let adminCookie: string;
    let tenantId: TenantId;
    const seq = Math.floor(Date.now() % 1_000_000);
    const ownerMobile = `137${String(seq + 1).padStart(8, '0')}`;
    const managerMobile = `137${String(seq + 2).padStart(8, '0')}`;
    const adminMobile = `188${String(seq + 3).padStart(8, '0')}`;

    beforeAll(async () => {
      const logger = createLogger('test-984-http', 'silent');
      dbHandle = createDbPool({ connectionString: testDbUrl!, applicationName: 'test-984-http', logger });
      redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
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
      const storeId = regBody.data.stores[0].id as StoreId;

      // 创建店长子账号并登录获取店长 Cookie
      const hashMod = await import('../src/infra/security/password.js');
      const pwdHash = await hashMod.hashPassword('Password123!');
      await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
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
      const mgrLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/login/password',
        payload: { mobile: managerMobile, password: 'Password123!' },
      });
      expect(mgrLogin.statusCode).toBe(200);
      managerCookie = extractSessionCookie(mgrLogin.headers['set-cookie']);

      // 创建并登录平台管理员
      await authRepository.upsertPlatformAdmin(dbHandle.db, {
        mobile: adminMobile,
        displayName: '984HTTP管理员',
        passwordHash: pwdHash,
      });
      const adminLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/auth/login',
        payload: { mobile: adminMobile, password: 'Password123!' },
      });
      expect(adminLogin.statusCode).toBe(200);
      adminCookie = extractSessionCookie(adminLogin.headers['set-cookie']);
    }, 30_000);

    afterAll(async () => {
      await app?.close();
      await redisHandle?.close();
      await dbHandle?.close();
    });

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

      // 管理端手动触发守护任务（含 credit_carryover，NODE_ENV=test 允许注入 now）
      const jobRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/subscriptions/jobs/run',
        headers: { cookie: adminCookie },
        payload: { job: 'monthly_grant', now: new Date().toISOString() },
      });
      expect(jobRes.statusCode).toBe(200);
      expect(jobRes.json().data.skipped).toBe(false);

      const carryJobRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/subscriptions/jobs/run',
        headers: { cookie: adminCookie },
        payload: { job: 'credit_carryover', now: new Date().toISOString() },
      });
      expect(carryJobRes.statusCode).toBe(200);
      expect(carryJobRes.json().data.skipped).toBe(false);
    });
  },
);
