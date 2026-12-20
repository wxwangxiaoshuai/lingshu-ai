import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  authRepository,
  createDbPool,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  createPgFileStore,
  createStorageOrphanSweepJob,
} from '@lingshu/core-domains/file';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import { createLogger, IdFactory, type FileId, type KybId, type TenantId } from '@lingshu/shared';
import { buildApp } from '../../app.js';
import { loadEnv, type ApiEnv } from '../../config/env.js';
import { hashPassword } from '../../infra/security/password.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

requireTestEnv({ database: true, redis: true });

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const rawRedisUrl = process.env.TEST_REDIS_URL;
// 使用独立 Redis DB /3，避免与其他集成测试文件（如 credit FLUSHDB 冷启动测试）并行冲突
const testRedisUrl = rawRedisUrl
  ? (() => {
      const u = new URL(rawRedisUrl);
      u.pathname = '/3';
      return u.toString();
    })()
  : undefined;

const PG_ENV: ApiEnv = loadEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  API_HOST: '127.0.0.1',
  API_PORT: '3000',
  COOKIE_SECRET: 'test-cookie-secret-1234567890',
  CORS_ALLOWED_ORIGINS: 'https://merchant.lingshu.ai',
  SMS_PROVIDER: 'dev',
  SMS_DEV_FIXED_CODE: '123456',
  WECHAT_PAY_MODE: 'mock',
  TENCENT_COS_MODE: 'mock',
  KYB_ENTERPRISE_MODE: 'mock',
  KYB_FACE_MODE: 'mock',
  TENCENT_HUIYAN_REDIRECT_URL: 'https://merchant.lingshu.ai/settings/kyb/callback',
  ORDER_SYNC_THROTTLE_MS: '5000',
});

function extractCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return first ? (first.split(';')[0] ?? '') : '';
}

