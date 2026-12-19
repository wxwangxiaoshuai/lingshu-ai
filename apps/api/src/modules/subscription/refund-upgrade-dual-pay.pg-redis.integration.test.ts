import { randomUUID } from 'node:crypto';
import { createRedisCreditGateAdapter, serviceMonthBoundary } from '@lingshu/billing';
import { createCreditService, createPgCreditStore, type CreditService } from '@lingshu/core-domains/credit';
import {
  createOrderFulfillmentRegistry,
  createPgOrderStore,
  createRefundService,
  type RefundService,
} from '@lingshu/core-domains/order';
import {
  createPgSubscriptionStore,
  createPgTenantEntitlementPort,
  createPlanRefundHooks,
  createRefundPlanService,
  createTenantEntitlementSyncer,
  type RefundPlanService,
} from '@lingshu/core-domains/subscription';
import {
  createDbPool,
  creditRepository,
  subscriptionSegmentRepository as segRepo,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  SUBSCRIPTION_BIZ_DOMAIN,
  type OrderId,
  type RefundOrderId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, type BatchWalkSerialLock } from '../../../test/helpers/batch-walk-serial-lock.js';

const dbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const describeLive = describe;

describeLive('952 升档双支付预约退款（真机 PG + Redis）', () => {
  let pool: DbPoolHandle;
  let redis: RedisHandle;
  let creditService: CreditService;
  let plans: RefundPlanService;
  let refunds: RefundService;
  const outcomes = new Map<string, {
    outRefundNo: string; providerRefundId: string; refundAmountMicros: number;
    status: 'SUCCEEDED' | 'FAILED'; refundedAt?: Date; failReason?: string;
  }>();
  const dispatchCalls: string[] = [];
  const tenants: TenantId[] = [];
  const logger = createLogger('test:refund-upgrade-dual', 'silent');
  let serial: BatchWalkSerialLock;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    serial = await acquireBatchWalkSerialLock(redisUrl!);
    pool = createDbPool({ connectionString: dbUrl!, logger });
    await assertTestPing(await pool.ping(), 'PostgreSQL');
    redis = createRedisClient({ url: redisUrl!, purpose: 'general', logger });
    await assertTestPing(await redis.ping(), 'Redis');
    const lock = createRedisLock(redis.client, logger);
    const subStore = createPgSubscriptionStore(pool.db);
    const entitlementSync = createTenantEntitlementSyncer({
      subStore,
      tenantEntitlementPort: createPgTenantEntitlementPort(pool.db),
    });
    creditService = createCreditService({
      store: createPgCreditStore(pool.db),
      gate: createRedisCreditGateAdapter(redis.client),
      lock,
      logger,
      config: {
        redisAvailTtlSeconds: 3600,
        maxActiveHoldsPerTenant: 20,
        maxSingleHoldPoints: 100_000,
        lowBalanceThresholdPoints: 10,
      },
    });
    plans = createRefundPlanService({
      db: pool.db, subStore, entitlementSync, logger, creditService,
      refundService: {
        createRefund: async (_ctx: unknown, input: { orderId: string }) => {
          dispatchCalls.push(input.orderId);
          return {};
        },
      } as never,
    });
    const hooks = createPlanRefundHooks({ subStore, refundPlanService: plans });
    const registry = createOrderFulfillmentRegistry();
    const handler = {
      onOrderPaid: async () => undefined,
      onOrderRefunded: hooks.onOrderRefunded,
      onOrderRefundFailed: hooks.onOrderRefundFailed,
    };
    registry.register(SUBSCRIPTION_BIZ_DOMAIN, 'PLAN_PURCHASE', handler);
    registry.register(SUBSCRIPTION_BIZ_DOMAIN, 'PLAN_UPGRADE', handler);
    refunds = createRefundService({
      orderStore: createPgOrderStore(pool.db),
      channelRegistry: {
        getByCode: () => ({
          queryRefund: async (input: { outRefundNo: string }) => {
            const found = outcomes.get(input.outRefundNo);
            if (!found) throw new Error(`未准备渠道结果 ${input.outRefundNo}`);
            return found;
          },
        }),
      } as never,
      fulfillmentRegistry: registry,
      lock,
      logger,
    });
  });
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    if (!pool) return;
    const client = await pool.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      const tables = [
        'recovery_events', 'recovery_cases',
        'credit_ledger_allocations', 'credit_ledger', 'credit_buckets', 'credit_holds', 'credit_accounts',
        'subscription_credit_schedules', 'audit_logs', 'refund_orders', 'payment_transactions', 'orders',
        'segment_events', 'segment_sources', 'refund_plans', 'subscription_segments', 'subscriptions',
      ];
      for (const tenantId of tenants) {
        for (const table of tables) await client.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
        await redis.client.del(RedisKeys.creditAvail(tenantId));
      }
      await client.query('COMMIT');
    } finally {
      client.release();
      await serial?.release();
      await redis.close();
      await pool.close();
    }
  });

  async function withAdmin(run: (query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>) => Promise<unknown>) {
    const client = await pool.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await run((sql, params) => client.query(sql, params));
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function seedUpgrade(label: string) {
    const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
    const tenantId = `tn_up952_${label}_${suffix}` as TenantId;
    const parentId = `ord_up_p_${suffix}`;
    const childId = `ord_up_c_${suffix}`;
    const subId = `sub_up952_${suffix}`;
    tenants.push(tenantId);
    const anchor = new Date(Date.now() - 20 * 86_400_000);
    const endAt = serviceMonthBoundary(anchor, 12);
    await withAdmin(async (query) => {
      await query(`INSERT INTO tenants (id, name, status) VALUES ($1, $2, 'ACTIVE')`, [tenantId, `952升档_${label}`]);
      await query(
        `INSERT INTO subscriptions (
          id, tenant_id, plan_code, billing_cycle, status,
          current_period_start, current_period_end, has_ever_subscribed_formal
        ) VALUES ($1, $2, 'PRO', 'YEARLY', 'ACTIVE', $3, $4, true)`,
        [subId, tenantId, anchor.toISOString(), endAt.toISOString()],
      );
    });
    const ctx: TenantContext = {
      tenantId, userId: 'usr_admin_952' as UserId, role: 'platform_admin', traceId: IdFactory.trace(),
    };
    const segment = await withTenantTransaction(pool.db, tenantId, async (tx) => {
      const created = await segRepo.upsertSegment(tx, tenantId, {
        subscriptionId: subId, orderId: childId, planCode: 'PRO', billingCycle: 'YEARLY',
        startAt: anchor, endAt, anchorAt: anchor, monthCount: 12, state: 'ACTIVE',
        paidMicros: 2_000_000_000, monthlyGrantPoints: 15_000,
      });
      await segRepo.upsertSegmentSource(tx, tenantId, {
        segmentId: created.id, paymentId: childId, sourcePath: childId,
        contributionMicros: 500_000_000, cashCapMicros: 500_000_000,
      });
      await segRepo.upsertSegmentSource(tx, tenantId, {
        segmentId: created.id, paymentId: parentId, sourcePath: `${parentId}>${childId}`,
        contributionMicros: 1_500_000_000, cashCapMicros: 1_500_000_000, creditBatchRef: parentId,
      });
      await segRepo.appendSegmentEvent(tx, tenantId, {
        segmentId: created.id, eventType: 'CREATED', prevRevision: 0, nextRevision: 1,
        sourceKey: `seed:${childId}`, effectiveAt: anchor,
      });
      return created;
    });
    const grants = [
      ['PLAN_MONTHLY_GRANT', 4_000, { periodIndex: 3 }, `m3:${childId}`],
      ['PLAN_MONTHLY_GRANT', 15_000, { periodIndex: 4 }, `m4:${childId}`],
      ['PLAN_YEARLY_BONUS', 8_000, {}, `bonus:${childId}`],
    ] as const;
    for (const [sourceType, points, meta, key] of grants) {
      await creditService.grantCredits(ctx, {
        points, bucketCategory: 'SUBSCRIPTION', priority: 2, refundable: true, unitValueMicros: 0,
        expiresAt: new Date('2028-01-01T00:00:00.000Z'), sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
        sourceType, sourceRefId: childId, idempotencyKey: key, meta,
      });
    }
    const cutoff = serviceMonthBoundary(anchor, 3);
    const plan = await plans.createScheduledRefundPlan(ctx, {
      tenantId, orderId: childId as OrderId, targetSegmentIds: [segment.id],
      cutoffMonthIndex: 3, floorMicros: '100000000', reason: '升档双支付', idempotencyKey: `idem_${childId}`,
    });
    const replayed = await plans.replayScheduledRefundPlan(tenantId, plan.id, new Date(cutoff.getTime() + 3_600_000));
    const amountOf = (paymentId: string) => Number(replayed.allocations.find((item) => item.paymentId === paymentId)?.amountMicros ?? 0);
    expect(replayed.status).toBe('ACCEPTED');
    expect(amountOf(parentId)).toBeGreaterThan(0);
    expect(amountOf(childId)).toBeGreaterThan(0);
    await insertPayment(tenantId, parentId, 'PLAN_PURCHASE', 1_500_000_000);
    await insertPayment(tenantId, childId, 'PLAN_UPGRADE', 500_000_000);
    const childRefundId = `rfd_c_${suffix}`;
    const parentRefundId = `rfd_p_${suffix}`;
    await insertPendingRefund(tenantId, childRefundId, childId, plan.id, amountOf(childId));
    await insertPendingRefund(tenantId, parentRefundId, parentId, plan.id, amountOf(parentId));
    return { tenantId, ctx, childId, parentId, childRefundId, parentRefundId, planId: plan.id };
  }

  async function insertPayment(tenantId: string, orderId: string, bizType: string, amount: number) {
    await withAdmin(async (query) => {
      await query(
        `INSERT INTO orders (
          id, tenant_id, idempotency_key, biz_domain, biz_type, subject,
          original_amount_micros, payable_amount_micros, payment_status, fulfillment_status,
          paid_tx_id, expires_at, paid_at, created_by
        ) VALUES ($1,$2,$3,'subscription',$4,'升档双支付',$5,$5,'PAID','SUCCEEDED',$6, now() + interval '1 day', now(), 'usr_admin_952')`,
        [orderId, tenantId, `idem_${orderId}`, bizType, amount, `ptx_${orderId}`],
      );
      await query(
        `INSERT INTO payment_transactions (
          id, tenant_id, order_id, idempotency_key, channel_code, out_trade_no, amount_micros, status
        ) VALUES ($1,$2,$3,$4,'MOCK',$5,$6,'SUCCEEDED')`,
        [`ptx_${orderId}`, tenantId, orderId, `idem_tx_${orderId}`, `trade_${orderId}`, amount],
      );
    });
  }

  async function insertPendingRefund(tenantId: string, refundId: string, orderId: string, planId: string, amount: number) {
    await withAdmin((query) => query(
      `INSERT INTO refund_orders (
        id, tenant_id, order_id, payment_transaction_id, idempotency_key, channel_code,
        out_refund_no, amount_micros, status, refund_plan_id, dispatch_state, reason, operator_user_id
      ) VALUES ($1,$2,$3,$4,$5,'MOCK',$6,$7,'PENDING',$8,'SENT','升档双支付','usr_admin_952')`,
      [refundId, tenantId, orderId, `ptx_${orderId}`, `idem_${refundId}`, `out_${refundId}`, amount, planId],
    ));
  }

  async function sync(ctx: TenantContext, orderId: string, refundId: string, status: 'SUCCEEDED' | 'FAILED') {
    const found = await readRefund(ctx.tenantId, refundId);
    const outRefundNo = `out_${refundId}`;
    outcomes.set(outRefundNo, {
      outRefundNo,
      providerRefundId: `prv_${refundId}`,
      refundAmountMicros: found.amount,
      status,
      ...(status === 'FAILED' ? { failReason: '渠道失败' } : { refundedAt: new Date() }),
    });
    await refunds.syncRefundStatus(ctx, orderId as OrderId, refundId as RefundOrderId);
  }

  async function readRefund(tenantId: TenantId, refundId: string) {
    let status = '';
    let amount = 0;
    await withAdmin(async (query) => {
      const res = await query(`SELECT status, amount_micros FROM refund_orders WHERE tenant_id = $1 AND id = $2`, [tenantId, refundId]);
      status = String(res.rows[0]?.status);
      amount = Number(res.rows[0]?.amount_micros);
    });
    return { status, amount };
  }

  async function view(tenantId: TenantId, planId: string, childId: string) {
    const plan = await plans.getRefundPlan(tenantId, planId);
    return withTenantTransaction(pool.db, tenantId, async (tx) => {
      const segment = (await segRepo.listSegmentsByTenant(tx, tenantId))[0]!;
      const buckets = await creditRepository.findBucketsBySource(tx, tenantId, SUBSCRIPTION_BIZ_DOMAIN, childId);
      const left = (sourceType: string, period?: number) => buckets
        .filter((bucket) => bucket.sourceType === sourceType && (period === undefined || bucket.meta.periodIndex === period))
        .reduce((sum, bucket) => sum + bucket.remainingPoints, 0);
      return { status: plan.status, state: segment.state, month3: left('PLAN_MONTHLY_GRANT', 3), month4: left('PLAN_MONTHLY_GRANT', 4), bonus: left('PLAN_YEARLY_BONUS') };
    });
  }

  it('两笔都成功后才按服务段回收截止后积分并撤段，父支付回调不把计划留在暂停', async () => {
    const seeded = await seedUpgrade('both');
    await sync(seeded.ctx, seeded.childId, seeded.childRefundId, 'SUCCEEDED');
    const midway = await view(seeded.tenantId, seeded.planId, seeded.childId);
    expect(midway).toMatchObject({ status: 'ACCEPTED', state: 'PAUSED', month3: 4_000, month4: 15_000, bonus: 8_000 });

    await sync(seeded.ctx, seeded.parentId, seeded.parentRefundId, 'SUCCEEDED');
    const done = await view(seeded.tenantId, seeded.planId, seeded.childId);
    expect(done).toMatchObject({ status: 'SETTLED', state: 'REVOKED', month3: 4_000, month4: 0, bonus: 0 });
    expect((await readRefund(seeded.tenantId, seeded.parentRefundId)).status).toBe('SUCCEEDED');
    expect((await readRefund(seeded.tenantId, seeded.childRefundId)).status).toBe('SUCCEEDED');
  });

  it('已有一笔成功后再失败时保留已退款，服务不自动恢复，也不再派发未退的一笔', async () => {
    const seeded = await seedUpgrade('fail');
    await sync(seeded.ctx, seeded.childId, seeded.childRefundId, 'SUCCEEDED');
    const before = dispatchCalls.length;
    await sync(seeded.ctx, seeded.parentId, seeded.parentRefundId, 'FAILED');
    const after = await view(seeded.tenantId, seeded.planId, seeded.childId);
    expect(after).toMatchObject({ status: 'MANUAL_REVIEW', state: 'PAUSED', month3: 4_000, month4: 15_000, bonus: 8_000 });
    expect((await readRefund(seeded.tenantId, seeded.childRefundId)).status).toBe('SUCCEEDED');
    expect((await readRefund(seeded.tenantId, seeded.parentRefundId)).status).toBe('FAILED');
    expect(await plans.dispatchAcceptedPlan(seeded.tenantId, seeded.planId)).toBe(0);
    expect(dispatchCalls.length).toBe(before);
    // 核对转人工后立即登记异常案件与待通知事件（AC-34 / AC-51）
    await withAdmin(async (query) => {
      const casesRes = await query(
        `SELECT kind, status, object_id FROM recovery_cases WHERE tenant_id = $1 AND object_id = $2`,
        [seeded.tenantId, seeded.planId],
      );
      expect(casesRes.rows).toEqual([
        { kind: 'REFUND_PLAN_MANUAL_REVIEW', status: 'OPEN', object_id: seeded.planId },
      ]);
      const eventsRes = await query(
        `SELECT action, notify_pending FROM recovery_events WHERE tenant_id = $1`,
        [seeded.tenantId],
      );
      expect(eventsRes.rows.some((r) => r.action === 'DISCOVER' && r.notify_pending === true)).toBe(true);
    });
  });
});
