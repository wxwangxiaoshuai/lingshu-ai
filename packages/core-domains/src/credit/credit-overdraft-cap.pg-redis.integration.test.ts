import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRedisCreditGateAdapter } from '@lingshu/billing';
import {
  createDbPool,
  creditRepository,
  leadConfigRepository,
  leadRepository,
  stores,
  tenants,
  users,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { assertTestPing, requireTestEnv } from '@lingshu/shared/test-env';
import { createLeadAttributionRuleSyncService } from '../lead/lead-attribution-rule-sync.service.js';
import { createLeadEnrichmentService } from '../lead/lead-enrichment.service.js';
import { createCreditService } from './credit.service.js';
import { createPgCreditStore } from './credit.store.js';

describe('T3: -50 overdraft cap (3rd invariant) & 944 lead enrichment PG+Redis integration', () => {
  const logger = createLogger('t3-credit-lead-it', 'silent');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const tenantId: TenantId = IdFactory.tenant();
  const storeId: StoreId = IdFactory.store();
  const userId: UserId = IdFactory.user();
  let ctx: TenantContext;

  beforeAll(async () => {
    const env = requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: env.databaseUrl!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');

    ctx = {
      tenantId,
      storeId,
      userId,
      role: 'tenant_owner',
      traceId: IdFactory.trace(),
    };

    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values({
        id: tenantId,
        name: 'T3 透支与线索测试企业',
        industry: 'OTHER',
        status: 'ACTIVE',
      });
      await tx.insert(stores).values({
        id: storeId,
        tenantId,
        name: '总店',
        status: 'ACTIVE',
      });
      await tx.insert(users).values({
        id: userId,
        tenantId,
        mobile: `138${String(Date.now()).slice(-8)}`,
        displayName: '老板',
        passwordHash: 'it_dummy_hash',
        role: 'tenant_owner',
        status: 'ACTIVE',
      });
    });
  });

  afterAll(async () => {
    if (redisHandle) {
      await redisHandle.client
        .del(RedisKeys.creditAvail(tenantId))
        .catch(() => undefined);
      await redisHandle.close();
    }
    if (dbHandle) {
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        for (const tbl of [
          'lead_activities',
          'lead_touchpoints',
          'lead_attribution_rules',
          'leads',
          'credit_ledger_allocations',
          'credit_ledger',
          'credit_holds',
          'credit_buckets',
          'credit_accounts',
          'users',
          'stores',
        ]) {
          await tx.execute(`DELETE FROM ${tbl} WHERE tenant_id = '${tenantId}'`);
        }
        await tx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
      });
      await dbHandle.close();
    }
  });

  it('caps overdraft at -50 preserving 3rd accounting invariant and enforces concurrent hold limit', async () => {
    const store = createPgCreditStore(dbHandle.db);
    const gate = createRedisCreditGateAdapter(redisHandle.client);
    const lock = createRedisLock(redisHandle.client, logger);
    const creditService = createCreditService({
      store,
      gate,
      lock,
      logger,
      config: {
        redisAvailTtlSeconds: 300,
        lowBalanceThresholdPoints: 100,
        maxActiveHoldsPerTenant: 20,
        maxSingleHoldPoints: 10_000,
      },
    });

    // 1. 先消费到余额 -40（overdraft = 40）
    const h0 = await creditService.holdCredits(ctx, {
      estimatedPoints: 40,
      meterKey: 'wecom.kf_reply',
      idempotencyKey: 't3:init-overdraft-40',
      allowOverdraft: true,
      overdraftLimitPoints: 50,
    });
    await creditService.commitHold(ctx, {
      holdId: h0.holdId,
      actualPoints: 40,
      costCnyMicros: 400_000,
      capOverdraftAtLimit: true,
    });

    // 2. 余额 -40 时 3 并发各预估 8 点（-50 上限下仅允许放行 1 个）
    const concurrent = await Promise.allSettled([
      creditService.holdCredits(ctx, {
        estimatedPoints: 8,
        meterKey: 'wecom.kf_reply',
        idempotencyKey: 't3:conc-1',
        allowOverdraft: true,
        overdraftLimitPoints: 50,
      }),
      creditService.holdCredits(ctx, {
        estimatedPoints: 8,
        meterKey: 'wecom.kf_reply',
        idempotencyKey: 't3:conc-2',
        allowOverdraft: true,
        overdraftLimitPoints: 50,
      }),
      creditService.holdCredits(ctx, {
        estimatedPoints: 8,
        meterKey: 'wecom.kf_reply',
        idempotencyKey: 't3:conc-3',
        allowOverdraft: true,
        overdraftLimitPoints: 50,
      }),
    ]);
    const fulfilled = concurrent.filter((r) => r.status === 'fulfilled');
    const rejected = concurrent.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(2);

    // 释放并发赢家，再精准测试余额 -46 预估 4 实耗 10 尾差封顶（L4 必测反例）
    const winnerHoldId = (fulfilled[0] as PromiseFulfilledResult<{ holdId: import('@lingshu/shared').HoldId }>).value.holdId;
    await creditService.releaseHold(ctx, { holdId: winnerHoldId, reason: 'release_for_cap_test' });

    const h1 = await creditService.holdCredits(ctx, {
      estimatedPoints: 6,
      meterKey: 'wecom.kf_reply',
      idempotencyKey: 't3:to-minus-46',
      allowOverdraft: true,
      overdraftLimitPoints: 50,
    });
    await creditService.commitHold(ctx, {
      holdId: h1.holdId,
      actualPoints: 6,
      costCnyMicros: 60_000,
      capOverdraftAtLimit: true,
    });

    const hCap = await creditService.holdCredits(ctx, {
      estimatedPoints: 4,
      meterKey: 'wecom.kf_reply',
      idempotencyKey: 't3:cap-tail-diff',
      allowOverdraft: true,
      overdraftLimitPoints: 50,
    });
    const commitCap = await creditService.commitHold(ctx, {
      holdId: hCap.holdId,
      actualPoints: 10,
      costCnyMicros: 100_000,
      capOverdraftAtLimit: true,
    });
    // 仅扣 4 点透支（平台吸收 6 点尾差）
    expect(commitCap.overdraftDelta).toBe(4);

    // 第三会计恒等式严格对账通过
    const recon = await creditService.reconcileAccount(null, tenantId, { traceId: ctx.traceId });
    expect(recon.invariantsOk).toBe(true);
    const accBeforeTopup = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      creditRepository.findAccount(tx, tenantId),
    );
    expect(accBeforeTopup?.overdraftPoints).toBe(50);

    // 再充值 100 点 → 先冲抵 50 点透支，净可用精确为 50
    await creditService.grantCredits(ctx, {
      idempotencyKey: 't3:topup-100',
      bucketCategory: 'TOPUP',
      sourceType: 'ORDER_TOPUP',
      sourceDomain: 'ORDER',
      sourceRefId: 'order_t3_100',
      points: 100,
      priority: 200,
      unitValueMicros: 10_000,
      expiresAt: new Date(Date.now() + 365 * 86_400_000),
    });
    const acc = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      creditRepository.findAccount(tx, tenantId),
    );
    expect(acc?.overdraftPoints).toBe(0);
    expect(acc?.totalRemainingPoints).toBe(50);
  });

  it('enriches lead monotonically, protects terminal statuses, and syncs WECOM_PRIVATE attribution rules', async () => {
    const ruleSync = createLeadAttributionRuleSyncService();
    const enrichment = createLeadEnrichmentService(dbHandle.db);

    // 1. WECOM_PRIVATE 归因同步（含 defaultPromisedOffer）与重复暗号 409 冲突
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await ruleSync.upsertSoftAttributionRule(tx, tenantId, {
        storeId,
        sourceChannel: 'WECOM_PRIVATE',
        sourceObjectId: 'wce_test_1',
        sourceObjectName: '抖音探店活码',
        keywordCode: 'WECOM888',
        promisedOffer: '到店免费体验',
        actorUserId: userId,
      });

      const rules = await leadConfigRepository.listAttributionRulesBySourceObject(tx, tenantId, 'wce_test_1');
      expect(rules).toHaveLength(1);
      expect(rules[0]!.sourceObjectType).toBe('WECOM_CHANNEL_ENTRY');
      expect(rules[0]!.defaultPromisedOffer).toBe('到店免费体验');

      await expect(
        ruleSync.upsertSoftAttributionRule(tx, tenantId, {
          storeId,
          sourceChannel: 'WECOM_PRIVATE',
          sourceObjectId: 'wce_test_2',
          sourceObjectName: '冲突活码',
          keywordCode: 'WECOM888',
          actorUserId: userId,
        }),
      ).rejects.toThrow(/ATTRIBUTION_RULE_CONFLICT|占用/);
    });

    // 2. 创建 B 级线索：C 级不降级，A 级升级并写活动日志，WON 终态跳过
    const leadId = IdFactory.lead();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await leadRepository.create(tx, tenantId, {
        id: leadId,
        storeId,
        customerName: '王女士',
        status: 'NEW',
        intentLevel: 'B',
        firstTouchChannel: 'WECOM_PRIVATE',
        firstTouchAttributionMode: 'STRONG',
        lastTouchChannel: 'WECOM_PRIVATE',
        lastTouchAttributionMode: 'STRONG',
        firstTouchAt: new Date(),
        lastTouchAt: new Date(),
        handoffState: 'NONE',
      });
    });

    const noDown = await enrichment.enrichLeadFromAgent(ctx, { leadId, intentLevel: 'C' });
    expect(noDown.updated).toBe(false);
    expect(noDown.effectiveIntentLevel).toBe('B');

    const upgraded = await enrichment.enrichLeadFromAgent(ctx, {
      leadId,
      intentLevel: 'A',
      intentTag: '高意向预约',
      summaryNote: 'AI 识别客户询问周末到店预约',
    });
    expect(upgraded.updated).toBe(true);
    expect(upgraded.effectiveIntentLevel).toBe('A');

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await leadRepository.updateById(tx, tenantId, leadId, { status: 'WON' });
    });
    const terminalSkip = await enrichment.enrichLeadFromAgent(ctx, {
      leadId,
      intentTag: '新标签',
    });
    expect(terminalSkip.updated).toBe(false);
    expect(terminalSkip.skippedReason).toBe('TERMINAL_STATUS');
  });
});
