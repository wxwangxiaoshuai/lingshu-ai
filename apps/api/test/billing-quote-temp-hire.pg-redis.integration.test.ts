import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRedisCreditGateAdapter } from '@lingshu/billing';
import {
  createBillingQuoteService,
  createPgCatalogPricingStore,
  createPricingService,
  createRedisCatalogPricingCache,
} from '@lingshu/core-domains/catalog-pricing';
import {
  createCreditQueryPort,
  createCreditService,
  createPgCreditStore,
} from '@lingshu/core-domains/credit';
import {
  agentSessionRepository,
  createDbPool,
  hitlApprovalRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  AgentToolGovernanceRegistry,
  createDbTempHireGateAdapter,
} from '@lingshu/agent-runtime';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  AppError,
  createLogger,
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  TEMP_HIRE_METER_KEY,
  type BillingQuoteSnapshot,
  type HitlApprovalId,
  type SessionId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { requireTestEnv } from '@lingshu/shared/test-env';
import { createAgentHitlService } from '../src/modules/agent/agent-hitl.service.js';
import type { AgentWorkerClient } from '../src/modules/agent/agent-worker.client.js';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;

describe('938 P05 统一报价与计费快照 - 临时雇佣全链路真机 PG+Redis 验收', () => {
  const logger = createLogger('test-billing-quote-938');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let pricingStore: ReturnType<typeof createPgCatalogPricingStore>;
  let pricingCache: ReturnType<typeof createRedisCatalogPricingCache>;
  let pricingService: ReturnType<typeof createPricingService>;
  let creditQueryPort: ReturnType<typeof createCreditQueryPort>;
  let creditService: ReturnType<typeof createCreditService>;
  let billingQuoteService: ReturnType<typeof createBillingQuoteService>;
  let tempHireGate: ReturnType<typeof createDbTempHireGateAdapter>;
  let hitlService: ReturnType<typeof createAgentHitlService>;

  const createdTenantIds: TenantId[] = [];
  const createdSessionIds: SessionId[] = [];
  const createdVersionNumbers: number[] = [];
  let originalMeterSnapshot: Record<string, unknown> | null = null;
  let originalMeterId: string | null = null;

  const adminCtx = {
    actorId: 'usr_admin_938',
    traceId: 'tr_admin_938',
  };

  function makeTenantCtx(tenantId: TenantId, userId: UserId, role: TenantContext['role']): TenantContext {
    return {
      tenantId,
      userId,
      role,
      traceId: `tr_${IdFactory.trace()}`,
      entitlements: {
        planCode: 'LITE',
        canExecuteActiveAiTasks: true,
        allowTempHire: true,
        enabledAgents: ['orchestrator'],
      },
    };
  }

  async function createTestTenantAndSession(role: TenantContext['role'] = 'tenant_owner', initialPoints = 0) {
    const tenantId = IdFactory.tenant();
    const userId = IdFactory.user();
    const sessionId = IdFactory.session();
    createdTenantIds.push(tenantId);
    createdSessionIds.push(sessionId);

    const ctx = makeTenantCtx(tenantId, userId, role);

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        createdBy: userId,
        agentCode: 'orchestrator',
        title: '938 真机测试会话',
      });
    });

    if (initialPoints > 0) {
      await creditService.grantCredits(ctx, {
        bucketCategory: 'MONTHLY_PLAN',
        priority: 10,
        sourceDomain: 'ORDER',
        sourceType: 'SUBSCRIPTION',
        sourceRefId: `ord_938_${tenantId}`,
        points: initialPoints,
        unitValueMicros: 1000,
        expiresAt: new Date(Date.now() + 30 * 86_400_000),
        idempotencyKey: `grant_938_${tenantId}_${initialPoints}`,
      });
    }

    return { tenantId, userId, sessionId, ctx };
  }

  async function ensureTempHireMeterAt(pointsPerUnit: number, unitCostMicros: number, status: 'ACTIVE' | 'ARCHIVED' = 'ACTIVE') {
    const existing = await pricingStore.findMeterByKey(TEMP_HIRE_METER_KEY);
    if (!existing) {
      const created = await pricingService.createMeterAdmin(adminCtx, {
        meterKey: TEMP_HIRE_METER_KEY,
        displayName: '数字员工临时雇佣',
        mode: 'FLAT_UNIT',
        status,
        costConfig: {
          mode: 'FLAT_UNIT',
          unitName: '次',
          unitStep: 1,
          roundingMode: 'CEIL',
          priceBasisUnits: 1,
          unitCostMicros,
        },
        chargeConfig: { strategy: 'FIXED_POINTS', pointsPerUnit },
        freeOnFailure: true,
        planDiscountBps: {},
        changeNote: '938 测试初始化',
      });
      originalMeterId = created.id;
      createdVersionNumbers.push(created.version);
      return created;
    }

    const updated = await pricingService.updateMeterAdmin(adminCtx, TEMP_HIRE_METER_KEY, {
      costConfig: {
        mode: 'FLAT_UNIT',
        unitName: '次',
        unitStep: 1,
        roundingMode: 'CEIL',
        priceBasisUnits: 1,
        unitCostMicros,
      },
      chargeConfig: { strategy: 'FIXED_POINTS', pointsPerUnit },
      freeOnFailure: true,
      planDiscountBps: {},
      changeNote: `938 测试调价 ${pointsPerUnit}`,
    });
    createdVersionNumbers.push(updated.version);
    if (updated.status !== status) {
      const st = await pricingService.updateMeterStatusAdmin(adminCtx, TEMP_HIRE_METER_KEY, {
        status,
        changeNote: `938 测试状态 ${status}`,
      });
      createdVersionNumbers.push(st.version);
      return st;
    }
    return updated;
  }

  beforeAll(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool(testDbUrl!);
    redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
    pricingStore = createPgCatalogPricingStore(dbHandle.db);
    pricingCache = createRedisCatalogPricingCache(redisHandle.client, logger);
    pricingService = createPricingService({ store: pricingStore, cache: pricingCache, logger });
    const creditStore = createPgCreditStore(dbHandle.db);
    creditQueryPort = createCreditQueryPort(creditStore);
    creditService = createCreditService({
      store: creditStore,
      gate: createRedisCreditGateAdapter(redisHandle.client),
      lock: createRedisLock(redisHandle.client, logger),
      logger,
      config: {
        redisAvailTtlSeconds: 21_600,
        maxActiveHoldsPerTenant: 100,
        maxSingleHoldPoints: 1_000_000,
        lowBalanceThresholdPoints: 100,
      },
    });
    billingQuoteService = createBillingQuoteService({ pricingService, creditQueryPort, logger });

    tempHireGate = createDbTempHireGateAdapter({
      db: dbHandle.db,
      billingQuoteService,
      getPlanAgentPolicy: async () => ({
        enabledAgents: ['orchestrator'],
        tempHireableAgents: ['copywriter', 'content_creator'],
      }),
    });

    hitlService = createAgentHitlService({
      db: dbHandle.db,
      redis: redisHandle.client,
      complianceGuard: {
        checkFields: async () => ({ decision: 'PASS', fields: [] }),
      } as unknown as Parameters<typeof createAgentHitlService>[0]['complianceGuard'],
      toolGovernanceRegistry: new AgentToolGovernanceRegistry(),
      workerClient: {
        triggerResume: async () => ({ accepted: true }),
      } as unknown as AgentWorkerClient,
      pricingService,
      creditQueryPort,
      creditService,
      logger,
    });

    // 备份全局 agent.temp_hire 原始行，确保 afterAll 完整还原
    const client = await dbHandle.pool.connect();
    try {
      const res = await client.query('SELECT * FROM pricing_meters WHERE meter_key = $1', [TEMP_HIRE_METER_KEY]);
      if (res.rows[0]) {
        originalMeterSnapshot = res.rows[0];
        originalMeterId = String(res.rows[0].id);
      }
    } finally {
      client.release();
    }
  });

  afterAll(async () => {
    const client = dbHandle ? await dbHandle.pool.connect().catch(() => null) : null;
    if (client) {
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        for (const tid of createdTenantIds) {
          await client.query('DELETE FROM credit_ledger_allocations WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM credit_ledger WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM credit_holds WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM credit_buckets WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM credit_accounts WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM hitl_approvals WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM agent_events WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM agent_ledger_entries WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM agent_runs WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM agent_turns WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM agent_threads WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM agent_sessions WHERE tenant_id = $1', [tid]);
        }

        // 还原全局 agent.temp_hire 计价行并删除测试新增的版本快照
        if (originalMeterSnapshot && createdVersionNumbers.length > 0) {
          for (const ver of createdVersionNumbers) {
            await client.query(
              'DELETE FROM pricing_meter_versions WHERE meter_key = $1 AND version = $2',
              [TEMP_HIRE_METER_KEY, ver],
            );
          }
          await client.query(
            `UPDATE pricing_meters
             SET status = $2, version = $3, cost_config = $4, charge_config = $5,
                 free_on_failure = $6, plan_discount_bps = $7, updated_by = $8,
                 change_note = $9, updated_at = $10
             WHERE meter_key = $1`,
            [
              TEMP_HIRE_METER_KEY,
              originalMeterSnapshot.status,
              originalMeterSnapshot.version,
              originalMeterSnapshot.cost_config,
              originalMeterSnapshot.charge_config,
              originalMeterSnapshot.free_on_failure,
              originalMeterSnapshot.plan_discount_bps,
              originalMeterSnapshot.updated_by,
              originalMeterSnapshot.change_note,
              originalMeterSnapshot.updated_at,
            ],
          );
        } else if (!originalMeterSnapshot && originalMeterId) {
          await client.query('DELETE FROM pricing_meter_versions WHERE meter_key = $1', [TEMP_HIRE_METER_KEY]);
          await client.query('DELETE FROM pricing_meters WHERE id = $1', [originalMeterId]);
        }

        await client.query('COMMIT');
      } catch (cleanupErr) {
        logger.error({ err: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr) }, '938 测试清理失败');
        await client.query('ROLLBACK').catch(() => {});
      } finally {
        client.release();
      }
    }

    if (pricingCache) {
      await pricingCache.invalidateMeter(TEMP_HIRE_METER_KEY).catch(() => {});
    }
    if (redisHandle) {
      for (const tid of createdTenantIds) {
        await redisHandle.client.del(RedisKeys.creditAvail(tid)).catch(() => {});
      }
      await redisHandle.client.quit().catch(() => {});
    }
    if (dbHandle) {
      await dbHandle.pool.end().catch(() => {});
    }
  });

  it('AC-01: 固定价有效期内限时锁价（20分->50分调价后仍按锁定的20分/2000微元结算）', async () => {
    const v1 = await ensureTempHireMeterAt(20, 2000, 'ACTIVE');
    const { tenantId, sessionId, ctx } = await createTestTenantAndSession('tenant_owner', 100);

    const gateRes = await tempHireGate.evaluateBeforeRun({
      ctx,
      sessionId,
      runId: IdFactory.agentRun(),
      agentCode: 'copywriter',
      userText: '帮我写一篇活动文案',
    });
    expect(gateRes.decision).toBe('SUSPEND_HITL');
    if (gateRes.decision !== 'SUSPEND_HITL') return;

    // 确认前管理端调价为 50 分 / 5000 微元
    await ensureTempHireMeterAt(50, 5000, 'ACTIVE');

    const decided = await hitlService.decideApproval(ctx, gateRes.approvalId, {
      decision: 'APPROVED',
      idempotencyKey: `idem_ac01_${gateRes.approvalId}`,
    });
    expect(decided.status).toBe('APPROVED');

    const ledger = await creditQueryPort.findLedgerByIdempotencyKey(ctx, `hitl_temp_hire:${gateRes.approvalId}`);
    expect(ledger).not.toBeNull();
    expect(Math.abs(ledger!.deltaPoints)).toBe(20);
    expect(ledger!.costCnyMicros).toBe(2000);
    expect((ledger!.meta as Record<string, unknown>)?.rateCardVersion).toBe(v1.version);

    const session = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentSessionRepository.findById(tx, tenantId, sessionId),
    );
    expect(session?.tempHiredAgents).toHaveLength(1);
    expect(session?.tempHiredAgents[0]?.agentCode).toBe('copywriter');
  });

  it('AC-02: 报价过期后确认返回 422 BILLING_QUOTE_EXPIRED 且零扣费零放行', async () => {
    await ensureTempHireMeterAt(20, 2000, 'ACTIVE');
    const { tenantId, sessionId, ctx } = await createTestTenantAndSession('tenant_owner', 100);

    const gateRes = await tempHireGate.evaluateBeforeRun({
      ctx,
      sessionId,
      runId: IdFactory.agentRun(),
      agentCode: 'copywriter',
      userText: '写文案',
    });
    if (gateRes.decision !== 'SUSPEND_HITL') throw new Error('expected SUSPEND_HITL');

    // 将 billingQuote 时间区间改为已过期（但审批自身 expiresAt 仍在未来）
    const pastQuoted = new Date(Date.now() - 3600_000).toISOString();
    const pastExpired = new Date(Date.now() - 1800_000).toISOString();
    const ac02Client = await dbHandle.pool.connect();
    try {
      await ac02Client.query('BEGIN');
      await ac02Client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      const rowRes = await ac02Client.query('SELECT original_args FROM hitl_approvals WHERE id = $1', [gateRes.approvalId]);
      const orig = rowRes.rows[0].original_args as Record<string, unknown>;
      const q = orig.billingQuote as BillingQuoteSnapshot;
      await ac02Client.query('UPDATE hitl_approvals SET original_args = $2 WHERE id = $1', [
        gateRes.approvalId,
        JSON.stringify({ ...orig, billingQuote: { ...q, quotedAt: pastQuoted, expiresAt: pastExpired } }),
      ]);
      await ac02Client.query('COMMIT');
    } catch (err) {
      await ac02Client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      ac02Client.release();
    }

    await expect(
      hitlService.decideApproval(ctx, gateRes.approvalId, {
        decision: 'APPROVED',
        idempotencyKey: `idem_ac02_${gateRes.approvalId}`,
      }),
    ).rejects.toMatchObject({ code: 'BILLING_QUOTE_EXPIRED', httpStatus: 422 });

    expect(await creditQueryPort.findLedgerByIdempotencyKey(ctx, `hitl_temp_hire:${gateRes.approvalId}`)).toBeNull();
  });

  it('AC-03: 规则停用时新单 fail-closed 拒建；已锁价旧单仍可按 v1 结算；篡改摘要报 422', async () => {
    await ensureTempHireMeterAt(20, 2000, 'ACTIVE');
    const { tenantId, sessionId, ctx } = await createTestTenantAndSession('tenant_owner', 100);

    // 在 ACTIVE 时创建锁定报价审批单
    const gateRes = await tempHireGate.evaluateBeforeRun({
      ctx,
      sessionId,
      runId: IdFactory.agentRun(),
      agentCode: 'copywriter',
      userText: '锁价单',
    });
    if (gateRes.decision !== 'SUSPEND_HITL') throw new Error('expected SUSPEND_HITL');

    // 停用规则（归档为 ARCHIVED，历史 v1 快照仍为 ACTIVE）
    await pricingService.updateMeterStatusAdmin(adminCtx, TEMP_HIRE_METER_KEY, {
      status: 'ARCHIVED',
      changeNote: '938 AC-03 停用测试',
    });
    const inactiveMeter = await pricingStore.findMeterByKey(TEMP_HIRE_METER_KEY);
    if (inactiveMeter) createdVersionNumbers.push(inactiveMeter.version);

    // 场景 A：停用后新发起入口门禁必须 fail-closed 抛 422（严禁 50 分兜底）
    await expect(
      tempHireGate.evaluateBeforeRun({
        ctx,
        sessionId,
        runId: IdFactory.agentRun(),
        agentCode: 'content_creator',
        userText: '新单测试',
      }),
    ).rejects.toMatchObject({ code: 'BILLING_QUOTE_UNAVAILABLE', httpStatus: 422 });

    // 场景 B：已锁价未过期单在规则停用后仍可按 v1 结算
    const decided = await hitlService.decideApproval(ctx, gateRes.approvalId, {
      decision: 'APPROVED',
      idempotencyKey: `idem_ac03b_${gateRes.approvalId}`,
    });
    expect(decided.status).toBe('APPROVED');
    const ledger = await creditQueryPort.findLedgerByIdempotencyKey(ctx, `hitl_temp_hire:${gateRes.approvalId}`);
    expect(Math.abs(ledger!.deltaPoints)).toBe(20);

    // 场景 C：篡改摘要返回 422 BILLING_QUOTE_INTEGRITY_FAILED
    await ensureTempHireMeterAt(20, 2000, 'ACTIVE');
    const s2 = await createTestTenantAndSession('tenant_owner', 100);
    const gate2 = await tempHireGate.evaluateBeforeRun({
      ctx: s2.ctx,
      sessionId: s2.sessionId,
      runId: IdFactory.agentRun(),
      agentCode: 'copywriter',
      userText: '篡改测试',
    });
    if (gate2.decision !== 'SUSPEND_HITL') throw new Error('expected SUSPEND_HITL');
    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      const rowRes = await client.query('SELECT original_args FROM hitl_approvals WHERE id = $1', [gate2.approvalId]);
      const orig = rowRes.rows[0].original_args as Record<string, unknown>;
      const q = orig.billingQuote as BillingQuoteSnapshot;
      await client.query('UPDATE hitl_approvals SET original_args = $2 WHERE id = $1', [
        gate2.approvalId,
        JSON.stringify({ ...orig, billingQuote: { ...q, snapshotDigest: '0'.repeat(64) } }),
      ]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    await expect(
      hitlService.decideApproval(s2.ctx, gate2.approvalId, {
        decision: 'APPROVED',
        idempotencyKey: `idem_ac03c_${gate2.approvalId}`,
      }),
    ).rejects.toMatchObject({ code: 'BILLING_QUOTE_INTEGRITY_FAILED', httpStatus: 422 });
  });

  it('AC-04: 余额前置预检拦截不建审批单，老板下发充值双帧卡，运营仅文字提示', async () => {
    await ensureTempHireMeterAt(20, 2000, 'ACTIVE');

    const owner = await createTestTenantAndSession('tenant_owner', 10);
    const ownerRes = await tempHireGate.evaluateBeforeRun({
      ctx: owner.ctx,
      sessionId: owner.sessionId,
      runId: IdFactory.agentRun(),
      agentCode: 'copywriter',
      userText: '老板余额不足测试',
    });
    expect(ownerRes.decision).toBe('BLOCK_CREDIT_INSUFFICIENT');
    if (ownerRes.decision !== 'BLOCK_CREDIT_INSUFFICIENT') return;
    expect(ownerRes.requiredPoints).toBe(20);
    expect(ownerRes.availablePoints).toBe(10);
    expect(ownerRes.a2uiSurfaces).toHaveLength(2);
    const ownerApprovals = await withTenantTransaction(dbHandle.db, owner.tenantId, (tx) =>
      hitlApprovalRepository.listBySession(tx, owner.tenantId, owner.sessionId),
    );
    expect(ownerApprovals).toHaveLength(0);

    const op = await createTestTenantAndSession('store_operator', 10);
    const opRes = await tempHireGate.evaluateBeforeRun({
      ctx: op.ctx,
      sessionId: op.sessionId,
      runId: IdFactory.agentRun(),
      agentCode: 'copywriter',
      userText: '运营余额不足测试',
    });
    expect(opRes.decision).toBe('BLOCK_CREDIT_INSUFFICIENT');
    if (opRes.decision !== 'BLOCK_CREDIT_INSUFFICIENT') return;
    expect(opRes.a2uiSurfaces).toBeUndefined();
    expect(opRes.assistantText).toContain('请联系管理员');
  });

  it('AC-05: 建单后余额被耗尽时确认返 402 保持 PENDING，充值后重试成功', async () => {
    await ensureTempHireMeterAt(20, 2000, 'ACTIVE');
    const { tenantId, sessionId, ctx } = await createTestTenantAndSession('tenant_owner', 30);

    const gateRes = await tempHireGate.evaluateBeforeRun({
      ctx,
      sessionId,
      runId: IdFactory.agentRun(),
      agentCode: 'copywriter',
      userText: '余额变动测试',
    });
    if (gateRes.decision !== 'SUSPEND_HITL') throw new Error('expected SUSPEND_HITL');

    await creditService.consumeDirect(ctx, {
      points: 20,
      costCnyMicros: 1000,
      meterKey: 'other.test',
      idempotencyKey: `drain_938_${tenantId}`,
      allowOverdraft: false,
    });

    await expect(
      hitlService.decideApproval(ctx, gateRes.approvalId, {
        decision: 'APPROVED',
        idempotencyKey: `idem_ac05_fail_${gateRes.approvalId}`,
      }),
    ).rejects.toMatchObject({ code: 'BILLING_INSUFFICIENT_CREDITS', httpStatus: 402 });

    const stillPending = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      hitlApprovalRepository.findById(tx, tenantId, gateRes.approvalId),
    );
    expect(stillPending?.status).toBe('PENDING');

    // 充值后重试成功
    await creditService.grantCredits(ctx, {
      bucketCategory: 'MONTHLY_PLAN',
      priority: 10,
      sourceDomain: 'ORDER',
      sourceType: 'SUBSCRIPTION',
      sourceRefId: `ord_topup_938_${tenantId}`,
      points: 50,
      unitValueMicros: 1000,
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
      idempotencyKey: `grant_topup_938_${tenantId}`,
    });

    const decided = await hitlService.decideApproval(ctx, gateRes.approvalId, {
      decision: 'APPROVED',
      idempotencyKey: `idem_ac05_ok_${gateRes.approvalId}`,
    });
    expect(decided.status).toBe('APPROVED');
  });

  it('AC-06: 缺少 billingQuote 快照的旧 PENDING 临雇单严格返回 422', async () => {
    await ensureTempHireMeterAt(20, 2000, 'ACTIVE');
    const { tenantId, userId, sessionId, ctx } = await createTestTenantAndSession('tenant_owner', 100);
    const legacyApprovalId = IdFactory.hitlApproval() as HitlApprovalId;

    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      hitlApprovalRepository.replacePendingAndCreate(tx, tenantId, {
        id: legacyApprovalId,
        sessionId,
        runId: IdFactory.agentRun(),
        agentCode: 'copywriter',
        actionType: 'agent.temp_hire',
        toolName: 'agent.temp_hire',
        toolCallId: 'legacy_call',
        level: 'L2_INLINE_CONFIRM',
        requiredPermission: 'workspace.chat',
        title: '旧临雇单',
        summary: '旧单无快照',
        originalArgs: { agentCode: 'copywriter', userText: 'legacy' },
        requestedBy: userId,
        expiresAt: new Date(Date.now() + 3600_000),
      }),
    );

    await expect(
      hitlService.decideApproval(ctx, legacyApprovalId, {
        decision: 'APPROVED',
        idempotencyKey: `idem_ac06_${legacyApprovalId}`,
      }),
    ).rejects.toMatchObject({ code: 'BILLING_QUOTE_MISSING', httpStatus: 422 });
    expect(await creditQueryPort.findLedgerByIdempotencyKey(ctx, `hitl_temp_hire:${legacyApprovalId}`)).toBeNull();
  });

  it('AC-07 & AC-08: 并发确认至多扣一次放行一次；平台试跑零扣费豁免', async () => {
    await ensureTempHireMeterAt(20, 2000, 'ACTIVE');
    const { tenantId, sessionId, ctx } = await createTestTenantAndSession('tenant_owner', 100);
    const gateRes = await tempHireGate.evaluateBeforeRun({
      ctx,
      sessionId,
      runId: IdFactory.agentRun(),
      agentCode: 'copywriter',
      userText: '并发测试',
    });
    if (gateRes.decision !== 'SUSPEND_HITL') throw new Error('expected SUSPEND_HITL');

    const results = await Promise.allSettled([
      hitlService.decideApproval(ctx, gateRes.approvalId, {
        decision: 'APPROVED',
        idempotencyKey: `idem_ac07_a_${gateRes.approvalId}`,
      }),
      hitlService.decideApproval(ctx, gateRes.approvalId, {
        decision: 'APPROVED',
        idempotencyKey: `idem_ac07_b_${gateRes.approvalId}`,
      }),
    ]);
    const okCount = results.filter((r) => r.status === 'fulfilled').length;
    expect(okCount).toBe(1);

    const summary = await creditQueryPort.getAccountSummary(ctx);
    expect(summary.availablePoints).toBe(80);
    const session = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentSessionRepository.findById(tx, tenantId, sessionId),
    );
    expect(session?.tempHiredAgents).toHaveLength(1);

    // AC-08 平台试跑直接放行
    const platformCtx: TenantContext = {
      tenantId: PLATFORM_TENANT_ID,
      userId: IdFactory.user(),
      role: 'platform_admin',
      traceId: 'tr_platform_938',
      entitlements: {
        planCode: 'LITE',
        canExecuteActiveAiTasks: true,
        allowTempHire: true,
        enabledAgents: ['orchestrator'],
      },
    };
    const platRes = await tempHireGate.evaluateBeforeRun({
      ctx: platformCtx,
      sessionId,
      runId: IdFactory.agentRun(),
      agentCode: 'copywriter',
      userText: '平台试跑',
    });
    expect(platRes.decision).toBe('ALLOW');
  });

  it('D-04 补偿重入: 已落账但审批停在 EXPIRED 时可恢复为 APPROVED 且不重复扣费', async () => {
    await ensureTempHireMeterAt(20, 2000, 'ACTIVE');
    const { tenantId, sessionId, ctx } = await createTestTenantAndSession('tenant_owner', 100);
    const gateRes = await tempHireGate.evaluateBeforeRun({
      ctx,
      sessionId,
      runId: IdFactory.agentRun(),
      agentCode: 'copywriter',
      userText: '补偿测试',
    });
    if (gateRes.decision !== 'SUSPEND_HITL') throw new Error('expected SUSPEND_HITL');

    // 模拟扣费已落账但审批单被扫成 EXPIRED
    await creditService.consumeDirect(ctx, {
      points: 20,
      costCnyMicros: 2000,
      meterKey: TEMP_HIRE_METER_KEY,
      idempotencyKey: `hitl_temp_hire:${gateRes.approvalId}`,
      bizRefId: gateRes.approvalId,
      allowOverdraft: false,
    });
    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      const upd = await client.query(
        `UPDATE hitl_approvals SET status = 'EXPIRED', expires_at = now() - interval '1 hour' WHERE id = $1`,
        [gateRes.approvalId],
      );
      expect(upd.rowCount).toBe(1);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    const recovered = await hitlService.decideApproval(ctx, gateRes.approvalId, {
      decision: 'APPROVED',
      idempotencyKey: `idem_d04_${gateRes.approvalId}`,
    });
    expect(recovered.status).toBe('APPROVED');
    const summary = await creditQueryPort.getAccountSummary(ctx);
    expect(summary.availablePoints).toBe(80);
    const session = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentSessionRepository.findById(tx, tenantId, sessionId),
    );
    expect(session?.tempHiredAgents).toHaveLength(1);
    expect(AppError).toBeDefined();
  });
});
