import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  agentSessionRepository,
  createDbPool,
  proactiveRoutineRepository,
  storeRepository,
  subscriptionRepository,
  tenantRepository,
  userRepository,
  users,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  IdFactory,
  createLogger,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import {
  createPgStoreDataStore,
  createPgTeamDataStore,
  createPgTenantQueryPort,
  createStoreMemberAdapter,
  createStoreQueryPort,
} from '../org/index.js';
import { createProactiveBriefAggregator } from './proactive-brief.aggregator.js';
import { createProactiveProbeRunner } from './proactive-probe.runner.js';
import { createProactiveRoutineExecutor } from './proactive-routine.executor.js';
import { isRoutineRevokedByMemberChange } from './proactive-routine.policy.js';
import {
  createProactiveCreditQueryAdapter,
  createProactiveRoutineService,
} from './proactive-routine.service.js';
import { fromChinaCalendar } from './proactive-schedule.domain.js';
import { createPgCustomRoutineTurnDispatchAdapter } from './proactive-turn-dispatch.adapter.js';
import type { DesktopStatusQueryPort } from './desktop-status.port.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;
const hasRealEnv = Boolean(TEST_DB_URL && TEST_REDIS_URL);

describe('Feature 946 真机 PG + Redis 全链路集成测试', () => {
  let dbPool: DbPoolHandle;
  let redisHandle: RedisHandle;
  const createdTenantIds: TenantId[] = [];
  const logger = createLogger('proactive-routine-integration-test');

  let tenantA: TenantId;
  let tenantB: TenantId;
  let storeA1: StoreId;
  let storeA2: StoreId;
  let storeB: StoreId;
  let ownerA: UserId;
  let managerA: UserId;
  let operatorA: UserId;
  let ownerB: UserId;

  let currentPointsA = 1200;
  let currentPointsB = 600;
  let desktopOfflineA = true;

  const rawCreditQueryPort = {
    async getAccountSummary(ctx: TenantContext) {
      const pts = ctx.tenantId === tenantA ? currentPointsA : currentPointsB;
      return { availablePoints: pts, signedNetAvailablePoints: pts };
    },
  };

  const desktopStatusPort: DesktopStatusQueryPort = {
    async getDesktopStatus(input) {
      if (input.tenantId !== tenantA) {
        return { status: 'NOT_CONNECTED_YET', onlineCount: 0, totalBoundCount: 0, offlineDevices: [] };
      }
      return {
        status: 'CONNECTED',
        onlineCount: desktopOfflineA ? 0 : 1,
        totalBoundCount: 1,
        offlineDevices: desktopOfflineA
          ? [
              {
                deviceId: 'dev_1',
                deviceName: '前厅收银机 #1',
                storeId: storeA1,
                offlineMinutes: 30,
                lastSeenAtIso: new Date().toISOString(),
              },
            ]
          : [],
      };
    },
  };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbPool = createDbPool({ connectionString: TEST_DB_URL!, logger });
    await assertTestPing(await dbPool.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');

    tenantA = IdFactory.tenant();
    tenantB = IdFactory.tenant();
    createdTenantIds.push(tenantA, tenantB);
    storeA1 = IdFactory.store();
    storeA2 = IdFactory.store();
    storeB = IdFactory.store();
    ownerA = IdFactory.user();
    managerA = IdFactory.user();
    operatorA = IdFactory.user();
    ownerB = IdFactory.user();

    const now = new Date();
    const mobileSeed = Date.now().toString().slice(-8);

    await withTenantTransaction(dbPool.db, tenantA, async (tx) => {
      await tenantRepository.create(tx, {
        id: tenantA,
        name: `主动托管测试企业A_${tenantA.slice(-6)}`,
        industry: 'beauty_health',
        status: 'ACTIVE',
      });
      await storeRepository.create(tx, {
        id: storeA1,
        tenantId: tenantA,
        name: '总店',
        city: '上海',
        address: '测试路 1 号',
        status: 'ACTIVE',
      });
      await storeRepository.create(tx, {
        id: storeA2,
        tenantId: tenantA,
        name: '静安分店',
        city: '上海',
        address: '测试路 2 号',
        status: 'ACTIVE',
      });
      await tx.insert(users).values({
        id: ownerA,
        tenantId: tenantA,
        storeId: storeA1,
        mobile: `138${mobileSeed}`,
        displayName: '测试老板A',
        passwordHash: 'hash_owner_a',
        role: 'tenant_owner',
        status: 'ACTIVE',
      });
      await userRepository.createSubAccount(tx, {
        id: managerA,
        tenantId: tenantA,
        storeId: storeA2,
        mobile: `137${mobileSeed}`,
        displayName: '测试店长A',
        passwordHash: 'hash_mgr_a',
        role: 'store_manager',
      });
      await userRepository.createSubAccount(tx, {
        id: operatorA,
        tenantId: tenantA,
        storeId: storeA1,
        mobile: `136${mobileSeed}`,
        displayName: '测试专员A',
        passwordHash: 'hash_op_a',
        role: 'store_operator',
      });
      await subscriptionRepository.ensureAndLockByTenant(tx, tenantA, now);
      await subscriptionRepository.updateByTenant(tx, tenantA, {
        planCode: 'PRO',
        billingCycle: 'MONTHLY',
        status: 'ACTIVE',
        planSnapshot: { monthlyGrantPoints: 2000 },
        currentPeriodStart: new Date(now.getTime() - 86_400_000),
        currentPeriodEnd: new Date(now.getTime() + 29 * 86_400_000),
      });
    });

    // 企业 B 处于 TRIAL 试用期（用于验证 P0-2 试用期租户正常调度 + 跨租户隔离）
    await withTenantTransaction(dbPool.db, tenantB, async (tx) => {
      await tenantRepository.create(tx, {
        id: tenantB,
        name: `主动托管测试企业B_${tenantB.slice(-6)}`,
        industry: 'beauty_health',
        status: 'TRIAL',
      });
      await storeRepository.create(tx, {
        id: storeB,
        tenantId: tenantB,
        name: '企业B门店',
        city: '北京',
        address: '测试路 B 号',
        status: 'ACTIVE',
      });
      await tx.insert(users).values({
        id: ownerB,
        tenantId: tenantB,
        storeId: storeB,
        mobile: `135${mobileSeed}`,
        displayName: '测试老板B',
        passwordHash: 'hash_owner_b',
        role: 'tenant_owner',
        status: 'ACTIVE',
      });
      await subscriptionRepository.ensureAndLockByTenant(tx, tenantB, now);
      await subscriptionRepository.updateByTenant(tx, tenantB, {
        planCode: 'TRIAL',
        billingCycle: 'MONTHLY',
        status: 'TRIAL',
        planSnapshot: { monthlyGrantPoints: 1000 },
        currentPeriodStart: new Date(now.getTime() - 86_400_000),
        currentPeriodEnd: new Date(now.getTime() + 13 * 86_400_000),
      });
    });
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    if (dbPool) {
      for (const tid of createdTenantIds) {
        await withPlatformAdminTransaction(dbPool.db, async (tx) => {
          await tx.execute(`DELETE FROM agent_events WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM agent_thread_states WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM agent_turns WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM agent_threads WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM agent_sessions WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM proactive_quiet_alert_buffers WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM proactive_broadcast_items WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM proactive_routine_runs WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM proactive_routines WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM subscriptions WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM users WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM stores WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM tenants WHERE id = '${tid}'`);
        });
      }
      await dbPool.close();
    }
    if (redisHandle) {
      for (const tid of createdTenantIds) {
        const keys = await redisHandle.client.keys(`ls:${tid}:*`);
        if (keys.length > 0) await redisHandle.client.del(...keys);
      }
      await redisHandle.close();
    }
  });

  it('AC-01~AC-10：全链路 CRUD、去重、探针冷却/百分比/试跑、晨间二次核验、连续3次暂停、跨用户隔离、TRIAL 调度与人事门店联动', async () => {
    const lock = createRedisLock(redisHandle.client, logger);
    const creditQueryPort = createProactiveCreditQueryAdapter({
      db: dbPool.db,
      creditQueryPort: rawCreditQueryPort,
    });
    const routineService = createProactiveRoutineService({
      db: dbPool.db,
      creditQueryPort,
    });
    const briefAggregator = createProactiveBriefAggregator({
      db: dbPool.db,
      creditQueryPort,
      desktopStatusPort,
    });
    const probeRunner = createProactiveProbeRunner({
      db: dbPool.db,
      routineService,
      creditQueryPort,
      desktopStatusPort,
    });
    const customRoutineTurnDispatch = createPgCustomRoutineTurnDispatchAdapter({
      db: dbPool.db,
    });
    const executor = createProactiveRoutineExecutor({
      db: dbPool.db,
      lock,
      routineService,
      creditQueryPort,
      briefAggregator,
      probeRunner,
      customRoutineTurnDispatch,
    });

    const ownerCtxA: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId: tenantA,
      storeId: storeA1,
      userId: ownerA,
      role: 'tenant_owner',
    };
    const operatorCtxA: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId: tenantA,
      storeId: storeA1,
      userId: operatorA,
      role: 'store_operator',
    };
    const ownerCtxB: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId: tenantB,
      storeId: storeB,
      userId: ownerB,
      role: 'tenant_owner',
    };

    // 1. AC-02：创建凌晨 02:00 周期任务自动调整至 08:30 并返回 COPY-03 提示
    const createdBrief = await routineService.createRoutine(ownerCtxA, {
      routineType: 'BUSINESS_BRIEF',
      name: '每日经营日报',
      scope: 'TENANT',
      recipientPolicy: 'CREATOR_ONLY',
      scheduleConfig: { cadence: 'DAILY', timeHm: '02:00', briefPeriod: 'DAILY' },
    });
    expect(createdBrief.adjustedQuietHint).toContain('08:30');
    expect(createdBrief.routine.scheduleConfig?.timeHm).toBe('08:30');

    // 1.1 P1-3：从未运行过的任务暂停后恢复，不伪造 lastRunAt / lastRunStatus
    await routineService.pauseRoutine(ownerCtxA, createdBrief.routine.id, '测试暂停');
    const resumedNeverRan = await routineService.resumeRoutine(ownerCtxA, createdBrief.routine.id);
    expect(resumedNeverRan.status).toBe('ACTIVE');
    expect(resumedNeverRan.lastRunAt).toBeNull();
    expect(resumedNeverRan.lastRunStatus).toBeNull();

    // 2. AC-02 & P1-2：创建同类百分比积分预警（2000 * 50% = 1000）并校验 409 去重
    const creditAlert = await routineService.createRoutine(ownerCtxA, {
      routineType: 'CREDIT_LOW_ALERT',
      name: '积分低于月赠 50% 预警',
      scope: 'TENANT',
      recipientPolicy: 'CREATOR_ONLY',
      thresholdConfig: { thresholdValue: 50, thresholdUnit: 'PERCENT_OF_GRANT', cooldownMinutes: 1440 },
    });
    await expect(
      routineService.createRoutine(ownerCtxA, {
        routineType: 'CREDIT_LOW_ALERT',
        name: '重复积分预警',
        scope: 'TENANT',
        recipientPolicy: 'CREATOR_ONLY',
        thresholdConfig: { thresholdValue: 500, thresholdUnit: 'POINTS', cooldownMinutes: 1440 },
      }),
    ).rejects.toMatchObject({ code: 'ROUTINE_DUPLICATE_PROBE' });

    // 3. AC-03 & P1-2：当前 820 点 < 1000 点（2000*50%）应触发，冷却期内跳过，夜间试跑豁免
    currentPointsA = 820;
    const daytime = fromChinaCalendar(2026, 12, 21, 10, 0);
    const probe1 = await probeRunner.runThresholdProbeSweep(daytime);
    expect(probe1.triggeredCount).toBeGreaterThanOrEqual(1);
    const probe2 = await probeRunner.runThresholdProbeSweep(new Date(daytime.getTime() + 5 * 60_000));
    expect(probe2.triggeredCount).toBe(0);

    const nightTest = await executor.testRunRoutine(
      ownerCtxA,
      creditAlert.routine.id,
      fromChinaCalendar(2026, 12, 21, 22, 30),
    );
    expect(nightTest.mode).toBe('SYNC');
    expect(nightTest.triggered).toBe(true);

    // 4. AC-04：夜间命中桌面端离线暂存，次日窗口开启前已恢复 -> 静默清理不误报
    await routineService.createRoutine(ownerCtxA, {
      routineType: 'DESKTOP_OFFLINE_ALERT',
      name: '桌面端离线巡检',
      scope: 'TENANT',
      recipientPolicy: 'CREATOR_ONLY',
      thresholdConfig: { thresholdValue: 15, thresholdUnit: 'MINUTES', cooldownMinutes: 120 },
    });
    desktopOfflineA = true;
    const nightProbe = await probeRunner.runThresholdProbeSweep(
      fromChinaCalendar(2026, 12, 21, 23, 10),
    );
    expect(nightProbe.bufferedCount).toBeGreaterThanOrEqual(1);

    desktopOfflineA = false;
    const morningFlush = await probeRunner.runMorningFlushSweep(
      fromChinaCalendar(2026, 12, 22, 8, 30),
    );
    expect(morningFlush.resolvedSilently).toBeGreaterThanOrEqual(1);

    // 5. AC-05 & AC-07：余额 < 50 跳过不扣费，连续 3 次自动 PAUSED_INSUFFICIENT_CREDITS + 幂等窗口去重
    currentPointsA = 20;
    const execTime = fromChinaCalendar(2026, 12, 22, 9, 0);
    const r1 = await executor.executeScheduledRoutine(tenantA, createdBrief.routine.id, {
      triggerMode: 'SCHEDULED',
      windowKey: 'win_skip_1',
      bypassQuietWindow: false,
      now: execTime,
    });
    expect(r1.mode).toBe('SYNC');
    if (r1.mode === 'SYNC') expect(r1.status).toBe('SKIPPED_CREDIT');

    const r1Dup = await executor.executeScheduledRoutine(tenantA, createdBrief.routine.id, {
      triggerMode: 'SCHEDULED',
      windowKey: 'win_skip_1',
      bypassQuietWindow: false,
      now: execTime,
    });
    expect(r1Dup.mode).toBe('SYNC');
    if (r1Dup.mode === 'SYNC') expect(r1Dup.status).toBe('DUPLICATE');

    await executor.executeScheduledRoutine(tenantA, createdBrief.routine.id, {
      triggerMode: 'SCHEDULED',
      windowKey: 'win_skip_2',
      bypassQuietWindow: false,
      now: execTime,
    });
    await executor.executeScheduledRoutine(tenantA, createdBrief.routine.id, {
      triggerMode: 'SCHEDULED',
      windowKey: 'win_skip_3',
      bypassQuietWindow: false,
      now: execTime,
    });

    const listAfterSkip = await routineService.listRoutines(ownerCtxA, 'ALL');
    const pausedBrief = listAfterSkip.items.find((i) => i.id === createdBrief.routine.id);
    expect(pausedBrief?.status).toBe('PAUSED_INSUFFICIENT_CREDITS');

    // 6. P0-3（AC-08）：专员个人 USER 任务，老板不可见、不可编辑/暂停/删除
    const opUserRoutine = await routineService.createRoutine(operatorCtxA, {
      routineType: 'CUSTOM_ROUTINE',
      name: '专员个人每日跟进提醒',
      scope: 'USER',
      recipientPolicy: 'CREATOR_ONLY',
      scheduleConfig: { cadence: 'DAILY', timeHm: '10:00' },
      instructionText: '整理我本人今天待回访的重点客户清单',
    });
    const ownerList = await routineService.listRoutines(ownerCtxA, 'ALL');
    expect(ownerList.items.some((i) => i.id === opUserRoutine.routine.id)).toBe(false);
    await expect(
      routineService.pauseRoutine(ownerCtxA, opUserRoutine.routine.id),
    ).rejects.toMatchObject({ httpStatus: 403 });
    await expect(
      routineService.deleteRoutine(ownerCtxA, opUserRoutine.routine.id),
    ).rejects.toMatchObject({ httpStatus: 403 });
    await expect(
      routineService.listRoutineRuns(ownerCtxA, opUserRoutine.routine.id),
    ).rejects.toMatchObject({ httpStatus: 403 });

    // 7. P1-1 & P2-1：CUSTOM_ROUTINE 派发生成 SCHEDULED_JOB 会话（默认不污染左侧列表）+ 终态成功/失败回调
    currentPointsA = 1200;
    const customDispatch = await executor.executeScheduledRoutine(tenantA, opUserRoutine.routine.id, {
      triggerMode: 'SCHEDULED',
      windowKey: 'win_custom_1',
      bypassQuietWindow: true,
      now: execTime,
    });
    expect(customDispatch.mode).toBe('ASYNC_DISPATCHED');
    if (customDispatch.mode === 'ASYNC_DISPATCHED') {
      // P2-1：默认 listVisible 不包含 SCHEDULED_JOB 会话，显式 includeScheduledJobs: true 可见
      const visibleDefault = await withTenantTransaction(dbPool.db, tenantA, (tx) =>
        agentSessionRepository.listVisible(tx, tenantA, {
          userId: operatorA,
          role: 'store_operator',
          storeId: storeA1,
          limit: 20,
        }),
      );
      expect(visibleDefault.every((s) => s.spawnSource !== 'SCHEDULED_JOB')).toBe(true);
      const visibleAll = await withTenantTransaction(dbPool.db, tenantA, (tx) =>
        agentSessionRepository.listVisible(tx, tenantA, {
          userId: operatorA,
          role: 'store_operator',
          storeId: storeA1,
          includeScheduledJobs: true,
          limit: 20,
        }),
      );
      expect(visibleAll.some((s) => s.spawnSource === 'SCHEDULED_JOB')).toBe(true);

      // 模拟终态成功回调
      await withTenantTransaction(dbPool.db, tenantA, (tx) =>
        executor.finalizeCustomRoutineTurnInTx(tx, tenantA, {
          routineId: opUserRoutine.routine.id,
          runId: customDispatch.runId,
          triggerMode: 'SCHEDULED',
          recipientUserIds: [operatorA],
          agentRunId: IdFactory.agentRun(),
          succeeded: true,
          finalText: '1. 今日有 3 位高意向客户待回访\n2. 建议 14:00 前完成触达',
          consumedCredits: 8,
          now: execTime,
        }),
      );
      const opRuns = await routineService.listRoutineRuns(operatorCtxA, opUserRoutine.routine.id, 5);
      expect(opRuns[0]?.status).toBe('SUCCEEDED');
      expect(opRuns[0]?.consumedPoints).toBe(8);
    }

    // 8. P0-2（AC-10）：TRIAL 试用期租户（tenantB）可正常调度周期简报与 0 积分探针
    const trialBrief = await routineService.createRoutine(ownerCtxB, {
      routineType: 'BUSINESS_BRIEF',
      name: '试用期经营日报',
      scope: 'TENANT',
      recipientPolicy: 'CREATOR_ONLY',
      scheduleConfig: { cadence: 'DAILY', timeHm: '09:30', briefPeriod: 'DAILY' },
    });
    const trialExec = await executor.executeScheduledRoutine(tenantB, trialBrief.routine.id, {
      triggerMode: 'SCHEDULED',
      windowKey: 'win_trial_1',
      bypassQuietWindow: true,
      now: execTime,
    });
    expect(trialExec.mode).toBe('SYNC');
    if (trialExec.mode === 'SYNC') expect(trialExec.status).toBe('SUCCEEDED');

    // 9. AC-07 双实例并发乐观推进幂等性
    const expectedNext = new Date(trialBrief.routine.nextRunAt!);
    const newNext = new Date(expectedNext.getTime() + 86_400_000);
    const [win1, win2] = await Promise.all([
      withPlatformAdminTransaction(dbPool.db, (tx) =>
        proactiveRoutineRepository.advanceNextRunAtOptimisticPlatform(
          tx,
          trialBrief.routine.id,
          expectedNext,
          newNext,
        ),
      ),
      withPlatformAdminTransaction(dbPool.db, (tx) =>
        proactiveRoutineRepository.advanceNextRunAtOptimisticPlatform(
          tx,
          trialBrief.routine.id,
          expectedNext,
          newNext,
        ),
      ),
    ]);
    expect([win1, win2].filter(Boolean)).toHaveLength(1);

    // 10. AC-08、P1-3、P1-4 & D6：门店冻结/成员同时变更角色与门店联动 + 恢复前复检创建人权限
    const managerCtxA: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId: tenantA,
      storeId: storeA2,
      userId: managerA,
      role: 'store_manager',
    };
    const storeRoutine = await routineService.createRoutine(managerCtxA, {
      routineType: 'BUSINESS_BRIEF',
      name: '静安分店周报',
      scope: 'STORE',
      storeId: storeA2,
      recipientPolicy: 'CREATOR_ONLY',
      scheduleConfig: { cadence: 'WEEKLY', dayOfWeek: 1, timeHm: '09:00', briefPeriod: 'WEEKLY' },
    });

    // P1-4：同时变更角色与门店（changeKind: ROLE_CHANGED + newStoreId: storeA1）同样命中原门店任务撤销
    const rawStoreRoutine = await withTenantTransaction(dbPool.db, tenantA, (tx) =>
      proactiveRoutineRepository.findById(tx, tenantA, storeRoutine.routine.id),
    );
    expect(
      isRoutineRevokedByMemberChange(rawStoreRoutine!, {
        changeKind: 'ROLE_CHANGED',
        newRole: 'store_manager',
        newStoreId: storeA1,
      }),
    ).toBe(true);

    const tenantQueryPort = createPgTenantQueryPort(dbPool.db);
    let storeMemberImpl: ReturnType<typeof createStoreMemberAdapter> | undefined;
    const storeStore = createPgStoreDataStore(dbPool.db, {
      tenantQuery: tenantQueryPort,
      storeMember: {
        countNonOwnerByStore: (tid, sid, tx) => storeMemberImpl!.countNonOwnerByStore(tid, sid, tx),
        listNonOwnerIdsByStore: (tid, sid, tx) => storeMemberImpl!.listNonOwnerIdsByStore(tid, sid, tx),
        reassignOwnerStoreIfMatched: (tid, delId, nextId, tx) =>
          storeMemberImpl!.reassignOwnerStoreIfMatched(tid, delId, nextId, tx),
        countStoreMembersMap: (tid, tx) => storeMemberImpl!.countStoreMembersMap(tid, tx),
      },
      proactiveRevocation: routineService.revocationPort,
    });
    const teamStore = createPgTeamDataStore(dbPool.db, {
      tenantQuery: tenantQueryPort,
      storeQuery: createStoreQueryPort(storeStore),
      proactiveRevocation: routineService.revocationPort,
    });
    storeMemberImpl = createStoreMemberAdapter(teamStore);

    await storeStore.freezeStoreAtomic(tenantA, storeA2);
    const afterFreeze = await routineService.listRoutines(ownerCtxA, 'ALL');
    const frozenTask = afterFreeze.items.find((i) => i.id === storeRoutine.routine.id);
    expect(frozenTask?.status).toBe('PAUSED_PERMISSION_REVOKED');

    // P1-3：停用专员账号后，即便由老板或专员尝试恢复其已暂停任务也会被 verifyOwnerAndScopeInTx 拦截
    await teamStore.disableSubAccount(tenantA, managerA);
    await expect(
      routineService.resumeRoutine(ownerCtxA, storeRoutine.routine.id),
    ).rejects.toMatchObject({ httpStatus: 403 });

    // 11. 跨租户播报物理隔离（tenantA 与 tenantB 各自独立收到本人播报）
    const feedA = await routineService.listBroadcasts(ownerCtxA, { limit: 20 });
    expect(feedA.items.length).toBeGreaterThan(0);
    const feedB = await routineService.listBroadcasts(ownerCtxB, { limit: 20 });
    expect(feedB.items.some((b) => b.routineId === trialBrief.routine.id)).toBe(true);
    expect(feedB.items.some((b) => b.routineId === createdBrief.routine.id)).toBe(false);
  });
});
