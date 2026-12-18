import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { CreditGatePort } from '@lingshu/billing';
import { createRedisLock } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { buildTestApp as buildApp, closeTestApp, type TestAppExtras } from './fixtures/build-test-app.js';
import {
  createInMemoryDatabaseState,
  seedInMemoryStore,
  seedInMemoryTenant,
  seedInMemoryUser,
} from './fixtures/in-memory-db.js';
import { hashPassword } from '../src/infra/security/password.js';
import { createInMemoryCreditStore } from './fixtures/stores/credit.in-memory.store.js';
import {
  createCreditMaintenanceJobs,
  createCreditService,
  type CreditMaintenanceJobs,
} from '@lingshu/core-domains/credit';

function makeCtx(tenantId: TenantId, role: TenantContext['role'] = 'tenant_owner', userId?: UserId): TenantContext {
  return {
    traceId: IdFactory.trace(),
    tenantId,
    userId: userId ?? IdFactory.user(),
    role,
  };
}

describe('995 独立积分中心全链路验收与红队集成测试 (AC-01 ~ AC-07)', () => {
  let app: FastifyInstance & TestAppExtras;
  let jobs: CreditMaintenanceJobs;
  let memDb: ReturnType<typeof createInMemoryDatabaseState>;
  let gate: CreditGatePort & { clearAll(): Promise<void> };
  const lowBalanceEvents: Array<{ tenantId: TenantId; signedNetAvailable: number; reason: string }> = [];

  beforeAll(async () => {
    memDb = createInMemoryDatabaseState();
    const creditStore = createInMemoryCreditStore(memDb);
    app = await buildApp({
      inMemoryDb: memDb,
      creditStore,
      creditEventHooks: {
        onLowBalance(evt) {
          lowBalanceEvents.push({
            tenantId: evt.tenantId,
            signedNetAvailable: evt.signedNetAvailable,
            reason: evt.reason,
          });
        },
      },
    });
    gate = app.testCreditGate;
    jobs = createCreditMaintenanceJobs({
      store: creditStore,
      gate,
      creditService: app.creditCenter.creditService,
      lock: app.testLock,
      logger: createLogger('test-credit-jobs', 'silent'),
      redisAvailTtlSeconds: 21_600,
    });
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  it('AC-01：属性驱动发放、透支自动先还债、幂等重放与外部事务回滚零脏数据', async () => {
    const tenantId = IdFactory.tenant();
    const ctx = makeCtx(tenantId);
    const { creditService, creditQueryPort } = app.creditCenter;

    // 先制造 30 点透支负债
    await creditService.consumeDirect(ctx, {
      points: 30,
      meterKey: 'wecom.reply',
      idempotencyKey: 'ac01_od_1',
      costCnyMicros: 1000,
      allowOverdraft: true,
      overdraftLimitPoints: 50,
    });

    // 发放 100 点：30 点自动还债，70 点入桶
    const grant1 = await creditService.grantCredits(ctx, {
      points: 100,
      bucketCategory: 'SUBSCRIPTION',
      priority: 2,
      unitValueMicros: 1000,
      sourceDomain: 'subscription',
      sourceType: 'ORDER_PAID',
      sourceRefId: 'ord_ac01_1',
      idempotencyKey: 'grant_ac01_1',
    });
    expect(grant1.repaidOverdraftPoints).toBe(30);
    expect(grant1.grantedBucketPoints).toBe(70);
    expect(grant1.bucketId).toBeDefined();
    expect(grant1.balanceAfterPoints).toBe(70);
    expect(grant1.overdraftAfterPoints).toBe(0);
    expect(grant1.replayed).toBe(false);
    expect((await gate.getSnapshot(tenantId))?.available).toBe(70);

    // 相同幂等键重放：返回原 bucketId 与原记账快照，不重复入账
    const replay = await creditService.grantCredits(ctx, {
      points: 100,
      bucketCategory: 'SUBSCRIPTION',
      priority: 2,
      unitValueMicros: 1000,
      sourceDomain: 'subscription',
      sourceType: 'ORDER_PAID',
      sourceRefId: 'ord_ac01_1',
      idempotencyKey: 'grant_ac01_1',
    });
    expect(replay.replayed).toBe(true);
    expect(replay.bucketId).toBe(grant1.bucketId);
    expect(replay.balanceAfterPoints).toBe(70);

    // 幂等键参数冲突抛 409
    await expect(
      creditService.grantCredits(ctx, {
        points: 200,
        bucketCategory: 'SUBSCRIPTION',
        priority: 2,
        unitValueMicros: 1000,
        sourceDomain: 'subscription',
        sourceType: 'ORDER_PAID',
        sourceRefId: 'ord_ac01_1',
        idempotencyKey: 'grant_ac01_1',
      }),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'BILLING_IDEMPOTENCY_CONFLICT' });

    const summary = await creditQueryPort.getAccountSummary(ctx);
    expect(summary.availablePoints).toBe(70);
    expect(summary.overdraftPoints).toBe(0);
  });

  it('AC-02：双层并发防穿仓预冻结与 Redis 清空冷启动自愈（含负余额透支防穿仓）', async () => {
    const tenantA = IdFactory.tenant();
    const tenantB = IdFactory.tenant();
    const ctxA = makeCtx(tenantA);
    const ctxB = makeCtx(tenantB);
    const { creditService } = app.creditCenter;

    await creditService.grantCredits(ctxA, {
      points: 1000,
      bucketCategory: 'TOPUP',
      priority: 3,
      unitValueMicros: 1000,
      sourceDomain: 'order',
      sourceType: 'TOPUP',
      sourceRefId: 'ord_ac02_a',
      idempotencyKey: 'grant_ac02_a',
    });
    await creditService.consumeDirect(ctxB, {
      points: 40,
      meterKey: 'wecom.reply',
      idempotencyKey: 'od_ac02_b',
      costCnyMicros: 0,
      allowOverdraft: true,
      overdraftLimitPoints: 50,
    });

    // 清空 Redis 模拟冷启动/驱逐
    await gate.clearAll();

    // 租户 A 并发 15 笔 hold(100) -> 恰 10 成功、5 返回 402
    const results = await Promise.allSettled(
      Array.from({ length: 15 }, (_, i) =>
        creditService.holdCredits(ctxA, {
          estimatedPoints: 100,
          meterKey: 'llm.deepseek',
          idempotencyKey: `hold_ac02_${i}`,
        }),
      ),
    );
    const okHolds = results
      .filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof creditService.holdCredits>>> => r.status === 'fulfilled')
      .map((r) => r.value);
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(okHolds).toHaveLength(10);
    expect(rejected).toHaveLength(5);

    // 释放其中 2 笔 -> Redis 可用变为 200
    await creditService.releaseHold(ctxA, { holdId: okHolds[0]!.holdId, reason: 'cancel_1' });
    await creditService.releaseHold(ctxA, { holdId: okHolds[1]!.holdId, reason: 'cancel_2' });
    expect((await gate.getSnapshot(tenantA))?.available).toBe(200);

    // 租户 B 冷启动自动回填 -40，申请 20 点因 -40 - 20 < -50 被 402 拒绝
    await expect(
      creditService.holdCredits(ctxB, {
        estimatedPoints: 20,
        meterKey: 'wecom.reply',
        idempotencyKey: 'hold_ac02_b_over',
        allowOverdraft: true,
        overdraftLimitPoints: 50,
      }),
    ).rejects.toMatchObject({ httpStatus: 402, code: 'BILLING_INSUFFICIENT_CREDITS' });
    expect((await gate.getSnapshot(tenantB))?.available).toBe(-40);
  });

  it('AC-03：跨桶 PRIORITY_THEN_FEFO 整数毛利结算、实耗超预估入透支与 EXPIRED 迟到结算', async () => {
    const tenantId = IdFactory.tenant();
    const ctx = makeCtx(tenantId);
    const { creditService } = app.creditCenter;
    const now = Date.now();

    await creditService.grantCredits(ctx, {
      points: 40,
      bucketCategory: 'GIFT',
      priority: 1,
      expiresAt: new Date(now + 3 * 86_400_000),
      unitValueMicros: 0,
      sourceDomain: 'marketing',
      sourceType: 'GIFT',
      sourceRefId: 'gift_1',
      idempotencyKey: 'ac03_g1',
    });
    await creditService.grantCredits(ctx, {
      points: 100,
      bucketCategory: 'SUBSCRIPTION',
      priority: 2,
      expiresAt: new Date(now + 10 * 86_400_000),
      unitValueMicros: 1000,
      sourceDomain: 'subscription',
      sourceType: 'MONTHLY',
      sourceRefId: 'sub_1',
      idempotencyKey: 'ac03_g2',
    });
    await creditService.grantCredits(ctx, {
      points: 200,
      bucketCategory: 'TOPUP',
      priority: 3,
      expiresAt: null,
      unitValueMicros: 1200,
      sourceDomain: 'order',
      sourceType: 'TOPUP',
      sourceRefId: 'topup_1',
      idempotencyKey: 'ac03_g3',
    });

    // ① 正常跨 3 桶结算 150 点 -> revenueCnyMicros = 0*40 + 1000*100 + 1200*10 = 112,000
    const h1 = await creditService.holdCredits(ctx, {
      estimatedPoints: 100,
      meterKey: 'llm.chat',
      idempotencyKey: 'ac03_h1',
    });
    const c1 = await creditService.commitHold(ctx, { holdId: h1.holdId, actualPoints: 150, costCnyMicros: 50_000 });
    expect(c1.allocations).toHaveLength(3);
    expect(c1.revenueCnyMicros).toBe(112_000);
    expect(c1.overdraftDelta).toBe(0);

    // 幂等重放校验 actualPoints 冲突
    const c1Replay = await creditService.commitHold(ctx, { holdId: h1.holdId, actualPoints: 150, costCnyMicros: 50_000 });
    expect(c1Replay.replayed).toBe(true);
    expect(c1Replay.allocations).toHaveLength(3);
    await expect(
      creditService.commitHold(ctx, { holdId: h1.holdId, actualPoints: 160, costCnyMicros: 50_000 }),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'BILLING_IDEMPOTENCY_CONFLICT' });

    // ② 实耗超余额 30 点 -> 扣尽桶 3 后记 30 点透支 + 触发低余额钩子
    const h2 = await creditService.holdCredits(ctx, {
      estimatedPoints: 190,
      meterKey: 'llm.chat',
      idempotencyKey: 'ac03_h2',
    });
    const c2 = await creditService.commitHold(ctx, { holdId: h2.holdId, actualPoints: 220, costCnyMicros: 60_000 });
    expect(c2.overdraftDelta).toBe(30);
    expect(lowBalanceEvents.some((e) => e.tenantId === tenantId)).toBe(true);

    // ③ 制造一笔超时被扫表置 EXPIRED 的 Hold -> 迟到结算 Late Commit
    const hLate = await creditService.holdCredits(ctx, {
      estimatedPoints: 10,
      meterKey: 'llm.chat',
      idempotencyKey: 'ac03_hlate',
      allowOverdraft: true,
      overdraftLimitPoints: 50,
    });
    // 手动将 expiresAt 拨至过去并执行扫表
    const holdRow = memDb.creditHolds.get(hLate.holdId)!;
    memDb.creditHolds.set(hLate.holdId, { ...holdRow, expiresAt: new Date(Date.now() - 10_000) });
    const sweep = await jobs.holdExpirySweepJob.runOnce({ tenantId });
    expect(sweep.expiredCount).toBe(1);
    expect(memDb.creditAccounts.get(tenantId)?.heldPoints).toBe(0);

    const lateRes = await creditService.commitHold(ctx, { holdId: hLate.holdId, actualPoints: 10, costCnyMicros: 1000 });
    expect(lateRes.lateCommitted).toBe(true);
    expect(lateRes.overdraftDelta).toBe(10);
    expect(memDb.creditAccounts.get(tenantId)?.heldPoints).toBe(0);
    expect(memDb.creditAccounts.get(tenantId)?.overdraftPoints).toBe(40);

    // ④ 已 RELEASED 结算返回 409 CREDIT_HOLD_ALREADY_RELEASED
    const hRel = await creditService.holdCredits(ctx, {
      estimatedPoints: 5,
      meterKey: 'llm.chat',
      idempotencyKey: 'ac03_hrel',
      allowOverdraft: true,
      overdraftLimitPoints: 50,
    });
    await creditService.releaseHold(ctx, { holdId: hRel.holdId, reason: 'abort' });
    await expect(
      creditService.commitHold(ctx, { holdId: hRel.holdId, actualPoints: 5, costCnyMicros: 0 }),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'CREDIT_HOLD_ALREADY_RELEASED' });

    // 对账验证三项会计恒等式全通过
    const recon = await creditService.reconcileAccount(null, tenantId);
    expect(recon.invariantsOk).toBe(true);
  });

  it('AC-04：消费故障精准回冲（原桶 + 7 天补偿桶 + 原透支冲减 + 连续部分回冲）', async () => {
    const tenantId = IdFactory.tenant();
    const ctx = makeCtx(tenantId);
    const { creditService } = app.creditCenter;
    const now = Date.now();

    const g1 = await creditService.grantCredits(ctx, {
      points: 40,
      bucketCategory: 'GIFT',
      priority: 1,
      expiresAt: new Date(now + 60_000),
      unitValueMicros: 0,
      sourceDomain: 'marketing',
      sourceType: 'GIFT',
      sourceRefId: 'ac04_b1',
      idempotencyKey: 'ac04_g1',
    });
    const g2 = await creditService.grantCredits(ctx, {
      points: 60,
      bucketCategory: 'TOPUP',
      priority: 2,
      expiresAt: new Date(now + 20 * 86_400_000),
      unitValueMicros: 1000,
      sourceDomain: 'order',
      sourceType: 'TOPUP',
      sourceRefId: 'ac04_b2',
      idempotencyKey: 'ac04_g2',
    });

    // 消耗 130 点：桶 1 扣 40 + 桶 2 扣 60 + 透支 30
    const consume = await creditService.consumeDirect(ctx, {
      points: 130,
      meterKey: 'llm.chat',
      idempotencyKey: 'ac04_c1',
      costCnyMicros: 10_000,
      allowOverdraft: true,
      overdraftLimitPoints: 50,
    });
    expect(consume.overdraftDelta).toBe(30);

    // 后续充值 10 点还掉 10 点透支 -> 当前 overdraftPoints = 20；同时模拟桶 1 已过期
    await creditService.grantCredits(ctx, {
      points: 10,
      bucketCategory: 'TOPUP',
      priority: 3,
      unitValueMicros: 1000,
      sourceDomain: 'order',
      sourceType: 'TOPUP',
      sourceRefId: 'ac04_repay',
      idempotencyKey: 'ac04_g3',
    });
    const b1 = memDb.creditBuckets.get(g1.bucketId!)!;
    memDb.creditBuckets.set(g1.bucketId!, { ...b1, expiresAt: new Date(Date.now() - 1000) });

    // 分两次部分回冲合计全额 130 点（50 + 80）
    const r1 = await creditService.refundConsumption(ctx, {
      originalLedgerId: consume.ledgerId,
      refundPoints: 50,
      reason: 'partial_1',
      idempotencyKey: 'ac04_r1',
    });
    const r2 = await creditService.refundConsumption(ctx, {
      originalLedgerId: consume.ledgerId,
      refundPoints: 80,
      reason: 'partial_2',
      idempotencyKey: 'ac04_r2',
    });
    expect(r1.compensationPoints + r2.compensationPoints).toBe(50); // 40(过期桶1) + 10(已还清透支)
    expect(r1.restoredToOriginalPoints + r2.restoredToOriginalPoints).toBe(60); // 桶2恢复60
    expect(r1.reducedOverdraftPoints + r2.reducedOverdraftPoints).toBe(20); // 冲减剩余20透支
    expect(memDb.creditBuckets.get(g2.bucketId!)?.status).toBe('ACTIVE');
    expect(memDb.creditBuckets.get(g2.bucketId!)?.remainingPoints).toBe(60);
    expect(memDb.creditAccounts.get(tenantId)?.overdraftPoints).toBe(0);

    // 超额回冲返回 409
    await expect(
      creditService.refundConsumption(ctx, {
        originalLedgerId: consume.ledgerId,
        refundPoints: 10,
        reason: 'over',
        idempotencyKey: 'ac04_r3',
      }),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'CREDIT_REFUND_EXCEEDS_CONSUMED' });

    expect((await creditService.reconcileAccount(null, tenantId)).invariantsOk).toBe(true);
  });

  it('AC-05：来源批次双模式回收（含还债防错配与在途 Hold 约束下的部分回收保 ACTIVE）', async () => {
    const tenantId = IdFactory.tenant();
    const ctx = makeCtx(tenantId);
    const { creditService, creditQueryPort } = app.creditCenter;

    // 原有 30 点透支债 + 无关赠分桶 500 点
    await creditService.consumeDirect(ctx, {
      points: 30,
      meterKey: 'wecom.reply',
      idempotencyKey: 'ac05_od',
      costCnyMicros: 0,
      allowOverdraft: true,
      overdraftLimitPoints: 50,
    });
    const grantOrd = await creditService.grantCredits(ctx, {
      points: 1000,
      bucketCategory: 'TOPUP',
      priority: 3,
      unitValueMicros: 1000,
      sourceDomain: 'order',
      sourceType: 'TOPUP',
      sourceRefId: 'ord_repay_1',
      idempotencyKey: 'ac05_g_ord',
    });
    const giftOrd = await creditService.grantCredits(ctx, {
      points: 500,
      bucketCategory: 'GIFT',
      priority: 1,
      unitValueMicros: 0,
      sourceDomain: 'marketing',
      sourceType: 'GIFT',
      sourceRefId: 'gift_unrelated',
      idempotencyKey: 'ac05_g_gift',
    });

    const usage = await creditQueryPort.getSourceBatchUsage(ctx, 'order', 'ord_repay_1');
    expect(usage).toEqual({
      sourceDomain: 'order',
      sourceRefId: 'ord_repay_1',
      grantedPoints: 1000,
      repaidOverdraftPoints: 30,
      consumedPoints: 0,
      remainingPoints: 970,
    });

    // STRICT_FULL 因 repaidOverdraftPoints=30 > 0 必须拒收
    await expect(
      creditService.revokeBySource(ctx, {
        sourceDomain: 'order',
        sourceRefId: 'ord_repay_1',
        mode: 'STRICT_FULL',
        reason: 'refund',
        idempotencyKey: 'ac05_rev_strict',
      }),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'CREDIT_BUCKET_ALREADY_CONSUMED' });

    // REVOKE_REMAINING 仅回收 970 点，无关赠分桶 500 点完好
    const rev = await creditService.revokeBySource(ctx, {
      sourceDomain: 'order',
      sourceRefId: 'ord_repay_1',
      mode: 'REVOKE_REMAINING',
      reason: 'refund',
      idempotencyKey: 'ac05_rev_rem',
    });
    expect(rev.revokedPoints).toBe(970);
    expect(rev.unrecoverablePoints).toBe(30);
    expect(memDb.creditBuckets.get(grantOrd.bucketId!)?.status).toBe('REVOKED');
    expect(memDb.creditBuckets.get(giftOrd.bucketId!)?.remainingPoints).toBe(500);

    // 红队用例 P0-3：在途 HELD 约束下 REVOKE_REMAINING 部分回收桶须保持 ACTIVE 且恒等式成立
    const tenantP = IdFactory.tenant();
    const ctxP = makeCtx(tenantP);
    const gP = await creditService.grantCredits(ctxP, {
      points: 1000,
      bucketCategory: 'TOPUP',
      priority: 3,
      unitValueMicros: 1000,
      sourceDomain: 'order',
      sourceType: 'TOPUP',
      sourceRefId: 'ord_partial_hold',
      idempotencyKey: 'ac05_p_g',
    });
    await creditService.holdCredits(ctxP, {
      estimatedPoints: 600,
      meterKey: 'llm.chat',
      idempotencyKey: 'ac05_p_h',
    });
    const revP = await creditService.revokeBySource(ctxP, {
      sourceDomain: 'order',
      sourceRefId: 'ord_partial_hold',
      mode: 'REVOKE_REMAINING',
      reason: 'partial_refund',
      idempotencyKey: 'ac05_p_rev',
    });
    expect(revP.revokedPoints).toBe(400);
    expect(revP.partialRevokedBucketIds).toEqual([gP.bucketId]);
    expect(memDb.creditBuckets.get(gP.bucketId!)?.status).toBe('ACTIVE');
    expect(memDb.creditBuckets.get(gP.bucketId!)?.remainingPoints).toBe(600);
    expect((await creditService.reconcileAccount(null, tenantP)).invariantsOk).toBe(true);
  });

  it('AC-06：三大守护任务（超时 Hold 回收、过期桶核销、PG↔Redis 对账自愈）', async () => {
    const tenantId = IdFactory.tenant();
    const ctx = makeCtx(tenantId);
    const { creditService } = app.creditCenter;

    const gExp = await creditService.grantCredits(ctx, {
      points: 200,
      bucketCategory: 'GIFT',
      priority: 1,
      expiresAt: new Date(Date.now() + 60_000),
      unitValueMicros: 0,
      sourceDomain: 'marketing',
      sourceType: 'GIFT',
      sourceRefId: 'ac06_exp',
      idempotencyKey: 'ac06_g1',
    });
    await creditService.grantCredits(ctx, {
      points: 500,
      bucketCategory: 'TOPUP',
      priority: 3,
      unitValueMicros: 1000,
      sourceDomain: 'order',
      sourceType: 'TOPUP',
      sourceRefId: 'ac06_keep',
      idempotencyKey: 'ac06_g2',
    });
    const h = await creditService.holdCredits(ctx, {
      estimatedPoints: 100,
      meterKey: 'llm.chat',
      idempotencyKey: 'ac06_h1',
    });

    // 模拟 Hold 超时、桶过期、且人为篡改 Redis 制造 500 点漂移
    memDb.creditHolds.set(h.holdId, { ...memDb.creditHolds.get(h.holdId)!, expiresAt: new Date(Date.now() - 5000) });
    memDb.creditBuckets.set(gExp.bucketId!, {
      ...memDb.creditBuckets.get(gExp.bucketId!)!,
      expiresAt: new Date(Date.now() - 5000),
    });

    const holdRes = await jobs.holdExpirySweepJob.runOnce({ tenantId });
    expect(holdRes.expiredCount).toBe(1);
    const bucketRes = await jobs.bucketExpirySweepJob.runOnce({ tenantId });
    expect(bucketRes.expiredPointsTotal).toBe(200);

    // 篡改 Redis 余额（给一个更高的假版本或同版本漂移值）
    const curVer = memDb.creditAccounts.get(tenantId)!.version;
    await gate.syncAvailable(tenantId, 1000, curVer, 3600);
    const reconRes = await jobs.reconciliationJob.runOnce({ tenantId });
    expect(reconRes.driftCount).toBe(1);
    expect(reconRes.anomalyCount).toBe(0);
    expect((await gate.getSnapshot(tenantId))?.available).toBe(500);
  });

  it('AC-07：账户风控冻结语义、管理端防穿仓调账与审计留痕', async () => {
    const tenantId = IdFactory.tenant();
    const merchantCtx = makeCtx(tenantId, 'tenant_owner');
    const adminCtx = makeCtx('tn_platform' as TenantId, 'platform_admin');
    const { creditService } = app.creditCenter;

    await creditService.grantCredits(merchantCtx, {
      points: 1000,
      bucketCategory: 'TOPUP',
      priority: 3,
      unitValueMicros: 1000,
      sourceDomain: 'order',
      sourceType: 'TOPUP',
      sourceRefId: 'ac07_topup',
      idempotencyKey: 'ac07_g1',
    });
    const h = await creditService.holdCredits(merchantCtx, {
      estimatedPoints: 800,
      meterKey: 'llm.chat',
      idempotencyKey: 'ac07_h1',
    });

    // ① 管理员冻结账户：拦截新 hold/consumeDirect，放行在途 commitHold 与 grantCredits
    await creditService.updateAccountStatus(adminCtx, { tenantId, status: 'FROZEN', reason: '风控核查' });
    await expect(
      creditService.holdCredits(merchantCtx, { estimatedPoints: 10, meterKey: 'llm.chat', idempotencyKey: 'ac07_h_blocked' }),
    ).rejects.toMatchObject({ httpStatus: 403, code: 'CREDIT_ACCOUNT_FROZEN' });
    await expect(
      creditService.consumeDirect(merchantCtx, { points: 10, meterKey: 'llm.chat', idempotencyKey: 'ac07_c_blocked', costCnyMicros: 0 }),
    ).rejects.toMatchObject({ httpStatus: 403, code: 'CREDIT_ACCOUNT_FROZEN' });

    // 冻结态放行 grantCredits
    const grantWhileFrozen = await creditService.grantCredits(merchantCtx, {
      points: 100,
      bucketCategory: 'GIFT',
      priority: 1,
      unitValueMicros: 0,
      sourceDomain: 'marketing',
      sourceType: 'GIFT',
      sourceRefId: 'ac07_frozen_gift',
      idempotencyKey: 'ac07_g_frozen',
    });
    expect(grantWhileFrozen.grantedBucketPoints).toBe(100);

    // ② 解冻后负向调账：净可用 1100 - 800 = 300 -> -500 返回 409，-100 成功并写 audit_logs
    await creditService.updateAccountStatus(adminCtx, { tenantId, status: 'ACTIVE', reason: '核查通过' });
    await expect(
      creditService.adjustCredits(adminCtx, {
        tenantId,
        deltaPoints: -500,
        reason: '超额扣减测试',
        idempotencyKey: 'ac07_adj_fail',
      }),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'CREDIT_INSUFFICIENT_BALANCE_FOR_ADJUST' });

    const adjOk = await creditService.adjustCredits(adminCtx, {
      tenantId,
      deltaPoints: -100,
      reason: '人工核减',
      idempotencyKey: 'ac07_adj_ok',
    });
    expect(adjOk.balanceAfterPoints).toBe(1000);

    // 同一幂等键先负调再正调返回 409（复评微调 #2）
    await expect(
      creditService.adjustCredits(adminCtx, {
        tenantId,
        deltaPoints: 50,
        reason: '冲突调账',
        idempotencyKey: 'ac07_adj_ok',
      }),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'BILLING_IDEMPOTENCY_CONFLICT' });

    // 冻结态放行在途 commitHold 验证
    await creditService.updateAccountStatus(adminCtx, { tenantId, status: 'FROZEN', reason: '二次冻结测结算' });
    const settled = await creditService.commitHold(merchantCtx, { holdId: h.holdId, actualPoints: 500, costCnyMicros: 10_000 });
    expect(settled.actualPoints).toBe(500);

    // 审计日志均已落盘
    const creditAudits = memDb.auditLogs.filter((a) => a.tenantId === tenantId && a.action.startsWith('credit.'));
    expect(creditAudits.length).toBeGreaterThanOrEqual(4);
    expect((await creditService.reconcileAccount(null, tenantId)).invariantsOk).toBe(true);
  });

  it('评审回归 P0-1 / P1-1 / P2-1：行锁先于到期桶查询、余额见底 Hold 幂等重放不误报 402、回冲整数入参校验', async () => {
    const tenantId = IdFactory.tenant();
    const ctx = makeCtx(tenantId);
    const { creditService } = app.creditCenter;

    // P1-1：余额 100 点，首次 hold(100) 使 Redis 余额归 0，随后相同幂等键重放应返回 replayed=true 而非 402
    await creditService.grantCredits(ctx, {
      points: 100,
      bucketCategory: 'TOPUP',
      priority: 3,
      unitValueMicros: 1000,
      sourceDomain: 'order',
      sourceType: 'TOPUP',
      sourceRefId: 'ord_p1_1',
      idempotencyKey: 'grant_p1_1',
    });
    const firstHold = await creditService.holdCredits(ctx, {
      estimatedPoints: 100,
      meterKey: 'llm.deepseek',
      idempotencyKey: 'hold_p1_zero_bal',
    });
    expect(firstHold.replayed).toBe(false);
    expect((await gate.getSnapshot(tenantId))?.available).toBe(0);

    const replayHold = await creditService.holdCredits(ctx, {
      estimatedPoints: 100,
      meterKey: 'llm.deepseek',
      idempotencyKey: 'hold_p1_zero_bal',
    });
    expect(replayHold.replayed).toBe(true);
    expect(replayHold.holdId).toBe(firstHold.holdId);

    // 相同幂等键参数冲突抛 409，而非 402
    await expect(
      creditService.holdCredits(ctx, {
        estimatedPoints: 80,
        meterKey: 'llm.deepseek',
        idempotencyKey: 'hold_p1_zero_bal',
      }),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'BILLING_IDEMPOTENCY_CONFLICT' });

    // 新幂等键在余额见底时仍准确抛 402
    await expect(
      creditService.holdCredits(ctx, {
        estimatedPoints: 10,
        meterKey: 'llm.deepseek',
        idempotencyKey: 'hold_p1_new_key',
      }),
    ).rejects.toMatchObject({ httpStatus: 402, code: 'BILLING_INSUFFICIENT_CREDITS' });

    // P2-1：refundConsumption 拦截非整数 refundPoints 与非法 compensationTtlDays
    const committed = await creditService.commitHold(ctx, {
      holdId: firstHold.holdId,
      actualPoints: 50,
      costCnyMicros: 1000,
    });
    await expect(
      creditService.refundConsumption(ctx, {
        originalLedgerId: committed.ledgerId,
        refundPoints: 10.5,
        reason: '浮点非法入参',
        idempotencyKey: 'refund_float_invalid',
      }),
    ).rejects.toMatchObject({ httpStatus: 422, code: 'VALIDATION_FAILED' });
    await expect(
      creditService.refundConsumption(ctx, {
        originalLedgerId: committed.ledgerId,
        refundPoints: 10,
        compensationTtlDays: 0,
        reason: '非法补偿天数',
        idempotencyKey: 'refund_ttl_invalid',
      }),
    ).rejects.toMatchObject({ httpStatus: 422, code: 'VALIDATION_FAILED' });

    // P0-1：验证 reconcileAccount 与 expireTenantBuckets 严格先锁 credit_accounts 再查到期桶
    const callOrder: string[] = [];
    const baseStore = createInMemoryCreditStore(memDb);
    const spyStore: typeof baseStore = {
      ...baseStore,
      async ensureAndLockAccount(tx, tid) {
        callOrder.push('ensureAndLockAccount');
        return baseStore.ensureAndLockAccount(tx, tid);
      },
      async findExpiredActiveBuckets(tx, tid, now) {
        callOrder.push('findExpiredActiveBuckets');
        return baseStore.findExpiredActiveBuckets(tx, tid, now);
      },
    };
    const spyLogger = createLogger('credit-spy-test', 'silent');
    const spyService = createCreditService({
      store: spyStore,
      gate,
      lock: createRedisLock(app.testRedis, spyLogger),
      logger: spyLogger,
      config: {
        redisAvailTtlSeconds: 3600,
        maxActiveHoldsPerTenant: 100,
        maxSingleHoldPoints: 100_000,
        lowBalanceThresholdPoints: 100,
      },
    });
    callOrder.length = 0;
    await spyService.reconcileAccount(null, tenantId);
    expect(callOrder.slice(0, 2)).toEqual(['ensureAndLockAccount', 'findExpiredActiveBuckets']);

    callOrder.length = 0;
    await spyService.expireTenantBuckets(tenantId);
    expect(callOrder.slice(0, 2)).toEqual(['ensureAndLockAccount', 'findExpiredActiveBuckets']);
  });

  it('HTTP 路由与 RBAC 集成：商家端 billing.view 隔离与管理端运维控制面全链路', async () => {
    const extractCookie = (setCookie: string | string[] | undefined): string => {
      const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
      return first ? (first.split(';')[0] ?? '') : '';
    };

    const passwordHash = await hashPassword('CreditPass1!');
    const tenantId = IdFactory.tenant();
    const storeId = IdFactory.store();
    const ownerId = IdFactory.user();
    const managerId = IdFactory.user();
    const operatorId = IdFactory.user();
    const adminId = IdFactory.user();

    const now = new Date();
    seedInMemoryTenant(memDb, { id: tenantId, name: '积分路由测试企业', industry: 'retail', status: 'ACTIVE' });
    seedInMemoryStore(memDb, { id: storeId, tenantId, name: '总部旗舰店' });
    seedInMemoryUser(memDb, {
      id: ownerId,
      tenantId,
      storeId,
      mobile: '13995000001',
      displayName: '主理人',
      passwordHash,
      role: 'tenant_owner',
      status: 'ACTIVE',
      createdAt: now,
    });
    seedInMemoryUser(memDb, {
      id: managerId,
      tenantId,
      storeId,
      mobile: '13995000002',
      displayName: '店长',
      passwordHash,
      role: 'store_manager',
      status: 'ACTIVE',
      createdAt: now,
    });
    seedInMemoryUser(memDb, {
      id: operatorId,
      tenantId,
      storeId,
      mobile: '13995000003',
      displayName: '运营专员',
      passwordHash,
      role: 'store_operator',
      status: 'ACTIVE',
      createdAt: now,
    });
    seedInMemoryUser(memDb, {
      id: adminId,
      tenantId: 'tn_platform' as TenantId,
      storeId: null,
      mobile: '13995000099',
      displayName: '平台财务管理员',
      passwordHash,
      role: 'platform_admin',
      status: 'ACTIVE',
      createdAt: now,
    });

    const loginMerchant = async (mobile: string) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/login/password',
        payload: { mobile, password: 'CreditPass1!' },
      });
      expect(res.statusCode).toBe(200);
      return extractCookie(res.headers['set-cookie']);
    };

    const ownerCookie = await loginMerchant('13995000001');
    const managerCookie = await loginMerchant('13995000002');
    const operatorCookie = await loginMerchant('13995000003');
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/login',
      payload: { mobile: '13995000099', password: 'CreditPass1!' },
    });
    expect(adminLogin.statusCode).toBe(200);
    const adminCookie = extractCookie(adminLogin.headers['set-cookie']);

    // 管理端正向调账 + 查询全套只读接口
    const adjRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/credits/adjust',
      headers: { cookie: adminCookie },
      payload: {
        tenantId,
        deltaPoints: 500,
        reason: '路由集成测试入账',
        idempotencyKey: 'http_adj_500',
      },
    });
    expect(adjRes.statusCode).toBe(200);
    expect(adjRes.json().data.balanceAfterPoints).toBe(500);

    // 商家端：主理人与店长可访问 summary/buckets/ledger，运营专员无 billing.view 被 403 拦截
    const ownerSummary = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/credits/summary',
      headers: { cookie: ownerCookie },
    });
    expect(ownerSummary.statusCode).toBe(200);
    expect(ownerSummary.json().data.availablePoints).toBe(500);

    const managerBuckets = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/credits/buckets?page=1&pageSize=10',
      headers: { cookie: managerCookie },
    });
    expect(managerBuckets.statusCode).toBe(200);
    expect(managerBuckets.json().data.items).toHaveLength(1);

    const managerLedger = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/credits/ledger?page=1&pageSize=10',
      headers: { cookie: managerCookie },
    });
    expect(managerLedger.statusCode).toBe(200);
    expect(managerLedger.json().data.items.length).toBeGreaterThanOrEqual(1);

    const operatorBlocked = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/credits/summary',
      headers: { cookie: operatorCookie },
    });
    expect(operatorBlocked.statusCode).toBe(403);

    // 管理端：冻结、对账重建、应急任务触发与非法任务名拦截
    const freezeRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/credits/accounts/${tenantId}/status`,
      headers: { cookie: adminCookie },
      payload: { status: 'FROZEN', reason: '路由风控冻结测试' },
    });
    expect(freezeRes.statusCode).toBe(200);
    expect(freezeRes.json().data.status).toBe('FROZEN');

    const reconRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/credits/accounts/${tenantId}/reconcile`,
      headers: { cookie: adminCookie },
    });
    expect(reconRes.statusCode).toBe(200);
    expect(reconRes.json().data.invariantsOk).toBe(true);

    const removedOldJob = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/credits/jobs/reconciliation/run',
      headers: { cookie: adminCookie },
      payload: { tenantId },
    });
    expect(removedOldJob.statusCode).toBe(404);
  });
});
