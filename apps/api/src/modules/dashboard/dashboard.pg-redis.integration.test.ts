import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  createDbPool,
  creditRepository,
  dashboardPinRepository,
  leadRepository,
  storeRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import {
  createLogger,
  IdFactory,
  type DashboardQuerySpec,
  type PlanCode,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { assertTestPing, requireTestEnv, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { createDashboardAskService } from './dashboard-ask.service.js';
import { createDashboardPinService } from './dashboard-pin.service.js';
import { createDashboardSnapshotService } from './dashboard-snapshot.service.js';
import { buildAlertItems } from './dashboard.constants.js';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRlsDbUrl = process.env.TEST_RLS_DATABASE_URL ?? testDbUrl;
const testRedisUrl = process.env.TEST_REDIS_URL;

function makeCtx(input: {
  tenantId: TenantId;
  userId: UserId;
  role: TenantContext['role'];
  storeId?: StoreId;
  planCode?: PlanCode;
}): TenantContext {
  return {
    traceId: IdFactory.trace(),
    tenantId: input.tenantId,
    userId: input.userId,
    role: input.role,
    storeId: input.storeId,
    entitlements: { planCode: input.planCode ?? 'ENTERPRISE' },
  };
}

describe('908 液态经营驾驶舱 PG + Redis 真机集成测试', () => {
  let dbHandle: DbPoolHandle;
  let rlsDbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const createdTenantIds: TenantId[] = [];
  const logger = createLogger('dashboard-pg-test', 'silent');

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({
      connectionString: testDbUrl!,
      applicationName: 'dashboard-pg-test',
      logger,
    });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    rlsDbHandle =
      testRlsDbUrl === testDbUrl
        ? dbHandle
        : createDbPool({
            connectionString: testRlsDbUrl!,
            applicationName: 'dashboard-rls-test',
            logger,
          });
    if (rlsDbHandle !== dbHandle) {
      await assertTestPing(await rlsDbHandle.ping(), 'PostgreSQL');
    }
    redisHandle = createRedisClient({
      url: testRedisUrl!,
      purpose: 'general',
      logger,
    });
    await assertTestPing(await redisHandle.ping(), 'Redis');
  });

  afterAll(async () => {
    if (dbHandle && createdTenantIds.length > 0) {
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        for (const tid of createdTenantIds) {
          await tx.execute(/* sql */ `DELETE FROM dashboard_pinned_views WHERE tenant_id = '${tid}'`);
          await tx.execute(/* sql */ `DELETE FROM hitl_approvals WHERE tenant_id = '${tid}'`);
          await tx.execute(/* sql */ `DELETE FROM desktop_devices WHERE tenant_id = '${tid}'`);
          await tx.execute(/* sql */ `DELETE FROM credit_ledger WHERE tenant_id = '${tid}'`);
          await tx.execute(/* sql */ `DELETE FROM leads WHERE tenant_id = '${tid}'`);
          await tx.execute(/* sql */ `DELETE FROM credit_accounts WHERE tenant_id = '${tid}'`);
          await tx.execute(/* sql */ `DELETE FROM stores WHERE tenant_id = '${tid}'`);
          await tx.execute(/* sql */ `DELETE FROM tenants WHERE id = '${tid}'`);
        }
      });
    }
    if (redisHandle && createdTenantIds.length > 0) {
      for (const tid of createdTenantIds) {
        const keys = await redisHandle.client.keys(`ls:${tid}:dashboard:*`);
        if (keys.length > 0) await redisHandle.client.del(...keys);
      }
    }
    await redisHandle?.close();
    if (rlsDbHandle && rlsDbHandle !== dbHandle) {
      await rlsDbHandle.close();
    }
    await dbHandle?.close();
  });

  async function seedTenantWithStoresAndLeads() {
    const tenantId = IdFactory.tenant();
    createdTenantIds.push(tenantId);
    const ownerId = IdFactory.user();
    const operatorId = IdFactory.user();

    const { storeA, storeB } = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await tenantRepository.create(tx, {
        id: tenantId,
        name: `驾驶舱测试租户-${tenantId.slice(-6)}`,
        industry: 'retail',
        status: 'ACTIVE',
      });
      const sA = await storeRepository.create(tx, {
        id: IdFactory.store(),
        tenantId,
        name: '朝阳旗舰店',
        city: '北京',
        address: '朝阳路 1 号',
      });
      const sB = await storeRepository.create(tx, {
        id: IdFactory.store(),
        tenantId,
        name: '海淀分店',
        city: '北京',
        address: '中关村 2 号',
      });
      return { storeA: sA.id as StoreId, storeB: sB.id as StoreId };
    });

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await creditRepository.ensureAndLockAccount(tx, tenantId);
      await creditRepository.updateAccountSnapshot(tx, tenantId, {
        totalRemainingPoints: 500,
        heldPoints: 0,
        overdraftPoints: 0,
        incrementVersion: false,
      });

      const now = new Date();
      const overdueAt = new Date(now.getTime() - 2 * 60 * 60_000);

      // 4 条同源线索：1 条 NEW、1 条 CONTACTING、1 条 QUALIFIED(A意向且逾期)、1 条 WON(成交 8800 元)
      await leadRepository.create(tx, tenantId, {
        id: IdFactory.lead(),
        storeId: storeA,
        customerName: '线索一',
        status: 'NEW',
        intentLevel: 'B',
        firstTouchChannel: 'douyin',
        firstTouchAttributionMode: 'DIRECT',
        lastTouchChannel: 'douyin',
        lastTouchAttributionMode: 'DIRECT',
        firstTouchAt: now,
        lastTouchAt: now,
      });
      await leadRepository.create(tx, tenantId, {
        id: IdFactory.lead(),
        storeId: storeA,
        customerName: '线索二',
        status: 'CONTACTING',
        intentLevel: 'B',
        firstTouchChannel: 'douyin',
        firstTouchAttributionMode: 'DIRECT',
        lastTouchChannel: 'douyin',
        lastTouchAttributionMode: 'DIRECT',
        lastFollowedAt: now,
        firstTouchAt: now,
        lastTouchAt: now,
      });
      await leadRepository.create(tx, tenantId, {
        id: IdFactory.lead(),
        storeId: storeA,
        customerName: '线索三',
        status: 'QUALIFIED',
        intentLevel: 'A',
        firstTouchChannel: 'xiaohongshu',
        firstTouchAttributionMode: 'DIRECT',
        lastTouchChannel: 'xiaohongshu',
        lastTouchAttributionMode: 'DIRECT',
        lastFollowedAt: now,
        nextFollowUpAt: overdueAt,
        firstTouchAt: now,
        lastTouchAt: now,
      });
      await leadRepository.create(tx, tenantId, {
        id: IdFactory.lead(),
        storeId: storeB,
        customerName: '线索四',
        status: 'WON',
        intentLevel: 'A',
        dealAmountCents: 880_000,
        dealCount: 1,
        wonAt: now,
        firstTouchChannel: 'geo',
        firstTouchAttributionMode: 'DIRECT',
        lastTouchChannel: 'geo',
        lastTouchAttributionMode: 'DIRECT',
        lastFollowedAt: now,
        firstTouchAt: now,
        lastTouchAt: now,
      });
    });

    return { tenantId, ownerId, operatorId, storeA, storeB };
  }

  it('T2: 单源 4 阶漏斗单调不倒挂、红灯异常救火态上浮且运营专员财务字段物理裁剪', async () => {
    await ensureSuiteReady();
    const { tenantId, ownerId, operatorId, storeA } = await seedTenantWithStoresAndLeads();

    const snapshotService = createDashboardSnapshotService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
    });

    // 1. 企业版老板全店视角
    const ownerSnap = await snapshotService.getSnapshot(
      makeCtx({ tenantId, userId: ownerId, role: 'tenant_owner', planCode: 'ENTERPRISE' }),
      { range: '7D', forceRefresh: true },
    );

    expect(ownerSnap.viewMode).toBe('FIREFIGHT'); // 高意向线索逾期触发红灯救火态
    expect(ownerSnap.alerts[0]?.code).toBe('LEAD_OVERDUE');
    expect(ownerSnap.alerts[0]?.severity).toBe('CRITICAL');
    expect(ownerSnap.alerts[0]?.detail).toContain('朝阳旗舰店');
    expect(ownerSnap.alerts[0]?.detail).not.toContain('st_');

    // 4 阶漏斗严格单调：4 >= 3 >= 2 >= 1
    expect(ownerSnap.funnel.map((s) => s.count)).toEqual([4, 3, 2, 1]);
    expect(ownerSnap.kpis[1]?.key).toBe('DEAL_AMOUNT');
    expect(ownerSnap.kpis[1]?.value).toBe(880_000);
    expect(ownerSnap.aiRoi.creditAvailablePoints).toBe(500);
    expect(ownerSnap.rankings.stores.length).toBe(2);

    // 2. 运营专员单店视角（财务字段服务端物理裁剪）
    const opSnap = await snapshotService.getSnapshot(
      makeCtx({ tenantId, userId: operatorId, role: 'store_operator', storeId: storeA, planCode: 'ENTERPRISE' }),
      { range: '7D', forceRefresh: true },
    );

    expect(opSnap.scope.canViewFinancial).toBe(false);
    expect(opSnap.scope.canCompareStores).toBe(false);
    expect(opSnap.kpis[1]?.key).toBe('FOLLOWED_LEADS');
    expect(opSnap.aiRoi.creditConsumedPoints).toBeUndefined();
    expect(opSnap.aiRoi.creditAvailablePoints).toBeUndefined();
    expect(opSnap.rankings.stores).toEqual([]);
    for (const ch of opSnap.rankings.channels) {
      expect(ch.dealAmountCents).toBeUndefined();
    }
    for (const ag of opSnap.rankings.agents) {
      expect(ag.consumedPoints).toBeUndefined();
    }
  });

  it('T3: 问数最前置只读积分预检 0 LLM 拦截、白名单受控执行与运营防越权', async () => {
    await ensureSuiteReady();
    const { tenantId, ownerId, operatorId, storeA } = await seedTenantWithStoresAndLeads();

    const invokeMock = vi.fn().mockResolvedValue({
      text: '{}',
      object: {
        status: 'MATCHED',
        title: '近7天渠道占比',
        querySpec: {
          specVersion: 1,
          toolId: 'query_channel_ranking',
          range: '7D',
          chartType: 'DONUT',
        },
      },
      toolCalls: [],
      meta: { chargedPoints: 3 },
      billingSummary: { points: 3 },
    });

    const mockRuntime = {
      chat: {
        estimateHold: vi.fn().mockResolvedValue(20),
        invoke: invokeMock,
      },
    } as unknown as ModelRuntimeClient;

    const askService = createDashboardAskService({
      db: dbHandle.db,
      modelRuntime: mockRuntime,
      logger,
    });

    // 1. 运营专员问成交额 → 0 积分直接拦截，0 LLM 调用
    const opRes = await askService.askQuestion(
      makeCtx({ tenantId, userId: operatorId, role: 'store_operator', storeId: storeA }),
      { question: '最近7天成交额是多少', range: '7D' },
    );
    expect(opRes.status).toBe('FORBIDDEN_SCOPE');
    expect(opRes.consumedPoints).toBe(0);
    expect(invokeMock).toHaveBeenCalledTimes(0);

    // 2. 积分余额不足（余额 10 < 预估 20）→ 402 BILLING_INSUFFICIENT_CREDITS，0 LLM 调用
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await creditRepository.updateAccountSnapshot(tx, tenantId, {
        totalRemainingPoints: 10,
        heldPoints: 0,
        overdraftPoints: 0,
        incrementVersion: false,
      });
    });
    await expect(
      askService.askQuestion(
        makeCtx({ tenantId, userId: ownerId, role: 'tenant_owner' }),
        { question: '近7天各渠道线索占比', range: '7D' },
      ),
    ).rejects.toMatchObject({ code: 'BILLING_INSUFFICIENT_CREDITS', httpStatus: 402 });
    expect(invokeMock).toHaveBeenCalledTimes(0);

    // 3. 账户冻结 → 403 CREDIT_ACCOUNT_FROZEN，0 LLM 调用
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await creditRepository.updateAccountStatus(tx, tenantId, {
        status: 'FROZEN',
        frozenReason: '风控测试冻结',
        frozenAt: new Date(),
      });
    });
    await expect(
      askService.askQuestion(
        makeCtx({ tenantId, userId: ownerId, role: 'tenant_owner' }),
        { question: '近7天各渠道线索占比', range: '7D' },
      ),
    ).rejects.toMatchObject({ code: 'CREDIT_ACCOUNT_FROZEN', httpStatus: 403 });
    expect(invokeMock).toHaveBeenCalledTimes(0);

    // 4. 恢复正常余额 → 执行 1 次 LLM 解析 + 受控查库返回真实数据
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await creditRepository.updateAccountStatus(tx, tenantId, {
        status: 'ACTIVE',
        frozenReason: null,
        frozenAt: null,
      });
      await creditRepository.updateAccountSnapshot(tx, tenantId, {
        totalRemainingPoints: 500,
        heldPoints: 0,
        overdraftPoints: 0,
        incrementVersion: false,
      });
    });
    const okRes = await askService.askQuestion(
      makeCtx({ tenantId, userId: ownerId, role: 'tenant_owner' }),
      { question: '近7天各渠道线索占比', range: '7D' },
    );
    expect(okRes.status).toBe('OK');
    expect(okRes.consumedPoints).toBe(3);
    expect(okRes.payload?.kind).toBe('DONUT');
    expect(okRes.canPin).toBe(true);
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it('T3: Pin 固定视角并发上限 3 张、个人隔离、0 积分实时刷新与降级态', async () => {
    await ensureSuiteReady();
    const { tenantId, ownerId, operatorId, storeA } = await seedTenantWithStoresAndLeads();

    const pinService = createDashboardPinService({ db: dbHandle.db });
    const ownerCtx = makeCtx({ tenantId, userId: ownerId, role: 'tenant_owner', planCode: 'ENTERPRISE' });
    const spec: DashboardQuerySpec = {
      specVersion: 1,
      toolId: 'query_store_comparison',
      range: '7D',
      chartType: 'DISTRIBUTION',
    };

    // 1. 并发创建 5 张 Pin → pg_advisory_xact_lock 严格拦截，仅 3 张成功，2 张 409
    const settled = await Promise.allSettled(
      [1, 2, 3, 4, 5].map((idx) =>
        pinService.createPin(ownerCtx, { title: `固定视角 ${idx}`, querySpec: spec }),
      ),
    );
    const fulfilled = settled.filter((r) => r.status === 'fulfilled');
    const rejected = settled.filter((r) => r.status === 'rejected');
    expect(fulfilled.length).toBe(3);
    expect(rejected.length).toBe(2);
    for (const r of rejected) {
      expect(r.status === 'rejected' && (r.reason as { code?: string }).code).toBe(
        'DASHBOARD_PIN_LIMIT_REACHED',
      );
    }

    const firstPin = fulfilled[0]!.status === 'fulfilled' ? fulfilled[0]!.value : null;
    expect(firstPin).not.toBeNull();

    // 2. 0 积分实时刷新单卡数据，并校验 credit_ledger 与 credit_accounts 余额零变化（AC-08）
    const snapshotService = createDashboardSnapshotService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
    });
    const readCreditState = async () =>
      withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        const ledgerRes = await tx.execute(
          /* sql */ `SELECT COUNT(*)::int AS cnt FROM credit_ledger WHERE tenant_id = '${tenantId}'`,
        );
        const acctRes = await tx.execute(
          /* sql */ `SELECT total_remaining_points::int AS rem, held_points::int AS held FROM credit_accounts WHERE tenant_id = '${tenantId}'`,
        );
        const ledgerRow = ledgerRes.rows[0] as { cnt: number } | undefined;
        const acctRow = acctRes.rows[0] as { rem: number; held: number } | undefined;
        return {
          ledgerCount: Number(ledgerRow?.cnt ?? 0),
          remainingPoints: Number(acctRow?.rem ?? 0),
          heldPoints: Number(acctRow?.held ?? 0),
        };
      });

    const beforeRefresh = await readCreditState();
    const liveData = await pinService.getPinData(ownerCtx, firstPin!.id, { range: '30D' });
    expect(liveData.status).toBe('OK');
    expect(liveData.effectiveRange).toBe('30D');
    expect(liveData.payload?.kind).toBe('DISTRIBUTION');

    // 同时通过快照携带 3 张 Pin 强制刷新一次，验证同样 0 扣费
    const snapWithPins = await snapshotService.getSnapshot(ownerCtx, { range: '7D', forceRefresh: true });
    expect(snapWithPins.pins.length).toBe(3);

    const afterRefresh = await readCreditState();
    expect(afterRefresh).toEqual(beforeRefresh);

    // 3. 套餐降级为 PRO 后，query_store_comparison 返回 DEGRADED 不抛 500
    const downgradedCtx = makeCtx({ tenantId, userId: ownerId, role: 'tenant_owner', planCode: 'PRO' });
    const degradedData = await pinService.getPinData(downgradedCtx, firstPin!.id, {});
    expect(degradedData.status).toBe('DEGRADED');
    expect(degradedData.degradedReason).toBeTruthy();

    // 4. 个人维度隔离：同租户其他用户无法读取或删除 owner 的 Pin
    const otherUserCtx = makeCtx({ tenantId, userId: operatorId, role: 'store_operator', storeId: storeA });
    await expect(pinService.getPinData(otherUserCtx, firstPin!.id, {})).rejects.toMatchObject({
      code: 'DASHBOARD_PIN_NOT_FOUND',
      httpStatus: 404,
    });

    // 5. 软删除后释放名额，可再次创建 1 张
    await pinService.deletePin(ownerCtx, firstPin!.id);
    const recreated = await pinService.createPin(ownerCtx, {
      title: '重固定视角',
      querySpec: { specVersion: 1, toolId: 'query_lead_funnel', range: '7D', chartType: 'DISTRIBUTION' },
    });
    expect(recreated.status).toBe('OK');
  });

  it('C-03/C-05: 多门店告警与积分消耗严格按授权门店隔离、冷启动不掩盖红灯、企微异常不吞并待人工接管', async () => {
    await ensureSuiteReady();
    const { tenantId, ownerId, storeA, storeB } = await seedTenantWithStoresAndLeads();
    const managerAId = IdFactory.user();

    // 在 storeB 下造离线设备、待审批项，并在 storeA/storeB 分别记 30/70 点积分消耗（测试夹具写入走平台事务）
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      const expiresAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
      await tx.execute(/* sql */ `
        INSERT INTO desktop_devices (id, tenant_id, store_id, device_name, platform, os_version, app_version, token_hash, status, paused, bound_by_user_id)
        VALUES ('ddev_test_${storeB.slice(-8)}', '${tenantId}', '${storeB}', '海淀分店收银电脑', 'macos', '15.0', '1.0.0', 'hash_test', 'ACTIVE', true, '${ownerId}')
      `);
      await tx.execute(/* sql */ `
        INSERT INTO hitl_approvals (id, tenant_id, store_id, session_id, run_id, agent_code, action_type, tool_name, tool_call_id, level, required_permission, title, summary, status, requested_by, expires_at)
        VALUES ('hap_test_${storeB.slice(-8)}', '${tenantId}', '${storeB}', 'sess_1', 'run_1', 'wecom', 'SEND_MSG', 'send_msg', 'tc_1', 'L2_CONFIRM', 'approval.decide', '外发审批', '海淀分店外发确认', 'PENDING', '${ownerId}', '${expiresAt}')
      `);
      await tx.execute(/* sql */ `
        INSERT INTO credit_ledger (id, tenant_id, store_id, entry_type, meter_key, delta_points, balance_after_points, source_domain, idempotency_key, request_fingerprint)
        VALUES
          ('clg_test_a_${storeA.slice(-8)}', '${tenantId}', '${storeA}', 'CONSUME', 'llm.chat', -30, 470, 'viral', 'idem_dash_a_${tenantId}', 'fp_dash_a'),
          ('clg_test_b_${storeB.slice(-8)}', '${tenantId}', '${storeB}', 'CONSUME', 'geo.probe', -70, 400, 'geo', 'idem_dash_b_${tenantId}', 'fp_dash_b')
      `);
    });

    const snapshotService = createDashboardSnapshotService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
    });

    // 1. storeA 店长不应看到 storeB 的离线电脑和待审批，且积分消耗仅统计 storeA (30 点) 并标记 isPartialStoreCost=true
    const managerSnap = await snapshotService.getSnapshot(
      makeCtx({ tenantId, userId: managerAId, role: 'store_manager', storeId: storeA, planCode: 'ENTERPRISE' }),
      { range: '7D', forceRefresh: true },
    );
    expect(managerSnap.alerts.some((a) => a.code === 'DESKTOP_OFFLINE')).toBe(false);
    expect(managerSnap.alerts.some((a) => a.code === 'APPROVAL_BACKLOG')).toBe(false);
    expect(managerSnap.aiRoi.creditConsumedPoints).toBe(30);
    expect(managerSnap.aiRoi.isPartialStoreCost).toBe(true);

    // 2. 多店老板切到 storeA 时，积分消耗同步联动为 30 点且 isPartialStoreCost=true；切回 ALL 时为 100 点且 isPartialStoreCost=false
    const ownerStoreASnap = await snapshotService.getSnapshot(
      makeCtx({ tenantId, userId: ownerId, role: 'tenant_owner', planCode: 'ENTERPRISE' }),
      { range: '7D', storeId: storeA, forceRefresh: true },
    );
    expect(ownerStoreASnap.aiRoi.creditConsumedPoints).toBe(30);
    expect(ownerStoreASnap.aiRoi.isPartialStoreCost).toBe(true);

    const ownerAllSnap = await snapshotService.getSnapshot(
      makeCtx({ tenantId, userId: ownerId, role: 'tenant_owner', planCode: 'ENTERPRISE' }),
      { range: '7D', storeId: 'ALL', forceRefresh: true },
    );
    expect(ownerAllSnap.alerts.some((a) => a.code === 'DESKTOP_OFFLINE')).toBe(true);
    expect(ownerAllSnap.alerts.some((a) => a.code === 'APPROVAL_BACKLOG')).toBe(true);
    expect(ownerAllSnap.aiRoi.creditConsumedPoints).toBe(100);
    expect(ownerAllSnap.aiRoi.isPartialStoreCost).toBe(false);

    // 3. C-05 企微异常与待人工接管同时存在时不互相吞并
    const dualWecomAlerts = buildAlertItems(
      {
        creditLowThreshold: 100,
        totalActiveDevices: 1,
        onlineDevices: 1,
        offlineDeviceNames: [],
        unhealthySlotsCount: 0,
        errorWecomConnections: ['测试企微'],
        humanTakeoverSessions: 3,
        overdueTotalLeads: 0,
        overdueHighIntentLeads: 0,
        overdueStoreNames: [],
        pendingApprovals: 0,
        pendingApprovalsOver24h: 0,
        failedPublishOrRenderCount: 0,
        complianceBlockedCount: 0,
        legalExpiringTotal: 0,
        legalExpiringCritical: 0,
        legalEscalatedOpenCount: 0,
        legalEscalatedOver24hCount: 0,
        legalEscalatedLatestId: null,
      },
      { status: 'ACTIVE', totalRemainingPoints: 500, heldPoints: 0, availablePoints: 500 },
      true,
    );
    const wecomAlerts = dualWecomAlerts.filter((a) => a.code === 'WECOM_ERROR');
    expect(wecomAlerts.length).toBe(2);
    expect(wecomAlerts.map((a) => a.targetPath)).toEqual(['/scrm?tab=config', '/scrm?tab=live']);
  });

  it('C-05/RLS: 冷启动租户红灯优先于冷启动态，且跨租户 RLS 严格隔离 dashboard_pinned_views 与快照', async () => {
    await ensureSuiteReady();
    const { tenantId: tenantA, ownerId: sharedUserId } = await seedTenantWithStoresAndLeads();

    // 创建全新空业务租户 B（初始有充足积分 → COLD_START）
    const tenantB = IdFactory.tenant();
    createdTenantIds.push(tenantB);
    await withTenantTransaction(dbHandle.db, tenantB, async (tx) => {
      await tenantRepository.create(tx, {
        id: tenantB,
        name: `冷启动隔离租户-${tenantB.slice(-6)}`,
        industry: 'retail',
        status: 'ACTIVE',
      });
      await storeRepository.create(tx, {
        id: IdFactory.store(),
        tenantId: tenantB,
        name: '冷启动单店',
        city: '上海',
        address: '静安路 8 号',
      });
      await creditRepository.ensureAndLockAccount(tx, tenantB);
      await creditRepository.updateAccountSnapshot(tx, tenantB, {
        totalRemainingPoints: 300,
        heldPoints: 0,
        overdraftPoints: 0,
        incrementVersion: false,
      });
    });

    const snapshotService = createDashboardSnapshotService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
    });
    const pinService = createDashboardPinService({ db: rlsDbHandle.db });

    // 1. 租户 A 创建 1 张 Pin
    const pinA = await pinService.createPin(
      makeCtx({ tenantId: tenantA, userId: sharedUserId, role: 'tenant_owner', planCode: 'ENTERPRISE' }),
      {
        title: '租户A渠道占比',
        querySpec: { specVersion: 1, toolId: 'query_channel_ranking', range: '7D', chartType: 'DONUT' },
      },
    );

    // 2. 跨租户 RLS 隔离：租户 B 即便携带相同 userId，通过受限 RLS 连接与底层 FORCE RLS 策略均不可见租户 A 的 Pin
    const rlsRepoPins = await withTenantTransaction(rlsDbHandle.db, tenantB, (tx) =>
      dashboardPinRepository.listByUser(tx, tenantB, sharedUserId),
    );
    expect(rlsRepoPins).toEqual([]);

    const rlsClient = await rlsDbHandle.pool.connect();
    try {
      await rlsClient.query('BEGIN');
      await rlsClient.query("SELECT set_config('app.is_platform_admin', 'false', true)");
      await rlsClient.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantB]);
      const rawRls = await rlsClient.query(
        'SELECT id FROM dashboard_pinned_views WHERE id = $1',
        [pinA.id],
      );
      expect(rawRls.rows).toEqual([]);
      await rlsClient.query('COMMIT');
    } finally {
      rlsClient.release();
    }

    const tenantBCtx = makeCtx({ tenantId: tenantB, userId: sharedUserId, role: 'tenant_owner', planCode: 'PRO' });
    await expect(pinService.getPinData(tenantBCtx, pinA.id, {})).rejects.toMatchObject({
      code: 'DASHBOARD_PIN_NOT_FOUND',
      httpStatus: 404,
    });

    // 3. 租户 B 快照：零业务数据且无异常 → COLD_START，且零跨租户数据泄漏
    const coldSnap = await snapshotService.getSnapshot(tenantBCtx, { range: '7D', forceRefresh: true });
    expect(coldSnap.viewMode).toBe('COLD_START');
    expect(coldSnap.funnel.map((s) => s.count)).toEqual([0, 0, 0, 0]);
    expect(coldSnap.pins).toEqual([]);

    // 4. 租户 B 积分归零触发红灯 → FIREFIGHT 优先于 COLD_START，不掩盖阻断告警
    await withTenantTransaction(dbHandle.db, tenantB, async (tx) => {
      await creditRepository.updateAccountSnapshot(tx, tenantB, {
        totalRemainingPoints: 0,
        heldPoints: 0,
        overdraftPoints: 0,
        incrementVersion: false,
      });
    });
    const zeroCreditSnap = await snapshotService.getSnapshot(tenantBCtx, { range: '7D', forceRefresh: true });
    expect(zeroCreditSnap.viewMode).toBe('FIREFIGHT');
    expect(zeroCreditSnap.alerts[0]?.code).toBe('CREDIT_LOW');
    expect(zeroCreditSnap.alerts[0]?.severity).toBe('CRITICAL');
  });
});
