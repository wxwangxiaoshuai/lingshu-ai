import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  authRepository, orderRepository,
  createDbPool,
  storeRepository,
  withTenantTransaction,
  type DbPoolHandle,
  type TenantTx,
} from '@lingshu/db';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { buildApp } from '../../app.js';
import { loadEnv, type ApiEnv } from '../../config/env.js';
import {
  createMockWechatGatewayState,
  MOCK_WECHAT_SIGNATURE_HEADER,
  MOCK_WECHAT_VALID_SIGNATURE,
} from '@lingshu/core-domains/infra/payment';
import { OrderSnapshotConflictError } from '@lingshu/core-domains/order';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;

const INT_ENV: ApiEnv = loadEnv({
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

describe('994 PG16 + Redis 7 真库高并发、SAVEPOINT 回滚与双付隔离集成测试',
  () => {
    let dbHandle: DbPoolHandle;
    let redisHandle: RedisHandle;
    let tenantId: TenantId;
    let storeId: StoreId;
    let userId: UserId;
    let ownerCtx: TenantContext;
    const mobile = `137${String(Date.now()).slice(-8)}`;

    const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
      const testLogger = createLogger('order-center-int', 'silent');
      dbHandle = createDbPool(testDbUrl!);
      await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
      redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger: testLogger });
      await assertTestPing(await redisHandle.ping(), 'Redis');
      const reg = await authRepository.registerMerchantAtomic(dbHandle.db, {
        mobile,
        passwordHash: 'scrypt$16384$8$1$00$00',
        companyName: '994 真库集成测试企业',
        displayName: '主理人',
        industry: 'retail',
      });
      tenantId = reg.tenant.id as TenantId;
      storeId = reg.store.id as StoreId;
      userId = reg.user.id as UserId;
      ownerCtx = {
        traceId: IdFactory.trace(),
        tenantId,
        storeId,
        userId,
        role: 'tenant_owner',
      };
    });
    beforeEach(ensureSuiteReady);

    afterAll(async () => {
      if (dbHandle) {
        // P2-1 修复：在同一 pg 连接事务内开启 app.is_platform_admin='true' 执行清理，避免 lingshu_app FORCE RLS 静默拦删
        const client = await dbHandle.pool.connect();
        try {
          await client.query('BEGIN');
          await client.query("SELECT set_config('app.is_platform_admin', 'true', true)");
          await client.query('DELETE FROM refund_orders WHERE tenant_id = $1', [tenantId]);
          await client.query('DELETE FROM payment_transactions WHERE tenant_id = $1', [tenantId]);
          await client.query('DELETE FROM orders WHERE tenant_id = $1', [tenantId]);
          await client.query('DELETE FROM audit_logs WHERE tenant_id = $1', [tenantId]);
          await client.query('DELETE FROM users WHERE tenant_id = $1', [tenantId]);
          await client.query('DELETE FROM stores WHERE tenant_id = $1', [tenantId]);
          await client.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }
        await dbHandle.close();
      }
      if (redisHandle) {
        await redisHandle.close();
      }
    });

    it('PG16 + Redis 7：10 并发回调幂等、T1/T2 并发双付隔离与 SAVEPOINT 业务写回滚验证', async () => {
      const mockWechat = createMockWechatGatewayState();
      const lock = createRedisLock(redisHandle.client);
      const app = await buildApp({
        env: INT_ENV,
        db: dbHandle,
        redis: redisHandle,
        lock,
        mockWechatGatewayState: mockWechat,
      });

      let okFulfillCount = 0;
      let dupFulfillCount = 0;
      app.orderCenter.fulfillmentRegistry.register('pg_int', 'CONCURRENT_10', {
        async onOrderPaid() {
          okFulfillCount += 1;
        },
      });
      app.orderCenter.fulfillmentRegistry.register('pg_int', 'CONCURRENT_DUP', {
        async onOrderPaid() {
          dupFulfillCount += 1;
        },
      });
      app.orderCenter.fulfillmentRegistry.register('pg_int', 'SAVEPOINT_CONFLICT', {
        async onOrderPaid({ tx }) {
          // 在 SAVEPOINT 内尝试修改门店名称后抛快照冲突，验证外层 PAID+CONFLICT 提交且门店修改被回滚
          await storeRepository.update(tx as TenantTx, tenantId, storeId, { name: '不应提交的脏门店名' });
          throw new OrderSnapshotConflictError('PG SAVEPOINT 冲突验证');
        },
      });

      // 1. 10 并发回调严格仅执行 1 次履约
      const o10 = await app.orderCenter.orderService.createOrder(ownerCtx, {
        bizDomain: 'pg_int',
        bizType: 'CONCURRENT_10',
        subject: 'PG 10 并发测试',
        originalAmountMicros: 9_900_000,
        payableAmountMicros: 9_900_000,
        idempotencyKey: `pg_10_${Date.now()}`,
        initialChannelCode: 'WECHAT_NATIVE',
      });
      const res10 = await Promise.all(
        Array.from({ length: 10 }, () =>
          app.inject({
            method: 'POST',
            url: '/api/v1/public/payments/wechat/notify',
            headers: {
              'content-type': 'application/json',
              [MOCK_WECHAT_SIGNATURE_HEADER]: MOCK_WECHAT_VALID_SIGNATURE,
            },
            payload: JSON.stringify({
              outTradeNo: o10.transaction!.outTradeNo,
              providerTransactionId: `pg_wx_${o10.transaction!.id}`,
              paidAmountMicros: 9_900_000,
            }),
          }),
        ),
      );
      expect(res10.every((r) => r.statusCode === 200)).toBe(true);
      expect(okFulfillCount).toBe(1);

      // 2. T1/T2 真并发双付仅 1 次履约、另 1 笔标 DUPLICATE_PAID
      const oDup = await app.orderCenter.orderService.createOrder(ownerCtx, {
        bizDomain: 'pg_int',
        bizType: 'CONCURRENT_DUP',
        subject: 'PG 双付测试',
        originalAmountMicros: 9_900_000,
        payableAmountMicros: 9_900_000,
        idempotencyKey: `pg_dup_${Date.now()}`,
        initialChannelCode: 'WECHAT_NATIVE',
      });
      const t2 = (
        await app.orderCenter.orderService.initiatePayment(ownerCtx, {
          orderId: oDup.order.id,
          channelCode: 'WECHAT_JSAPI',
          idempotencyKey: `pg_dup_t2_${Date.now()}`,
        })
      ).transaction;

      await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/v1/public/payments/wechat/mock-notify',
          payload: {
            outTradeNo: oDup.transaction!.outTradeNo,
            providerTransactionId: `pg_dup_wx1_${Date.now()}`,
            paidAmountMicros: 9_900_000,
          },
        }),
        app.inject({
          method: 'POST',
          url: '/api/v1/public/payments/wechat/mock-notify',
          payload: {
            outTradeNo: t2.outTradeNo,
            providerTransactionId: `pg_dup_wx2_${Date.now()}`,
            paidAmountMicros: 9_900_000,
          },
        }),
      ]);
      expect(dupFulfillCount).toBe(1);
      const dupDetail = await app.orderCenter.orderService.getAdminOrderDetail(oDup.order.id);
      expect(dupDetail.transactions.filter((t) => t.status === 'DUPLICATE_PAID')).toHaveLength(1);

      // 3. PG 真实 SAVEPOINT 回滚：门店名称未被脏写，订单保全 PAID + CONFLICT
      const oSp = await app.orderCenter.orderService.createOrder(ownerCtx, {
        bizDomain: 'pg_int',
        bizType: 'SAVEPOINT_CONFLICT',
        subject: 'PG SAVEPOINT 测试',
        originalAmountMicros: 100_000,
        payableAmountMicros: 100_000,
        idempotencyKey: `pg_sp_${Date.now()}`,
        initialChannelCode: 'WECHAT_NATIVE',
      });
      await app.inject({
        method: 'POST',
        url: '/api/v1/public/payments/wechat/mock-notify',
        payload: {
          outTradeNo: oSp.transaction!.outTradeNo,
          providerTransactionId: `pg_sp_wx_${Date.now()}`,
          paidAmountMicros: 100_000,
        },
      });
      const spOrder = (await app.orderCenter.orderService.getAdminOrderDetail(oSp.order.id)).order;
      expect(spOrder.paymentStatus).toBe('PAID');
      expect(spOrder.fulfillmentStatus).toBe('CONFLICT');

      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        const st = await storeRepository.findById(tx, tenantId, storeId);
        expect(st?.name).not.toBe('不应提交的脏门店名');
      });

      // 4. Redis 7 真实 5 秒节流（NFR-04）与 PG16 5 并发退款回调幂等（AC-06）
      const oSync = await app.orderCenter.orderService.createOrder(ownerCtx, {
        bizDomain: 'pg_int',
        bizType: 'CONCURRENT_10',
        subject: 'Redis 节流测试',
        originalAmountMicros: 200_000,
        payableAmountMicros: 200_000,
        idempotencyKey: `pg_sync_${Date.now()}`,
        initialChannelCode: 'WECHAT_NATIVE',
      });
      const s1 = await app.orderCenter.orderService.syncOrderStatus(ownerCtx, oSync.order.id);
      const s2 = await app.orderCenter.orderService.syncOrderStatus(ownerCtx, oSync.order.id);
      expect(s1.throttled).toBe(false);
      expect(s2.throttled).toBe(true);

      const adminCtx: TenantContext = {
        traceId: IdFactory.trace(),
        tenantId: 'tn_platform' as TenantId,
        userId: IdFactory.user(),
        role: 'platform_admin',
      };
      const request = {
        orderId: o10.order.id,
        amountMicros: 9_900_000,
        reason: 'PG 5 并发退款回调幂等验证',
        idempotencyKey: `pg_rfd_5_${Date.now()}`,
      };
      const acquire = lock.acquire.bind(lock);
      const refund = () => app.orderCenter.refundService.createRefund(adminCtx, request);
      for (const phase of ['READY', 'SENT']) {
        let replaced = '';
        vi.spyOn(lock, 'acquire').mockImplementationOnce(async opts => {
          const handle = await acquire(opts);
          if (!handle) return null;
          const check = handle.checkpoint.bind(handle);
          handle.checkpoint = async mode => {
            const row = await withTenantTransaction(dbHandle.db, tenantId, tx =>
              orderRepository.findRefundByIdempotencyKey(tx, tenantId, request.idempotencyKey));
            if (row?.dispatchState === phase) {
              replaced = handle.key;
              await redisHandle.client.set(replaced, 'replacement', 'PX', 30000);
            }
            await check(mode);
          };
          return handle;
        });
        try {
          await expect(refund()).rejects.toMatchObject({ code: 'LEASE_LOST' });
          expect(mockWechat.calls.createRefund).toBe(0);
          expect(await redisHandle.client.get(replaced)).toBe('replacement');
        } finally {
          if (replaced) await redisHandle.client.del(replaced);
        }
      }
      const createdRfd = await refund();
      expect((await refund()).refund.id).toBe(createdRfd.refund.id);
      expect(mockWechat.calls.createRefund).toBe(1);
      const rfd5 = await Promise.all(
        Array.from({ length: 5 }, () =>
          app.inject({
            method: 'POST',
            url: '/api/v1/public/payments/wechat/refund-notify',
            headers: {
              'content-type': 'application/json',
              [MOCK_WECHAT_SIGNATURE_HEADER]: MOCK_WECHAT_VALID_SIGNATURE,
            },
            payload: JSON.stringify({
              outRefundNo: createdRfd.refund.outRefundNo,
              status: 'SUCCEEDED',
              refundAmountMicros: 9_900_000,
            }),
          }),
        ),
      );
      expect(rfd5.every((r) => r.statusCode === 200)).toBe(true);
      const o10Final = (await app.orderCenter.orderService.getAdminOrderDetail(o10.order.id)).order;
      expect(o10Final.paymentStatus).toBe('REFUNDED');
      expect(o10Final.refundedAmountMicros).toBe(9_900_000);

      // 5. 日期区间筛选、管理端 hasDuplicatePaid 列表标记与 ZERO_AMOUNT 二次拉起直通结算（AC-02, AC-05, DR-01, DR-04）
      const adminList = await app.orderCenter.orderService.listAdminOrders({
        tenantId,
        page: 1,
        pageSize: 20,
        createdFrom: new Date(Date.now() - 60_000),
        createdTo: new Date(Date.now() + 60_000),
      });
      const dupRow = adminList.items.find((o) => o.id === oDup.order.id);
      const normalRow = adminList.items.find((o) => o.id === o10.order.id);
      expect(dupRow?.hasDuplicatePaid).toBe(true);
      expect(normalRow?.hasDuplicatePaid).toBe(false);

      const emptyRangeList = await app.orderCenter.orderService.listMerchantOrders(ownerCtx, {
        page: 1,
        pageSize: 20,
        createdFrom: new Date('2020-01-01T00:00:00.000Z'),
        createdTo: new Date('2020-01-02T23:59:59.999Z'),
      });
      expect(emptyRangeList.pagination.total).toBe(0);

      const oZero = await app.orderCenter.orderService.createOrder(ownerCtx, {
        bizDomain: 'pg_int',
        bizType: 'CONCURRENT_10',
        subject: '0 元收银台直通测试',
        originalAmountMicros: 9_900_000,
        discountAmountMicros: 9_900_000,
        payableAmountMicros: 0,
        idempotencyKey: `pg_zero_${Date.now()}`,
      });
      // createOrder 若已自动结算则为 PAID；若仍 UNPAID，则 initiatePayment(ZERO_AMOUNT) 必须立即结算完成
      if (oZero.order.paymentStatus === 'UNPAID') {
        const paidZero = await app.orderCenter.orderService.initiatePayment(ownerCtx, {
          orderId: oZero.order.id,
          channelCode: 'ZERO_AMOUNT',
          idempotencyKey: `pg_zero_pay_${Date.now()}`,
        });
        expect(paidZero.order.paymentStatus).toBe('PAID');
        expect(paidZero.order.fulfillmentStatus).toBe('SUCCEEDED');
        expect(paidZero.transaction.status).toBe('SUCCEEDED');
      } else {
        expect(oZero.order.paymentStatus).toBe('PAID');
      }

      await app.close();
    });
  },
);
