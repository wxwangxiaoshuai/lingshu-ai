import { randomUUID } from 'node:crypto';
import { serviceMonthBoundary } from '@lingshu/billing';
import { createRedisCreditGateAdapter } from '@lingshu/billing';
import {
  createCreditService,
  createPgCreditStore,
  type CreditService,
} from '@lingshu/core-domains/credit';
import {
  createPgSubscriptionStore,
  createPgTenantEntitlementPort,
  createPlanRefundHooks,
  createRefundPlanService,
  createSubscriptionLifecycleJobs,
  createTenantEntitlementSyncer,
  type RefundPlanService,
  type SubscriptionLifecycleJobs,
} from '@lingshu/core-domains/subscription';
import {
  createDbPool,
  creditRepository,
  subscriptionRepository,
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
  type SubscriptionId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { createSubscriptionOrderService } from './subscription-order.service.js';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, type BatchWalkSerialLock } from '../../../test/helpers/batch-walk-serial-lock.js';

const dbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const describeLive = describe;

describeLive('952 预约退款积分范围、受理暂停与渠道失败恢复（真机 PG + Redis）', () => {
  let pool: DbPoolHandle;
  let redis: RedisHandle;
  let creditService: CreditService;
  let plans: RefundPlanService;
  let jobs: SubscriptionLifecycleJobs;
  let hooks: ReturnType<typeof createPlanRefundHooks>;
  const tenants: TenantId[] = [];
  const logger = createLogger('test:refund-credit-scope', 'silent');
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
      refundService: { createRefund: async () => { throw new Error('恢复路径不应再派发退款'); } } as never,
    });
    jobs = createSubscriptionLifecycleJobs({
      subStore, creditService, creditQueryPort: { listExpiredBucketsBySourcePlatform: async () => [] } as never,
      entitlementSync, lock, logger,
    });
    hooks = createPlanRefundHooks({ subStore, refundPlanService: plans });
  });
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    if (!pool) return;
    const client = await pool.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      for (const tenantId of tenants) {
        await client.query(`DELETE FROM recovery_events WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM recovery_cases WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM credit_ledger_allocations WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM credit_ledger WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM credit_buckets WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM credit_holds WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM credit_accounts WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM subscription_credit_schedules WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM subscription_credit_carryovers WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM refund_orders WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM segment_events WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM segment_sources WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM refund_plans WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM subscription_segments WHERE tenant_id = $1`, [tenantId]);
        await client.query(`DELETE FROM subscriptions WHERE tenant_id = $1`, [tenantId]);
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

  async function seedYear(label: string) {
    const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
    const tenantId = `tn_rc952_${label}_${suffix}` as TenantId;
    const subId = `sub_rc952_${suffix}`;
    const orderId = `ord_rc952_${suffix}`;
    tenants.push(tenantId);
    const anchor = new Date(Date.now() - 20 * 86_400_000);
    const endAt = serviceMonthBoundary(anchor, 12);
    const client = await pool.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await client.query(`INSERT INTO tenants (id, name, status) VALUES ($1, $2, 'ACTIVE')`, [tenantId, `952积分_${label}`]);
      await client.query(
        `INSERT INTO subscriptions (
          id, tenant_id, plan_code, billing_cycle, status,
          current_period_start, current_period_end, has_ever_subscribed_formal
        ) VALUES ($1, $2, 'PRO', 'YEARLY', 'ACTIVE', $3, $4, true)`,
        [subId, tenantId, anchor.toISOString(), endAt.toISOString()],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    const ctx: TenantContext = {
      tenantId, userId: 'usr_admin_952' as UserId, role: 'platform_admin', traceId: IdFactory.trace(),
    };
    const segment = await withTenantTransaction(pool.db, tenantId, async (tx) => {
      const created = await segRepo.upsertSegment(tx, tenantId, {
        subscriptionId: subId, orderId, planCode: 'PRO', billingCycle: 'YEARLY',
        startAt: anchor, endAt, anchorAt: anchor, monthCount: 12, state: 'ACTIVE',
        paidMicros: 1_910_400_000, monthlyGrantPoints: 15_000,
      });
      await segRepo.upsertSegmentSource(tx, tenantId, {
        segmentId: created.id, paymentId: orderId, sourcePath: orderId,
        contributionMicros: 1_910_400_000, cashCapMicros: 1_910_400_000,
      });
      await segRepo.appendSegmentEvent(tx, tenantId, {
        segmentId: created.id, eventType: 'CREATED', prevRevision: 0, nextRevision: 1,
        sourceKey: `seed:${orderId}`, effectiveAt: anchor,
      });
      return created;
    });
    return { tenantId, subId, orderId, anchor, endAt, ctx, segment };
  }

  async function grant(
    ctx: TenantContext,
    orderId: string,
    sourceType: string,
    points: number,
    meta: Record<string, unknown>,
    key: string,
  ) {
    return creditService.grantCredits(ctx, {
      points, bucketCategory: 'SUBSCRIPTION', priority: 2, refundable: true, unitValueMicros: 0,
      expiresAt: new Date('2028-01-01T00:00:00.000Z'),
      sourceDomain: SUBSCRIPTION_BIZ_DOMAIN, sourceType, sourceRefId: orderId,
      idempotencyKey: key, meta,
    });
  }

  it('渠道成功只收回截止后积分和未用赠分，受理期间不发分也不许使用', async () => {
    const seeded = await seedYear('keep');
    const month3 = await grant(seeded.ctx, seeded.orderId, 'PLAN_MONTHLY_GRANT', 4_000, { periodIndex: 3 }, `m3:${seeded.orderId}`);
    await grant(seeded.ctx, seeded.orderId, 'PLAN_MONTHLY_CARRYOVER', 500, {
      isCarryover: true, sourceBucketId: month3.bucketId,
    }, `m3c:${seeded.orderId}`);
    await grant(seeded.ctx, seeded.orderId, 'PLAN_YEARLY_BONUS', 8_000, {}, `bonus:${seeded.orderId}`);
    await grant(seeded.ctx, seeded.orderId, 'PLAN_MONTHLY_GRANT', 15_000, { periodIndex: 4 }, `m4:${seeded.orderId}`);
    await grant(seeded.ctx, 'ord_new_purchase', 'TOPUP', 100, {}, `topup:${seeded.orderId}`);
    const cutoff = serviceMonthBoundary(seeded.anchor, 3);
    await withTenantTransaction(pool.db, seeded.tenantId, (tx) => subscriptionRepository.insertCreditSchedulesIdempotent(tx, seeded.tenantId, [
      { subscriptionId: seeded.subId as SubscriptionId, sourceOrderId: seeded.orderId, periodIndex: 2, grantType: 'MONTHLY_GRANT', grantPoints: 15_000, scheduledAt: serviceMonthBoundary(seeded.anchor, 1), bucketExpiresAt: cutoff, idempotencyKey: `sched2:${seeded.orderId}` },
      { subscriptionId: seeded.subId as SubscriptionId, sourceOrderId: seeded.orderId, periodIndex: 4, grantType: 'MONTHLY_GRANT', grantPoints: 15_000, scheduledAt: cutoff, bucketExpiresAt: serviceMonthBoundary(seeded.anchor, 4), idempotencyKey: `sched4:${seeded.orderId}` },
      { subscriptionId: seeded.subId as SubscriptionId, sourceOrderId: seeded.orderId, periodIndex: 0, grantType: 'YEARLY_BONUS', grantPoints: 8_000, scheduledAt: seeded.anchor, bucketExpiresAt: seeded.endAt, idempotencyKey: `schedb:${seeded.orderId}` },
    ]));

    const plan = await plans.createScheduledRefundPlan(seeded.ctx, {
      tenantId: seeded.tenantId, orderId: seeded.orderId as OrderId, targetSegmentIds: [seeded.segment.id],
      cutoffMonthIndex: 3, floorMicros: '100000000', reason: '第3月末', idempotencyKey: `idem_${seeded.orderId}`,
    });
    const replayed = await plans.replayScheduledRefundPlan(seeded.tenantId, plan.id, new Date(cutoff.getTime() + 3_600_000));
    expect(replayed.status).toBe('ACCEPTED');

    const grantRun = await jobs.runMonthlyGrantJob({ now: new Date(cutoff.getTime() + 3_600_000), tenantIds: [seeded.tenantId] });
    expect(grantRun.skipped).toBe(false);
    expect(grantRun.grantedCount).toBe(0);
    await expect(creditService.consumeDirect(seeded.ctx, {
      points: 200, meterKey: 'llm.chat', costCnyMicros: 0, idempotencyKey: `use:${seeded.orderId}`,
    })).rejects.toMatchObject({ code: 'SUBSCRIPTION_REFUND_BLOCKED' });
    const other = await creditService.consumeDirect(seeded.ctx, {
      points: 40, meterKey: 'llm.chat', costCnyMicros: 0, idempotencyKey: `use-new:${seeded.orderId}`,
    });
    expect(other.consumedPoints).toBe(40);

    const client = await pool.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await client.query(
        `INSERT INTO refund_orders (
          id, tenant_id, order_id, payment_transaction_id, idempotency_key, channel_code,
          out_refund_no, amount_micros, status, refund_plan_id, reason, operator_user_id
        ) VALUES ($1, $2, $3, $4, $5, 'MOCK', $6, 1000, 'SUCCEEDED', $7, '渠道成功', 'usr_admin_952')`,
        [`rfd_${seeded.orderId}`, seeded.tenantId, seeded.orderId, `ptx_${seeded.orderId}`, `idem_ok_${seeded.orderId}`, `out_ok_${seeded.orderId}`, plan.id],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    const settled = await withTenantTransaction(pool.db, seeded.tenantId, (tx) => hooks.onOrderRefunded!({
      tx, traceId: IdFactory.trace(),
      order: { id: seeded.orderId, tenantId: seeded.tenantId } as never,
      refund: { id: `rfd_${seeded.orderId}`, refundPlanId: plan.id, refundedAt: cutoff } as never,
    }));
    if (settled && 'afterCommit' in settled && settled.afterCommit) await settled.afterCommit();

    const buckets = await withTenantTransaction(pool.db, seeded.tenantId, (tx) =>
      creditRepository.findBucketsBySource(tx, seeded.tenantId, SUBSCRIPTION_BIZ_DOMAIN, seeded.orderId));
    const left = (sourceType: string, period?: number) => buckets
      .filter((bucket) => bucket.sourceType === sourceType && (period === undefined || bucket.meta.periodIndex === period))
      .reduce((sum, bucket) => sum + bucket.remainingPoints, 0);
    expect(left('PLAN_MONTHLY_GRANT', 3)).toBe(4_000);
    expect(buckets.find((bucket) => bucket.meta.sourceBucketId === month3.bucketId)?.remainingPoints).toBe(500);
    expect(left('PLAN_MONTHLY_GRANT', 4)).toBe(0);
    expect(left('PLAN_YEARLY_BONUS')).toBe(0);
    const schedules = await withTenantTransaction(pool.db, seeded.tenantId, (tx) =>
      subscriptionRepository.listCreditSchedules(tx, seeded.tenantId, seeded.subId as SubscriptionId, 20));
    expect(schedules.find((item) => item.periodIndex === 2)?.status).toBe('PENDING');
    expect(schedules.find((item) => item.periodIndex === 4)?.status).toBe('CANCELLED');
    expect(schedules.find((item) => item.grantType === 'YEARLY_BONUS')?.status).toBe('CANCELLED');
  });

  it('渠道失败顺延订阅终点并只补发一次，钩子未落地时补派仍能恢复', async () => {
    const seeded = await seedYear('fail');
    const cutoff = serviceMonthBoundary(seeded.anchor, 3);
    await withTenantTransaction(pool.db, seeded.tenantId, (tx) => subscriptionRepository.insertCreditSchedulesIdempotent(tx, seeded.tenantId, [
      { subscriptionId: seeded.subId as SubscriptionId, sourceOrderId: seeded.orderId, periodIndex: 4, grantType: 'MONTHLY_GRANT', grantPoints: 1_500, scheduledAt: new Date(Date.now() - 3_600_000), bucketExpiresAt: new Date('2028-01-01T00:00:00.000Z'), idempotencyKey: `due:${seeded.orderId}` },
    ]));
    const plan = await plans.createScheduledRefundPlan(seeded.ctx, {
      tenantId: seeded.tenantId, orderId: seeded.orderId as OrderId, targetSegmentIds: [seeded.segment.id],
      cutoffMonthIndex: 3, floorMicros: '100000000', reason: '失败恢复', idempotencyKey: `idem_fail_${seeded.orderId}`,
    });
    const replayed = await plans.replayScheduledRefundPlan(seeded.tenantId, plan.id, new Date(cutoff.getTime() + 3_600_000));
    expect(replayed.status).toBe('ACCEPTED');
    const pausedGrant = await jobs.runMonthlyGrantJob({ now: new Date(), tenantIds: [seeded.tenantId] });
    expect(pausedGrant.skipped).toBe(false);
    expect(pausedGrant.grantedCount).toBe(0);

    const client = await pool.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await client.query(`UPDATE subscription_segments SET paused_at = clock_timestamp() - interval '2 hours' WHERE tenant_id = $1`, [seeded.tenantId]);
      await client.query(
        `INSERT INTO refund_orders (
          id, tenant_id, order_id, payment_transaction_id, idempotency_key, channel_code,
          out_refund_no, amount_micros, status, refund_plan_id, reason, operator_user_id
        ) VALUES ($1, $2, $3, $4, $5, 'MOCK', $6, 1000, 'FAILED', $7, '渠道失败', 'usr_admin_952')`,
        [`rfd_${seeded.orderId}`, seeded.tenantId, seeded.orderId, `ptx_${seeded.orderId}`, `idem_rfd_${seeded.orderId}`, `out_${seeded.orderId}`, plan.id],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    const before = await withTenantTransaction(pool.db, seeded.tenantId, async (tx) => ({
      segmentEnd: (await segRepo.listSegmentsByTenant(tx, seeded.tenantId))[0]!.endAt.getTime(),
      periodEnd: (await subscriptionRepository.findByTenant(tx, seeded.tenantId))!.currentPeriodEnd.getTime(),
    }));
    expect(await plans.dispatchAcceptedPlan(seeded.tenantId, plan.id)).toBe(0);
    const after = await withTenantTransaction(pool.db, seeded.tenantId, async (tx) => {
      const segment = (await segRepo.listSegmentsByTenant(tx, seeded.tenantId))[0]!;
      const sub = (await subscriptionRepository.findByTenant(tx, seeded.tenantId))!;
      const schedules = await subscriptionRepository.listCreditSchedules(tx, seeded.tenantId, seeded.subId as SubscriptionId, 10);
      const buckets = await creditRepository.findBucketsBySource(tx, seeded.tenantId, SUBSCRIPTION_BIZ_DOMAIN, seeded.orderId);
      return { state: segment.state, segmentEnd: segment.endAt.getTime(), periodEnd: sub.currentPeriodEnd.getTime(), schedules, points: buckets.reduce((sum, bucket) => sum + bucket.remainingPoints, 0) };
    });
    const twoHours = 2 * 3_600_000;
    expect(after.state).toBe('ACTIVE');
    expect(after.segmentEnd - before.segmentEnd).toBeGreaterThan(twoHours - 15_000);
    expect(after.segmentEnd - before.segmentEnd).toBeLessThan(twoHours + 15_000);
    expect(after.periodEnd - before.periodEnd).toBe(after.segmentEnd - before.segmentEnd);
    expect(after.schedules[0]?.status).toBe('GRANTED');
    expect(after.points).toBe(1_500);
    expect(await plans.dispatchAcceptedPlan(seeded.tenantId, plan.id)).toBe(0);
    expect((await jobs.runMonthlyGrantJob({ now: new Date(), tenantIds: [seeded.tenantId] })).grantedCount).toBe(0);
    const again = await withTenantTransaction(pool.db, seeded.tenantId, (tx) =>
      creditRepository.findBucketsBySource(tx, seeded.tenantId, SUBSCRIPTION_BIZ_DOMAIN, seeded.orderId));
    expect(again.reduce((sum, bucket) => sum + bucket.remainingPoints, 0)).toBe(1_500);
  });

  it('暂停期间拒绝升级与续费；立即退款失败顺延订阅终点、积分有效期与未到期计划并只补发一次', async () => {
    const seeded = await seedYear('imm');
    const subStore = createPgSubscriptionStore(pool.db);
    const orderService = createSubscriptionOrderService({
      subStore,
      catalogService: {} as never,
      orderService: {} as never,
      orderQueryPort: {} as never,
      tenantEntitlementPort: {} as never,
      entitlementSync: {} as never,
    });
    const activeExp = new Date('2028-06-01T00:00:00.000Z');
    const otherExp = new Date('2028-07-01T00:00:00.000Z');
    const dueSchedAt = new Date(Date.now() - 3_600_000);
    const futureSchedAt = new Date(Date.now() + 30 * 86_400_000);
    const futureBucketExp = new Date('2028-08-01T00:00:00.000Z');
    await creditService.grantCredits(seeded.ctx, {
      points: 2_000, bucketCategory: 'SUBSCRIPTION', priority: 2, refundable: true, unitValueMicros: 0,
      expiresAt: activeExp, sourceDomain: SUBSCRIPTION_BIZ_DOMAIN, sourceType: 'PLAN_MONTHLY_GRANT',
      sourceRefId: seeded.orderId, idempotencyKey: `imm_b:${seeded.orderId}`, meta: { periodIndex: 1 },
    });
    await creditService.grantCredits(seeded.ctx, {
      points: 300, bucketCategory: 'SUBSCRIPTION', priority: 2, refundable: true, unitValueMicros: 0,
      expiresAt: otherExp, sourceDomain: SUBSCRIPTION_BIZ_DOMAIN, sourceType: 'PLAN_MONTHLY_GRANT',
      sourceRefId: 'ord_unrelated_952', idempotencyKey: `imm_u:${seeded.orderId}`, meta: { periodIndex: 1 },
    });
    await withTenantTransaction(pool.db, seeded.tenantId, (tx) => subscriptionRepository.insertCreditSchedulesIdempotent(tx, seeded.tenantId, [
      { subscriptionId: seeded.subId as SubscriptionId, sourceOrderId: seeded.orderId, periodIndex: 2, grantType: 'MONTHLY_GRANT', grantPoints: 1_200, scheduledAt: dueSchedAt, bucketExpiresAt: activeExp, idempotencyKey: `imm_due:${seeded.orderId}` },
      { subscriptionId: seeded.subId as SubscriptionId, sourceOrderId: seeded.orderId, periodIndex: 3, grantType: 'MONTHLY_GRANT', grantPoints: 1_200, scheduledAt: futureSchedAt, bucketExpiresAt: futureBucketExp, idempotencyKey: `imm_fut:${seeded.orderId}` },
    ]));

    // 立即退款受理暂停服务段
    await withTenantTransaction(pool.db, seeded.tenantId, async (tx) => {
      await plans.pauseOrderSegmentsInTx(tx, seeded.tenantId, seeded.orderId, `pause:imm:${seeded.orderId}`, await segRepo.clock(tx));
    });
    // P1-1：暂停期间升级和续费必须被拦截
    await expect(orderService.previewUpgrade(seeded.ctx, { targetSkuCode: 'PLAN_FLAGSHIP' }))
      .rejects.toMatchObject({ code: 'SUBSCRIPTION_REFUND_BLOCKED' });
    await expect(orderService.previewRenewal(seeded.ctx, {}))
      .rejects.toMatchObject({ code: 'SUBSCRIPTION_REFUND_BLOCKED' });

    // 模拟暂停 2 小时后渠道失败
    const client = await pool.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await client.query(`UPDATE subscription_segments SET paused_at = clock_timestamp() - interval '2 hours' WHERE tenant_id = $1`, [seeded.tenantId]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    const before = await withTenantTransaction(pool.db, seeded.tenantId, async (tx) => ({
      periodEnd: (await subscriptionRepository.findByTenant(tx, seeded.tenantId))!.currentPeriodEnd.getTime(),
    }));
    const afterCommit = await withTenantTransaction(pool.db, seeded.tenantId, async (tx) =>
      plans.recoverOrderPauseInTx(tx, seeded.tenantId, seeded.orderId, `resume:imm:${seeded.orderId}`, await segRepo.clock(tx)),
    );
    await afterCommit();

    const after = await withTenantTransaction(pool.db, seeded.tenantId, async (tx) => {
      const seg = (await segRepo.listSegmentsByTenant(tx, seeded.tenantId))[0]!;
      const sub = (await subscriptionRepository.findByTenant(tx, seeded.tenantId))!;
      const ownBuckets = await creditRepository.findBucketsBySource(tx, seeded.tenantId, SUBSCRIPTION_BIZ_DOMAIN, seeded.orderId);
      const otherBuckets = await creditRepository.findBucketsBySource(tx, seeded.tenantId, SUBSCRIPTION_BIZ_DOMAIN, 'ord_unrelated_952');
      const schedules = await subscriptionRepository.listCreditSchedules(tx, seeded.tenantId, seeded.subId as SubscriptionId, 10);
      return { seg, sub, ownBuckets, otherBuckets, schedules };
    });
    const twoHours = 2 * 3_600_000;
    const delta = after.sub.currentPeriodEnd.getTime() - before.periodEnd;
    expect(after.seg.state).toBe('ACTIVE');
    expect(delta).toBeGreaterThan(twoHours - 15_000);
    expect(delta).toBeLessThan(twoHours + 15_000);
    // 已有积分桶顺延约 2 小时，无关订单积分桶不动
    const origBucket = after.ownBuckets.find((b) => b.meta.periodIndex === 1)!;
    expect(origBucket.expiresAt!.getTime() - activeExp.getTime()).toBe(delta);
    expect(after.otherBuckets[0]!.expiresAt!.getTime()).toBe(otherExp.getTime());
    // 到期计划补发一次且新桶也带顺延后的有效期；未来计划的 scheduledAt 与 bucketExpiresAt 同步顺延
    const dueSched = after.schedules.find((s) => s.periodIndex === 2)!;
    const futSched = after.schedules.find((s) => s.periodIndex === 3)!;
    expect(dueSched.status).toBe('GRANTED');
    expect(futSched.status).toBe('PENDING');
    expect(futSched.scheduledAt.getTime() - futureSchedAt.getTime()).toBe(delta);
    expect(futSched.bucketExpiresAt.getTime() - futureBucketExp.getTime()).toBe(delta);
    expect(after.ownBuckets.reduce((s, b) => s + b.remainingPoints, 0)).toBe(3_200);
  });
});
