import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { IdFactory, type StoreId, type TenantId } from '@lingshu/shared';
import { requireTestEnv } from '@lingshu/shared/test-env';
import {
  createDbPool,
  wecomActionJobRepository,
  wecomActionJobs,
  wecomChannelEntries,
  wecomChannelEntryRepository,
  wecomConnectionRepository,
  wecomConnections,
  wecomContactIdentities,
  wecomIdentityRepository,
  wecomKfAccounts,
  wecomMessageRepository,
  wecomMessages,
  wecomSessionRepository,
  wecomSessions,
  withPlatformAdminTransaction,
  withSavepoint,
  withTenantTransaction,
  type DbPoolHandle,
} from '../index.js';

describe('wecom repositories real PG integration (T2)', () => {
  let pool: DbPoolHandle;
  const tenantA: TenantId = IdFactory.tenant();
  const tenantB: TenantId = IdFactory.tenant();
  const storeA: StoreId = IdFactory.store();
  const corpId = `ww_it_${Date.now()}`;

  beforeAll(async () => {
    const env = requireTestEnv({ database: true });
    pool = createDbPool({
      connectionString: env.databaseUrl ?? env.rlsDatabaseUrl!,
      applicationName: 'wecom-repo-it',
    });
  });

  afterAll(async () => {
    if (!pool) return;
    await withPlatformAdminTransaction(pool.db, async (tx) => {
      for (const tid of [tenantA, tenantB]) {
        await tx.delete(wecomActionJobs).where(eq(wecomActionJobs.tenantId, tid));
        await tx.delete(wecomMessages).where(eq(wecomMessages.tenantId, tid));
        await tx.delete(wecomSessions).where(eq(wecomSessions.tenantId, tid));
        await tx.delete(wecomContactIdentities).where(eq(wecomContactIdentities.tenantId, tid));
        await tx.delete(wecomChannelEntries).where(eq(wecomChannelEntries.tenantId, tid));
        await tx.delete(wecomKfAccounts).where(eq(wecomKfAccounts.tenantId, tid));
        await tx.delete(wecomConnections).where(eq(wecomConnections.tenantId, tid));
      }
    });
    await pool.close();
  });

  it('enforces unique active corpId, tenant isolation, message dedup, 5-msg window, and action job CAS', async () => {
    const connA = await withTenantTransaction(pool.db, tenantA, (tx) =>
      wecomConnectionRepository.createConnection(tx, tenantA, {
        connectMode: 'SELF_BUILT',
        corpId,
        corpName: '测试企业 A',
        agentId: 1000001,
        encryptedCredentials: 'v1:k1:iv:tag:cipher',
        keyVersion: 'k1',
        probeResultJson: { ok: true },
      }),
    );

    // 1. 跨租户唯一激活 corpId 防串租（INV-03）
    await expect(
      withTenantTransaction(pool.db, tenantB, async (tx) => {
        await withSavepoint(tx, 'dup_corp', (sp) =>
          wecomConnectionRepository.createConnection(sp, tenantB, {
            connectMode: 'SELF_BUILT',
            corpId,
            corpName: '冲突企业 B',
            agentId: 1000002,
            encryptedCredentials: 'v1:k1:iv:tag:cipher',
            keyVersion: 'k1',
            probeResultJson: { ok: true },
          }),
        );
      }),
    ).rejects.toThrow();

    // 2. PlatformTx 最小列集反查 corpId -> tenantA
    const route = await withPlatformAdminTransaction(pool.db, (tx) =>
      wecomConnectionRepository.lookupActiveConnectionRouteByCorpIdPlatform(tx, corpId),
    );
    expect(route?.tenantId).toBe(tenantA);
    expect(route?.id).toBe(connA.id);

    // 3. 租户 B 看不到租户 A 的连接
    const visibleToB = await withTenantTransaction(pool.db, tenantB, (tx) =>
      wecomConnectionRepository.findById(tx, tenantB, connA.id),
    );
    expect(visibleToB).toBeNull();

    // 4. 客服账号、入口、身份、会话与消息幂等去重
    const { session, msg1 } = await withTenantTransaction(pool.db, tenantA, async (tx) => {
      const kf = await wecomConnectionRepository.upsertKfAccount(tx, tenantA, {
        connectionId: connA.id,
        openKfId: 'wk_open_1',
        name: '门店客服',
        defaultStoreId: storeA,
      });
      const entry = await wecomChannelEntryRepository.create(tx, tenantA, {
        connectionId: connA.id,
        entryType: 'KF_LINK',
        name: '抖音客服入口',
        storeId: storeA,
        sourceChannel: 'DOUYIN',
        kfAccountId: kf.id,
        servicerWecomUserIdsJson: ['emp1'],
        sceneCode: 'dy_scene_1',
      });
      const identity = await wecomIdentityRepository.upsertByUnionidOrExternalId(tx, tenantA, {
        connectionId: connA.id,
        unionid: 'union_abc',
        kfExternalUserId: 'wm_kf_1',
        nickname: '张女士',
      });
      const sess = await wecomSessionRepository.create(tx, tenantA, {
        connectionId: connA.id,
        sessionKind: 'KF_CHAT',
        kfAccountId: kf.id,
        channelEntryId: entry.id,
        contactIdentityId: identity.id,
        storeId: storeA,
      });
      const m1 = await wecomMessageRepository.insertIdempotent(tx, tenantA, {
        sessionId: sess.id,
        wecomMsgId: 'wx_msg_001',
        origin: 3,
        direction: 'INBOUND',
        msgType: 'text',
        contentText: '你们店在哪里？',
        sentAt: new Date(),
      });
      // 重复 wecomMsgId 幂等忽略
      const dup = await wecomMessageRepository.insertIdempotent(tx, tenantA, {
        sessionId: sess.id,
        wecomMsgId: 'wx_msg_001',
        origin: 3,
        direction: 'INBOUND',
        msgType: 'text',
        contentText: '重复消息',
        sentAt: new Date(),
      });
      expect(dup).toBeNull();
      return { session: sess, msg1: m1! };
    });

    // 5. 未回复消息拉取 + 5 条窗口原子扣减 + 标记已回复
    await withTenantTransaction(pool.db, tenantA, async (tx) => {
      const unreplied = await wecomMessageRepository.listUnrepliedCustomerMessages(tx, tenantA, session.id, 10);
      expect(unreplied).toHaveLength(1);
      expect(unreplied[0]!.id).toBe(msg1.id);

      const ok = await wecomSessionRepository.recordAiOutboundAtomically(tx, tenantA, {
        sessionId: session.id,
        expectedMuteVersion: 0,
        preview: '门店在徐汇区',
        now: new Date(),
      });
      expect(ok).toBe(true);

      await wecomMessageRepository.markRepliedByDebounceSeq(tx, tenantA, [msg1.id], 1);
      const afterMark = await wecomMessageRepository.listUnrepliedCustomerMessages(tx, tenantA, session.id, 10);
      expect(afterMark).toHaveLength(0);
    });

    // 6. ActionJob 幂等创建与 CAS 领取
    const now = new Date();
    const jobRes = await withTenantTransaction(pool.db, tenantA, (tx) =>
      wecomActionJobRepository.createOrGet(tx, tenantA, {
        connectionId: connA.id,
        storeId: storeA,
        subjectId: session.id,
        kind: 'WELCOME',
        idempotencyKey: 'welcome:evt_1',
        status: 'PENDING',
        expiresAt: new Date(now.getTime() + 20_000),
      }),
    );
    expect(jobRes.created).toBe(true);

    const claimed = await withTenantTransaction(pool.db, tenantA, (tx) =>
      wecomActionJobRepository.claimLeaseAtomically(tx, tenantA, {
        jobId: jobRes.row.id,
        allowedStatuses: ['PENDING'],
        nextStatus: 'SENDING',
        leaseToken: 'lease_1',
        leaseMs: 15_000,
        now,
      }),
    );
    expect(claimed?.status).toBe('SENDING');
    expect(claimed?.attempts).toBe(1);

    // 二次领取应因状态与租约冲突返回 null
    const secondClaim = await withTenantTransaction(pool.db, tenantA, (tx) =>
      wecomActionJobRepository.claimLeaseAtomically(tx, tenantA, {
        jobId: jobRes.row.id,
        allowedStatuses: ['PENDING'],
        nextStatus: 'SENDING',
        leaseToken: 'lease_2',
        leaseMs: 15_000,
        now,
      }),
    );
    expect(secondClaim).toBeNull();

    // 7. 客服状态筛选排除好友欢迎语记录，避免 CLOSED 欢迎语混入「已结束」
    await withTenantTransaction(pool.db, tenantA, async (tx) => {
      const identity = await wecomIdentityRepository.upsertByUnionidOrExternalId(tx, tenantA, {
        connectionId: connA.id,
        unionid: 'union_welcome',
        contactExternalUserId: 'wm_contact_1',
        nickname: '欢迎语客户',
      });
      await wecomSessionRepository.create(tx, tenantA, {
        connectionId: connA.id,
        sessionKind: 'CONTACT_WELCOME',
        contactIdentityId: identity.id,
        storeId: storeA,
        hostState: 'CLOSED',
        lastMessagePreview: '欢迎语已送达',
      });
      const closed = await wecomSessionRepository.list(tx, tenantA, {
        filter: 'CLOSED',
        page: 1,
        pageSize: 20,
      });
      expect(closed.items.every((item) => item.sessionKind === 'KF_CHAT')).toBe(true);
      const welcomes = await wecomSessionRepository.list(tx, tenantA, {
        filter: 'CONTACT_WELCOME',
        page: 1,
        pageSize: 20,
      });
      expect(welcomes.items).toHaveLength(1);
      expect(welcomes.items[0]?.sessionKind).toBe('CONTACT_WELCOME');
    });
  });
});
