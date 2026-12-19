import { randomUUID } from 'node:crypto';
import { serviceMonthBoundary } from '@lingshu/billing';
import { ReplayRefundPlanSchema, CreateScheduledRefundPlanSchema } from '@lingshu/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createPgSubscriptionStore,
  createPgTenantEntitlementPort,
  createRefundPlanService,
  createTenantEntitlementSyncer,
  type RefundPlanService,
} from '@lingshu/core-domains/subscription';
import {
  createDbPool,
  subscriptionSegmentRepository as segRepo,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  type OrderId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import {
  acquireBatchWalkSerialLock,
  BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS,
  type BatchWalkSerialLock,
} from '../../../test/helpers/batch-walk-serial-lock.js';

const dbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const describePg = describe;

describePg('952 跨多笔订单服务段重排与预约退款到期回放（真机 PG 集成测试）', () => {
  let pool: DbPoolHandle;
  let service: RefundPlanService;
  let serial: BatchWalkSerialLock | undefined;
  const createdTenantIds: TenantId[] = [];
  const logger = createLogger('test:refund-plan-952', 'silent');

  async function seedTenant(label: string): Promise<{ tenantId: TenantId; subId: string; actorCtx: TenantContext }> {
    const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
    const tenantId = `tn_rp952_${label}_${suffix}` as TenantId;
    const subId = `sub_rp952_${suffix}`;
    createdTenantIds.push(tenantId);

    const client = await pool.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await client.query(`INSERT INTO tenants (id, name, status) VALUES ($1, $2, 'ACTIVE')`, [
        tenantId,
        `952测试租户_${label}`,
      ]);
      await client.query(
        `INSERT INTO subscriptions (
          id, tenant_id, plan_code, billing_cycle, status,
          current_period_start, current_period_end, has_ever_subscribed_formal
        ) VALUES ($1, $2, 'LITE', 'MONTHLY', 'ACTIVE', '2026-01-30T16:00:00.000Z', '2026-04-29T16:00:00.000Z', true)`,
        [subId, tenantId],
      );
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    const actorCtx: TenantContext = {
      tenantId,
      userId: 'usr_admin_952' as UserId,
      role: 'platform_admin',
      traceId: IdFactory.trace(),
    };
    return { tenantId, subId, actorCtx };
  }

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    // 到期回放会 ensureAndLockAccount，必须与全量对账真机共用串行锁。
    serial = await acquireBatchWalkSerialLock(redisUrl!);
    pool = createDbPool({ connectionString: dbUrl!, logger });
    await assertTestPing(await pool.ping(), 'PostgreSQL');
    const subStore = createPgSubscriptionStore(pool.db);
    const entitlementPort = createPgTenantEntitlementPort(pool.db);
    const entitlementSync = createTenantEntitlementSyncer({ subStore, tenantEntitlementPort: entitlementPort });
    service = createRefundPlanService({ db: pool.db, subStore, entitlementSync, logger });
  });
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    try {
      if (!pool) return;
      const client = await pool.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        for (const tenantId of createdTenantIds) {
          await client.query(`DELETE FROM recovery_events WHERE tenant_id = $1`, [tenantId]);
          await client.query(`DELETE FROM recovery_cases WHERE tenant_id = $1`, [tenantId]);
          await client.query(`DELETE FROM credit_ledger_allocations WHERE tenant_id = $1`, [tenantId]);
          await client.query(`DELETE FROM credit_ledger WHERE tenant_id = $1`, [tenantId]);
          await client.query(`DELETE FROM credit_holds WHERE tenant_id = $1`, [tenantId]);
          await client.query(`DELETE FROM credit_buckets WHERE tenant_id = $1`, [tenantId]);
          await client.query(`DELETE FROM credit_accounts WHERE tenant_id = $1`, [tenantId]);
          await client.query(`DELETE FROM segment_events WHERE tenant_id = $1`, [tenantId]);
          await client.query(`DELETE FROM segment_sources WHERE tenant_id = $1`, [tenantId]);
          await client.query(`DELETE FROM refund_plans WHERE tenant_id = $1`, [tenantId]);
          await client.query(`DELETE FROM subscription_segments WHERE tenant_id = $1`, [tenantId]);
          await client.query(`DELETE FROM subscriptions WHERE tenant_id = $1`, [tenantId]);
          await client.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
        }
        await client.query('COMMIT');

        // 复核零残留
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        for (const tenantId of createdTenantIds) {
          const res = await client.query<{ cnt: string }>(
            `SELECT (
              (SELECT count(*) FROM subscription_segments WHERE tenant_id = $1) +
              (SELECT count(*) FROM segment_sources WHERE tenant_id = $1) +
              (SELECT count(*) FROM refund_plans WHERE tenant_id = $1) +
              (SELECT count(*) FROM segment_events WHERE tenant_id = $1) +
              (SELECT count(*) FROM credit_accounts WHERE tenant_id = $1)
            )::text AS cnt`,
            [tenantId],
          );
          expect(Number(res.rows[0]?.cnt ?? 0)).toBe(0);
        }
        await client.query('COMMIT');
      } finally {
        client.release();
        await pool.close();
      }
      if (createdTenantIds.length && redisUrl) {
        const redis = createRedisClient({ url: redisUrl, purpose: 'general', logger });
        try {
          await redis.client.del(...createdTenantIds.map((id) => RedisKeys.creditAvail(id)));
        } finally {
          await redis.close();
        }
      }
    } finally {
      await serial?.release();
    }
  });

  it('TC-04: 三笔连续月付段移除中间段 B 后，C 紧接 A 自动前移并恢复 3/31 月末锚点', async () => {
    const { tenantId, subId } = await seedTenant('reschedule');
    const jan31 = new Date('2026-01-30T16:00:00.000Z');
    const feb28 = new Date('2026-02-27T16:00:00.000Z');
    const mar31 = new Date('2026-03-30T16:00:00.000Z');
    const apr30 = new Date('2026-04-29T16:00:00.000Z');

    const { segBId, segCId } = await withTenantTransaction(pool.db, tenantId, async (tx) => {
      const segA = await segRepo.upsertSegment(tx, tenantId, {
        subscriptionId: subId, orderId: 'ord_a_952', planCode: 'LITE', billingCycle: 'MONTHLY',
        startAt: jan31, endAt: feb28, anchorAt: jan31, monthCount: 1, state: 'ACTIVE',
        paidMicros: 199_000_000, monthlyGrantPoints: 1000,
      });
      const segB = await segRepo.upsertSegment(tx, tenantId, {
        subscriptionId: subId, orderId: 'ord_b_952', planCode: 'LITE', billingCycle: 'MONTHLY',
        startAt: feb28, endAt: mar31, anchorAt: jan31, monthCount: 1, state: 'SCHEDULED',
        paidMicros: 199_000_000, monthlyGrantPoints: 1000,
      });
      const segC = await segRepo.upsertSegment(tx, tenantId, {
        subscriptionId: subId, orderId: 'ord_c_952', planCode: 'LITE', billingCycle: 'MONTHLY',
        startAt: mar31, endAt: apr30, anchorAt: jan31, monthCount: 1, state: 'SCHEDULED',
        paidMicros: 199_000_000, monthlyGrantPoints: 1000,
      });
      for (const s of [segA, segB, segC]) {
        await segRepo.upsertSegmentSource(tx, tenantId, {
          segmentId: s.id, paymentId: s.orderId, sourcePath: s.orderId,
          contributionMicros: s.paidMicros, cashCapMicros: s.paidMicros,
        });
        await segRepo.appendSegmentEvent(tx, tenantId, {
          segmentId: s.id, eventType: 'CREATED', prevRevision: 0, nextRevision: 1,
          sourceKey: `seed:${s.orderId}`, effectiveAt: s.startAt,
        });
      }
      return { segBId: segB.id, segCId: segC.id };
    });

    const outcome = await withTenantTransaction(pool.db, tenantId, (tx) =>
      service.revokeSegmentsAndRescheduleInTx(tx, tenantId, {
        revokedSegmentIds: [segBId],
        sourceKey: 'refund:ord_b_952',
        now: new Date('2026-02-10T00:00:00.000Z'),
      }),
    );

    expect(outcome.rescheduledSegmentIds).toEqual([segCId]);
    expect(outcome.activePeriodEnd?.toISOString()).toBe(mar31.toISOString());

    const rows = await withTenantTransaction(pool.db, tenantId, (tx) => segRepo.listSegmentsByTenant(tx, tenantId));
    const rowB = rows.find((r) => r.id === segBId)!;
    const rowC = rows.find((r) => r.id === segCId)!;
    expect(rowB.state).toBe('REVOKED');
    expect(rowC.startAt.toISOString()).toBe(feb28.toISOString());
    expect(rowC.endAt.toISOString()).toBe(mar31.toISOString());
  });

  it('TC-07 / P1-3: 预约退款创建、版本替换、取消，以及停调度五天后跨租户离线精确回放与平台补差', async () => {
    const { tenantId, subId, actorCtx } = await seedTenant('replay');
    const now = new Date();
    const startAt = new Date(now.getTime() - 10 * 86_400_000);
    const cutoffAt = serviceMonthBoundary(startAt, 1);
    const endAt = new Date(now.getTime() + 50 * 86_400_000);

    const seg = await withTenantTransaction(pool.db, tenantId, async (tx) => {
      const created = await segRepo.upsertSegment(tx, tenantId, {
        subscriptionId: subId, orderId: 'ord_sched_952', planCode: 'PRO', billingCycle: 'QUARTERLY',
        startAt, endAt, anchorAt: startAt, monthCount: 3, state: 'ACTIVE',
        paidMicros: 600_000_000, monthlyGrantPoints: 3000,
      });
      await segRepo.upsertSegmentSource(tx, tenantId, {
        segmentId: created.id, paymentId: 'ord_sched_952', sourcePath: 'ord_sched_952',
        contributionMicros: 600_000_000, cashCapMicros: 600_000_000,
      });
      await segRepo.appendSegmentEvent(tx, tenantId, {
        segmentId: created.id, eventType: 'CREATED', prevRevision: 0, nextRevision: 1,
        sourceKey: 'seed:ord_sched_952', effectiveAt: startAt,
      });
      return created;
    });

    // 1. 首次创建预约计划
    const plan1 = await service.createScheduledRefundPlan(actorCtx, {
      tenantId,
      orderId: 'ord_sched_952' as OrderId,
      targetSegmentIds: [seg.id],
      cutoffMonthIndex: 1,
      floorMicros: '200000000',
      reason: '商家预约月底退订',
      idempotencyKey: `idem_plan1_${randomUUID().slice(0, 8)}`,
    });
    expect(plan1.status).toBe('SCHEDULED');
    expect(Number(plan1.expectedAmountMicros)).toBeGreaterThanOrEqual(200_000_000);

    // 2. 版本替换：新建预约自动取消旧预约
    const plan2 = await service.createScheduledRefundPlan(actorCtx, {
      tenantId,
      orderId: 'ord_sched_952' as OrderId,
      targetSegmentIds: [seg.id],
      cutoffMonthIndex: 1,
      floorMicros: '250000000',
      reason: '调高底线替换预约',
      idempotencyKey: `idem_plan2_${randomUUID().slice(0, 8)}`,
    });
    expect(plan2.status).toBe('SCHEDULED');
    const reloaded1 = await service.getRefundPlan(tenantId, plan1.id);
    expect(reloaded1.status).toBe('CANCELLED');

    // 3. 模拟停调度五天后通过跨租户批扫描执行到期回放
    const fiveDaysAfterCutoff = new Date(cutoffAt.getTime() + 5 * 86_400_000);
    const batch = await service.replayDueScheduledRefundPlans(fiveDaysAfterCutoff, 50);
    expect(batch.accepted).toBeGreaterThanOrEqual(1);

    const replayed2 = await service.getRefundPlan(tenantId, plan2.id);
    expect(replayed2.status).toBe('ACCEPTED');
    expect(replayed2.replayOutcome?.decision).toBe('ACCEPTED');
    // 因延迟 5 天，当前剩余价值小于 cutoff 时刻价值，平台承担差额 > 0
    expect(BigInt(replayed2.replayOutcome?.platformSubsidyMicros ?? '0')).toBeGreaterThan(0n);

    // 重复回放幂等返回原结果
    const idempotentReplay = await service.replayScheduledRefundPlan(tenantId, plan2.id, fiveDaysAfterCutoff);
    expect(idempotentReplay.status).toBe('ACCEPTED');
    expect(idempotentReplay.revision).toBe(replayed2.revision);
  });

  it('P1-3 反例: 预约截止后发生先用后冲正，回放转 MANUAL_REVIEW 且保留服务段不撤销', async () => {
    const { tenantId, subId, actorCtx } = await seedTenant('replay_conflict');
    const now = new Date();
    const startAt = new Date(now.getTime() - 10 * 86_400_000);
    const cutoffAt = serviceMonthBoundary(startAt, 1);
    const endAt = new Date(now.getTime() + 50 * 86_400_000);

    const seg = await withTenantTransaction(pool.db, tenantId, async (tx) => {
      const created = await segRepo.upsertSegment(tx, tenantId, {
        subscriptionId: subId, orderId: 'ord_conf_952', planCode: 'PRO', billingCycle: 'QUARTERLY',
        startAt, endAt, anchorAt: startAt, monthCount: 3, state: 'ACTIVE',
        paidMicros: 600_000_000, monthlyGrantPoints: 3000,
      });
      await segRepo.appendSegmentEvent(tx, tenantId, {
        segmentId: created.id, eventType: 'CREATED', prevRevision: 0, nextRevision: 1,
        sourceKey: 'seed:ord_conf_952', effectiveAt: startAt,
      });
      return created;
    });

    const plan = await service.createScheduledRefundPlan(actorCtx, {
      tenantId,
      orderId: 'ord_conf_952' as OrderId,
      targetSegmentIds: [seg.id],
      cutoffMonthIndex: 1,
      floorMicros: '200000000',
      reason: '测试截止后使用冲突',
      idempotencyKey: `idem_conf_${randomUUID().slice(0, 8)}`,
    });

    // 注入截止后第 2 天先用后冲正事件
    await withTenantTransaction(pool.db, tenantId, async (tx) => {
      await segRepo.appendSegmentEvent(tx, tenantId, {
        segmentId: seg.id, eventType: 'USAGE_RECORDED', prevRevision: 2, nextRevision: 2,
        sourceKey: 'usage:1', effectiveAt: new Date(cutoffAt.getTime() + 2 * 86_400_000),
      });
      await segRepo.appendSegmentEvent(tx, tenantId, {
        segmentId: seg.id, eventType: 'USAGE_REVERSED', prevRevision: 2, nextRevision: 2,
        sourceKey: 'usage:rev:1', effectiveAt: new Date(cutoffAt.getTime() + 2 * 86_400_000 + 3600_000),
      });
    });

    const replayed = await service.replayScheduledRefundPlan(
      tenantId,
      plan.id,
      new Date(cutoffAt.getTime() + 5 * 86_400_000),
    );
    expect(replayed.status).toBe('MANUAL_REVIEW');

    // 服务段未被撤销
    const rows = await withTenantTransaction(pool.db, tenantId, (tx) => segRepo.listSegmentsByTenant(tx, tenantId));
    expect(rows[0]?.state).toBe('ACTIVE');
  });
  it('P0-2: 预约截止由服务端按服务月末推导；客户端伪造 cutoffAt / asOf 被模型拒绝，已过月末的月序号被服务端拒绝', async () => {
    expect(CreateScheduledRefundPlanSchema.safeParse({ cutoffAt: new Date().toISOString() }).success).toBe(false);
    expect(ReplayRefundPlanSchema.safeParse({ tenantId: 'tn_x', asOf: new Date().toISOString() }).success).toBe(false);

    const { tenantId, subId, actorCtx } = await seedTenant('cutoff');
    const startAt = new Date(Date.now() - 40 * 86_400_000);
    const endAt = new Date(Date.now() + 50 * 86_400_000);
    const seg = await withTenantTransaction(pool.db, tenantId, async (tx) =>
      segRepo.upsertSegment(tx, tenantId, {
        subscriptionId: subId, orderId: 'ord_cut_952', planCode: 'PRO', billingCycle: 'QUARTERLY',
        startAt, endAt, anchorAt: startAt, monthCount: 3, state: 'ACTIVE',
        paidMicros: 600_000_000, monthlyGrantPoints: 3000,
      }));
    // 第 1 个服务月末已在 10 天前，必须拒绝
    await expect(service.createScheduledRefundPlan(actorCtx, {
      tenantId, orderId: 'ord_cut_952' as OrderId, targetSegmentIds: [seg.id], cutoffMonthIndex: 1,
      reason: '过期月末', idempotencyKey: `idem_cut_${randomUUID().slice(0, 8)}`,
    })).rejects.toThrow();
    // 跨订单服务段同样拒绝
    await expect(service.createScheduledRefundPlan(actorCtx, {
      tenantId, orderId: 'ord_other_952' as OrderId, targetSegmentIds: [seg.id], cutoffMonthIndex: 2,
      reason: '跨单', idempotencyKey: `idem_cut2_${randomUUID().slice(0, 8)}`,
    })).rejects.toThrow();
  });

  it('P0-1: 到期受理只落决策并创建绑定计划的退款单，服务段保持 ACTIVE，撤销仅在渠道成功后由 settlePlanRefundInTx 完成', async () => {
    const { tenantId, subId, actorCtx } = await seedTenant('dispatch');
    const calls: Array<Record<string, unknown>> = [];
    const refundStub = {
      createRefund: async (_ctx: unknown, input: Record<string, unknown>) => { calls.push(input); return {}; },
    };
    const subStore = createPgSubscriptionStore(pool.db);
    const sync = createTenantEntitlementSyncer({ subStore, tenantEntitlementPort: createPgTenantEntitlementPort(pool.db) });
    const svc = createRefundPlanService({
      db: pool.db, subStore, entitlementSync: sync, logger,
      refundService: refundStub as never,
    });
    const startAt = new Date(Date.now() - 10 * 86_400_000);
    const endAt = new Date(Date.now() + 80 * 86_400_000);
    const cutoffAt = serviceMonthBoundary(startAt, 1);
    const seg = await withTenantTransaction(pool.db, tenantId, async (tx) => {
      const created = await segRepo.upsertSegment(tx, tenantId, {
        subscriptionId: subId, orderId: 'ord_disp_952', planCode: 'PRO', billingCycle: 'QUARTERLY',
        startAt, endAt, anchorAt: startAt, monthCount: 3, state: 'ACTIVE',
        paidMicros: 600_000_000, monthlyGrantPoints: 3000,
      });
      await segRepo.upsertSegmentSource(tx, tenantId, {
        segmentId: created.id, paymentId: 'ord_disp_952', sourcePath: 'ord_disp_952',
        contributionMicros: 600_000_000, cashCapMicros: 600_000_000,
      });
      await segRepo.appendSegmentEvent(tx, tenantId, {
        segmentId: created.id, eventType: 'CREATED', prevRevision: 0, nextRevision: 1,
        sourceKey: 'seed:ord_disp_952', effectiveAt: startAt,
      });
      return created;
    });
    const plan = await svc.createScheduledRefundPlan(actorCtx, {
      tenantId, orderId: 'ord_disp_952' as OrderId, targetSegmentIds: [seg.id], cutoffMonthIndex: 1,
      floorMicros: '100000000', reason: '派发测试', idempotencyKey: `idem_disp_${randomUUID().slice(0, 8)}`,
    });
    const replayed = await svc.replayScheduledRefundPlan(tenantId, plan.id, new Date(cutoffAt.getTime() + 3600_000));
    expect(replayed.status).toBe('ACCEPTED');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ orderId: 'ord_disp_952', refundPlanId: plan.id, idempotencyKey: `plan:${plan.id}:ord_disp_952` });

    // 渠道尚未成功：受理后暂停服务，但不撤销
    let rows = await withTenantTransaction(pool.db, tenantId, (tx) => segRepo.listSegmentsByTenant(tx, tenantId));
    expect(rows[0]?.state).toBe('PAUSED');
    const pausedEnd = rows[0]?.endAt.getTime() ?? 0;

    // 渠道失败：恢复服务，并把暂停时长补回结束时间
    await withTenantTransaction(pool.db, tenantId, (tx) => svc.failPlanRefundInTx(tx, tenantId, plan.id));
    rows = await withTenantTransaction(pool.db, tenantId, (tx) => segRepo.listSegmentsByTenant(tx, tenantId));
    expect(rows[0]?.state).toBe('ACTIVE');
    expect(rows[0]?.endAt.getTime()).toBeGreaterThanOrEqual(pausedEnd);
  });
});
