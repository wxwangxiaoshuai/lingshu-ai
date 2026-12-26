import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createLogger,
  IdFactory,
  type DesktopDeviceId,
  type DesktopExecutionId,
  type DesktopSlotId,
  type LeadId,
  type PlanCode,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  cleanupCommentMiningTestTenant,
  createDbPool,
  leadRepository,
  seedCommentMiningTestTenant,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import { createLeadIngestService } from '../../lead/lead-ingest.service.js';
import type { DesktopSlotSelector } from '../../agent-ops/desktop-slot-selector.types.js';
import { createCommentMiningService } from './comment-mining.service.js';

const dbUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL ?? process.env.REDIS_URL;

describe.skipIf(!dbUrl || !redisUrl)('comment-mining real PG + Redis integration', () => {
  let poolHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const tenantId = IdFactory.tenant() as TenantId;
  const storeId = IdFactory.store() as StoreId;
  const userId = IdFactory.user() as UserId;
  const slotId = IdFactory.desktopSlot() as DesktopSlotId;
  const deviceId = IdFactory.desktopDevice() as DesktopDeviceId;
  const ctx: TenantContext = {
    traceId: IdFactory.trace() as TraceId,
    tenantId,
    storeId,
    userId,
    role: 'tenant_owner',
  };

  let currentPlan: PlanCode = 'TRIAL';
  let currentPoints = 200;
  let selectSlotCalls = 0;

  beforeAll(async () => {
    poolHandle = createDbPool({ connectionString: dbUrl! });
    redisHandle = createRedisClient({
      url: redisUrl!,
      purpose: 'general',
      logger: createLogger('comment-mining-test'),
    });
    await seedCommentMiningTestTenant(poolHandle.db, { tenantId, storeId });
  });

  afterAll(async () => {
    try {
      await cleanupCommentMiningTestTenant(poolHandle.db, tenantId, redisHandle.client);
    } finally {
      await redisHandle?.close();
      await poolHandle?.close();
    }
  });

  function makeService(deviceCount = 1) {
    const slotSelector: DesktopSlotSelector = {
      async listEnrichedSlots() {
        return {
          storeFrozen: false,
          deviceCount,
          slots:
            deviceCount > 0
              ? [
                  {
                    slotId,
                    deviceId,
                    deviceName: '测试电脑',
                    storeId,
                    storeName: '上海静安测试门店',
                    platform: 'douyin',
                    platformLabel: '抖音',
                    accountLabel: '主号',
                    purpose: 'GENERAL',
                    health: 'READY',
                    online: true,
                    paused: false,
                    busy: false,
                    cooldownUntilIso: null,
                  },
                ]
              : [],
        };
      },
      async selectSlot() {
        selectSlotCalls += 1;
        return {
          matched: true,
          slotId,
          deviceId,
          deviceName: '测试电脑',
          accountLabel: '主号',
          platform: 'douyin',
          effectiveStoreId: storeId,
          storeName: '上海静安测试门店',
          online: true,
          otherOnlinePlatforms: [],
        };
      },
    };

    const leadIngestPort = createLeadIngestService({
      db: poolHandle.db,
      redis: redisHandle.client,
      handoffBus: {
        async dispatchLeadHandoff() {
          throw new Error('autoHandoff must be false for comment mining');
        },
        async onHandoffSettledInTx() {
          return { handoffState: 'NONE' };
        },
      },
    });

    return createCommentMiningService({
      db: poolHandle.db,
      lock: createRedisLock(redisHandle.client),
      slotSelector,
      entitlementPort: {
        async getActivePlanCode() {
          return currentPlan;
        },
      },
      creditPort: {
        async getAvailablePoints() {
          return { availablePoints: currentPoints };
        },
      },
      desktopDispatcher: {
        async dispatchCommentScan() {
          return { desktopExecutionId: IdFactory.desktopExecution() as DesktopExecutionId };
        },
      },
      leadIngestPort,
      businessContextPort: {
        async getBusinessContext() {
          return {
            isLocalPhysicalBusiness: true,
            storeCity: '上海',
            storeProvince: '上海',
            industryLabel: '美业门店',
            storeProfileSummary: '上海静安门店，主打护肤体验',
            bookingShortUrl: 'https://lingshu.example.com/p/demo?src=SOCIAL_COMMENT',
            hasRecentOwnWorks: true,
            activeStores: [{ storeId, city: '上海', province: '上海' }],
          };
        },
      },
    });
  }

  it('returns DEMO_DRILL card on zero devices without touching quota or credits', async () => {
    const svc = makeService(0);
    const res = await svc.precheckAndDispatchScan(ctx, {
      mode: 'OWN_WORKS',
      platform: 'douyin',
      triggerSource: 'MANUAL',
    });
    expect(res.status).toBe('COLD_START_DEMO');
    if (res.status === 'COLD_START_DEMO') {
      expect(res.demoCard.cardMode).toBe('DEMO_DRILL');
      expect(res.demoCard.items.length).toBeGreaterThan(0);
    }
  });

  it('enforces BR-04 order: blocks insufficient credits BEFORE calling selectSlot', async () => {
    selectSlotCalls = 0;
    currentPoints = 20;
    const svc = makeService(1);
    const res = await svc.precheckAndDispatchScan(ctx, {
      mode: 'OWN_WORKS',
      platform: 'douyin',
      triggerSource: 'MANUAL',
    });
    expect(res).toMatchObject({ status: 'INSUFFICIENT_CREDITS', availablePoints: 20 });
    expect(selectSlotCalls).toBe(0);
    currentPoints = 200;
  });

  it('settles TRIAL TARGET_WORK with 4 A-grade comments (3 visible + 1 locked), unlocks after upgrade, ingests with autoHandoff=false, and merges 7d soft attribution', async () => {
    currentPlan = 'TRIAL';
    const svc = makeService(1);

    const dispatch = await svc.precheckAndDispatchScan(ctx, {
      mode: 'TARGET_WORK',
      workUrl: 'https://www.douyin.com/video/739000111222',
      triggerSource: 'MANUAL',
    });
    expect(dispatch.status).toBe('DISPATCHED');
    if (dispatch.status !== 'DISPATCHED') return;

    const settled = await svc.settleScanBatch(ctx, {
      desktopExecutionId: dispatch.desktopExecutionId,
      succeeded: true,
      workId: '739000111222',
      workTitle: '同行同城爆款护肤视频',
      comments: [
        { externalCommentId: 'c1', authorNickname: '静安林小姐✨', ipLocation: '上海', commentText: '多少钱一次？怎么预约', likeCount: 12, replyCount: 1 },
        { externalCommentId: 'c2', authorNickname: '浦东王先生', ipLocation: '上海', commentText: '门店地址在哪呀', likeCount: 8, replyCount: 0 },
        { externalCommentId: 'c3', authorNickname: '徐汇张女士', ipLocation: '上海', commentText: '求链接发一下价格', likeCount: 6, replyCount: 0 },
        { externalCommentId: 'c4', authorNickname: '杭州赵同学', ipLocation: '浙江', commentText: '团购套餐怎么卖', likeCount: 5, replyCount: 0 },
        { externalCommentId: 'c5', authorNickname: '路人甲', ipLocation: '北京', commentText: '哈哈哈哈不错', likeCount: 1, replyCount: 0 },
      ],
    });

    expect(settled.batch?.status).toBe('COMPLETED');
    expect(settled.batch?.highIntentCount).toBe(4);
    expect(settled.batch?.lockedCount).toBe(1);
    expect(settled.cardProps?.lockedCount).toBe(1);
    // Locked item must have masked nickname and no scripts
    const lockedItem = settled.cardProps?.items.find((i) => i.isLockedByPlan);
    expect(lockedItem?.authorNickname).toBe('杭***');
    expect(lockedItem?.publicReplyFriendly).toBeUndefined();

    // TRIAL second TARGET_WORK scan must be quota blocked
    const blocked = await svc.precheckAndDispatchScan(ctx, {
      mode: 'TARGET_WORK',
      workUrl: 'https://www.douyin.com/video/739000999999',
      triggerSource: 'MANUAL',
    });
    expect(blocked.status).toBe('QUOTA_BLOCKED');

    // Upgrade to PRO -> previously locked item dynamically unlocks and can ingest into 944
    currentPlan = 'PRO';
    const ingestRes = await svc.ingestCommentItems(ctx, {
      batchId: dispatch.batchId,
      initialStatus: 'CONTACTING',
    });
    expect(ingestRes.ingestedCount).toBe(4);
    expect(ingestRes.skippedLockedCount).toBe(0);

    // Verify 944 lead viewFilter='SOCIAL_COMMENT' returns the 4 ingested leads
    const leadsList = await withTenantTransaction(poolHandle.db, tenantId, (tx) =>
      leadRepository.list(tx, tenantId, { viewFilter: 'SOCIAL_COMMENT', page: 1, pageSize: 20 }),
    );
    expect(leadsList.total).toBe(4);

    // Mark first item as REPLIED, create a WeCom lead with similar nickname, find & merge soft attribution
    const firstItem = settled.cardProps!.items.find((i) => i.authorNickname === '静安林小姐✨')!;
    await svc.updateItemStatus(ctx, firstItem.itemId, 'REPLIED');

    const candidates = await svc.findSoftAttributionCandidates(ctx, '静安林小姐', 7);
    expect(candidates.length).toBe(1);
    expect(candidates[0]!.itemId).toBe(firstItem.itemId);

    // Create a WeCom lead and merge soft attribution into it
    const wecomLeadId = IdFactory.lead() as LeadId;
    await withTenantTransaction(poolHandle.db, tenantId, (tx) =>
      leadRepository.create(tx, tenantId, {
        id: wecomLeadId,
        storeId,
        customerName: '静安林小姐',
        wecomExternalUserId: 'wm_test_lin',
        status: 'NEW',
        intentLevel: 'A',
        firstTouchChannel: 'WECOM_DIRECT',
        firstTouchAttributionMode: 'STRONG',
        lastTouchChannel: 'WECOM_DIRECT',
        lastTouchAttributionMode: 'STRONG',
        touchpointCount: 1,
        firstTouchAt: new Date(),
        lastTouchAt: new Date(),
        handoffState: 'NONE',
        metadataJson: {},
      }),
    );

    const merge1 = await svc.mergeSoftAttribution(ctx, {
      itemId: firstItem.itemId,
      targetLeadId: wecomLeadId,
    });
    expect(merge1.merged).toBe(true);
    expect(merge1.isIdempotentReplay).toBe(false);

    // Idempotent replay
    const merge2 = await svc.mergeSoftAttribution(ctx, {
      itemId: firstItem.itemId,
      targetLeadId: wecomLeadId,
    });
    expect(merge2.isIdempotentReplay).toBe(true);

    // After merge, candidate should no longer appear in unmerged list
    const afterMerge = await svc.findSoftAttributionCandidates(ctx, '静安林小姐', 7);
    expect(afterMerge.length).toBe(0);

    // Verify preferences replyMode role/risk guard
    await expect(
      svc.updateReplyMode(ctx, { replyMode: 'DESKTOP_PREFILL', riskAcknowledged: false }),
    ).rejects.toThrow();
    const pref = await svc.updateReplyMode(ctx, { replyMode: 'DESKTOP_PREFILL', riskAcknowledged: true });
    expect(pref.replyMode).toBe('DESKTOP_PREFILL');
    expect(pref.prefillRiskAckedAt).not.toBeNull();
  });
});
