import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDbPool,
  agentPresets,
  leadRepository,
  stores,
  tenants,
  users,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  type HandoffId,
  type LeadId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { createLeadAttributionQueryService } from './lead-attribution-query.service.js';
import { createLeadDomainEventBus } from './lead-event-bus.js';
import { createLeadHandoffBusService } from './lead-handoff-bus.service.js';
import { createLeadIngestService } from './lead-ingest.service.js';
import { createLeadManagementService } from './lead-management.service.js';
import { createLeadSlaSweepService } from './lead-sla-sweep.service.js';
import type { CreditQueryPort } from '../credit/credit-query.port.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;
const describePgRedis = describe;

describePgRedis('944 Lead Pool & Handoff Bus — PG 16 + Redis 7 真机集成测试', () => {
  const logger = createLogger('lead-integration-test');
  const presetId = IdFactory.agentPreset();
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const tenantId: TenantId = IdFactory.tenant();
  const storeId: StoreId = IdFactory.store();
  const ownerId: UserId = IdFactory.user();
  let ownerCtx: TenantContext;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    // 空库只补本场景的承接员工，清理时按随机主键删除，保留环境已有的官方配置。
    await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      tx.insert(agentPresets).values({
        id: presetId, agentCode: 'wecom_basic', name: '企微基础客服', status: 'ACTIVE',
      }).onConflictDoNothing(),
    );
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values({
        id: tenantId,
        name: `944 集成测试门店租户_${tenantId.slice(-6)}`,
        industry: 'GENERAL',
        status: 'ACTIVE',
        entitlementsSnapshot: {
          planCode: 'PRO',
          allowTempHire: true,
          canExecuteActiveAiTasks: true,
          enabledAgents: ['orchestrator', 'wecom_basic'],
        },
      });
      await tx.insert(stores).values({
        id: storeId,
        tenantId,
        name: '测试旗舰店',
        status: 'ACTIVE',
      });
      await tx.insert(users).values({
        id: ownerId,
        tenantId,
        storeId,
        mobile: `139${Date.now().toString().slice(-8)}`,
        displayName: '测试老板',
        role: 'tenant_owner',
        status: 'ACTIVE',
        passwordHash: 'test_hash',
      });
    });

    ownerCtx = {
      traceId: IdFactory.trace(),
      tenantId,
      storeId,
      userId: ownerId,
      role: 'tenant_owner',
      entitlements: {
        planCode: 'PRO',
        allowTempHire: true,
        canExecuteActiveAiTasks: true,
        enabledAgents: ['orchestrator', 'wecom_basic'],
      },
    };
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    if (dbHandle) {
      await withPlatformAdminTransaction(dbHandle.db, async (ptx) => {
        await ptx.execute(`DELETE FROM agent_presets WHERE id = '${presetId}'`);
        const tables = [
          'proactive_broadcast_items',
          'lead_activities',
          'lead_touchpoints',
          'leads',
          'lead_attribution_rules',
          'lead_routing_configs',
          'users',
          'stores',
        ];
        for (const tbl of tables) {
          await ptx.execute(`DELETE FROM ${tbl} WHERE tenant_id = '${tenantId}'`);
        }
        await ptx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
      });
      await dbHandle.close();
    }
    if (redisHandle) {
      const keys = await redisHandle.client.keys(`ls:${tenantId}:*`);
      if (keys.length > 0) await redisHandle.client.del(...keys);
      await redisHandle.close();
    }
  });

  it('AC-01 / AC-02 / AC-03 / AC-06: 归因合拢、积分不足降级绝不丢单、6态推进与反向ROI及防漏单巡检', async () => {
    const eventBus = createLeadDomainEventBus();
    const statusEvents: unknown[] = [];
    eventBus.onStatusChanged((e) => {
      statusEvents.push(e);
    });

    let availablePoints = 0;
    const fakeCreditQuery = {
      getAccountSummary: vi.fn(async () => ({
        tenantId,
        status: 'ACTIVE' as const,
        availablePoints,
        signedNetAvailablePoints: availablePoints,
        heldPoints: 0,
        overdraftPoints: 0,
        expiringWithin7DaysPoints: 0,
        frozenReason: null,
        frozenAt: null,
        updatedAt: null,
      })),
    } as unknown as CreditQueryPort;

    const fakeHandoffExec = {
      initiateBackgroundOrSessionHandoff: vi.fn(async () => ({
        handoffId: IdFactory.handoff() as HandoffId,
      })),
    };

    const handoffBus = createLeadHandoffBusService({
      db: dbHandle.db,
      redis: redisHandle.client,
      creditQueryPort: fakeCreditQuery,
      handoffExecutor: fakeHandoffExec,
    });
    const ingestPort = createLeadIngestService({
      db: dbHandle.db,
      redis: redisHandle.client,
      handoffBus,
      eventBus,
    });
    const management = createLeadManagementService({ db: dbHandle.db, eventBus });
    const attributionQuery = createLeadAttributionQueryService({ db: dbHandle.db });
    const slaSweep = createLeadSlaSweepService({ db: dbHandle.db });

    // 配置强归因规则与默认路由
    await management.createAttributionRule(ownerCtx, {
      name: '豆包强归因测试页',
      ruleType: 'PAGE_PARAM',
      matchValue: 'geo_ac01',
      targetChannel: 'GEO_PAGE',
      isEnabled: true,
    });
    await management.upsertRoutingConfig(ownerCtx, {
      autoHandoffEnabled: true,
      defaultAgentCode: 'wecom_basic',
      highIntentSlaMinutes: 15,
      normalSlaMinutes: 120,
    });

    // 1. 积分不足场景下并发入池（AC-01 + AC-02）：线索绝不丢失，标 DEGRADED，发 946 播报
    const [r1, r2] = await Promise.all([
      ingestPort.ingestLead(ownerCtx, {
        idempotencyKey: `idem_ac01_1_${Date.now()}`,
        customerName: '王女士',
        phone: '13800138001',
        pageParam: 'geo_ac01',
        intentLevel: 'A',
        intentTag: '隐形矫正',
        triggerSource: 'AUTO_CAPTURE',
      }),
      ingestPort.ingestLead(ownerCtx, {
        idempotencyKey: `idem_ac01_2_${Date.now()}`,
        customerName: '王女士',
        phone: '+86 138-0013-8001',
        sourceChannel: 'WECOM_PRIVATE',
        triggerSource: 'AUTO_CAPTURE',
      }),
    ]);

    expect(r1.leadId).toBe(r2.leadId);
    const leadId: LeadId = r1.leadId;

    // 2. 充值后一键重派（AC-02 ④）
    availablePoints = 500;
    const retryRes = await handoffBus.dispatchLeadHandoff(ownerCtx, {
      leadId,
      triggerSource: 'MANUAL_UI',
    });
    expect(retryRes).toMatchObject({ handoffState: 'DISPATCHED', degradedCode: null });
    expect(retryRes.handoffId).toBeTruthy();

    // 3. 推进 WON 并分两次追加成交额（AC-03）
    await management.updateLeadProgress(ownerCtx, leadId, {
      targetStatus: 'WON',
      dealAmountDeltaCents: 9900,
      dealNote: '体验卡',
    });
    const detail = await management.updateLeadProgress(ownerCtx, leadId, {
      dealAmountDeltaCents: 298000,
      dealNote: '年卡',
    });
    expect(detail.dealAmountCents).toBe(307900);
    expect(detail.dealCount).toBe(2);
    expect(statusEvents.length).toBeGreaterThanOrEqual(2);

    // 4. 反向 ROI 聚合（AC-03）
    const summary = await attributionQuery.queryAttributionSummary(ownerCtx, {
      attributionModel: 'FIRST_TOUCH',
      groupBy: 'sourceChannel',
    });
    expect(summary.totals.wonCount).toBe(1);
    expect(summary.totals.totalDealAmountCents).toBe(307900);

    // 5. 防漏单 0 积分巡检（AC-06）
    const slaLead = await ingestPort.ingestLead(ownerCtx, {
      idempotencyKey: `idem_sla_${Date.now()}`,
      customerName: '超期潜客',
      contactNote: '微信联系',
      intentLevel: 'A',
      autoHandoff: false,
      triggerSource: 'MANUAL_UI',
    });
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await leadRepository.updateById(tx, tenantId, slaLead.leadId, {
        firstTouchAt: new Date(Date.now() - 30 * 60_000),
      });
    });
    const sweep1 = await slaSweep.runSweepPlatform({ tenantId });
    expect(sweep1.slaAlertsSent).toBeGreaterThanOrEqual(1);
    // 24h 冷却去重：立即重扫不再重复推送
    const sweep2 = await slaSweep.runSweepPlatform({ tenantId });
    expect(sweep2.slaAlertsSent).toBe(0);

    // 6. P1-3 回归：已告警线索在 SQL 层已被冷却过滤，不占用候选配额，新超期线索稳定命中
    const normal = await ingestPort.ingestLead(ownerCtx, {
      idempotencyKey: `normal_${tenantId}`,
      customerName: '普通未超期潜客',
      contactNote: '电话联系',
      intentLevel: 'B',
      autoHandoff: false,
      triggerSource: 'MANUAL_UI',
    });
    const slaLead2 = await ingestPort.ingestLead(ownerCtx, {
      idempotencyKey: `idem_sla_2_${Date.now()}`,
      customerName: '超期潜客2号',
      contactNote: '微信联系2',
      intentLevel: 'A',
      autoHandoff: false,
      triggerSource: 'MANUAL_UI',
    });
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await leadRepository.updateById(tx, tenantId, normal.leadId, {
        firstTouchAt: new Date(Date.now() - 28 * 60_000),
      });
      await leadRepository.updateById(tx, tenantId, slaLead2.leadId, {
        firstTouchAt: new Date(Date.now() - 25 * 60_000),
      });
      const candidates = await leadRepository.listSlaAndFollowUpCandidates(tx, tenantId, new Date(), 1);
      expect(candidates.unfollowedNew).toHaveLength(1);
      expect(candidates.unfollowedNew[0]?.id).toBe(slaLead2.leadId);
    });
    const sweep3 = await slaSweep.runSweepPlatform({ tenantId });
    expect(sweep3.slaAlertsSent).toBeGreaterThanOrEqual(1);

    // 7. P1-4 回归：无唯一身份标识同 idempotencyKey 并发重放 + 跨身份键并发入池（触发 PG 23505 重试兜底，不抛 500）
    const sharedIdem = `idem_noid_race_${Date.now()}`;
    const [noIdA, noIdB] = await Promise.all([
      ingestPort.ingestLead(ownerCtx, {
        idempotencyKey: sharedIdem,
        customerName: '匿名访客并发',
        contactNote: '表单留言',
        autoHandoff: false,
        triggerSource: 'MANUAL_UI',
      }),
      ingestPort.ingestLead(ownerCtx, {
        idempotencyKey: sharedIdem,
        customerName: '匿名访客并发',
        contactNote: '表单留言',
        autoHandoff: false,
        triggerSource: 'MANUAL_UI',
      }),
    ]);
    expect(noIdA.leadId).toBe(noIdB.leadId);

    const crossPhone = `139${String(Date.now()).slice(-8)}`;
    const crossWecom = `wm_cross_${Date.now()}`;
    const [crossA, crossB] = await Promise.all([
      ingestPort.ingestLead(ownerCtx, {
        idempotencyKey: `idem_cross_a_${Date.now()}`,
        customerName: '跨身份并发客户',
        phone: crossPhone,
        wecomExternalUserId: crossWecom,
        autoHandoff: false,
        triggerSource: 'MANUAL_UI',
      }),
      ingestPort.ingestLead(ownerCtx, {
        idempotencyKey: `idem_cross_b_${Date.now()}`,
        customerName: '跨身份并发客户',
        wecomExternalUserId: crossWecom,
        autoHandoff: false,
        triggerSource: 'MANUAL_UI',
      }),
    ]);
    expect(crossA.leadId).toBe(crossB.leadId);
  });
});
