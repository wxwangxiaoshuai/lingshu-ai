import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createDbPool,
  stores,
  tenants,
  users,
  wecomActionJobRepository,
  wecomSessionRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  type JobQueuePort,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
  type WecomSessionId,
} from '@lingshu/shared';
import { resolveCredentialKeyRing } from '@lingshu/shared/credential-cipher';
import { assertTestPing, requireTestEnv } from '@lingshu/shared/test-env';
import type { LeadIngestPort } from '../../lead/ports.js';
import { createWecomMockGateway } from '../adapters/wecom-mock.gateway.js';
import type { WecomModelPort } from '../ports.js';
import { transcodeAmrToWavSafely } from './wecom-audio-transcoder.js';
import { checkAndRewriteWecomReply } from './wecom-compliance.helper.js';
import { createWecomConnectionService } from './wecom-connection.service.js';
import { createWecomHandoffMuteService } from './wecom-handoff-mute.service.js';
import { createWecomIdentityService } from './wecom-identity.service.js';
import { createWecomKfSyncService } from './wecom-kf-sync.service.js';
import { createWecomSessionHostService } from './wecom-session-host.service.js';
import { computeWecomTagAdditions } from './wecom-tag-enrich.service.js';
import { createWecomWelcomeService } from './wecom-welcome.service.js';

