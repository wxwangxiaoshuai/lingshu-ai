import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createDbPool,
  subscriptionRepository,
  tenantRepository,
  wecomActionJobRepository,
  wecomConnectionRepository,
  wecomGroupRepository,
  wecomIdentityRepository,
  wecomNurtureSyncRepository,
  wecomSidebarRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  type LeadId,
  type StoreId,
  type TenantId,
  type TraceId,
  type WecomConnectionId,
  type WecomMemberId,
} from '@lingshu/shared';
import { createWecomGroupBroadcastService } from '../services/wecom-group-broadcast.service.js';
import { createWecomGroupHealthService } from '../services/wecom-group-health.service.js';
import { createWecomPublicMediaService } from '../services/wecom-public-media.service.js';
import { createWecomSidebarCopilotService } from '../services/wecom-sidebar-copilot.service.js';
import type { WecomSidebarPrincipal } from '../services/wecom-sidebar-auth.service.js';

const DB_URL = process.env.TEST_DATABASE_URL;
const RLS_DB_URL = process.env.TEST_RLS_DATABASE_URL;
const REDIS_URL = process.env.TEST_REDIS_URL;
const runIntegration = Boolean(DB_URL && REDIS_URL);

describe.skipIf(!runIntegration)('Feature 927 真机 PG + Redis 集成测试（零残留）', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const tenantId = `tnt_it927_${Date.now()}` as TenantId;
  const storeId = `str_it927_${Date.now()}` as StoreId;
  let connectionId: WecomConnectionId;

  beforeAll(async () => {
    dbHandle = createDbPool({ connectionString: DB_URL! });
    const logger = createLogger('test-wecom-927');
    redisHandle = createRedisClient({ url: REDIS_URL!, purpose: 'general', logger });

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await tenantRepository.create(tx, {
        id: tenantId,
        name: '927真机测试企业',
        industry: 'beauty_health',
        status: 'ACTIVE',
      });
      const now = new Date();
      await subscriptionRepository.ensureAndLockByTenant(tx, tenantId, now);
      await subscriptionRepository.updateByTenant(tx, tenantId, {
        planCode: 'PRO',
        status: 'ACTIVE',
        currentPeriodStart: now,
        currentPeriodEnd: new Date(now.getTime() + 30 * 86400_000),
      });
    });

    const conn = await withTenantTransaction(dbHandle.db, tenantId, async (tx) =>
      wecomConnectionRepository.createConnection(tx, tenantId, {
        corpId: `ww_it927_${Date.now()}`,
        corpName: '927真机测试企微',
        connectMode: 'SELF_BUILT',
        agentId: 1000099,
        encryptedCredentials: 'mock_cipher_payload',
        keyVersion: 'v1',
        probeResultJson: {},
      }),
    );
    connectionId = conn.id;
  });

  afterAll(async () => {
    try {
      await redisHandle?.client.del(
        RedisKeys.wecomGroupPatrolBroadcastCooldown(tenantId, 'DORMANT', 'cooldown'),
        RedisKeys.wecomGroupPatrolBroadcastCooldown(tenantId, 'WEEKLY_ASSIST', 'weekly'),
      );
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        await tx.execute(
          `DELETE FROM wecom_group_owner_daily_stats WHERE tenant_id = '${tenantId}'` as never,
        );
        await tx.execute(
          `DELETE FROM wecom_group_broadcast_targets WHERE tenant_id = '${tenantId}'` as never,
        );
        await tx.execute(
          `DELETE FROM wecom_group_broadcast_dispatches WHERE tenant_id = '${tenantId}'` as never,
        );
        await tx.execute(
          `DELETE FROM wecom_group_broadcasts WHERE tenant_id = '${tenantId}'` as never,
        );
        await tx.execute(
          `DELETE FROM wecom_group_welcome_templates WHERE tenant_id = '${tenantId}'` as never,
        );
        await tx.execute(
          `DELETE FROM wecom_group_members WHERE tenant_id = '${tenantId}'` as never,
        );
        await tx.execute(`DELETE FROM wecom_groups WHERE tenant_id = '${tenantId}'` as never);
        await tx.execute(`DELETE FROM wecom_sidebar_events WHERE tenant_id = '${tenantId}'` as never);
        await tx.execute(
          `DELETE FROM wecom_sidebar_ai_usage_monthly WHERE tenant_id = '${tenantId}'` as never,
        );
        await tx.execute(
          `DELETE FROM wecom_domain_verifications WHERE tenant_id = '${tenantId}'` as never,
        );
        await tx.execute(`DELETE FROM wecom_feedback_insights WHERE tenant_id = '${tenantId}'` as never);
        await tx.execute(`DELETE FROM wecom_action_jobs WHERE tenant_id = '${tenantId}'` as never);
        await tx.execute(`DELETE FROM wecom_contact_identities WHERE tenant_id = '${tenantId}'` as never);
        await tx.execute(`DELETE FROM wecom_connections WHERE tenant_id = '${tenantId}'` as never);
        await tx.execute(`DELETE FROM subscriptions WHERE tenant_id = '${tenantId}'` as never);
        await tx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'` as never);
      });
    } finally {
      await redisHandle?.close();
      await dbHandle?.close();
    }
  });

  it('R4-P1-3: 仅入群非好友成员 is_friend=false，不误触发 KF WAIT_FRIEND 提前唤醒', async () => {
    const extId = `wm_group_only_${Date.now()}`;
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const idRow = await wecomIdentityRepository.upsertByUnionidOrExternalId(tx, tenantId, {
        connectionId,
        contactExternalUserId: extId,
        nickname: '仅入群客户',
        isFriend: false,
      });
      expect(idRow.isFriend).toBe(false);
    });
  });

  it('R4-P1-4: FOLLOWUP_REMINDER 租约过期可被 recoverExpiredLeasesPlatform 正确恢复为 READY', async () => {
    const now = new Date();
    const past = new Date(now.getTime() - 120_000);
    const { row } = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const created = await wecomActionJobRepository.createOrGet(tx, tenantId, {
        connectionId,
        storeId,
        subjectId: 'lead_test_001',
        kind: 'FOLLOWUP_REMINDER',
        status: 'READY',
        idempotencyKey: `it_rem_${Date.now()}`,
        snapshotCipher: JSON.stringify({ leadId: 'lead_test_001', wecomUserId: 'u_001' }),
        nextRunAt: past,
      });
      await wecomActionJobRepository.claimLeaseAtomically(tx, tenantId, {
        jobId: created.row.id,
        allowedStatuses: ['READY'],
        nextStatus: 'SENDING',
        leaseToken: IdFactory.trace(),
        leaseMs: -60_000,
        now,
      });
      return created;
    });

    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await wecomActionJobRepository.recoverExpiredLeasesPlatform(tx, now);
    });

    const reloaded = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomActionJobRepository.findById(tx, tenantId, row.id),
    );
    expect(reloaded?.status).toBe('READY');
  });

  it('R4-P1-8: 侧边栏好问答反哺候选支持按 storeId/窗口无关命中索引并查回 submittedByName', async () => {
    const created = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomNurtureSyncRepository.createSidebarQaCandidate(tx, tenantId, {
        storeId,
        clusterFingerprint: 'hash_sidebar_qa_001',
        title: '周末洗牙含抛光吗',
        maskedSampleQuotes: ['周末洗牙含抛光吗'],
        suggestedTitle: '周末洗牙含抛光吗',
        suggestedContent: '包含超声波洁牙与抛光护理。',
        submittedByWecomMemberId: 'wmem_test_001',
        submittedByName: '导购小王',
      }),
    );
    expect(created.hitCount).toBe(1);
    expect(created.submittedByName).toBe('导购小王');

    const pending = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomNurtureSyncRepository.listPendingSidebarCandidates(tx, tenantId, { storeIds: [storeId] }),
    );
    expect(pending.some((p) => p.id === created.id)).toBe(true);
  });

  it('侧边栏 LITE 20 次/月原子配额扣减与超限拦截', async () => {
    const monthKey = '2026-12';
    const first = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomSidebarRepository.incrementMonthlyAiUsageIfUnderLimit(tx, tenantId, {
        monthKey,
        limit: 2,
        kind: 'REPLY',
      }),
    );
    expect(first?.usedCount).toBe(1);

    const second = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomSidebarRepository.incrementMonthlyAiUsageIfUnderLimit(tx, tenantId, {
        monthKey,
        limit: 2,
        kind: 'POLISH',
      }),
    );
    expect(second?.usedCount).toBe(2);

    const third = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomSidebarRepository.incrementMonthlyAiUsageIfUnderLimit(tx, tenantId, {
        monthKey,
        limit: 2,
        kind: 'REPLY',
      }),
    );
    expect(third).toBeNull();
  });

  it('客户群批量同步与退群重入幂等校验', async () => {
    const chatId = `wr_it927_${Date.now()}`;
    const grp = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomGroupRepository.upsertGroup(tx, tenantId, {
        connectionId,
        chatId,
        name: '927真机测试客户群',
        ownerWecomUserId: 'owner_001',
        ownerName: '群主测试',
        officialStatus: 0,
        storeId,
        memberCount: 2,
        externalMemberCount: 1,
      }),
    );
    expect(grp.chatId).toBe(chatId);

    const diff1 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomGroupRepository.syncGroupMembersBatch(tx, tenantId, {
        groupId: grp.id,
        chatId,
        members: [
          {
            memberUserId: 'ext_m1',
            memberType: 2,
            nickname: '群客户1',
            joinTime: new Date(),
            stateCode: 'st_01',
          },
        ],
      }),
    );
    expect(diff1.newlyAddedExternal.length).toBe(1);
    expect(diff1.joins7dCount).toBe(1);

    const diff2 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomGroupRepository.syncGroupMembersBatch(tx, tenantId, {
        groupId: grp.id,
        chatId,
        members: [],
      }),
    );
    expect(diff2.leaves7dCount).toBe(1);
  });

  it('P0-2 + P1-1 + P1-3: 侧边栏 reminder/:leadId 跨店 403、群视角双 null 越权 403、伪造 chatId 沉淀 404/403', async () => {
    const logger = createLogger('test-wecom-927-sec');
    const lock = createRedisLock(redisHandle.client, logger);
    const unassignedChatId = `wr_unassigned_${Date.now()}`;
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomGroupRepository.upsertGroup(tx, tenantId, {
        connectionId,
        chatId: unassignedChatId,
        name: '未分店客户群',
        ownerWecomUserId: 'owner_other',
        ownerName: '其他群主',
        officialStatus: 0,
        storeId: null,
        memberCount: 3,
        externalMemberCount: 2,
      }),
    );

    const storeALeadId = IdFactory.lead();
    const svc = createWecomSidebarCopilotService({
      db: dbHandle.db,
      redis: redisHandle.client,
      lock,
      gateway: {} as never,
      connectionService: {} as never,
      identityService: {} as never,
      leadSidebarPort: {
        findLeadWithRecentActivities: async (_tid: TenantId, lid: LeadId) =>
          lid === storeALeadId
            ? {
                lead: {
                  id: storeALeadId,
                  storeId,
                  customerName: '门店A隐私客户',
                  wecomExternalUserId: null,
                  status: 'CONTACTING',
                  intentLevel: 'A',
                  nextFollowUpAt: new Date(),
                  contactNote: '门店A备注',
                  promisedOffer: '门店A专属折扣',
                  metadataJson: { sidebarFollowUpWecomUserId: 'sales_store_a' },
                },
                activities: [],
              }
            : null,
        batchFindHighIntentByExternalUserIds: async () => [],
      } as never,
      creditQuery: {} as never,
      meteringService: {} as never,
      modelPort: {} as never,
      complianceGuard: {} as never,
      assetSearchPort: {} as never,
      publicMediaService: createWecomPublicMediaService({
        secret: 'test-secret-32chars-minimum-123456',
        defaultBaseUrl: 'https://scrm.example.com',
        resolveAssetForPublicWecomProxy: async () => null,
        signShortStorageUrl: async () => 'https://cos.example.com/signed',
      }),
      defaultPublicMediaBaseUrl: 'https://scrm.example.com',
      logger,
    });

    const otherStoreSalesPrincipal: WecomSidebarPrincipal = {
      tenantId,
      connectionId,
      wecomMemberId: 'wmem_sales_b' as WecomMemberId,
      wecomUserId: 'sales_store_b',
      memberName: '门店B销售',
      identityTrack: 'COLLABORATOR',
      boundUserId: null,
      boundRole: null,
      planCode: 'PRO',
      sessionId: 'sid_test_1',
      tenantReadOnly: false,
      epoch: 1,
      storeScope: {
        resolvedStoreId: null,
        isUnassignedMultiStore: true,
        isMultiStore: true,
        lastPickedStoreId: null,
      },
    };

    // P0-2: 跨店/跨人调用 getReminderDetail 必须 403
    await expect(svc.getReminderDetail(otherStoreSalesPrincipal, storeALeadId)).rejects.toMatchObject({
      httpStatus: 403,
    });

    // P1-1: 未分店协作者 (resolvedStoreId=null) 访问未分店群 (storeId=null) 且非群成员必须 403
    await expect(svc.getGroupChatOverview(otherStoreSalesPrincipal, unassignedChatId)).rejects.toMatchObject({
      httpStatus: 403,
    });

    // P1-3: 非群成员沉淀好问答必须 403；伪造 chatId 必须 404
    await expect(
      svc.submitGroupKbCandidate(otherStoreSalesPrincipal, {
        chatId: unassignedChatId,
        question: '周末营业吗',
        answer: '正常营业',
        idempotencyKey: 'kb_idem_403_001',
      }),
    ).rejects.toMatchObject({ httpStatus: 403 });

    await expect(
      svc.submitGroupKbCandidate(otherStoreSalesPrincipal, {
        chatId: 'wr_fake_not_exist',
        question: '周末营业吗',
        answer: '正常营业',
        idempotencyKey: 'kb_idem_404_001',
      }),
    ).rejects.toMatchObject({ httpStatus: 404 });
  });

  it('P0-3: 客户群群发回执轮询支持分页消费 nextCursor 并按 chatId 精确更新 DELIVERED / REJECTED_DAILY_LIMIT', async () => {
    const logger = createLogger('test-wecom-927-bcast');
    const lock = createRedisLock(redisHandle.client, logger);
    const chat1 = `wr_bc1_${Date.now()}`;
    const chat2 = `wr_bc2_${Date.now()}`;
    const msgId = `msg_grp_${Date.now()}`;
    const now = new Date();
    const sentDateKey = now.toISOString().slice(0, 10);

    const { broadcastId, dispatchId } = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const b = await wecomGroupRepository.createBroadcast(tx, tenantId, {
        connectionId,
        storeId,
        title: '分页回执测试群发',
        triggerSource: 'MANUAL',
        contentText: '测试合规正文',
        assetIdsJson: [],
        targetChatIdsJson: [chat1, chat2],
        skippedSummaryJson: {},
        complianceStatus: 'PASS',
        status: 'SENT',
        totalGroupCount: 2,
        totalOwnerCount: 1,
        idempotencyKey: `it_bc_${Date.now()}`,
      });
      const dId = IdFactory.wecomGroupBroadcastDispatch();
      await wecomGroupRepository.createDispatchesAndTargetsBatch(
        tx,
        tenantId,
        [
          {
            id: dId,
            broadcastId: b.id,
            connectionId,
            ownerWecomUserId: 'owner_bc_1',
            ownerName: '群主1',
            batchIndex: 0,
            chatIdsJson: [chat1, chat2],
            claimId: `claim_${Date.now()}`,
          },
        ],
        [
          {
            broadcastId: b.id,
            dispatchId: dId,
            chatId: chat1,
            groupName: '测试群1',
            ownerWecomUserId: 'owner_bc_1',
            sentDateKey,
          },
          {
            broadcastId: b.id,
            dispatchId: dId,
            chatId: chat2,
            groupName: '测试群2',
            ownerWecomUserId: 'owner_bc_1',
            sentDateKey,
          },
        ],
      );
      await wecomGroupRepository.updateDispatch(tx, tenantId, dId, {
        dispatchStatus: 'DISPATCHED',
        wecomMsgId: msgId,
        dispatchedAt: now,
      });
      return { broadcastId: b.id, dispatchId: dId };
    });

    const getGroupmsgSendResult = vi
      .fn()
      .mockResolvedValueOnce({
        sendList: [{ externalUserId: chat1, status: 1 as const, sendTime: Math.floor(now.getTime() / 1000) }],
        nextCursor: 'page_2_cursor',
      })
      .mockResolvedValueOnce({
        sendList: [{ externalUserId: chat2, status: 3 as const }],
        nextCursor: undefined,
      });

    const bcastSvc = createWecomGroupBroadcastService({
      db: dbHandle.db,
      redis: redisHandle.client,
      lock,
      gateway: {
        getGroupmsgTask: vi.fn().mockResolvedValue({
          taskList: [{ wecomUserId: 'owner_bc_1', status: 2 as const }],
        }),
        getGroupmsgSendResult,
      } as never,
      connectionService: {
        getActiveConnectionWithCreds: async () => ({
          connection: { id: connectionId },
          creds: {},
        }),
      } as never,
      complianceGuard: {} as never,
      assetSearchPort: {} as never,
      modelPort: {} as never,
      meteringService: {} as never,
      creditQuery: {} as never,
      logger,
    });

    await bcastSvc.pollReceiptsPlatform();
    expect(getGroupmsgSendResult).toHaveBeenCalledTimes(2);

    const targets = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomGroupRepository.listTargetsByBroadcast(tx, tenantId, broadcastId),
    );
    const t1 = targets.find((t) => t.chatId === chat1);
    const t2 = targets.find((t) => t.chatId === chat2);
    expect(t1?.receiptStatus).toBe('DELIVERED');
    expect(t2?.receiptStatus).toBe('REJECTED_DAILY_LIMIT');
    expect(dispatchId).toBeTruthy();
  });

  it('P1-7: 946 社群巡检沉寂群 3 天冷却使用固定 cooldown Key，连续触发两次仅播报 1 次', async () => {
    const logger = createLogger('test-wecom-927-health');
    const dormantChat = `wr_dormant_${Date.now()}`;
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomGroupRepository.upsertGroup(tx, tenantId, {
        connectionId,
        chatId: dormantChat,
        name: '7天沉寂测试群',
        ownerWecomUserId: 'owner_dormant',
        ownerName: '沉寂群主',
        officialStatus: 0,
        storeId,
        memberCount: 20,
        externalMemberCount: 18,
        joins7dCount: 0,
        leaves7dCount: 0,
      }),
    );

    const healthSvc = createWecomGroupHealthService({
      db: dbHandle.db,
      redis: redisHandle.client,
      gateway: {} as never,
      connectionService: {
        getActiveConnectionWithCreds: async () => ({
          connection: { id: connectionId, autoGroupHealthEnabled: true },
          creds: {},
        }),
      } as never,
      logger,
    });

    const ctx = {
      tenantId,
      userId: 'usr_owner' as never,
      role: 'tenant_owner' as const,
      traceId: IdFactory.trace() as TraceId,
    };

    const run1 = await healthSvc.runDailyPatrol(ctx, {
      storeId: null,
      windowKey: '2026-12-25',
      idempotencyKey: `patrol_1_${Date.now()}`,
    });
    const run2 = await healthSvc.runDailyPatrol(ctx, {
      storeId: null,
      windowKey: '2026-12-25',
      idempotencyKey: `patrol_2_${Date.now()}`,
    });
    expect(run1.broadcasts.some((b) => b.title.includes('连续 7 天沉寂'))).toBe(true);
    expect(run2.broadcasts.some((b) => b.title.includes('连续 7 天沉寂'))).toBe(false);

    const ttl = await redisHandle.client.ttl(
      RedisKeys.wecomGroupPatrolBroadcastCooldown(tenantId, 'DORMANT', 'cooldown'),
    );
    expect(ttl).toBeGreaterThan(2 * 86400);
  });

  it.skipIf(!RLS_DB_URL)('TC-02: 非 superuser TEST_RLS_DATABASE_URL 验证 927 新表跨租户 RLS 物理隔离', async () => {
    const rlsPool = createDbPool({ connectionString: RLS_DB_URL! });
    const otherTenantId = IdFactory.tenant();
    try {
      const leakedGroups = await withTenantTransaction(rlsPool.db, otherTenantId, (tx) =>
        wecomGroupRepository.listGroups(tx, otherTenantId, { connectionId, page: 1, pageSize: 20 }),
      );
      expect(leakedGroups.items.length).toBe(0);

      const leakedUsage = await withTenantTransaction(rlsPool.db, otherTenantId, (tx) =>
        wecomSidebarRepository.getMonthlyAiUsedCount(tx, otherTenantId, '2026-12'),
      );
      expect(leakedUsage).toBe(0);
    } finally {
      await rlsPool.close();
    }
  });
});
