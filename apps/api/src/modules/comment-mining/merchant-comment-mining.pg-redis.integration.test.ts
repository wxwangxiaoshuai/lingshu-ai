import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  AppError,
  createLogger,
  IdFactory,
  RedisKeys,
  type CommentLeadItemId,
  type DesktopDeviceId,
  type DesktopExecutionId,
  type DesktopSlotId,
  type PlanCode,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
  type UserRole,
} from '@lingshu/shared';
import {
  cleanupCommentMiningTestTenant,
  commentMiningRepository,
  createDbPool,
  leadRepository,
  seedCommentMiningTestTenant,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import type { DesktopSlotSelector } from '@lingshu/core-domains/agent-ops';
import { createLeadIngestService } from '@lingshu/core-domains/lead';
import { createCommentMiningService } from '@lingshu/core-domains/comment-mining';
import { createPrefillWaitBroker } from './prefill-wait.js';
import { registerMerchantCommentMiningRoutes } from './merchant-comment-mining.routes.js';

const dbUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL ?? process.env.REDIS_URL;

describe.skipIf(!dbUrl || !redisUrl)('merchant comment-mining API + 15s pubsub PG/Redis integration', () => {
  let poolHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let pubSubHandle: RedisHandle;
  let app: FastifyInstance;

  const tenantId = IdFactory.tenant() as TenantId;
  const storeId = IdFactory.store() as StoreId;
  const userId = IdFactory.user() as UserId;
  const slotId = IdFactory.desktopSlot() as DesktopSlotId;
  const deviceId = IdFactory.desktopDevice() as DesktopDeviceId;

  let activeRole: UserRole = 'tenant_owner';
  let activePlan: PlanCode = 'PRO';
  let slotOnline = true;
  let prefillAckMode: 'ACK_OK' | 'TIMEOUT' = 'ACK_OK';

  let targetItemId: CommentLeadItemId;
  let ownItemId: CommentLeadItemId;

  beforeAll(async () => {
    poolHandle = createDbPool({ connectionString: dbUrl! });
    const logger = createLogger('comment-mining-api-test');
    redisHandle = createRedisClient({ url: redisUrl!, purpose: 'general', logger });
    pubSubHandle = createRedisClient({ url: redisUrl!, purpose: 'pubsub', logger });

    await seedCommentMiningTestTenant(poolHandle.db, { tenantId, storeId });

    const slotSelector: DesktopSlotSelector = {
      async listEnrichedSlots() {
        return {
          storeFrozen: false,
          deviceCount: 1,
          slots: [
            {
              slotId,
              deviceId,
              deviceName: '门店主机',
              storeId,
              storeName: '上海测试门店',
              platform: 'douyin',
              platformLabel: '抖音',
              accountLabel: '主号',
              purpose: 'GENERAL',
              health: 'READY',
              online: slotOnline,
              paused: false,
              busy: false,
              cooldownUntilIso: null,
            },
          ],
        };
      },
      async selectSlot() {
        if (!slotOnline) {
          return {
            matched: false,
            gapReason: 'ALL_OFFLINE',
            messageZh: '目标桌面电脑当前离线',
          };
        }
        return {
          matched: true,
          slotId,
          deviceId,
          deviceName: '门店主机',
          accountLabel: '主号',
          platform: 'douyin',
          effectiveStoreId: storeId,
          storeName: '上海测试门店',
          online: true,
          otherOnlinePlatforms: [],
        };
      },
    };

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

    const compliancePort = {
      async checkAndRewritePublicReply(_ctx: TenantContext, text: string) {
        if (text.includes('绝对第一')) {
          return { passed: false, finalText: text, blockedReasons: ['广告法极限词'] };
        }
        return { passed: true, finalText: text, blockedReasons: [] };
      },
    };

    const commentMiningService = createCommentMiningService({
      db: poolHandle.db,
      lock: createRedisLock(redisHandle.client, logger),
      slotSelector,
      entitlementPort: { async getActivePlanCode() { return activePlan; } },
      creditPort: { async getAvailablePoints() { return { availablePoints: 500 }; } },
      desktopDispatcher: {
        async dispatchCommentScan() {
          return { desktopExecutionId: IdFactory.desktopExecution() as DesktopExecutionId };
        },
      },
      leadIngestPort,
      compliancePort,
    });

    const prefillWaitBroker = createPrefillWaitBroker({
      pubSubSubscriber: pubSubHandle.client,
      timeoutMs: 300,
      dispatchPrefillAction: async (ctx, input) => {
        if (prefillAckMode === 'ACK_OK') {
          const channel = RedisKeys.desktopExecDoneChannel(ctx.tenantId, input.executionId);
          setTimeout(() => {
            void redisHandle.client.publish(channel, JSON.stringify({ prefilled: true }));
          }, 25);
        }
      },
    });

    app = Fastify();
    app.addHook('preHandler', async (req) => {
      req.tenantContext = {
        traceId: IdFactory.trace() as TraceId,
        tenantId,
        storeId,
        userId,
        role: activeRole,
      };
    });
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof AppError) {
        return reply.status(err.httpStatus).send({ ok: false, code: err.code, message: err.message });
      }
      return reply.status(500).send({ ok: false, message: err.message });
    });

    registerMerchantCommentMiningRoutes(app, {
      db: poolHandle.db,
      commentMiningService,
      slotSelector,
      compliancePort,
      prefillWaitBroker,
    });
    await app.ready();

    // Seed 1 TARGET_WORK item and 1 OWN_WORKS item
    const ownerCtx: TenantContext = {
      traceId: IdFactory.trace() as TraceId,
      tenantId,
      storeId,
      userId,
      role: 'tenant_owner',
    };
    const disp1 = await commentMiningService.precheckAndDispatchScan(ownerCtx, {
      mode: 'TARGET_WORK',
      platform: 'douyin',
      workUrl: 'https://www.douyin.com/video/7400001',
      triggerSource: 'MANUAL',
    });
    if (disp1.status !== 'DISPATCHED') throw new Error('expected target dispatch');
    const settled1 = await commentMiningService.settleScanBatch(ownerCtx, {
      desktopExecutionId: disp1.desktopExecutionId,
      succeeded: true,
      workTitle: '同行爆款护肤视频',
      comments: [
        { authorNickname: '静安林小姐', commentText: '请问多少钱？门店在哪', ipLocation: '上海', likeCount: 3, replyCount: 0 },
      ],
    });
    targetItemId = settled1.cardProps!.items[0]!.itemId;

    const disp2 = await commentMiningService.precheckAndDispatchScan(ownerCtx, {
      mode: 'OWN_WORKS',
      platform: 'douyin',
      triggerSource: 'MANUAL',
    });
    if (disp2.status !== 'DISPATCHED') throw new Error('expected own dispatch');
    const settled2 = await commentMiningService.settleScanBatch(ownerCtx, {
      desktopExecutionId: disp2.desktopExecutionId,
      succeeded: true,
      workTitle: '自家门店介绍视频',
      comments: [
        { authorNickname: '徐汇陈先生', commentText: '周末能预约吗？怎么收费', ipLocation: '上海', likeCount: 2, replyCount: 0 },
      ],
    });
    ownItemId = settled2.cardProps!.items[0]!.itemId;
  });

  afterAll(async () => {
    try {
      await app?.close();
      await cleanupCommentMiningTestTenant(poolHandle.db, tenantId, redisHandle.client);
    } finally {
      await pubSubHandle?.close();
      await redisHandle?.close();
      await poolHandle?.close();
    }
  });

  it('enforces permission matrix on reply-mode / patrol-slots while allowing store_operator to follow leads', async () => {
    activeRole = 'store_operator';
    const r1 = await app.inject({
      method: 'PUT',
      url: '/comment-mining/preferences/reply-mode',
      payload: { replyMode: 'DESKTOP_PREFILL', riskAcknowledged: true },
    });
    expect(r1.statusCode).toBe(403);

    const r2 = await app.inject({
      method: 'PUT',
      url: '/comment-mining/preferences/patrol-slots',
      payload: { slotIds: [slotId] },
    });
    expect(r2.statusCode).toBe(403);

    activeRole = 'tenant_owner';
    const r3 = await app.inject({
      method: 'PUT',
      url: '/comment-mining/preferences/reply-mode',
      payload: { replyMode: 'DESKTOP_PREFILL', riskAcknowledged: true },
    });
    expect(r3.statusCode).toBe(200);
    expect(r3.json().data.replyMode).toBe('DESKTOP_PREFILL');
  });

  it('sanitizes anti-swallow text with passed=true and blocks 980 violations on recheck-reply (P0-3)', async () => {
    activeRole = 'tenant_owner';
    const sanitizedRes = await app.inject({
      method: 'POST',
      url: `/comment-mining/items/${targetItemId}/recheck-reply`,
      payload: { replyText: '亲加微信了解下套餐' },
    });
    expect(sanitizedRes.statusCode).toBe(200);
    expect(sanitizedRes.json().data.passed).toBe(true);
    expect(sanitizedRes.json().data.finalText).not.toMatch(/微信/);

    const blockedRes = await app.inject({
      method: 'POST',
      url: `/comment-mining/items/${targetItemId}/recheck-reply`,
      payload: { replyText: '我们是全网绝对第一名店' },
    });
    expect(blockedRes.statusCode).toBe(200);
    expect(blockedRes.json().data.passed).toBe(false);
    expect(blockedRes.json().data.blockedReasons).toContain('广告法极限词');
  });

  it('falls back in 0ms when offline, succeeds via real Redis pubsub & auto-ingests TARGET_WORK as CONTACTING, and falls back on timeout', async () => {
    activeRole = 'store_operator';
    // 1. Offline 0ms fallback
    slotOnline = false;
    const t0 = Date.now();
    const offRes = await app.inject({
      method: 'POST',
      url: `/comment-mining/items/${targetItemId}/prefill-reply`,
      payload: { replyText: '加微信看主页置顶说明' },
    });
    expect(offRes.statusCode).toBe(200);
    expect(offRes.json().data.prefilled).toBe(false);
    expect(offRes.json().data.fallbackToLightCopy).toBe(true);
    expect(Date.now() - t0).toBeLessThan(250);

    // 2. Online pubsub ACK -> prefilled=true + TARGET_WORK item auto-ingested as CONTACTING
    slotOnline = true;
    prefillAckMode = 'ACK_OK';
    const okRes = await app.inject({
      method: 'POST',
      url: `/comment-mining/items/${targetItemId}/prefill-reply`,
      payload: { replyText: '加微信看主页置顶说明' },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().data.prefilled).toBe(true);

    const targetAfter = await withTenantTransaction(poolHandle.db, tenantId, async (tx) => {
      const item = await commentMiningRepository.findItemById(tx, tenantId, targetItemId);
      const lead = item?.leadId ? await leadRepository.findById(tx, tenantId, item.leadId) : null;
      return { item, lead };
    });
    expect(targetAfter.item?.leadId).toBeTruthy();
    expect(targetAfter.lead?.status).toBe('CONTACTING');

    // 3. Online pubsub timeout -> graceful fallback
    prefillAckMode = 'TIMEOUT';
    const timeoutRes = await app.inject({
      method: 'POST',
      url: `/comment-mining/items/${ownItemId}/prefill-reply`,
      payload: { replyText: '周末正常营业，欢迎主页置顶预约～' },
    });
    expect(timeoutRes.statusCode).toBe(200);
    expect(timeoutRes.json().data.prefilled).toBe(false);
    expect(timeoutRes.json().data.fallbackToLightCopy).toBe(true);
  });

  it('atomically advances bound NEW lead to CONTACTING when marking item REPLIED (P2-3)', async () => {
    activeRole = 'store_operator';
    const res = await app.inject({
      method: 'POST',
      url: `/comment-mining/items/${ownItemId}/status`,
      payload: { actionStatus: 'REPLIED' },
    });
    expect(res.statusCode).toBe(200);

    const lead = await withTenantTransaction(poolHandle.db, tenantId, async (tx) => {
      const item = await commentMiningRepository.findItemById(tx, tenantId, ownItemId);
      return item?.leadId ? leadRepository.findById(tx, tenantId, item.leadId) : null;
    });
    expect(lead?.status).toBe('CONTACTING');
  });
});
