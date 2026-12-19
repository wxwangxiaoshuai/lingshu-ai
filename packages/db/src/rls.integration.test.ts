import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  IdFactory,
  type OrderId,
  type PaymentTransactionId,
  type RefundOrderId,
  type StoreId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import {
  authRepository,
  createDbPool,
  TenantIsolationViolationError,
  creditAccounts,
  creditBuckets,
  creditHolds,
  creditLedger,
  creditLedgerAllocations,
  orders,
  paymentTransactions,
  refundOrders,
  stores,
  tenants,
  users,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from './index.js';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, type BatchWalkSerialLock } from '@lingshu/redis';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const rlsDbUrl = process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;

describe('PG16 多租户 RLS 硬隔离真库集成测试 (AC-12 & 994 AC-07)', () => {
  let handle: DbPoolHandle;
  let tenantA: TenantId;
  let tenantB: TenantId;
  let userA: UserId;
  let userB: UserId;
  let storeB: StoreId;
  let orderB: OrderId;
  let txB: PaymentTransactionId;
  let refundB: RefundOrderId;
  const mobileA = `139${String(Date.now()).slice(-8)}`;
  const mobileB = `138${String(Date.now()).slice(-8)}`;
  let serial: BatchWalkSerialLock;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ rls: true, redis: true });
    serial = await acquireBatchWalkSerialLock(testRedisUrl!);
    // 本套件专测 PG 底层 RLS 策略：有意执行不带 WHERE tenant_id 的裸查询，故将应用层运行时守卫设为 warn，
    // 并额外在末尾用例单独验证默认 enforce 模式的真库运行时熔断行为。
    handle = createDbPool({ connectionString: rlsDbUrl!, tenantGuardMode: 'warn' });
    await assertTestPing(await handle.ping(), 'PostgreSQL');
    const resA = await authRepository.registerMerchantAtomic(handle.db, {
      mobile: mobileA,
      passwordHash: 'scrypt$16384$8$1$00$00',
      companyName: 'RLS 隔离测试企业 A',
      displayName: '主理人 A',
      industry: 'retail',
    });
    const resB = await authRepository.registerMerchantAtomic(handle.db, {
      mobile: mobileB,
      passwordHash: 'scrypt$16384$8$1$00$00',
      companyName: 'RLS 隔离测试企业 B',
      displayName: '主理人 B',
      industry: 'local_food',
    });
    tenantA = resA.tenant.id as TenantId;
    tenantB = resB.tenant.id as TenantId;
    userA = resA.user.id as UserId;
    userB = resB.user.id as UserId;
    storeB = resB.store.id as StoreId;

    // 预置租户 A 与租户 B 的订单、交易与退款单数据用于 994 三表 FORCE RLS 隔离验证
    const expiresAt = new Date(Date.now() + 30 * 60_000);
    await withTenantTransaction(handle.db, tenantA, async (tx) => {
      const ordA = IdFactory.order();
      const payA = IdFactory.paymentTx();
      const rfdA = IdFactory.refundOrder();
      await tx.insert(orders).values({
        id: ordA,
        tenantId: tenantA,
        idempotencyKey: `rls_idem_${ordA}`,
        bizDomain: 'test_domain',
        bizType: 'RLS_TEST',
        subject: '租户 A 订单',
        originalAmountMicros: 100_000,
        discountAmountMicros: 0,
        payableAmountMicros: 100_000,
        expiresAt,
        createdBy: userA,
      });
      await tx.insert(paymentTransactions).values({
        id: payA,
        tenantId: tenantA,
        orderId: ordA,
        idempotencyKey: `rls_tx_${payA}`,
        channelCode: 'WECHAT_NATIVE',
        outTradeNo: payA,
        amountMicros: 100_000,
      });
      await tx.insert(refundOrders).values({
        id: rfdA,
        tenantId: tenantA,
        orderId: ordA,
        paymentTransactionId: payA,
        idempotencyKey: `rls_rfd_${rfdA}`,
        channelCode: 'WECHAT_NATIVE',
        outRefundNo: rfdA,
        amountMicros: 100_000,
        reason: 'RLS 测试退款 A',
        operatorUserId: userA,
      });
    });

    await withTenantTransaction(handle.db, tenantB, async (tx) => {
      orderB = IdFactory.order();
      txB = IdFactory.paymentTx();
      refundB = IdFactory.refundOrder();
      await tx.insert(orders).values({
        id: orderB,
        tenantId: tenantB,
        idempotencyKey: `rls_idem_${orderB}`,
        bizDomain: 'test_domain',
        bizType: 'RLS_TEST',
        subject: '租户 B 订单',
        originalAmountMicros: 200_000,
        discountAmountMicros: 0,
        payableAmountMicros: 200_000,
        expiresAt,
        createdBy: userB,
      });
      await tx.insert(paymentTransactions).values({
        id: txB,
        tenantId: tenantB,
        orderId: orderB,
        idempotencyKey: `rls_tx_${txB}`,
        channelCode: 'WECHAT_NATIVE',
        outTradeNo: txB,
        amountMicros: 200_000,
      });
      await tx.insert(refundOrders).values({
        id: refundB,
        tenantId: tenantB,
        orderId: orderB,
        paymentTransactionId: txB,
        idempotencyKey: `rls_rfd_${refundB}`,
        channelCode: 'WECHAT_NATIVE',
        outRefundNo: refundB,
        amountMicros: 200_000,
        reason: 'RLS 测试退款 B',
        operatorUserId: userB,
      });
    });
  });
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    try {
      if (!handle) return;
      await withPlatformAdminTransaction(handle.db, async (tx) => {
        await tx.delete(creditLedgerAllocations).where(eq(creditLedgerAllocations.tenantId, tenantA));
        await tx.delete(creditLedgerAllocations).where(eq(creditLedgerAllocations.tenantId, tenantB));
        await tx.delete(creditLedger).where(eq(creditLedger.tenantId, tenantA));
        await tx.delete(creditLedger).where(eq(creditLedger.tenantId, tenantB));
        await tx.delete(creditHolds).where(eq(creditHolds.tenantId, tenantA));
        await tx.delete(creditHolds).where(eq(creditHolds.tenantId, tenantB));
        await tx.delete(creditBuckets).where(eq(creditBuckets.tenantId, tenantA));
        await tx.delete(creditBuckets).where(eq(creditBuckets.tenantId, tenantB));
        await tx.delete(creditAccounts).where(eq(creditAccounts.tenantId, tenantA));
        await tx.delete(creditAccounts).where(eq(creditAccounts.tenantId, tenantB));
        await tx.delete(refundOrders).where(eq(refundOrders.tenantId, tenantA));
        await tx.delete(refundOrders).where(eq(refundOrders.tenantId, tenantB));
        await tx.delete(paymentTransactions).where(eq(paymentTransactions.tenantId, tenantA));
        await tx.delete(paymentTransactions).where(eq(paymentTransactions.tenantId, tenantB));
        await tx.delete(orders).where(eq(orders.tenantId, tenantA));
        await tx.delete(orders).where(eq(orders.tenantId, tenantB));
        await tx.delete(users).where(eq(users.tenantId, tenantA));
        await tx.delete(users).where(eq(users.tenantId, tenantB));
        await tx.delete(stores).where(eq(stores.tenantId, tenantA));
        await tx.delete(stores).where(eq(stores.tenantId, tenantB));
        await tx.delete(tenants).where(eq(tenants.id, tenantA));
        await tx.delete(tenants).where(eq(tenants.id, tenantB));
      });
      await handle.close();
    } finally {
      await serial?.release();
    }
  });

  it('当前数据库连接角色必须为 NOBYPASSRLS 非超级用户', async () => {
    const res = await handle.pool.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
      'SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
    );
    expect(res.rows[0]?.rolsuper).toBe(false);
    expect(res.rows[0]?.rolbypassrls).toBe(false);
  });

  it('租户 A 事务中不带 WHERE 裸查 tenants/stores/users 仅返回租户 A 数据', async () => {
    await withTenantTransaction(handle.db, tenantA, async (tx) => {
      const visibleTenants = await tx.select().from(tenants);
      const visibleStores = await tx.select().from(stores);
      const visibleUsers = await tx.select().from(users);

      expect(visibleTenants.every((t) => t.id === tenantA)).toBe(true);
      expect(visibleStores.every((s) => s.tenantId === tenantA)).toBe(true);
      expect(visibleUsers.every((u) => u.tenantId === tenantA)).toBe(true);
      expect(visibleTenants.some((t) => t.id === tenantB)).toBe(false);
    });
  });

  it('租户 A 事务中对租户 B 记录执行 UPDATE / DELETE 影响行数必须为 0', async () => {
    await withTenantTransaction(handle.db, tenantA, async (tx) => {
      const updated = await tx
        .update(stores)
        .set({ name: '非法篡改门店' })
        .where(eq(stores.id, storeB))
        .returning();
      expect(updated).toHaveLength(0);

      const deleted = await tx.delete(stores).where(eq(stores.id, storeB)).returning();
      expect(deleted).toHaveLength(0);
    });

    // 验证租户 B 门店完好无损
    await withTenantTransaction(handle.db, tenantB, async (tx) => {
      const row = await tx.select().from(stores).where(eq(stores.id, storeB));
      expect(row).toHaveLength(1);
      expect(row[0]?.name).toBe('RLS 隔离测试企业 B（总店）');
    });
  });

  it('租户 A 事务中尝试跨租户 INSERT 租户 B 的门店必须被 RLS WITH CHECK 拒绝', async () => {
    await expect(
      withTenantTransaction(handle.db, tenantA, async (tx) => {
        await tx.insert(stores).values({
          id: IdFactory.store(),
          tenantId: tenantB,
          name: '非法跨租户写入',
          status: 'ACTIVE',
        });
      }),
    ).rejects.toThrow();

    // 确认无残留脏行
    await withPlatformAdminTransaction(handle.db, async (tx) => {
      const check = await tx.execute(
        sql`SELECT count(*)::int AS cnt FROM stores WHERE tenant_id = ${tenantB} AND name = '非法跨租户写入'`,
      );
      expect(Number((check.rows[0] as { cnt?: number })?.cnt ?? 0)).toBe(0);
    });
  });

  it('租户 A 事务中对 orders / payment_transactions / refund_orders 裸查、越权写删与跨租户写入必须被 FORCE RLS 拦截', async () => {
    await withTenantTransaction(handle.db, tenantA, async (tx) => {
      const visibleOrders = await tx.select().from(orders);
      const visibleTxs = await tx.select().from(paymentTransactions);
      const visibleRefunds = await tx.select().from(refundOrders);

      expect(visibleOrders.every((r) => r.tenantId === tenantA)).toBe(true);
      expect(visibleTxs.every((r) => r.tenantId === tenantA)).toBe(true);
      expect(visibleRefunds.every((r) => r.tenantId === tenantA)).toBe(true);
      expect(visibleOrders.some((r) => r.id === orderB)).toBe(false);
      expect(visibleTxs.some((r) => r.id === txB)).toBe(false);
      expect(visibleRefunds.some((r) => r.id === refundB)).toBe(false);

      expect(
        await tx.update(orders).set({ subject: '篡改订单' }).where(eq(orders.id, orderB)).returning(),
      ).toHaveLength(0);
      expect(await tx.delete(orders).where(eq(orders.id, orderB)).returning()).toHaveLength(0);
      expect(
        await tx
          .update(paymentTransactions)
          .set({ failReason: '篡改交易' })
          .where(eq(paymentTransactions.id, txB))
          .returning(),
      ).toHaveLength(0);
      expect(
        await tx.delete(paymentTransactions).where(eq(paymentTransactions.id, txB)).returning(),
      ).toHaveLength(0);
      expect(
        await tx
          .update(refundOrders)
          .set({ reason: '篡改退款' })
          .where(eq(refundOrders.id, refundB))
          .returning(),
      ).toHaveLength(0);
      expect(await tx.delete(refundOrders).where(eq(refundOrders.id, refundB)).returning()).toHaveLength(0);
    });

    const badOrderId = IdFactory.order();
    await expect(
      withTenantTransaction(handle.db, tenantA, async (tx) => {
        await tx.insert(orders).values({
          id: badOrderId,
          tenantId: tenantB,
          idempotencyKey: `cross_${badOrderId}`,
          bizDomain: 'test_domain',
          bizType: 'RLS_TEST',
          subject: '越权订单',
          originalAmountMicros: 100_000,
          discountAmountMicros: 0,
          payableAmountMicros: 100_000,
          expiresAt: new Date(Date.now() + 60_000),
          createdBy: userA,
        });
      }),
    ).rejects.toThrow();

    const badTxId = IdFactory.paymentTx();
    await expect(
      withTenantTransaction(handle.db, tenantA, async (tx) => {
        await tx.insert(paymentTransactions).values({
          id: badTxId,
          tenantId: tenantB,
          orderId: orderB,
          idempotencyKey: `cross_${badTxId}`,
          channelCode: 'WECHAT_NATIVE',
          outTradeNo: badTxId,
          amountMicros: 100_000,
        });
      }),
    ).rejects.toThrow();

    const badRfdId = IdFactory.refundOrder();
    await expect(
      withTenantTransaction(handle.db, tenantA, async (tx) => {
        await tx.insert(refundOrders).values({
          id: badRfdId,
          tenantId: tenantB,
          orderId: orderB,
          paymentTransactionId: txB,
          idempotencyKey: `cross_${badRfdId}`,
          channelCode: 'WECHAT_NATIVE',
          outRefundNo: badRfdId,
          amountMicros: 100_000,
          reason: '越权退款',
          operatorUserId: userA,
        });
      }),
    ).rejects.toThrow();
  });

  it('租户 A 事务中对 995 积分中心五表裸查、越权写删与跨租户写入必须被 FORCE RLS 拦截', async () => {
    const bktB = IdFactory.bucket();
    const hldB = IdFactory.hold();
    const ldgB = IdFactory.ledger();
    const alcB = IdFactory.ledgerAllocation();

    await withTenantTransaction(handle.db, tenantB, async (tx) => {
      await tx.insert(creditAccounts).values({ tenantId: tenantB, totalRemainingPoints: 500 });
      await tx.insert(creditBuckets).values({
        id: bktB,
        tenantId: tenantB,
        bucketCategory: 'TOPUP',
        priority: 3,
        totalPoints: 500,
        remainingPoints: 500,
        sourceDomain: 'rls_test',
        sourceType: 'TOPUP',
        sourceRefId: 'ref_b',
      });
      await tx.insert(creditHolds).values({
        id: hldB,
        tenantId: tenantB,
        idempotencyKey: `rls_hld_${hldB}`,
        requestFingerprint: 'fp_b',
        meterKey: 'llm.test',
        estimatedPoints: 100,
        expiresAt: new Date(Date.now() + 60_000),
      });
      await tx.insert(creditLedger).values({
        id: ldgB,
        tenantId: tenantB,
        idempotencyKey: `rls_ldg_${ldgB}`,
        requestFingerprint: 'fp_b',
        entryType: 'GRANT',
        meterKey: 'credit.grant.test',
        deltaPoints: 500,
        balanceAfterPoints: 500,
      });
      await tx.insert(creditLedgerAllocations).values({
        id: alcB,
        tenantId: tenantB,
        ledgerId: ldgB,
        bucketId: bktB,
        deltaPoints: 500,
      });
    });

    await withTenantTransaction(handle.db, tenantA, async (tx) => {
      expect((await tx.select().from(creditAccounts)).some((r) => r.tenantId === tenantB)).toBe(false);
      expect((await tx.select().from(creditBuckets)).some((r) => r.id === bktB)).toBe(false);
      expect((await tx.select().from(creditHolds)).some((r) => r.id === hldB)).toBe(false);
      expect((await tx.select().from(creditLedger)).some((r) => r.id === ldgB)).toBe(false);
      expect((await tx.select().from(creditLedgerAllocations)).some((r) => r.id === alcB)).toBe(false);

      expect(
        await tx.update(creditAccounts).set({ status: 'FROZEN' }).where(eq(creditAccounts.tenantId, tenantB)).returning(),
      ).toHaveLength(0);
      expect(
        await tx.update(creditBuckets).set({ remainingPoints: 0 }).where(eq(creditBuckets.id, bktB)).returning(),
      ).toHaveLength(0);
      expect(await tx.delete(creditHolds).where(eq(creditHolds.id, hldB)).returning()).toHaveLength(0);
      expect(await tx.delete(creditLedger).where(eq(creditLedger.id, ldgB)).returning()).toHaveLength(0);
      expect(await tx.delete(creditLedgerAllocations).where(eq(creditLedgerAllocations.id, alcB)).returning()).toHaveLength(0);
    });

    await expect(
      withTenantTransaction(handle.db, tenantA, async (tx) => {
        await tx.insert(creditBuckets).values({
          id: IdFactory.bucket(),
          tenantId: tenantB,
          bucketCategory: 'GIFT',
          priority: 1,
          totalPoints: 10,
          remainingPoints: 10,
          sourceDomain: 'rls_test',
          sourceType: 'GIFT',
          sourceRefId: 'cross_b',
        });
      }),
    ).rejects.toThrow();
  });

  it('默认 enforce 模式下，租户事务漏写 WHERE tenant_id 在发送到真库前直接抛出 TenantIsolationViolationError 熔断', async () => {
    const enforceHandle = createDbPool(rlsDbUrl!);
    try {
      // 1. 漏写 WHERE tenant_id 直接熔断
      await expect(
        withTenantTransaction(enforceHandle.db, tenantA, async (tx) => {
          await tx.select().from(stores);
        }),
      ).rejects.toThrow(TenantIsolationViolationError);

      // 2. 显式带 WHERE tenant_id = tenantA 正常放行
      const rows = await withTenantTransaction(enforceHandle.db, tenantA, async (tx) =>
        tx.select().from(stores).where(eq(stores.tenantId, tenantA)),
      );
      expect(rows.length).toBeGreaterThanOrEqual(1);
    } finally {
      await enforceHandle.close();
    }
  });
});
