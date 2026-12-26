import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createLogger,
  IdFactory,
  type DesktopDeviceId,
  type DesktopSlotId,
  type PlanCode,
  type ProactiveRoutineId,
  type ProactiveRoutineRunId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  cleanupCommentMiningTestTenant,
  commentMiningRepository,
  createDbPool,
  desktopRepository,
  proactiveBroadcastRepository,
  proactiveRoutineRepository,
  seedCommentMiningTestTenant,
  subscriptionRepository,
  userRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  createProactiveRoutineService,
  type DesktopSlotSelector,
} from '@lingshu/core-domains/agent-ops';
import { createLeadIngestService } from '@lingshu/core-domains/lead';
import {
  createCommentMiningDesktopDispatcherAdapter,
  createCommentMiningService,
} from '@lingshu/core-domains/comment-mining';
import {
  finalizeCommentPatrolRun,
  sweepTimedOutCommentScanBatches,
} from './comment-scan-settled.handler.js';

const dbUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL ?? process.env.REDIS_URL;

describe.skipIf(!dbUrl || !redisUrl)('946 PUBLIC_COMMENT_PATROL PG + Redis integration', () => {
  let poolHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const logger = createLogger('comment-patrol-946-test');

  const tenantId = IdFactory.tenant() as TenantId;
  const storeId = IdFactory.store() as StoreId;
  const deviceId = IdFactory.desktopDevice() as DesktopDeviceId;
  const slotId = IdFactory.desktopSlot() as DesktopSlotId;
  let userId: UserId;
  let ownerCtx: TenantContext;
  let activePlan: PlanCode = 'TRIAL';

  beforeAll(async () => {
    poolHandle = createDbPool({ connectionString: dbUrl! });
    redisHandle = createRedisClient({ url: redisUrl!, purpose: 'general', logger });
    await seedCommentMiningTestTenant(poolHandle.db, { tenantId, storeId });

    await withTenantTransaction(poolHandle.db, tenantId, async (tx) => {
      const createdUser = await userRepository.createSubAccount(tx, {
        id: IdFactory.user(),
        tenantId,
        storeId,
        mobile: `138${Math.floor(10000000 + Math.random() * 89999999)}`,
        displayName: '测试老板',
        passwordHash: 'test_hash',
        role: 'store_manager',
      });
      userId = createdUser.id as UserId;
      ownerCtx = {
        traceId: IdFactory.trace() as TraceId,
        tenantId,
        storeId,
        userId,
        role: 'tenant_owner',
      };
      await desktopRepository.insertDevice(tx, tenantId, {
        id: deviceId,
        storeId,
        deviceName: '门店离线主机',
        platform: 'darwin',
        osVersion: '15.0',
        appVersion: '1.0.0',
        tokenHash: `hash_${deviceId}`,
        boundByUserId: userId,
        status: 'ACTIVE',
      });
      await desktopRepository.insertSlot(tx, tenantId, {
        id: slotId,
        deviceId,
        storeId,
        platform: 'douyin',
        accountLabel: '抖音主号',
        purpose: 'GENERAL',
      });
      await subscriptionRepository.ensureAndLockByTenant(tx, tenantId, new Date());
      await subscriptionRepository.updateByTenant(tx, tenantId, { planCode: 'TRIAL' });
    });
  });

  afterAll(async () => {
    try {
      await cleanupCommentMiningTestTenant(poolHandle.db, tenantId, redisHandle.client);
    } finally {
      await redisHandle?.close();
      await poolHandle?.close();
    }
  });

  async function setPlan(planCode: PlanCode) {
    activePlan = planCode;
    await withTenantTransaction(poolHandle.db, tenantId, async (tx) => {
      await subscriptionRepository.updateByTenant(tx, tenantId, { planCode });
    });
  }

  function makeServices() {
    const slotSelector: DesktopSlotSelector = {
      async listEnrichedSlots() {
        return {
          storeFrozen: false,
          deviceCount: 1,
          slots: [
            {
              slotId,
              deviceId,
              deviceName: '门店离线主机',
              storeId,
              storeName: '上海测试门店',
              platform: 'douyin',
              platformLabel: '抖音',
              accountLabel: '抖音主号',
              purpose: 'GENERAL',
              health: 'READY',
              online: false,
              paused: false,
              busy: false,
              cooldownUntilIso: null,
            },
          ],
        };
      },
      async selectSlot() {
        return {
          matched: true,
          slotId,
          deviceId,
          deviceName: '门店离线主机',
          accountLabel: '抖音主号',
          platform: 'douyin',
          effectiveStoreId: storeId,
          storeName: '上海测试门店',
          online: false,
          otherOnlinePlatforms: [],
        };
      },
    };

    const routineService = createProactiveRoutineService({ db: poolHandle.db });
    const leadIngestPort = createLeadIngestService({
      db: poolHandle.db,
      redis: redisHandle.client,
      handoffBus: {
        async dispatchIfNeeded() {
          return { dispatched: false };
        },
        async onHandoffSettledInTx() {
          return {};
        },
      } as never,
      eventBus: {
        async emitCaptured() {},
        async emitStatusChanged() {},
      } as never,
    });

    const commentMiningService = createCommentMiningService({
      db: poolHandle.db,
      lock: createRedisLock(redisHandle.client, logger),
      slotSelector,
      entitlementPort: { async getActivePlanCode() { return activePlan; } },
      creditPort: { async getAvailablePoints() { return { availablePoints: 500 }; } },
      desktopDispatcher: createCommentMiningDesktopDispatcherAdapter({
        db: poolHandle.db,
        redis: redisHandle.client,
        slotSelector,
      }),
      leadIngestPort,
      patrolFinalizer: {
        async onBatchSettledForRoutineRun({ tenantId: tid, routineId, routineRunId }) {
          await finalizeCommentPatrolRun(
            { db: poolHandle.db, routineService, logger },
            {
              tenantId: tid,
              routineId: routineId as ProactiveRoutineId,
              routineRunId: routineRunId as ProactiveRoutineRunId,
            },
          );
        },
      },
    });

    return { routineService, commentMiningService };
  }

  it('blocks TRIAL and LITE from creating PUBLIC_COMMENT_PATROL and allows PRO (P1-1 / AC-08)', async () => {
    const { routineService } = makeServices();
    await setPlan('TRIAL');
    await expect(
      routineService.createRoutine(ownerCtx, {
        scope: 'TENANT',
        recipientPolicy: 'SCOPE_MANAGERS',
        routineType: 'PUBLIC_COMMENT_PATROL',
        name: '每日公域评论巡检',
        scheduleConfig: { cadence: 'DAILY', timeHm: '10:00' },
      }),
    ).rejects.toThrow(/专业版或企业版/);

    await setPlan('LITE');
    await expect(
      routineService.createRoutine(ownerCtx, {
        scope: 'TENANT',
        recipientPolicy: 'SCOPE_MANAGERS',
        routineType: 'PUBLIC_COMMENT_PATROL',
        name: '每日公域评论巡检',
        scheduleConfig: { cadence: 'DAILY', timeHm: '10:00' },
      }),
    ).rejects.toThrow(/专业版或企业版/);

    await setPlan('PRO');
    const created = await routineService.createRoutine(ownerCtx, {
      scope: 'TENANT',
      recipientPolicy: 'SCOPE_MANAGERS',
      routineType: 'PUBLIC_COMMENT_PATROL',
      name: '每日公域评论巡检',
      scheduleConfig: { cadence: 'DAILY', timeHm: '10:00' },
    });
    expect(created.routine.routineType).toBe('PUBLIC_COMMENT_PATROL');
  });

  it('enqueues QUEUED_OFFLINE when device is offline for 946, settles and broadcasts high-intent, sweeps timeouts, and appends 931 hook tip after 3x zero-intent (P1-1, P1-3)', async () => {
    await setPlan('PRO');
    const { routineService, commentMiningService } = makeServices();
    const list = await routineService.listRoutines(ownerCtx);
    const routineId = list.items.find((r) => r.routineType === 'PUBLIC_COMMENT_PATROL')!.id;

    // 1. Offline slot 24h QUEUED_OFFLINE dispatch -> online settlement -> broadcast fanout
    const run1 = await withTenantTransaction(poolHandle.db, tenantId, (tx) =>
      proactiveRoutineRepository.tryInsertRun(tx, tenantId, {
        routineId,
        windowKey: `win_offline_${Date.now()}`,
        triggerMode: 'SCHEDULED',
        status: 'RUNNING',
      }),
    );
    expect(run1).not.toBeNull();
    const disp = await commentMiningService.precheckAndDispatchScan(ownerCtx, {
      mode: 'OWN_WORKS',
      platform: 'douyin',
      triggerSource: 'ROUTINE',
      routineId,
      routineRunId: run1!.id,
    });
    expect(disp.status).toBe('DISPATCHED');
    if (disp.status !== 'DISPATCHED') return;

    const queuedExec = await withTenantTransaction(poolHandle.db, tenantId, (tx) =>
      desktopRepository.findLatestExecutionByLedgerId(tx, tenantId, disp.desktopExecutionId),
    );
    expect(queuedExec?.status).toBe('QUEUED_OFFLINE');
    expect(queuedExec?.actionCode).toBe('comments.scan');

    await commentMiningService.settleScanBatch(ownerCtx, {
      desktopExecutionId: disp.desktopExecutionId,
      succeeded: true,
      workTitle: '门店探店日常',
      comments: [
        {
          authorNickname: '静安王女士',
          commentText: '多少钱一次？怎么预约',
          ipLocation: '上海',
          likeCount: 5,
          replyCount: 0,
        },
      ],
    });

    const broadcastsAfterRun1 = await withTenantTransaction(poolHandle.db, tenantId, (tx) =>
      proactiveBroadcastRepository.listFeedCursor(tx, tenantId, userId, { limit: 10 }),
    );
    expect(broadcastsAfterRun1.items.some((b) => b.runId === run1!.id)).toBe(true);

    // 2. Timeout sweep marks stale RUNNING batch FAILED, releases quota, and finishes 946 run
    const runTimeout = await withTenantTransaction(poolHandle.db, tenantId, (tx) =>
      proactiveRoutineRepository.tryInsertRun(tx, tenantId, {
        routineId,
        windowKey: `win_timeout_${Date.now()}`,
        triggerMode: 'SCHEDULED',
        status: 'RUNNING',
      }),
    );
    expect(runTimeout).not.toBeNull();
    const dispTimeout = await commentMiningService.precheckAndDispatchScan(ownerCtx, {
      mode: 'OWN_WORKS',
      platform: 'douyin',
      triggerSource: 'ROUTINE',
      routineId,
      routineRunId: runTimeout!.id,
    });
    expect(dispTimeout.status).toBe('DISPATCHED');

    const swept = await sweepTimedOutCommentScanBatches(
      { db: poolHandle.db, routineService, logger },
      -1000,
    );
    expect(swept).toBeGreaterThanOrEqual(1);

    const timeoutRuns = await withTenantTransaction(poolHandle.db, tenantId, (tx) =>
      proactiveRoutineRepository.listRecentRuns(tx, tenantId, routineId, 10),
    );
    expect(timeoutRuns.find((r) => r.id === runTimeout!.id)?.status).toBe('FAILED');

    // 3. Consecutive 3x zero-intent runs -> silent archive (no new broadcast) + 931 hook tip on 3rd run
    let lastZeroRunId: ProactiveRoutineRunId | null = null;
    for (let i = 0; i < 3; i += 1) {
      const zRun = await withTenantTransaction(poolHandle.db, tenantId, (tx) =>
        proactiveRoutineRepository.tryInsertRun(tx, tenantId, {
          routineId,
          windowKey: `win_zero_${i}_${Date.now()}`,
          triggerMode: 'SCHEDULED',
          status: 'RUNNING',
        }),
      );
      expect(zRun).not.toBeNull();
      lastZeroRunId = zRun!.id;
      const zDisp = await commentMiningService.precheckAndDispatchScan(ownerCtx, {
        mode: 'OWN_WORKS',
        platform: 'douyin',
        triggerSource: 'ROUTINE',
        routineId,
        routineRunId: zRun!.id,
      });
      expect(zDisp.status).toBe('DISPATCHED');
      if (zDisp.status === 'DISPATCHED') {
        await commentMiningService.settleScanBatch(ownerCtx, {
          desktopExecutionId: zDisp.desktopExecutionId,
          succeeded: true,
          workTitle: `零意向作品_${i}`,
          comments: [{ authorNickname: `路人${i}`, commentText: '拍得不错哈哈哈', likeCount: 0, replyCount: 0 }],
        });
      }
    }

    const runsAfterZero = await withTenantTransaction(poolHandle.db, tenantId, (tx) =>
      proactiveRoutineRepository.listRecentRuns(tx, tenantId, routineId, 10),
    );
    const thirdZeroRun = runsAfterZero.find((r) => r.id === lastZeroRunId);
    expect(thirdZeroRun?.status).toBe('SUCCEEDED');
    expect(thirdZeroRun?.summaryText).toContain('连续 3 次巡检暂无高意向询盘');

    const broadcastsAfterZero = await withTenantTransaction(poolHandle.db, tenantId, (tx) =>
      proactiveBroadcastRepository.listFeedCursor(tx, tenantId, userId, { limit: 20 }),
    );
    expect(broadcastsAfterZero.items.filter((b) => b.runId === lastZeroRunId)).toHaveLength(0);

    // Quota sanity check: failed batch is excluded
    const usedOwn = await withTenantTransaction(poolHandle.db, tenantId, (tx) =>
      commentMiningRepository.countQuotaUsage(tx, tenantId, { mode: 'OWN_WORKS', sinceUtc: null }),
    );
    expect(usedOwn).toBe(4);
  });
});
