import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  authRepository,
  createDbPool,
  deleteCapabilityTestFixtures,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  createCreditMaintenanceJobs,
  createPgCreditStore,
} from '@lingshu/core-domains/credit';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { buildApp } from '../../app.js';
import { loadEnv, type ApiEnv } from '../../config/env.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, type BatchWalkSerialLock } from '../../../test/helpers/batch-walk-serial-lock.js';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;

const PG_INT_ENV: ApiEnv = loadEnv({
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

function makeCtx(tenantId: TenantId, role: TenantContext['role'] = 'tenant_owner', userId?: UserId): TenantContext {
  return {
    traceId: IdFactory.trace(),
    tenantId,
    userId: userId ?? IdFactory.user(),
    role,
  };
}

describe('995 独立积分中心 PG17 + Redis 7 真机全链路业务验收 (TC-01 ~ TC-10)',
  () => {
    let dbHandle: DbPoolHandle;
    let redisHandle: RedisHandle;
    let app: FastifyInstance;
    let serial: BatchWalkSerialLock;
    const lowBalanceEvents: Array<{ tenantId: TenantId; signedNetAvailable: number; reason: string }> = [];

    const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
      serial = await acquireBatchWalkSerialLock(testRedisUrl!);
      const testLogger = createLogger('credit-pg-test', 'silent');
      dbHandle = createDbPool({ connectionString: testDbUrl!, applicationName: 'credit-pg-test', logger: testLogger });
      await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
      redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger: testLogger });
      await assertTestPing(await redisHandle.ping(), 'Redis');
      app = await buildApp({
        env: PG_INT_ENV,
        db: dbHandle,
        redis: redisHandle,
        creditEventHooks: {
          onLowBalance(evt) {
            lowBalanceEvents.push({
              tenantId: evt.tenantId,
              signedNetAvailable: evt.signedNetAvailable,
              reason: evt.reason,
            });
            // TC-04 验证低余额监听器抛异常不影响主扣费
            if (evt.reason === 'CONSUME_DIRECT') {
              throw new Error('simulated low-balance hook failure');
            }
          },
        },
      });
    });
    beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

    const testTenants = new Set<TenantId>();
    function registerTestTenant(tenantId = IdFactory.tenant()): TenantId {
      testTenants.add(tenantId);
      return tenantId;
    }

    afterAll(async () => {
      try {
        const tables = [
          'credit_ledger_allocations', 'credit_ledger', 'credit_holds', 'credit_buckets',
          'credit_accounts', 'audit_logs', 'users', 'stores', 'tenants',
        ];
        await deleteCapabilityTestFixtures(dbHandle.db, [...testTenants].flatMap(value =>
          tables.map(table => ({ table, column: table === 'tenants' ? 'id' : 'tenant_id', value })),
        ));
      } finally {
        try {
          for (const tenantId of testTenants) {
            const keys = await redisHandle.client.keys(`ls:${tenantId}:*`);
            if (keys.length) await redisHandle.client.del(...keys);
          }
        } finally {
          await serial?.release();
          await app?.close();
          await redisHandle?.close();
          await dbHandle?.close();
        }
      }
    });

    it('待核费用保留冻结并校验原回执，过期释放禁止迟到扣费', async () => {
      const tenantId = registerTestTenant();
      const ctx = makeCtx(tenantId);
      const { creditService, creditGate } = app.creditCenter;
      const jobs = createCreditMaintenanceJobs({
        store: createPgCreditStore(dbHandle.db),
        gate: creditGate,
        creditService,
        lock: createRedisLock(redisHandle.client, createLogger('test-995-jobs', 'silent')),
        logger: createLogger('test-995-jobs', 'silent'),
        redisAvailTtlSeconds: 21_600,
      });
      await creditService.grantCredits(ctx, {
        points: 100, bucketCategory: 'TOPUP', priority: 3, unitValueMicros: 1000,
        sourceDomain: 'order', sourceType: 'TOPUP', sourceRefId: 'pending-fee', idempotencyKey: 'grant',
      });
      for (const actionId of ['timely', 'expired']) {
        const hold = await creditService.holdCredits(ctx, {
          estimatedPoints: 30, meterKey: 'llm.pending', idempotencyKey: actionId,
        });
        const holdId = hold.holdId;
        if (actionId === 'timely') {
          const claim = { holdId, actionId, kind: 'write_tool', claimDispatch: true } as const;
          const results = await Promise.all([creditService.markFeeUnknown(ctx, claim), creditService.markFeeUnknown(ctx, claim)]);
          expect(results.sort()).toEqual([false, true]);
        } else {
          expect(await creditService.bindModelDispatch(ctx, { holdId, actionId })).toBe(true);
          expect(await creditService.bindModelDispatch(ctx, { holdId, actionId })).toBe(false);
          await creditService.markFeeUnknown(ctx, { holdId, actionId, kind: 'model' });
        }
        expect((await creditService.releaseHold(ctx, { holdId, reason: 'RECOVERY' })).status).toBe('HELD');
        const charge = { holdId, actualPoints: 12, costCnyMicros: 100, meta: { receiptId: 'receipt' } };
        await expect(creditService.commitHold(ctx, charge)).rejects.toMatchObject({ httpStatus: 409 });
        if (actionId === 'timely') {
          await creditService.recordPendingFeeEvidence(ctx, { ...charge, actionId, receiptId: 'receipt' });
          await jobs.holdExpirySweepJob.runOnce({ tenantId });
          expect(await creditService.commitHold(ctx, charge)).toMatchObject({ actualPoints: 12, replayed: true });
          continue;
        }
        const client = await dbHandle.pool.connect();
        try {
          await client.query('BEGIN');
          await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
          await client.query(`UPDATE credit_holds SET expires_at = now() - interval '1 second',
            meta = jsonb_set(meta, '{pendingFee,deadlineMs}', '1') WHERE tenant_id = $1 AND id = $2`, [tenantId, holdId]);
          await client.query('COMMIT');
        } finally {
          await client.query('ROLLBACK');
          client.release();
        }
        expect((await jobs.holdExpirySweepJob.runOnce({ tenantId })).expiredCount).toBe(1);
        await expect(creditService.commitHold(ctx, charge)).rejects.toMatchObject({ code: 'CREDIT_HOLD_ALREADY_RELEASED' });
      }
    });

    it('P0-5：已派发模型流但未物化待核时 releaseHold 不得释放；恢复期 markFeeUnknown 的 24h 截止锚定首次派发时刻，不随恢复时刻漂移', async () => {
      const tenantId = registerTestTenant();
      const ctx = makeCtx(tenantId);
      const { creditService, creditQueryPort } = app.creditCenter;
      await creditService.grantCredits(ctx, {
        points: 100, bucketCategory: 'TOPUP', priority: 3, unitValueMicros: 1000,
        sourceDomain: 'order', sourceType: 'TOPUP', sourceRefId: 'p05', idempotencyKey: 'p05_grant',
      });
      const hold = await creditService.holdCredits(ctx, {
        estimatedPoints: 20, meterKey: 'llm.p05', idempotencyKey: 'p05_hold',
      });
      const holdId = hold.holdId;
      expect(await creditService.bindModelDispatch(ctx, { holdId, actionId: 'act_p05' })).toBe(true);

      // 崩溃恢复路径：仅有 modelDispatch、尚无 pendingFee 时直接 releaseHold，必须保留冻结
      const released = await creditService.releaseHold(ctx, { holdId, reason: 'RECOVERY' });
      expect(released.status).toBe('HELD');

      // 模拟恢复延后：markFeeUnknown 的截止以 modelDispatch.atMs 为锚，而非当前时间
      await new Promise((r) => setTimeout(r, 50));
      await creditService.markFeeUnknown(ctx, { holdId, actionId: 'act_p05', kind: 'model' });
      const row = await creditQueryPort.getHoldById(ctx, holdId);
      const meta = row!.meta as { modelDispatch: { atMs: number }; pendingFee: { deadlineMs: number } };
      const day = 24 * 3_600_000;
      expect(meta.pendingFee.deadlineMs - meta.modelDispatch.atMs).toBeGreaterThanOrEqual(day);
      // 若按恢复时刻重算，差值会 > 24h + 50ms；锚定派发时刻时必须恰好等于模型待核窗口，不含恢复延迟
      expect(meta.pendingFee.deadlineMs - meta.modelDispatch.atMs).toBeLessThan(day + 50);
    });

    it('TC-01：PG17 真实外部事务 tx 提交/回滚零脏数据、透支自动先还债与幂等重放', async () => {
      const tenantId = registerTestTenant();
      const ctx = makeCtx(tenantId);
      const { creditService, creditQueryPort, creditGate } = app.creditCenter;

      // 先制造 30 点透支负债
      await creditService.consumeDirect(ctx, {
        points: 30,
        meterKey: 'wecom.reply',
        idempotencyKey: `tc01_od_${tenantId}`,
        costCnyMicros: 1000,
        allowOverdraft: true,
        overdraftLimitPoints: 50,
      });

      // ① 真实外部 PG 事务 tx1 提交 + afterCommit 同步 Redis
      const grant1 = await withTenantTransaction(dbHandle.db, tenantId, async (tx) =>
        creditService.grantCredits(ctx, {
          points: 100,
          bucketCategory: 'SUBSCRIPTION',
          priority: 2,
          unitValueMicros: 1000,
          sourceDomain: 'subscription',
          sourceType: 'ORDER_PAID',
          sourceRefId: 'ord_tc01_1',
          idempotencyKey: 'grant_tc01_1',
          tx,
        }),
      );
      await grant1.afterCommit();

      expect(grant1.repaidOverdraftPoints).toBe(30);
      expect(grant1.grantedBucketPoints).toBe(70);
      expect(grant1.balanceAfterPoints).toBe(70);
      expect(grant1.overdraftAfterPoints).toBe(0);
      expect((await creditGate.getSnapshot(tenantId))?.available).toBe(70);

      // ② 同参重放返回原桶 ID，异参冲突抛 409
      const replay = await creditService.grantCredits(ctx, {
        points: 100,
        bucketCategory: 'SUBSCRIPTION',
        priority: 2,
        unitValueMicros: 1000,
        sourceDomain: 'subscription',
        sourceType: 'ORDER_PAID',
        sourceRefId: 'ord_tc01_1',
        idempotencyKey: 'grant_tc01_1',
      });
      expect(replay.replayed).toBe(true);
      expect(replay.bucketId).toBe(grant1.bucketId);

      await expect(
        creditService.grantCredits(ctx, {
          points: 200,
          bucketCategory: 'SUBSCRIPTION',
          priority: 2,
          unitValueMicros: 1000,
          sourceDomain: 'subscription',
          sourceType: 'ORDER_PAID',
          sourceRefId: 'ord_tc01_1',
          idempotencyKey: 'grant_tc01_1',
        }),
      ).rejects.toMatchObject({ httpStatus: 409, code: 'BILLING_IDEMPOTENCY_CONFLICT' });

      // ③ 真实外部 PG 事务 tx2 主动回滚 -> PG 与 Redis 均保持 70，无脏数据
      await expect(
        withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
          await creditService.grantCredits(ctx, {
            points: 50,
            bucketCategory: 'GIFT',
            priority: 1,
            unitValueMicros: 0,
            sourceDomain: 'marketing',
            sourceType: 'PROMO',
            sourceRefId: 'promo_rollback',
            idempotencyKey: 'grant_tc01_rollback',
            tx,
          });
          throw new Error('INTENTIONAL_TX2_ROLLBACK');
        }),
      ).rejects.toThrow('INTENTIONAL_TX2_ROLLBACK');

      const summaryAfterRollback = await creditQueryPort.getAccountSummary(ctx);
      expect(summaryAfterRollback.availablePoints).toBe(70);
      expect((await creditGate.getSnapshot(tenantId))?.available).toBe(70);
      expect((await creditService.reconcileAccount(null, tenantId)).invariantsOk).toBe(true);
    });

    it('TC-02 & NFR-04：Redis 余额缓存冷启动自愈、15 并发防穿仓、余额见底幂等重放与热路径耗时观测', async () => {
      const tenantA = registerTestTenant();
      const tenantB = registerTestTenant();
      const ctxA = makeCtx(tenantA);
      const ctxB = makeCtx(tenantB);
      const { creditService, creditGate } = app.creditCenter;

      await creditService.grantCredits(ctxA, {
        points: 1000,
        bucketCategory: 'TOPUP',
        priority: 3,
        unitValueMicros: 1000,
        sourceDomain: 'order',
        sourceType: 'TOPUP',
        sourceRefId: 'ord_tc02_a',
        idempotencyKey: 'grant_tc02_a',
      });
      await creditService.consumeDirect(ctxB, {
        points: 40,
        meterKey: 'wecom.reply',
        idempotencyKey: 'od_tc02_b',
        costCnyMicros: 0,
        allowOverdraft: true,
        overdraftLimitPoints: 50,
      });

      // 仅驱逐本用例的余额缓存，模拟冷启动。
      await redisHandle.client.del(RedisKeys.creditAvail(tenantA), RedisKeys.creditAvail(tenantB));

      // 租户 A 15 并发 hold(100) -> 恰 10 成功、5 失败(402)
      const results = await Promise.allSettled(
        Array.from({ length: 15 }, (_, i) =>
          creditService.holdCredits(ctxA, {
            estimatedPoints: 100,
            meterKey: 'llm.deepseek',
            idempotencyKey: `hold_tc02_${i}`,
          }),
        ),
      );
      const okHolds = results
        .filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof creditService.holdCredits>>> => r.status === 'fulfilled')
        .map((r) => r.value);
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(okHolds).toHaveLength(10);
      expect(rejected).toHaveLength(5);
      expect((await creditGate.getSnapshot(tenantA))?.available).toBe(0);

      // P1-1 真机验证：余额见底（0）时用已成功的幂等键重放不误报 402
      const firstKeyIndex = results.findIndex((r) => r.status === 'fulfilled');
      const replayZero = await creditService.holdCredits(ctxA, {
        estimatedPoints: 100,
        meterKey: 'llm.deepseek',
        idempotencyKey: `hold_tc02_${firstKeyIndex}`,
      });
      expect(replayZero.replayed).toBe(true);

      // 释放 2 笔 + 幂等重复释放
      await creditService.releaseHold(ctxA, { holdId: okHolds[0]!.holdId, reason: 'cancel_1' });
      await creditService.releaseHold(ctxA, { holdId: okHolds[1]!.holdId, reason: 'cancel_2' });
      const dupRel = await creditService.releaseHold(ctxA, { holdId: okHolds[1]!.holdId, reason: 'cancel_2_dup' });
      expect(dupRel.replayed).toBe(true);
      expect((await creditGate.getSnapshot(tenantA))?.available).toBe(200);

      // 租户 B 冷启动回填 -40，20 点超 -50 被拒，10 点通过
      await expect(
        creditService.holdCredits(ctxB, {
          estimatedPoints: 20,
          meterKey: 'wecom.reply',
          idempotencyKey: 'hold_tc02_b_20',
          allowOverdraft: true,
          overdraftLimitPoints: 50,
        }),
      ).rejects.toMatchObject({ httpStatus: 402, code: 'BILLING_INSUFFICIENT_CREDITS' });
      expect((await creditGate.getSnapshot(tenantB))?.available).toBe(-40);

      const holdB10 = await creditService.holdCredits(ctxB, {
        estimatedPoints: 10,
        meterKey: 'wecom.reply',
        idempotencyKey: 'hold_tc02_b_10',
        allowOverdraft: true,
        overdraftLimitPoints: 50,
      });
      expect(holdB10.netAvailableAfterHold).toBe(-50);

      // NFR-04 热路径 Redis Lua tryHold 观测（50 次真实 Redis EVAL P99）
      const perfTenant = registerTestTenant();
      await creditGate.syncAvailable(perfTenant, 100_000, 1, 3600);
      const samples: number[] = [];
      for (let i = 0; i < 50; i += 1) {
        const t0 = performance.now();
        const r = await creditGate.tryHold({
          tenantId: perfTenant,
          estimatedPoints: 1,
          minAllowedBalance: 0,
          ttlSeconds: 3600,
        });
        samples.push(performance.now() - t0);
        expect(r.status).toBe('OK');
      }
      samples.sort((a, b) => a - b);
      const p99Ms = samples[Math.floor(samples.length * 0.99)] ?? 0;
      expect(p99Ms).toBeLessThan(20);
    });

    it('TC-03 ~ TC-08 & TC-10：真机跨桶分摊、直扣隔离、回冲、来源双模式回收、三守护任务、风控调账与红队版本守卫', async () => {
      const tenantId = registerTestTenant();
      const ctx = makeCtx(tenantId);
      const adminCtx = makeCtx('tn_platform' as TenantId, 'platform_admin');
      const { creditService, creditGate } = app.creditCenter;
      const jobs = createCreditMaintenanceJobs({
        store: createPgCreditStore(dbHandle.db),
        gate: creditGate,
        creditService,
        lock: createRedisLock(redisHandle.client, createLogger('test-995-jobs', 'silent')),
        logger: createLogger('test-995-jobs', 'silent'),
        redisAvailTtlSeconds: 21_600,
      });
      const now = Date.now();

      // 准备 3 桶：40(p1,0) / 100(p2,1000) / 200(p3,1200)
      const g1 = await creditService.grantCredits(ctx, {
        points: 40,
        bucketCategory: 'GIFT',
        priority: 1,
        expiresAt: new Date(now + 3 * 86_400_000),
        unitValueMicros: 0,
        sourceDomain: 'marketing',
        sourceType: 'GIFT',
        sourceRefId: 'tc03_g1',
        idempotencyKey: 'tc03_g1',
      });
      await creditService.grantCredits(ctx, {
        points: 100,
        bucketCategory: 'SUBSCRIPTION',
        priority: 2,
        expiresAt: new Date(now + 10 * 86_400_000),
        unitValueMicros: 1000,
        sourceDomain: 'subscription',
        sourceType: 'CYCLE',
        sourceRefId: 'tc03_g2',
        idempotencyKey: 'tc03_g2',
      });
      await creditService.grantCredits(ctx, {
        points: 200,
        bucketCategory: 'TOPUP',
        priority: 3,
        unitValueMicros: 1200,
        sourceDomain: 'order',
        sourceType: 'TOPUP',
        sourceRefId: 'tc03_g3',
        idempotencyKey: 'tc03_g3',
      });

      // TC-03：H1(100) 实耗 150 -> 40*0 + 100*1000 + 10*1200 = 112,000
      const h1 = await creditService.holdCredits(ctx, {
        estimatedPoints: 100,
        meterKey: 'llm.deepseek',
        idempotencyKey: 'tc03_h1',
      });
      const c1 = await creditService.commitHold(ctx, { holdId: h1.holdId, actualPoints: 150, costCnyMicros: 20_000 });
      expect(c1.revenueCnyMicros).toBe(112_000);
      expect(c1.allocations).toHaveLength(3);

      const backdateRow = async (table: 'credit_holds' | 'credit_buckets', id: string) => {
        const client = await dbHandle.pool.connect();
        try {
          await client.query('BEGIN');
          await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
          await client.query(`UPDATE ${table} SET expires_at = NOW() - INTERVAL '5 seconds' WHERE id = $1`, [id]);
          await client.query('COMMIT');
        } finally {
          client.release();
        }
      };

      // TC-03：H3 超时后 Late Commit
      const h3 = await creditService.holdCredits(ctx, {
        estimatedPoints: 10,
        meterKey: 'llm.deepseek',
        idempotencyKey: 'tc03_h3',
      });
      await backdateRow('credit_holds', h3.holdId);
      const sweep1 = await jobs.holdExpirySweepJob.runOnce({ tenantId });
      expect(sweep1.expiredCount).toBe(1);
      const lateC = await creditService.commitHold(ctx, { holdId: h3.holdId, actualPoints: 10, costCnyMicros: 500 });
      expect(lateC.lateCommitted).toBe(true);

      // TC-04：一步直扣跌破阈值，监听器抛错不影响主扣费
      const d1 = await creditService.consumeDirect(ctx, {
        points: 100,
        meterKey: 'geo.probe',
        idempotencyKey: 'tc04_direct',
        costCnyMicros: 1000,
      });
      expect(d1.consumedPoints).toBe(100);
      expect(lowBalanceEvents.some((e) => e.tenantId === tenantId && e.reason === 'CONSUME_DIRECT')).toBe(true);

      // TC-05：原桶 g1 置过期后回冲 c1(150) -> 40 点进 7 天补偿桶，110 点恢复原桶
      await backdateRow('credit_buckets', g1.bucketId!);
      const ref1 = await creditService.refundConsumption(ctx, {
        originalLedgerId: c1.ledgerId,
        refundPoints: 150,
        reason: '模型超时故障回冲',
        idempotencyKey: 'tc05_ref_1',
      });
      expect(ref1.compensationPoints).toBe(40);
      expect(ref1.restoredToOriginalPoints).toBe(110);

      // TC-06：来源部分回收受在途 Hold 约束保持 ACTIVE 且恒等式成立
      const hLock = await creditService.holdCredits(ctx, {
        estimatedPoints: 200,
        meterKey: 'llm.deepseek',
        idempotencyKey: 'tc06_hlock',
      });
      const rvk = await creditService.revokeBySource(ctx, {
        sourceDomain: 'order',
        sourceRefId: 'tc03_g3',
        mode: 'REVOKE_REMAINING',
        reason: '部分退款回收',
        idempotencyKey: 'tc06_rvk_1',
      });
      expect(rvk.revokedPoints).toBeGreaterThan(0);
      await creditService.releaseHold(ctx, { holdId: hLock.holdId, reason: 'done' });

      // TC-07：到期桶核销 + 篡改 Redis 漂移对账自愈
      const gExp = await creditService.grantCredits(ctx, {
        points: 88,
        bucketCategory: 'GIFT',
        priority: 1,
        expiresAt: new Date(Date.now() + 60_000),
        unitValueMicros: 0,
        sourceDomain: 'marketing',
        sourceType: 'GIFT',
        sourceRefId: 'tc07_exp',
        idempotencyKey: 'tc07_exp',
      });
      await backdateRow('credit_buckets', gExp.bucketId!);
      const bucketSweep = await jobs.bucketExpirySweepJob.runOnce({ tenantId });
      expect(bucketSweep.expiredPointsTotal).toBe(88);

      const snapBeforeDrift = await creditGate.getSnapshot(tenantId);
      // 899 D6：同版本 syncAvailable 已被 Lua 守卫拒绝，通过版本内增量漂移模拟真实 Redis 偏移并验证对账自愈
      expect(await creditGate.syncAvailable(tenantId, 999_999, snapBeforeDrift!.version, 3600)).toBe(false);
      await creditGate.adjustDeltaIfVersion(tenantId, 999_000, snapBeforeDrift!.version, 3600);
      const recon = await jobs.reconciliationJob.runOnce({ tenantId });
      expect(recon.driftCount).toBe(1);
      expect(recon.anomalyCount).toBe(0);

      // TC-08：管理端风控冻结 + 解冻 + 正负调账
      await creditService.updateAccountStatus(adminCtx, { tenantId, status: 'FROZEN', reason: 'PG17 风控冻结验收' });
      await expect(
        creditService.holdCredits(ctx, { estimatedPoints: 1, meterKey: 'llm.chat', idempotencyKey: 'tc08_blocked' }),
      ).rejects.toMatchObject({ httpStatus: 403, code: 'CREDIT_ACCOUNT_FROZEN' });
      await creditService.updateAccountStatus(adminCtx, { tenantId, status: 'ACTIVE', reason: '解冻验收' });
      const adj = await creditService.adjustCredits(adminCtx, {
        tenantId,
        deltaPoints: 50,
        reason: 'PG17 正向调账',
        idempotencyKey: 'tc08_adj_50',
      });
      expect(adj.deltaPoints).toBe(50);

      // TC-10：真实 Redis 7 Lua 版本守卫（旧版本乱序同步被忽略、seedIfAbsent 不覆盖已存在 key）
      const snapNow = await creditGate.getSnapshot(tenantId);
      expect(await creditGate.syncAvailable(tenantId, 0, Math.max(0, snapNow!.version - 1), 3600)).toBe(false);
      expect(await creditGate.seedIfAbsent(tenantId, 1, 0, 3600)).toBe(false);
      expect((await creditGate.getSnapshot(tenantId))?.available).toBe(snapNow!.available);

      // 终态恒等式复核
      expect((await creditService.reconcileAccount(adminCtx, tenantId, { writeAudit: true })).invariantsOk).toBe(true);
    });

    it('TC-09（HTTP 路由与真实 PG17 会话/RBAC）：商家端与管理端真机接口鉴权验收', async () => {
      const uniqueSuffix = String(Date.now()).slice(-7);
      const ownerMobile = `1371${uniqueSuffix}`;
      const reg = await authRepository.registerMerchantAtomic(dbHandle.db, {
        mobile: ownerMobile,
        passwordHash: 'scrypt$16384$8$1$00$00',
        companyName: `PG17积分验收企业_${uniqueSuffix}`,
        displayName: '真机主理人',
        industry: 'retail',
      });
      const tenantId = registerTestTenant(reg.tenant.id as TenantId);
      const summary = await app.creditCenter.creditQueryPort.getAccountSummary(makeCtx(tenantId, 'tenant_owner', reg.user.id as UserId));
      // 未初始化租户返回零值视图且不隐式写库
      expect(summary.availablePoints).toBe(0);
      expect(summary.updatedAt).toBeNull();

      // 发放后通过管理端路由鉴权查询校验（未登录应 401）
      const unauthAdmin = await app.inject({ method: 'GET', url: '/api/v1/admin/credits/accounts' });
      expect(unauthAdmin.statusCode).toBe(401);
      const unauthMerchant = await app.inject({ method: 'GET', url: '/api/v1/merchant/credits/summary' });
      expect(unauthMerchant.statusCode).toBe(401);
    });
  },
);