describe('T6 WeCom KF sync, 3s debounce, 980 compliance, 20s welcome & mute sweep PG+Redis integration', () => {
  const logger = createLogger('wecom-t6-it', 'silent');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const tenantId: TenantId = IdFactory.tenant();
  const storeId: StoreId = IdFactory.store();
  const ownerId: UserId = IdFactory.user();
  let ctx: TenantContext;
  const keyRing = resolveCredentialKeyRing({});
  const mockGw = createWecomMockGateway();
  const enqueuedJobs: Array<{ queue: string; name: string; payload: unknown }> = [];

  const jobQueue: JobQueuePort = {
    async enqueue(queueName, jobName, envelope) {
      enqueuedJobs.push({ queue: queueName, name: jobName, payload: envelope.payload });
      return { jobId: IdFactory.trace(), queueName, deduplicated: false };
    },
    async upsertScheduler() {
      // noop
    },
  };

  beforeAll(async () => {
    const env = requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: env.databaseUrl!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');

    ctx = { tenantId, storeId, userId: ownerId, role: 'tenant_owner', traceId: IdFactory.trace() };
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values({ id: tenantId, name: 'T6 私域托管测试企业', industry: 'OTHER', status: 'ACTIVE' });
      await tx.insert(stores).values({ id: storeId, tenantId, name: '静安店', status: 'ACTIVE' });
      await tx.insert(users).values({
        id: ownerId,
        tenantId,
        mobile: `137${String(Date.now()).slice(-8)}`,
        displayName: '老板',
        passwordHash: 'h',
        role: 'tenant_owner',
        status: 'ACTIVE',
      });
    });
  });

  afterAll(async () => {
    if (redisHandle) {
      const keys = await redisHandle.client.keys(`ls:${tenantId}:*`);
      if (keys.length > 0) await redisHandle.client.del(...keys);
      await redisHandle.close();
    }
    if (dbHandle) {
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        for (const tbl of [
          'proactive_broadcast_items',
          'wecom_action_jobs',
          'wecom_messages',
          'wecom_sessions',
          'wecom_contact_identities',
          'wecom_channel_entries',
          'wecom_tag_mappings',
          'wecom_corp_tags',
          'wecom_members',
          'wecom_kf_accounts',
          'wecom_connections',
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

  it('enforces 980 strict rewrite PASS check, pure disclosure WARN pass, and tag exclusive conflict skip', async () => {
    // 1. 纯披露 WARN 放行
    const pureDisclosure = await checkAndRewriteWecomReply(
      {
        async checkFields() {
          return {
            decision: 'WARN',
            warnCount: 1,
            blockCount: 0,
            fields: [{ decision: 'PASS' }],
            aiDisclosureCheck: { decision: 'WARN' },
          };
        },
        async rewriteFields() {
          throw new Error('不应触发改写');
        },
      },
      ctx,
      { draftText: '欢迎到店体验', isFirstTurn: true, aiDisclosureAlreadySent: false },
    );
    expect(pureDisclosure.action).toBe('SEND');

    // 2. 改写后残留 WARN 词（严禁放行，必须转人工）
    const residualWarn = await checkAndRewriteWecomReply(
      {
        async checkFields() {
          return {
            decision: 'WARN',
            warnCount: 1,
            blockCount: 0,
            fields: [{ decision: 'WARN' }],
            aiDisclosureCheck: { decision: 'PASS' },
          };
        },
        async rewriteFields() {
          return { decision: 'WARN', rewrittenText: '仍含绝对化用语' };
        },
      },
      ctx,
      { draftText: '全网第一效果最好', isFirstTurn: false, aiDisclosureAlreadySent: true },
    );
    expect(residualWarn.action).toBe('HANDOFF');

    // 3. 互斥标签组冲突跳过（已有 tag_a 且准备打 tag_b -> CONFLICT）
    const exclusiveConflict = computeWecomTagAdditions({
      fixedTagIds: ['tag_b'],
      aiTagIds: [],
      existingTagIds: new Set(['tag_a']),
      isExclusiveGroup: true,
    });
    expect(exclusiveConflict.status).toBe('CONFLICT');

    // 4. .amr 超大小准入拦截（0 积分降级）
    const oversized = await transcodeAmrToWavSafely({}, { amrBuffer: Buffer.alloc(3 * 1024 * 1024) });
    expect(oversized.ok).toBe(false);
  });

  it('runs end-to-end KF sync, 3s debounce AI reply, origin=5 mute suppression, 20s welcome snapshot, and mute expiry sweep', async () => {
    const lock = createRedisLock(redisHandle.client, logger);
    const connSvc = createWecomConnectionService({
      db: dbHandle.db,
      gateway: mockGw.gateway,
      keyRing,
      logger,
      getTenantPlanCode: async () => 'PRO',
    });

    const saved = await connSvc.saveConnection(ctx, {
      connectMode: 'SELF_BUILT',
      corpId: `ww_t6_${Date.now()}`,
      corpName: 'T6 测试企业',
      agentId: 1000099,
      corpSecret: 'secret_t6_12345678',
      callbackToken: 'tok_t6_1234',
      encodingAesKey: 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
    });

    const fakeLeadId = IdFactory.lead();
    const fakeLeadPort: LeadIngestPort = {
      ingestLead: vi.fn().mockResolvedValue({
        leadId: fakeLeadId,
        isMerged: false,
        isIdempotentReplay: false,
        matchedRuleId: null,
        handoffState: 'NONE',
        handoffId: null,
      }),
      importLeadsCsv: vi.fn(),
      registerSourceChannel: vi.fn(),
    };
    const identitySvc = createWecomIdentityService({ db: dbHandle.db, leadIngestPort: fakeLeadPort });
    const handoffSvc = createWecomHandoffMuteService({
      db: dbHandle.db,
      lock,
      gateway: mockGw.gateway,
      connectionService: connSvc,
      jobQueue,
      logger,
    });
    const syncSvc = createWecomKfSyncService({
      db: dbHandle.db,
      redis: redisHandle.client,
      lock,
      gateway: mockGw.gateway,
      connectionService: connSvc,
      identityService: identitySvc,
      jobQueue,
      logger,
    });

    const modelPort: WecomModelPort = {
      async transcribeSpeech() {
        return { text: '我想问价格', usage: { invocationId: 'inv_1', modelKey: 'asr', capabilityFamily: 'ASR', points: 1, costCnyMicros: 5000 } };
      },
      async describeImage() {
        return { text: '价目表图片', usage: { invocationId: 'inv_2', modelKey: 'vl', capabilityFamily: 'VISION', points: 1, costCnyMicros: 5000 } };
      },
      async generateKfReply() {
        return {
          replyText: '您好，我们门店常规护理 198 元起，支持周末预约哦！',
          needsHandoff: false,
          usage: { invocationId: 'inv_3', modelKey: 'llm', capabilityFamily: 'LLM', points: 2, costCnyMicros: 10000 },
        };
      },
      async extractLeadEnrichment() {
        return {
          intentLevel: 'A',
          intentTag: '价格咨询',
          matchedTagIds: [],
          usage: { invocationId: 'inv_4', modelKey: 'llm', capabilityFamily: 'LLM', points: 1, costCnyMicros: 5000 },
        };
      },
    };

    const settleSpy = vi.fn().mockResolvedValue({
      settledMode: 'COMMITTED',
      holdId: IdFactory.hold(),
      actualPoints: 2,
      costCnyMicros: 10000,
      revenueCnyMicros: 20000,
      rateCardVersion: 1,
      isOffPeak: false,
      replayed: false,
    });
    const hostSvc = createWecomSessionHostService({
      db: dbHandle.db,
      redis: redisHandle.client,
      gateway: mockGw.gateway,
      connectionService: connSvc,
      handoffMuteService: handoffSvc,
      meteringService: {
        estimateAndHold: vi.fn().mockResolvedValue({
          holdId: IdFactory.hold(),
          meterKey: 'wecom.kf_reply',
          rateCardVersion: 1,
          estimatedPoints: 2,
          estimatedCostCnyMicros: 10000,
          expiresAt: new Date(Date.now() + 180_000),
          netAvailableAfterHold: 100,
          replayed: false,
        }),
        settleAggregatedCommit: settleSpy,
        releaseHold: vi.fn(),
      },
      complianceGuard: {
        async checkFields() {
          return { decision: 'PASS', warnCount: 0, blockCount: 0, fields: [{ decision: 'PASS' }] };
        },
        async rewriteFields() {
          return { decision: 'PASS', rewrittenText: '' };
        },
      },
      modelPort,
      jobQueue,
      getTenantPlanCode: async () => 'PRO',
      logger,
    });

    // 1. 同步 1 条客户咨询消息 -> 入队防抖 -> 消费防抖 -> 成功外发主文本 + 结算(capOverdraftAtLimit=true)
    mockGw.syncQueue.push({
      msgId: 'kf_msg_101',
      openKfId: 'wk_mock_default',
      externalUserId: 'wm_cust_101',
      sendTime: Math.floor(Date.now() / 1000),
      origin: 3,
      msgType: 'text',
      textContent: '请问护理多少钱？',
    });

    const syncRes = await syncSvc.syncWecomKfMessages(ctx, { openKfId: 'wk_mock_default', token: 'tok_1' });
    expect(syncRes.syncedCount).toBe(1);
    expect(syncRes.debouncedSessions).toBe(1);

    const debounceJob = enqueuedJobs.find((j) => j.name === 'wecom.kf_debounce_reply');
    const { sessionId, expectedSeq } = debounceJob!.payload as { sessionId: WecomSessionId; expectedSeq: number };
    await hostSvc.handleDebouncedKfReply(ctx, { sessionId, expectedSeq });

    expect(mockGw.sentKfMessages).toHaveLength(1);
    expect(mockGw.sentKfMessages[0]!.content).toContain('本回复由门店 AI 助手实时解答');
    expect(settleSpy).toHaveBeenCalledWith(ctx, expect.objectContaining({ capOverdraftAtLimit: true }));

    // 2. 员工原生回复 origin=5 -> 顺延 2 小时静音 + 防抖期间零抢话（INV-02）
    mockGw.syncQueue.push({
      msgId: 'kf_msg_102',
      openKfId: 'wk_mock_default',
      externalUserId: 'wm_cust_101',
      sendTime: Math.floor(Date.now() / 1000) + 1,
      origin: 5,
      servicerUserId: 'emp_zhang',
      msgType: 'text',
      textContent: '您好我是门店顾问张经理',
    });
    await syncSvc.syncWecomKfMessages(ctx, { openKfId: 'wk_mock_default', token: 'tok_2' });

    const sessAfterMute = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomSessionRepository.findById(tx, tenantId, sessionId),
    );
    expect(sessAfterMute?.hostState).toBe('HUMAN_ACTIVE');
    expect(sessAfterMute?.mutedUntil).not.toBeNull();

    // 3. 静音到期扫描：模拟官方已结束(service_state=4) -> 落 CLOSED 不强切 1
    mockGw.faults.transReturnsClosedState4 = true;
    await handoffSvc.sweepMuteExpiryBatch(new Date(Date.now() + 3 * 60 * 60_000));
    const sessAfterSweep = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomSessionRepository.findById(tx, tenantId, sessionId),
    );
    expect(sessAfterSweep?.hostState).toBe('CLOSED');
    expect(sessAfterSweep?.officialServiceState).toBe(4);
    mockGw.faults.transReturnsClosedState4 = false;

    // 4. AC-05：20 秒新好友欢迎语受理快照 + 发送后清除密文 + 独立 INGEST
    const welcomeSvc = createWecomWelcomeService({
      db: dbHandle.db,
      gateway: mockGw.gateway,
      connectionService: connSvc,
      identityService: identitySvc,
      keyRing,
      logger,
    });
    const accepted = await welcomeSvc.acceptAddExternalContactCallback(ctx, {
      connectionId: saved.connection.id,
      contactExternalUserId: 'wm_friend_201',
      followWecomUserId: 'emp_zhang',
      welcomeCode: 'wcode_secret_201',
      eventCreateTimeSec: Math.floor(Date.now() / 1000),
    });
    expect(accepted.welcomeJobId).not.toBeNull();
    await welcomeSvc.executeWelcomeJob(ctx, accepted.welcomeJobId!);
    expect(mockGw.sentWelcomeMsgs).toHaveLength(1);
    await welcomeSvc.executeIngestJob(ctx, accepted.ingestJobId);

    const doneWelcome = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomActionJobRepository.findById(tx, tenantId, accepted.welcomeJobId!),
    );
    expect(doneWelcome?.status).toBe('DONE');
    // 确认 Redis 清理无遗留错误
    expect(await redisHandle.client.get(RedisKeys.tenant(tenantId, 'wecom', 'kf-sync-dirty:wk_mock_default'))).toBeNull();
  });
});