describe('993 企业实名认证（KYB）与通用对象存储直传底座 PG16 + Redis 7 真机全链路验收 (AC-01 ~ AC-08)',
  () => {
    let dbHandle: DbPoolHandle;
    let redisHandle: RedisHandle;
    let app: FastifyInstance;
    const cachePrefix = `kyb-test-${crypto.randomUUID()}:`;
    const createdTenantIds: TenantId[] = [];
    const createdAdminMobiles: string[] = [];

    async function registerAndLoginMerchant(suffix: string): Promise<{
      tenantId: TenantId;
      cookie: string;
      mobile: string;
    }> {
      const mobile = `139${String(Date.now()).slice(-4)}${suffix.padStart(4, '0')}`;
      const passwordHash = await hashPassword('Abc123456!');
      const created = await authRepository.registerMerchantAtomic(dbHandle.db, {
        mobile,
        passwordHash,
        companyName: `灵枢测试企业_${suffix}_${Date.now()}`,
        displayName: `主理人_${suffix}`,
        industry: 'retail',
      });
      const tenantId = created.tenant.id as TenantId;
      createdTenantIds.push(tenantId);

      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/login/password',
        payload: { mobile, password: 'Abc123456!' },
      });
      expect(loginRes.statusCode).toBe(200);
      return { tenantId, cookie: extractCookie(loginRes.headers['set-cookie']), mobile };
    }

    async function loginPlatformAdmin(): Promise<string> {
      const mobile = `138${String(Date.now()).slice(-8)}`;
      createdAdminMobiles.push(mobile);
      const passwordHash = await hashPassword('Admin123456!');
      await authRepository.upsertPlatformAdmin(dbHandle.db, {
        mobile,
        displayName: '平台合规审核员',
        passwordHash,
      });
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/auth/login',
        payload: { mobile, password: 'Admin123456!' },
      });
      expect(loginRes.statusCode).toBe(200);
      return extractCookie(loginRes.headers['set-cookie']);
    }

    async function grantPaidOrder(tenantId: TenantId, amountMicros: number): Promise<void> {
      if (!app.orderCenter.fulfillmentRegistry.has('subscription', 'kyb_test_order')) {
        app.orderCenter.fulfillmentRegistry.register('subscription', 'kyb_test_order', {
          async onOrderPaid() {},
        });
      }
      const created = await app.orderCenter.orderService.createOrder(
        {
          traceId: IdFactory.trace(),
          tenantId,
          userId: IdFactory.user(),
          role: 'tenant_owner',
        },
        {
          bizDomain: 'subscription',
          bizType: 'kyb_test_order',
          bizRefId: `ref_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          subject: '体验套餐',
          originalAmountMicros: amountMicros,
          discountAmountMicros: 0,
          payableAmountMicros: amountMicros,
          initialChannelCode: amountMicros === 0 ? 'ZERO_AMOUNT' : 'WECHAT_NATIVE',
          idempotencyKey: `idem_ord_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        },
      );
      if (amountMicros > 0 && created.transaction) {
        const res = await app.orderCenter.orderService.handleMockPayCallback(
          'WECHAT_NATIVE',
          JSON.stringify({
            outTradeNo: created.transaction.outTradeNo,
            channelTradeNo: `wx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            paidAmountMicros: amountMicros,
          }),
          IdFactory.trace(),
        );
        expect(res.order?.paymentStatus).toBe('PAID');
        expect(res.order?.fulfillmentStatus).toBe('SUCCEEDED');
      }
    }

    /** 模拟管理端改价 / 全额优惠：原价 > 0、实付 0，但仍完成履约 */
    async function grantPromoZeroPayableOrder(tenantId: TenantId, originalAmountMicros: number): Promise<void> {
      if (!app.orderCenter.fulfillmentRegistry.has('subscription', 'kyb_test_order')) {
        app.orderCenter.fulfillmentRegistry.register('subscription', 'kyb_test_order', {
          async onOrderPaid() {},
        });
      }
      const created = await app.orderCenter.orderService.createOrder(
        {
          traceId: IdFactory.trace(),
          tenantId,
          userId: IdFactory.user(),
          role: 'tenant_owner',
        },
        {
          bizDomain: 'subscription',
          bizType: 'kyb_test_order',
          bizRefId: `ref_promo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          subject: '轻量获客组（全额优惠）',
          originalAmountMicros,
          discountAmountMicros: originalAmountMicros,
          payableAmountMicros: 0,
          initialChannelCode: 'ZERO_AMOUNT',
          idempotencyKey: `idem_promo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        },
      );
      expect(created.order.paymentStatus).toBe('PAID');
      expect(created.order.fulfillmentStatus).toBe('SUCCEEDED');
      expect(created.order.payableAmountMicros).toBe(0);
      expect(created.order.originalAmountMicros).toBe(originalAmountMicros);
    }

    async function uploadConfirmedLicense(
      cookie: string,
      bizScene: 'business_license' | 'supplement_doc' = 'business_license',
    ): Promise<FileId> {
      const content = Buffer.from('fake-png-binary-content-for-kyb-license');
      const presign = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/files/presign',
        headers: { cookie },
        payload: {
          bizDomain: 'kyb',
          bizScene,
          fileName: 'license.png',
          mimeType: 'image/png',
          declaredSizeBytes: content.byteLength,
          idempotencyKey: `idem_file_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        },
      });
      expect(presign.statusCode).toBe(200);
      const { fileId, uploadUrl, headers } = presign.json().data;

      const putRes = await app.inject({
        method: 'PUT',
        url: uploadUrl,
        headers,
        payload: content,
      });
      expect(putRes.statusCode).toBe(200);

      const confirmRes = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/files/${fileId}/confirm`,
        headers: { cookie },
      });
      expect(confirmRes.statusCode).toBe(200);
      expect(confirmRes.json().data.status).toBe('CONFIRMED');
      return fileId as FileId;
    }

    let lock: ReturnType<typeof createRedisLock>;
    const ensureSuiteReady = runSuiteSetupOnce(async () => {
      const logger = createLogger('kyb-pg-test', 'silent');
      dbHandle = createDbPool({ connectionString: testDbUrl!, applicationName: 'kyb-pg-test', logger });
      await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
      redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
      await assertTestPing(await redisHandle.ping(), 'Redis');
      redisHandle.client.options.keyPrefix = cachePrefix;
      lock = createRedisLock(redisHandle.client);
      app = await buildApp({ lock, env: PG_ENV, db: dbHandle, redis: redisHandle });
    });
    beforeEach(ensureSuiteReady);

    afterAll(async () => {
      if (dbHandle && createdTenantIds.length > 0) {
        const client = await dbHandle.pool.connect();
        try {
          for (const tid of createdTenantIds) {
            await client.query("SELECT set_config('app.is_platform_admin', 'true', false)");
            await client.query('DELETE FROM kyb_verification_attempts WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM kyb_verifications WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM storage_files WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM payment_transactions WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM orders WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM users WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM stores WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM tenants WHERE id = $1', [tid]);
          }
          for (const m of createdAdminMobiles) {
            await client.query('DELETE FROM users WHERE mobile = $1', [m]);
          }
        } finally {
          client.release();
        }
      }
      await app?.close();
      if (redisHandle) {
        // 只移除本轮签发的会话、限流和核身缓存，不影响共享 Redis 的其他任务。
        const client = redisHandle.client.duplicate({ keyPrefix: '' });
        try {
          let cursor = '0';
          do {
            const [next, keys] = await client.scan(cursor, 'MATCH', cachePrefix + '*', 'COUNT', 100);
            if (keys.length) await client.unlink(...keys);
            cursor = next;
          } while (cursor !== '0');
        } finally {
          await client.quit();
          await redisHandle.close();
        }
      }
      await dbHandle?.close();
    });

    it('AC-01 & AC-02：通用对象存储直传闭环、跨租户 RLS 隔离与孤儿自愈清理', async () => {
      const merchantA = await registerAndLoginMerchant('0001');
      const merchantB = await registerAndLoginMerchant('0002');

      // 非法场景与超限大小拦截
      const badScene = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/files/presign',
        headers: { cookie: merchantA.cookie },
        payload: {
          bizDomain: 'unknown',
          bizScene: 'hack',
          fileName: 'a.png',
          mimeType: 'image/png',
          declaredSizeBytes: 100,
          idempotencyKey: `idem_bad_${Date.now()}`,
        },
      });
      expect(badScene.statusCode).toBe(400);
      expect(badScene.json().error.code).toBe('FILE_SCENE_NOT_REGISTERED');

      const fileIdA = await uploadConfirmedLicense(merchantA.cookie);

      // P1-2：2 并发相同 idempotencyKey 调 presign，应幂等返回同一 fileId 不抛 500
      const raceIdemKey = `idem_race_presign_${Date.now()}`;
      const [p1, p2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/v1/merchant/files/presign',
          headers: { cookie: merchantA.cookie },
          payload: {
            bizDomain: 'kyb',
            bizScene: 'business_license',
            fileName: 'race.png',
            mimeType: 'image/png',
            declaredSizeBytes: 256,
            idempotencyKey: raceIdemKey,
          },
        }),
        app.inject({
          method: 'POST',
          url: '/api/v1/merchant/files/presign',
          headers: { cookie: merchantA.cookie },
          payload: {
            bizDomain: 'kyb',
            bizScene: 'business_license',
            fileName: 'race.png',
            mimeType: 'image/png',
            declaredSizeBytes: 256,
            idempotencyKey: raceIdemKey,
          },
        }),
      ]);
      expect(p1.statusCode).toBe(200);
      expect(p2.statusCode).toBe(200);
      expect(p1.json().data.fileId).toBe(p2.json().data.fileId);

      // 租户 A 获取短时效下载链接成功；租户 B 跨租户访问返回 404（RLS 物理隔离）
      const dlA = await app.inject({
        method: 'GET',
        url: `/api/v1/merchant/files/${fileIdA}/download-url`,
        headers: { cookie: merchantA.cookie },
      });
      expect(dlA.statusCode).toBe(200);
      expect(dlA.json().data.downloadUrl).toContain(`tenants/${merchantA.tenantId}/kyb/business_license/`);

      const dlB = await app.inject({
        method: 'GET',
        url: `/api/v1/merchant/files/${fileIdA}/download-url`,
        headers: { cookie: merchantB.cookie },
      });
      expect(dlB.statusCode).toBe(404);
      expect(dlB.json().error.code).toBe('FILE_NOT_FOUND');

      // AC-02：制造 1 条超时 PENDING 与 1 条已逻辑删除记录，执行 StorageOrphanSweepJob
      const orphanPresign = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/files/presign',
        headers: { cookie: merchantA.cookie },
        payload: {
          bizDomain: 'kyb',
          bizScene: 'business_license',
          fileName: 'orphan.png',
          mimeType: 'image/png',
          declaredSizeBytes: 128,
          idempotencyKey: `idem_orphan_${Date.now()}`,
        },
      });
      const orphanId = orphanPresign.json().data.fileId as FileId;
      const client = await dbHandle.pool.connect();
      try {
        await client.query("SELECT set_config('app.is_platform_admin', 'true', false)");
        await client.query("UPDATE storage_files SET expires_at = now() - interval '1 minute' WHERE id = $1", [orphanId]);
      } finally {
        client.release();
      }
      await app.fileCenter!.fileQueryPort.markFileDeleted(merchantA.tenantId, fileIdA);

      const orphanSweepJob = createStorageOrphanSweepJob({
        fileStore: createPgFileStore(dbHandle.db),
        storageRegistry: app.fileCenter!.storageRegistry,
        lock: createRedisLock(redisHandle.client, createLogger('test-993-orphan', 'silent')),
        logger: createLogger('test-993-orphan', 'silent'),
      });
      const sweepRes = await orphanSweepJob.runOnce({ batchSize: 50 });
      expect(sweepRes.expiredCount).toBeGreaterThanOrEqual(1);
      expect(sweepRes.purgedCount).toBeGreaterThanOrEqual(1);
    });

    it('AC-03：套餐开通温和前置引导、排除原价 0 元单、放行全额优惠履约单与 FROZEN_READONLY 欠费只读拦截', async () => {
      const unpaid = await registerAndLoginMerchant('0003');
      const zeroOrder = await registerAndLoginMerchant('0004');
      const paid = await registerAndLoginMerchant('0005');
      const promoZeroPayable = await registerAndLoginMerchant('0015');
      const readonly = await registerAndLoginMerchant('0006');

      await grantPaidOrder(zeroOrder.tenantId, 0);
      await grantPaidOrder(paid.tenantId, 9_900_000);
      await grantPaidOrder(readonly.tenantId, 9_900_000);
      // 管理端改价 / 全额优惠：原价 > 0、实付 = 0，履约成功后应视为已开通套餐
      await grantPromoZeroPayableOrder(promoZeroPayable.tenantId, 199_000_000);
      const roClient = await dbHandle.pool.connect();
      try {
        await roClient.query("SELECT set_config('app.is_platform_admin', 'true', false)");
        await roClient.query("UPDATE tenants SET status = 'FROZEN_READONLY' WHERE id = $1", [readonly.tenantId]);
      } finally {
        roClient.release();
      }

      for (const target of [unpaid, zeroOrder]) {
        const st = await app.inject({ method: 'GET', url: '/api/v1/merchant/kyb/status', headers: { cookie: target.cookie } });
        expect(st.statusCode).toBe(200);
        expect(st.json().data.eligibility.eligible).toBe(false);
        expect(st.json().data.eligibility.reasonCode).toBe('PLAN_ACTIVATION_REQUIRED');
        expect(st.json().data.eligibility.action).toBe('UPGRADE_PLAN');
        expect(st.json().data.eligibility.guideMessage).not.toMatch(/未付费|花钱|防刷/);

        const fs = await app.inject({
          method: 'POST',
          url: '/api/v1/merchant/kyb/face-session',
          headers: { cookie: target.cookie },
          payload: { legalPersonName: '张三', legalPersonIdNo: '110101199001011234' },
        });
        expect(fs.statusCode).toBe(403);
        expect(fs.json().error.code).toBe('KYB_PAYMENT_REQUIRED');
        expect(fs.json().error.action).toBe('UPGRADE_PLAN');
      }

      const roStatus = await app.inject({ method: 'GET', url: '/api/v1/merchant/kyb/status', headers: { cookie: readonly.cookie } });
      expect(roStatus.json().data.eligibility.reasonCode).toBe('TENANT_FROZEN_READONLY');
      const roFace = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/face-session',
        headers: { cookie: readonly.cookie },
        payload: { legalPersonName: '张三', legalPersonIdNo: '110101199001011234' },
      });
      expect(roFace.statusCode).toBe(403);
      expect(roFace.json().error.code).toBe('TENANT_FROZEN_READONLY');

      const paidStatus = await app.inject({ method: 'GET', url: '/api/v1/merchant/kyb/status', headers: { cookie: paid.cookie } });
      expect(paidStatus.json().data.eligibility.eligible).toBe(true);

      const promoStatus = await app.inject({
        method: 'GET',
        url: '/api/v1/merchant/kyb/status',
        headers: { cookie: promoZeroPayable.cookie },
      });
      expect(promoStatus.json().data.eligibility.eligible).toBe(true);
    });

    it('AC-04 ~ AC-08：PC 扫码轮询/节流、防重放、503 同键重试、人工复审、商家撤回/短信自助解除、管理端撤销与一照多开并发', async () => {
      const merchantA = await registerAndLoginMerchant('0007');
      const merchantB = await registerAndLoginMerchant('0008');
      const adminCookie = await loginPlatformAdmin();
      await grantPaidOrder(merchantA.tenantId, 9_900_000);
      await grantPaidOrder(merchantB.tenantId, 9_900_000);

      const licenseA = await uploadConfirmedLicense(merchantA.cookie);
      const supplementA = await uploadConfirmedLicense(merchantA.cookie, 'supplement_doc');
      const licenseB = await uploadConfirmedLicense(merchantB.cookie);

      // 非法 redirectUrl 白名单拦截
      const badRedirect = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/face-session',
        headers: { cookie: merchantA.cookie },
        payload: {
          legalPersonName: '李四',
          legalPersonIdNo: '110101199001011234',
          redirectUrl: 'https://evil.attacker.com/cb',
        },
      });
      expect(badRedirect.statusCode).toBe(422);

      // 初始化人脸会话 + PC 扫码轮询（PENDING -> 2s 节流 -> PASSED）
      const fsRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/face-session',
        headers: { cookie: merchantA.cookie },
        payload: { legalPersonName: '李四', legalPersonIdNo: '110101199001011234' },
      });
      expect(fsRes.statusCode).toBe(200);
      const faceSessionId = fsRes.json().data.faceSessionId as string;

      app.kybCenter!.mockHuiyanState!.overrides.set(faceSessionId, { status: 'PENDING' });
      const countBeforePoll = app.kybCenter!.mockHuiyanState!.queryCallCount;
      const poll1 = await app.inject({
        method: 'GET',
        url: `/api/v1/merchant/kyb/face-session/${faceSessionId}`,
        headers: { cookie: merchantA.cookie },
      });
      expect(poll1.statusCode).toBe(200);
      expect(poll1.json().data.status).toBe('PENDING');

      // 2 秒内二次轮询走服务端节流，不增加外部查单次数
      const poll2 = await app.inject({
        method: 'GET',
        url: `/api/v1/merchant/kyb/face-session/${faceSessionId}`,
        headers: { cookie: merchantA.cookie },
      });
      expect(poll2.json().data.status).toBe('PENDING');
      expect(app.kybCenter!.mockHuiyanState!.queryCallCount).toBe(countBeforePoll + 1);

      // PENDING 直接 submit 报 422 且不扣次数
      const pendingSubmit = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/submit',
        headers: { cookie: merchantA.cookie },
        payload: {
          companyName: '灵枢测试有限公司',
          creditCode: '91110105MA0099301A',
          legalPersonName: '李四',
          legalPersonIdNo: '110101199001011234',
          licenseFileId: licenseA,
          faceSessionId,
          idempotencyKey: 'idem_pending_1',
        },
      });
      expect(pendingSubmit.statusCode).toBe(422);
      expect(pendingSubmit.json().error.code).toBe('KYB_FACE_SESSION_INVALID');

      // 上游 503 故障不扣次数且支持同键重试
      app.kybCenter!.mockHuiyanState!.overrides.set(faceSessionId, { status: 'PASSED' });
      const errSubmit = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/submit',
        headers: { cookie: merchantA.cookie },
        payload: {
          companyName: '灵枢测试有限公司',
          creditCode: 'ERR_91110105MA0099',
          legalPersonName: '李四',
          legalPersonIdNo: '110101199001011234',
          licenseFileId: licenseA,
          faceSessionId,
          idempotencyKey: 'idem_retry_503',
        },
      });
      expect(errSubmit.statusCode).toBe(503);
      expect(errSubmit.json().error.code).toBe('KYB_PROVIDER_UNAVAILABLE');

      // 连续 2 次四要素业务不通过（同键 idem_retry_503 可复用）
      const fail1 = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/submit',
        headers: { cookie: merchantA.cookie },
        payload: {
          companyName: '灵枢测试有限公司',
          creditCode: 'FAIL91110105MA0099',
          legalPersonName: '李四',
          legalPersonIdNo: '110101199001011234',
          licenseFileId: licenseA,
          faceSessionId,
          idempotencyKey: 'idem_retry_503',
        },
      });
      expect(fail1.statusCode).toBe(200);
      expect(fail1.json().data.status).toBe('REJECTED');
      expect(fail1.json().data.remainingFreeAttempts).toBe(1);

      // 复用已消费的 faceSessionId 被拦截
      const replayFace = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/submit',
        headers: { cookie: merchantA.cookie },
        payload: {
          companyName: '灵枢测试有限公司',
          creditCode: 'FAIL91110105MA0099',
          legalPersonName: '李四',
          legalPersonIdNo: '110101199001011234',
          licenseFileId: licenseA,
          faceSessionId,
          idempotencyKey: 'idem_fail_2_replay',
        },
      });
      expect(replayFace.statusCode).toBe(422);
      expect(replayFace.json().error.code).toBe('KYB_FACE_SESSION_INVALID');

      // 第 2 次业务失败耗尽免费额度
      const fs2 = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/face-session',
        headers: { cookie: merchantA.cookie },
        payload: { legalPersonName: '李四', legalPersonIdNo: '110101199001011234' },
      });
      const fail2 = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/submit',
        headers: { cookie: merchantA.cookie },
        payload: {
          companyName: '灵枢测试有限公司',
          creditCode: 'FAIL91110105MA0099',
          legalPersonName: '李四',
          legalPersonIdNo: '110101199001011234',
          licenseFileId: licenseA,
          faceSessionId: fs2.json().data.faceSessionId,
          idempotencyKey: 'idem_fail_2',
        },
      });
      expect(fail2.json().data.remainingFreeAttempts).toBe(0);

      // 第 3 次自动核验返回 403 KYB_ATTEMPTS_EXCEEDED
      const thirdSubmit = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/submit',
        headers: { cookie: merchantA.cookie },
        payload: {
          companyName: '灵枢测试有限公司',
          creditCode: '91110105MA0099301A',
          legalPersonName: '李四',
          legalPersonIdNo: '110101199001011234',
          licenseFileId: licenseA,
          faceSessionId: fs2.json().data.faceSessionId,
          idempotencyKey: 'idem_fail_3',
        },
      });
      expect(thirdSubmit.statusCode).toBe(403);
      expect(thirdSubmit.json().error.code).toBe('KYB_ATTEMPTS_EXCEEDED');

      // AC-05 & AC-08：提交人工复审 -> 商家撤回 WITHDRAWN -> 重提人工复审 -> 管理端先驳回 REJECT -> 重提后管理端审批通过 APPROVED
      const mr1 = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/manual-review',
        headers: { cookie: merchantA.cookie },
        payload: {
          companyName: '灵枢正式企业有限公司',
          creditCode: '91110105MA0099301A',
          legalPersonName: '李四',
          licenseFileId: licenseA,
          supplementFileIds: [supplementA],
          appealNote: '工商新设立主体尚未同步外部库，附完整营业执照与登记证明申请人工复审。',
          idempotencyKey: 'idem_mr_1',
        },
      });
      expect(mr1.statusCode).toBe(200);
      expect(mr1.json().data.status).toBe('MANUAL_REVIEW_PENDING');
      const kybIdA = mr1.json().data.kybId as KybId;

      const status = await app.inject({
        method: 'GET', url: '/api/v1/merchant/kyb/status', headers: { cookie: merchantA.cookie },
      });
      expect(status.statusCode).toBe(200);
      const archive = status.json().data;
      expect(archive.verification.materials).toMatchObject([
        { kind: 'license', fileId: licenseA, mimeType: 'image/png' },
        { kind: 'supplement', fileId: supplementA, name: 'license.png' },
      ]);
      expect(archive.attempts[0].materials).toEqual(archive.verification.materials);
      expect(archive.attempts[1].materials).toHaveLength(1);
      const manager = { tenantId: merchantA.tenantId, role: 'store_manager' as const,
        traceId: IdFactory.trace(), userId: IdFactory.user() };
      const limited = await app.kybCenter!.kybService.getMerchantStatus(manager, { status: 'ACTIVE', isFrozen: false });
      expect(limited.verification?.materials).toBeUndefined();
      expect(limited.verification?.licensePreviewUrl).toBeUndefined();
      expect(limited.attempts[0]?.materials).toBeUndefined();
      await expect(app.fileCenter!.fileService.getDownloadUrl(manager, licenseA)).rejects.toMatchObject({ httpStatus: 403 });
      const preview = await app.inject({ method: 'GET', url: `/api/v1/merchant/files/${supplementA}/download-url`,
        headers: { cookie: merchantA.cookie } });
      expect(preview.statusCode).toBe(200);
      const foreign = await app.inject({ method: 'GET', url: `/api/v1/merchant/files/${supplementA}/download-url`,
        headers: { cookie: merchantB.cookie } });
      expect(foreign.statusCode).toBe(404);

      const acquire = lock.acquire.bind(lock);
      let replaced = '';
      const auditCount = async () => {
        const client = await dbHandle.pool.connect();
        try {
          await client.query('BEGIN');
          await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
          const result = await client.query(
            "SELECT id FROM audit_logs WHERE tenant_id = $1 AND target_id = $2 AND action = 'kyb.merchant_withdraw'",
            [merchantA.tenantId, kybIdA]);
          return result.rowCount;
        } finally {
          await client.query('ROLLBACK');
          client.release();
        }
      };
      vi.spyOn(lock, 'acquire').mockImplementationOnce(async opts => {
        const handle = await acquire(opts);
        if (!handle) return null;
        const replaceAfterCommit = async () => {
          if (!replaced && await auditCount()) {
            replaced = handle.key;
            await redisHandle.client.set(replaced, 'replacement', 'PX', 30000);
          }
        };
        const check = handle.checkpoint.bind(handle);
        const release = handle.release.bind(handle);
        handle.checkpoint = async mode => { await replaceAfterCommit(); await check(mode); };
        handle.release = async () => { await replaceAfterCommit(); return release(); };
        return handle;
      });
      const withdrawRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/withdraw',
        headers: { cookie: merchantA.cookie },
        payload: { idempotencyKey: 'idem_withdraw_1', reason: '企业名多打了一个字' },
      });
      try {
        expect(withdrawRes.statusCode).toBe(200);
        expect(await auditCount()).toBe(1);
        expect(await redisHandle.client.get(replaced)).toBe('replacement');
      } finally {
        if (replaced) await redisHandle.client.del(replaced);
      }
      expect(withdrawRes.json().data.status).toBe('WITHDRAWN');

      const mr2 = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/manual-review',
        headers: { cookie: merchantA.cookie },
        payload: {
          companyName: '灵枢正式企业有限公司',
          creditCode: '91110105MA0099301A',
          legalPersonName: '李四',
          licenseFileId: licenseA,
          supplementFileIds: [supplementA],
          appealNote: '已核对更正后的企业全称与统一社会信用代码，申请人工复审通过。',
          idempotencyKey: 'idem_mr_2',
        },
      });
      expect(mr2.json().data.status).toBe('MANUAL_REVIEW_PENDING');
      const kybIdMr2 = mr2.json().data.kybId as KybId;
      expect(kybIdMr2).not.toBe(kybIdA); // 撤回旧单据归档保留，重提产生新单据

      const adminDetail = await app.inject({
        method: 'GET',
        url: `/api/v1/admin/kyb/${kybIdMr2}`,
        headers: { cookie: adminCookie },
      });
      expect(adminDetail.statusCode).toBe(200);
      const original = await app.inject({ method: 'GET', url: adminDetail.json().data.licensePreviewUrl });
      expect(original.statusCode).toBe(200);
      expect(original.headers['content-type']).toContain('image/png');
      // P1-1：按租户展示完整 1:N 认证历史，必须包含首次 503 ERROR 尝试流水且无孤儿 kyb_id（kybId 为 null）
      const historyAttempts = adminDetail.json().data.attempts as Array<{ checkStatus: string; kybId: string | null }>;
      const firstErr = historyAttempts.find((a) => a.checkStatus === 'ERROR');
      expect(firstErr).toBeDefined();
      expect(firstErr?.kybId).toBeNull();

      // AC-05：管理端先驳回 REJECT -> 同步 REJECTED -> 主理人重提 -> 管理端 APPROVE
      const rejectRes = await app.inject({
        method: 'POST',
        url: `/api/v1/admin/kyb/${kybIdMr2}/review`,
        headers: { cookie: adminCookie },
        payload: { decision: 'REJECT', reviewNote: '补充材料公章模糊，请重拍上传', idempotencyKey: 'idem_admin_reject_1' },
      });
      expect(rejectRes.statusCode).toBe(200);
      expect(rejectRes.json().data.status).toBe('REJECTED');
      expect(rejectRes.json().data.rejectReason).toBe('补充材料公章模糊，请重拍上传');

      const mr3 = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/manual-review',
        headers: { cookie: merchantA.cookie },
        payload: {
          companyName: '灵枢正式企业有限公司',
          creditCode: '91110105MA0099301A',
          legalPersonName: '李四',
          licenseFileId: licenseA,
          supplementFileIds: [supplementA],
          appealNote: '已重新拍摄清晰公章营业执照与补充证明材料，请审核通过。',
          idempotencyKey: 'idem_mr_3',
        },
      });
      expect(mr3.statusCode).toBe(200);
      expect(mr3.json().data.status).toBe('MANUAL_REVIEW_PENDING');
      const kybIdMr3 = mr3.json().data.kybId as KybId;

      const approveRes = await app.inject({
        method: 'POST',
        url: `/api/v1/admin/kyb/${kybIdMr3}/review`,
        headers: { cookie: adminCookie },
        payload: { decision: 'APPROVE', reviewNote: '证照核对无误', idempotencyKey: 'idem_admin_approve_1' },
      });
      expect(approveRes.statusCode).toBe(200);
      expect(approveRes.json().data.status).toBe('APPROVED');

      // AC-06：requireKyb 正交放行（即使 tenants.status 仍为 INACTIVE）
      const checkA = await app.inject({
        method: 'GET',
        url: '/api/v1/merchant/kyb/verification-check',
        headers: { cookie: merchantA.cookie },
      });
      expect(checkA.statusCode).toBe(200);

      // 免登录 /auth/sms/send 拒绝 kyb_revoke
      const publicRevokeSms = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/sms/send',
        payload: { mobile: merchantA.mobile, scene: 'kyb_revoke' },
      });
      expect(publicRevokeSms.statusCode).toBe(422);

      // AC-08：商家主理人短信二次校验自助解除 + 同键重试幂等 + 信用代码释放给租户 B
      const smsRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/revoke/sms-code',
        headers: { cookie: merchantA.cookie },
      });
      expect(smsRes.statusCode).toBe(200);

      const badSmsRevoke = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/revoke',
        headers: { cookie: merchantA.cookie },
        payload: {
          confirmImpact: true,
          smsCode: '000000',
          reason: '公司主体变更为新子公司',
          idempotencyKey: 'idem_self_revoke_1',
        },
      });
      expect(badSmsRevoke.statusCode).toBe(422);
      expect(badSmsRevoke.json().error.code).toBe('AUTH_SMS_INVALID');

      const selfRevoke = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/revoke',
        headers: { cookie: merchantA.cookie },
        payload: {
          confirmImpact: true,
          smsCode: '123456',
          reason: '公司主体变更为新子公司',
          idempotencyKey: 'idem_self_revoke_1',
        },
      });
      expect(selfRevoke.statusCode).toBe(200);
      expect(selfRevoke.json().data.status).toBe('REVOKED');
      expect(selfRevoke.json().data.remainingFreeAttempts).toBe(0); // 严禁重置免费次数

      // 同键重试幂等返回成功，不因短信码已消费误报 AUTH_SMS_INVALID
      const selfRevokeRetry = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/revoke',
        headers: { cookie: merchantA.cookie },
        payload: {
          confirmImpact: true,
          smsCode: '123456',
          reason: '公司主体变更为新子公司',
          idempotencyKey: 'idem_self_revoke_1',
        },
      });
      expect(selfRevokeRetry.statusCode).toBe(200);
      expect(selfRevokeRetry.json().data.status).toBe('REVOKED');

      // 解除后 requireKyb 立即拦截，原信用代码已释放，租户 B 可认证通过
      const checkAfterRevoke = await app.inject({
        method: 'GET',
        url: '/api/v1/merchant/kyb/verification-check',
        headers: { cookie: merchantA.cookie },
      });
      expect(checkAfterRevoke.statusCode).toBe(403);
      expect(checkAfterRevoke.json().error.code).toBe('TENANT_UNVERIFIED');

      const fsB = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/face-session',
        headers: { cookie: merchantB.cookie },
        payload: { legalPersonName: '王五', legalPersonIdNo: '110101199001015678' },
      });
      const submitB = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/submit',
        headers: { cookie: merchantB.cookie },
        payload: {
          companyName: '灵枢正式企业有限公司',
          creditCode: '91110105MA0099301A',
          legalPersonName: '王五',
          legalPersonIdNo: '110101199001015678',
          licenseFileId: licenseB,
          faceSessionId: fsB.json().data.faceSessionId,
          idempotencyKey: 'idem_b_pass_1',
        },
      });
      expect(submitB.statusCode).toBe(200);
      expect(submitB.json().data.status).toBe('APPROVED');

      // 管理端撤销租户 B
      const kybIdB = submitB.json().data.kybId as KybId;
      const adminRevokeB = await app.inject({
        method: 'POST',
        url: `/api/v1/admin/kyb/${kybIdB}/revoke`,
        headers: { cookie: adminCookie },
        payload: { reason: '合规抽查需重新核验主体资料', resetFreeAttempts: true, idempotencyKey: 'idem_admin_rev_b' },
      });
      expect(adminRevokeB.statusCode).toBe(200);
      expect(adminRevokeB.json().data.status).toBe('REVOKED');
      expect(adminRevokeB.json().data.remainingFreeAttempts).toBe(2);

      // 验证真库不存任何明文身份证号
      const statusB = await app.kybCenter!.kybQueryPort.getTenantKybStatus(merchantB.tenantId);
      expect(statusB).toBe('REVOKED');
      const checkClient = await dbHandle.pool.connect();
      try {
        await checkClient.query("SELECT set_config('app.is_platform_admin', 'true', false)");
        const rawRow = await checkClient.query(
          'SELECT legal_person_id_masked, legal_person_id_hash FROM kyb_verifications WHERE tenant_id = $1',
          [merchantB.tenantId],
        );
        expect(JSON.stringify(rawRow.rows)).not.toContain('110101199001015678');
        expect(rawRow.rows[0]?.legal_person_id_masked).toBe('1101**********5678');
      } finally {
        checkClient.release();
      }
    });

    it('NFR-01 & AC-08：同租户 5 并发 submit、双租户并发一照多开竞争、30 天二次自助解除 429 与非主理人 403 RBAC', async () => {
      const m1 = await registerAndLoginMerchant('0011');
      const m2 = await registerAndLoginMerchant('0012');
      const m3 = await registerAndLoginMerchant('0013');
      const adminCookie = await loginPlatformAdmin();
      await grantPaidOrder(m1.tenantId, 9_900_000);
      await grantPaidOrder(m2.tenantId, 9_900_000);
      await grantPaidOrder(m3.tenantId, 9_900_000);

      const lic1 = await uploadConfirmedLicense(m1.cookie);
      const lic2 = await uploadConfirmedLicense(m2.cookie);
      const lic3 = await uploadConfirmedLicense(m3.cookie);

      // 1. 同租户 5 并发 submit（分布式锁 + 幂等键保证仅扣减 1 次额度）
      const fs1 = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/face-session',
        headers: { cookie: m1.cookie },
        payload: { legalPersonName: '并发法人', legalPersonIdNo: '110101199001019991' },
      });
      const fiveResults = await Promise.all(
        Array.from({ length: 5 }, () =>
          app.inject({
            method: 'POST',
            url: '/api/v1/merchant/kyb/submit',
            headers: { cookie: m1.cookie },
            payload: {
              companyName: '并发测试企业',
              creditCode: 'FAIL_CONC_91110105',
              legalPersonName: '并发法人',
              legalPersonIdNo: '110101199001019991',
              licenseFileId: lic1,
              faceSessionId: fs1.json().data.faceSessionId,
              idempotencyKey: 'idem_five_concurrent',
            },
          }),
        ),
      );
      const okFive = fiveResults.filter((r) => r.statusCode === 200);
      expect(okFive.length).toBeGreaterThanOrEqual(1);
      const statusM1 = await app.inject({ method: 'GET', url: '/api/v1/merchant/kyb/status', headers: { cookie: m1.cookie } });
      expect(statusM1.json().data.verification.remainingFreeAttempts).toBe(1);

      // 2. 双租户用同一合法 creditCode 并发通过核验：严格仅 1 个 APPROVED，另 1 个 409 KYB_CREDIT_CODE_OCCUPIED
      const sharedCode = `91110105MA${String(Date.now()).slice(-8)}`;
      const fs2 = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/face-session',
        headers: { cookie: m2.cookie },
        payload: { legalPersonName: '赵六', legalPersonIdNo: '110101199001012222' },
      });
      const fs3 = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/face-session',
        headers: { cookie: m3.cookie },
        payload: { legalPersonName: '钱七', legalPersonIdNo: '110101199001013333' },
      });
      const [r2, r3] = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/v1/merchant/kyb/submit',
          headers: { cookie: m2.cookie },
          payload: {
            companyName: '一照多开竞争企业',
            creditCode: sharedCode,
            legalPersonName: '赵六',
            legalPersonIdNo: '110101199001012222',
            licenseFileId: lic2,
            faceSessionId: fs2.json().data.faceSessionId,
            idempotencyKey: 'idem_race_m2',
          },
        }),
        app.inject({
          method: 'POST',
          url: '/api/v1/merchant/kyb/submit',
          headers: { cookie: m3.cookie },
          payload: {
            companyName: '一照多开竞争企业',
            creditCode: sharedCode,
            legalPersonName: '钱七',
            legalPersonIdNo: '110101199001013333',
            licenseFileId: lic3,
            faceSessionId: fs3.json().data.faceSessionId,
            idempotencyKey: 'idem_race_m3',
          },
        }),
      ]);
      const statuses = [r2.statusCode, r3.statusCode].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);
      const loser = r2.statusCode === 409 ? r2 : r3;
      const winner = r2.statusCode === 200 ? m2 : m3;
      const winnerLic = r2.statusCode === 200 ? lic2 : lic3;
      expect(loser.json().error.code).toBe('KYB_CREDIT_CODE_OCCUPIED');

      // 3. 30 天内二次自助解除返回 429 KYB_SELF_REVOKE_RATE_LIMITED + 多轮认证历史按租户完整保留
      await app.inject({ method: 'POST', url: '/api/v1/merchant/kyb/revoke/sms-code', headers: { cookie: winner.cookie } });
      const firstRevoke = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/revoke',
        headers: { cookie: winner.cookie },
        payload: { confirmImpact: true, smsCode: '123456', reason: '主体变更第一次解除', idempotencyKey: 'idem_rev_w1' },
      });
      expect(firstRevoke.statusCode).toBe(200);

      // 重新认证通过新主体后，30 天内再次自助解除触发 429
      const fsAgain = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/face-session',
        headers: { cookie: winner.cookie },
        payload: { legalPersonName: '新法人', legalPersonIdNo: '110101199001014444' },
      });
      const reApprove = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/submit',
        headers: { cookie: winner.cookie },
        payload: {
          companyName: '主体变更后新企业',
          creditCode: `91110105MB${String(Date.now()).slice(-8)}`,
          legalPersonName: '新法人',
          legalPersonIdNo: '110101199001014444',
          licenseFileId: winnerLic,
          faceSessionId: fsAgain.json().data.faceSessionId,
          idempotencyKey: 'idem_reapprove_w1',
        },
      });
      expect(reApprove.statusCode).toBe(200);
      expect(reApprove.json().data.status).toBe('APPROVED');

      const secondRevokeSms = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kyb/revoke/sms-code',
        headers: { cookie: winner.cookie },
      });
      expect(secondRevokeSms.statusCode).toBe(429);
      expect(secondRevokeSms.json().error.code).toBe('KYB_SELF_REVOKE_RATE_LIMITED');
      expect(secondRevokeSms.json().error.meta.nextAllowedAt).toBeTruthy();

      // 管理端按租户查看该企业完整多单据归档与多轮认证历史（旧 REVOKED 单据保留 + 新 APPROVED 单据生效）
      const detailMulti = await app.inject({
        method: 'GET',
        url: `/api/v1/admin/kyb/${reApprove.json().data.kybId}`,
        headers: { cookie: adminCookie },
      });
      expect(detailMulti.statusCode).toBe(200);
      const tenantDocs = detailMulti.json().data.tenantVerifications as Array<{ id: string; status: string }>;
      expect(tenantDocs.length).toBe(2);
      expect(tenantDocs.map((d) => d.status)).toEqual(['APPROVED', 'REVOKED']);
      expect((detailMulti.json().data.attempts as unknown[]).length).toBeGreaterThanOrEqual(3);

      // 4. 非 tenant_owner（store_manager）调用 KYB 写接口返回 403 AUTH_FORBIDDEN
      const mgrMobile = `137${String(Date.now()).slice(-8)}`;
      const mgrHash = await hashPassword('Mgr123456!');
      const mgrClient = await dbHandle.pool.connect();
      try {
        await mgrClient.query("SELECT set_config('app.is_platform_admin', 'true', false)");
        const storeRes = await mgrClient.query('SELECT id FROM stores WHERE tenant_id = $1 LIMIT 1', [winner.tenantId]);
        const storeId = storeRes.rows[0].id as string;
        await mgrClient.query(
          `INSERT INTO users (id, tenant_id, store_id, mobile, display_name, password_hash, role, status)
           VALUES ($1, $2, $3, $4, '店长测试', $5, 'store_manager', 'ACTIVE')`,
          [IdFactory.user(), winner.tenantId, storeId, mgrMobile, mgrHash],
        );
      } finally {
        mgrClient.release();
      }
      const mgrLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/login/password',
        payload: { mobile: mgrMobile, password: 'Mgr123456!' },
      });
      const mgrCookie = extractCookie(mgrLogin.headers['set-cookie']);

      for (const path of ['/api/v1/merchant/kyb/withdraw', '/api/v1/merchant/kyb/revoke/sms-code', '/api/v1/merchant/kyb/revoke']) {
        const res = await app.inject({
          method: 'POST',
          url: path,
          headers: { cookie: mgrCookie },
          payload: { confirmImpact: true, smsCode: '123456', reason: '无权越界操作', idempotencyKey: 'idem_mgr_403' },
        });
        expect(res.statusCode).toBe(403);
        expect(res.json().error.code).toBe('AUTH_FORBIDDEN');
      }
    });
  },
);
