import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createLogger,
  IdFactory,
  RedisKeys,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
  type WecomConnectionId,
  type WecomMemberId,
} from '@lingshu/shared';
import {
  createDbPool,
  dashboardAlertsRepository,
  legalDisputeCaseRepository,
  stores,
  tenants,
  users,
  wecomConnections,
  wecomContactIdentities,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import { createContractLedgerService } from '../../legal/services/contract-ledger.service.js';
import type { WecomSidebarPrincipal } from './wecom-sidebar-auth.service.js';
import { createWecomSidebarCopilotService } from './wecom-sidebar-copilot.service.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;
const runIt = Boolean(TEST_DB_URL && TEST_REDIS_URL);

describe.skipIf(!runIt)('Feature 903 AC-06 & P1-3：企微侧边栏客诉急救、上报防重/越权拦截与 908 雷达消警真机集成', () => {
  const logger = createLogger('wecom-complaint-it', 'silent');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;

  const tenantId: TenantId = IdFactory.tenant();
  const storeM1: StoreId = IdFactory.store();
  const storeM2: StoreId = IdFactory.store();
  const ownerId: UserId = IdFactory.user();
  const mgrM1Id: UserId = IdFactory.user();
  const mgrM2Id: UserId = IdFactory.user();
  const opM1Id: UserId = IdFactory.user();
  const connId: WecomConnectionId = IdFactory.wecomConnection();
  const memberId: WecomMemberId = IdFactory.wecomMember();
  const externalUserId = `wm_complaint_ext_${Date.now()}`;

  const ownerCtx: TenantContext & { storeIds?: StoreId[] } = {
    tenantId,
    storeId: storeM1,
    storeIds: [storeM1, storeM2],
    userId: ownerId,
    role: 'tenant_owner',
    traceId: IdFactory.trace() as TraceId,
  };

  const opM1Principal: WecomSidebarPrincipal = {
    sessionId: `sess_${Date.now()}`,
    tenantId,
    connectionId: connId,
    wecomMemberId: memberId,
    wecomUserId: 'wu_op_m1',
    memberName: '静安一线顾问小王',
    identityTrack: 'BOUND_USER',
    boundUserId: opM1Id,
    boundRole: 'store_operator',
    planCode: 'LITE',
    tenantReadOnly: false,
    storeScope: {
      resolvedStoreId: storeM1,
      isUnassignedMultiStore: false,
      isMultiStore: true,
      lastPickedStoreId: storeM1,
    },
    epoch: 1,
  };

  beforeAll(async () => {
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, logger });
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });

    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values({
        id: tenantId,
        name: '903客诉急救测试企业',
        industry: '美业门店',
        status: 'ACTIVE',
      });
      await tx.insert(stores).values([
        { id: storeM1, tenantId, name: '静安旗舰店', status: 'ACTIVE' },
        { id: storeM2, tenantId, name: '徐汇分店', status: 'ACTIVE' },
      ]);
      const suffix = String(Date.now()).slice(-8);
      await tx.insert(users).values([
        { id: ownerId, tenantId, storeId: null, displayName: '企业老板', mobile: `151${suffix}`, passwordHash: 'h', role: 'tenant_owner', status: 'ACTIVE' },
        { id: mgrM1Id, tenantId, storeId: storeM1, displayName: '静安店长', mobile: `152${suffix}`, passwordHash: 'h', role: 'store_manager', status: 'ACTIVE' },
        { id: mgrM2Id, tenantId, storeId: storeM2, displayName: '徐汇店长', mobile: `153${suffix}`, passwordHash: 'h', role: 'store_manager', status: 'ACTIVE' },
        { id: opM1Id, tenantId, storeId: storeM1, displayName: '静安一线运营', mobile: `154${suffix}`, passwordHash: 'h', role: 'store_operator', status: 'ACTIVE' },
      ]);
      await tx.insert(wecomConnections).values({
        id: connId,
        tenantId,
        connectMode: 'SELF_BUILT',
        corpId: `ww_test_${suffix}`,
        corpName: '测试企微主体',
        agentId: 1000001,
        encryptedCredentials: 'enc_test',
        keyVersion: 'k1',
        status: 'ACTIVE',
      });
      await tx.insert(wecomContactIdentities).values({
        id: IdFactory.wecomContactIdentity(),
        tenantId,
        connectionId: connId,
        contactExternalUserId: externalUserId,
        nickname: '张女士',
        followWecomUserId: 'wu_op_m1',
        followWecomUserIdsJson: ['wu_op_m1'],
        isFriend: true,
      });
    });
  });

  afterAll(async () => {
    const client = await dbHandle.pool.connect();
    try {
      await client.query("SELECT set_config('app.is_platform_admin', 'true', false)");
      for (const tbl of [
        'proactive_broadcast_items',
        'legal_dispute_cases',
        'wecom_sidebar_ai_usage_monthly',
        'wecom_sidebar_events',
        'wecom_contact_identities',
        'wecom_connections',
        'users',
        'stores',
      ]) {
        await client.query(`DELETE FROM ${tbl} WHERE tenant_id = $1`, [tenantId]);
      }
      await client.query('DELETE FROM tenants WHERE id = $1', [tenantId]);
    } finally {
      client.release();
    }
    const keys = await redisHandle.client.keys(`ls:${tenantId}:*`).catch(() => []);
    if (keys.length > 0) await redisHandle.client.del(...keys).catch(() => undefined);
    await redisHandle.close();
    await dbHandle.close();
  });

  function buildService(opts?: { readonly timeoutModel?: boolean }) {
    const lock = createRedisLock(redisHandle.client, logger);
    return createWecomSidebarCopilotService({
      db: dbHandle.db,
      redis: redisHandle.client,
      lock,
      gateway: {
        getExternalContactDetail: vi.fn(),
      } as never,
      connectionService: {
        getActiveConnectionWithCreds: async () => ({
          connection: { id: connId, tenantId, corpId: 'ww_test', status: 'ACTIVE', sidebarDomain: null },
          creds: { corpId: 'ww_test', secret: 's' },
        }),
      } as never,
      identityService: {} as never,
      leadSidebarPort: {
        findLeadBriefByExternalUserId: async () => null,
        findLeadsByExternalUserIds: async () => new Map(),
      } as never,
      creditQuery: {
        getSpendableSummary: async () => ({
          tenantId,
          status: 'ACTIVE',
          availablePoints: 1000,
          spendableNetAvailablePoints: 1000,
          totalNetAvailablePoints: 1000,
          hasRefundPausedBuckets: false,
          heldPoints: 0,
          overdraftPoints: 0,
        }),
      } as never,
      meteringService: {
        estimateAndHold: async () => ({
          holdId: IdFactory.hold(),
          estimatedPoints: 2,
          availableAfterHold: 998,
        }),
        settleAggregatedCommit: async () => ({ actualPoints: 1, refundedPoints: 1 }),
        settleCommit: async () => ({ actualPoints: 1, refundedPoints: 1 }),
        releaseHold: async () => ({ releasedPoints: 2 }),
      } as never,
      modelPort: {
        generateComplaintFirstAid: async (_ctx: TenantContext, req: { readonly signal?: AbortSignal }) => {
          if (opts?.timeoutModel) {
            throw new DOMException('Aborted', 'AbortError');
          }
          expect(req.signal).toBeDefined();
          return {
            forbiddenPhrases: ['切忌在聊天里承认产品质量不合格'],
            safeScripts: [
              { styleLabel: '稳妥降温版', text: '包含敏感绝对词的第一版话术' },
              { styleLabel: '电话跟进版', text: '您好，我们马上安排店长电话为您核实处理。' },
            ],
            evidenceTips: ['保留完整订单与核销记录'],
            usage: { points: 0, costCnyMicros: 0 },
          };
        },
      } as never,
      complianceGuard: {
        checkFields: async (_ctx: TenantContext, payload: { readonly text: string }) => ({
          decision: payload.text.includes('敏感绝对词') ? 'BLOCK' : 'PASS',
          hits: [],
        }),
        rewriteFields: async () => ({
          rewrittenText: '您好，非常理解您的心情，请提供订单号我们第一时间核实。',
        }),
      } as never,
      assetSearchPort: {} as never,
      publicMediaService: {} as never,
      defaultPublicMediaBaseUrl: 'https://p.cyjhub.com',
      logger,
    });
  }

  it('runSingleChatComplaintFirstAid：980 合规改写 + complaint_aid_count 递增 + 超时降级本地兜底', async () => {
    const svc = buildService();
    const res = await svc.runSingleChatComplaintFirstAid(opM1Principal, IdFactory.trace() as TraceId, {
      externalUserId,
      scene: 'THREAT_12315',
      customerMessage: '不退全款我就打 12315 投诉你们！',
    });
    expect(res.degraded).toBe(false);
    expect(res.safeScripts).toHaveLength(2);
    expect(res.safeScripts[0]!.text).toContain('第一时间核实');
    expect(res.safeScripts.every((s) => s.compliancePassed)).toBe(true);

    // 验证 wecom_sidebar_ai_usage_monthly.complaint_aid_count 已递增
    const metricsClient = await dbHandle.pool.connect();
    try {
      await metricsClient.query("SELECT set_config('app.is_platform_admin', 'true', false)");
      const metricsRes = await metricsClient.query<{ complaint_aid_count: number }>(
        'SELECT complaint_aid_count FROM wecom_sidebar_ai_usage_monthly WHERE tenant_id = $1',
        [tenantId],
      );
      expect(metricsRes.rows.some((m) => Number(m.complaint_aid_count) >= 1)).toBe(true);
    } finally {
      metricsClient.release();
    }

    // 超时/异常降级本地防线不白屏
    const degradedSvc = buildService({ timeoutModel: true });
    const fallbackRes = await degradedSvc.runSingleChatComplaintFirstAid(
      opM1Principal,
      IdFactory.trace() as TraceId,
      {
        externalUserId,
        scene: 'QUALITY_DOUBT',
        customerMessage: '体验完不舒服要赔钱！',
      },
    );
    expect(fallbackRes.degraded).toBe(true);
    expect(fallbackRes.forbiddenPhrases.length).toBeGreaterThan(0);
    expect(fallbackRes.safeScripts.length).toBeGreaterThan(0);
  });

  it('P1-3 & AC-06：越权 storeId 403、DB 失败释放防重锁可重试、正常上报按门店隔离播报、908 雷达显现与 PC 结案消警', async () => {
    const svc = buildService();
    const ledgerService = createContractLedgerService({ db: dbHandle.db, redis: redisHandle.client });

    // 1. P1-3：静安一店一线员工恶意传徐汇二店 storeId 必须 403，且绝不占位防重锁
    await expect(
      svc.escalateSingleChatComplaint(opM1Principal, IdFactory.trace() as TraceId, {
        externalUserId,
        storeId: storeM2,
        scene: 'THREAT_12315',
        customerMessage: '我要投诉！',
      }),
    ).rejects.toMatchObject({ httpStatus: 403 });
    const dedupKey = RedisKeys.legalComplaintEscalateDedup(tenantId, externalUserId);
    expect(await redisHandle.client.get(dedupKey)).toBeNull();

    // 2. P1-3：DB 写失败必须立即删除防重锁，避免锁死 10 分钟
    const createSpy = vi
      .spyOn(legalDisputeCaseRepository, 'create')
      .mockRejectedValueOnce(new Error('SIMULATED_DB_FAILURE'));
    await expect(
      svc.escalateSingleChatComplaint(opM1Principal, IdFactory.trace() as TraceId, {
        externalUserId,
        scene: 'THREAT_12315',
        customerMessage: '不给退费就发抖音曝光！',
      }),
    ).rejects.toThrow('SIMULATED_DB_FAILURE');
    createSpy.mockRestore();
    expect(await redisHandle.client.get(dedupKey)).toBeNull();

    // 3. 重试立即成功：落库 legal_dispute_cases + 946 仅投老板与 M1 店长（不含 M2 店长与运营）
    const escalated = await svc.escalateSingleChatComplaint(opM1Principal, IdFactory.trace() as TraceId, {
      externalUserId,
      scene: 'THREAT_12315',
      customerMessage: '不给退费就发抖音曝光！',
    });
    expect(escalated.deduplicated).toBe(false);

    // 10 分钟内重复提交返回 deduplicated: true
    const dup = await svc.escalateSingleChatComplaint(opM1Principal, IdFactory.trace() as TraceId, {
      externalUserId,
      scene: 'THREAT_12315',
      customerMessage: '重复提交测试',
    });
    expect(dup.deduplicated).toBe(true);
    expect(dup.caseId).toBe(escalated.caseId);

    // 检查 946 播报接收人隔离（显式 platform_admin 绕过测试只读查询 RLS）
    const bcClient = await dbHandle.pool.connect();
    let recipientIds = new Set<string>();
    try {
      await bcClient.query("SELECT set_config('app.is_platform_admin', 'true', false)");
      const broadcastsRes = await bcClient.query<{ user_id: string }>(
        'SELECT user_id FROM proactive_broadcast_items WHERE tenant_id = $1',
        [tenantId],
      );
      recipientIds = new Set(broadcastsRes.rows.map((b) => b.user_id));
    } finally {
      bcClient.release();
    }
    expect(recipientIds.has(ownerId)).toBe(true);
    expect(recipientIds.has(mgrM1Id)).toBe(true);
    expect(recipientIds.has(mgrM2Id)).toBe(false);
    expect(recipientIds.has(opM1Id)).toBe(false);

    // 4. 908 驾驶舱探针：老板可见 1 条未结案高危客诉，运营为 0
    const probeBefore = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      dashboardAlertsRepository.probeAlerts(tx, tenantId, [storeM1, storeM2], new Date(), {
        includeLegalProbes: true,
        isOwner: true,
        isPartialStoreScope: false,
      }),
    );
    expect(probeBefore.legalEscalatedOpenCount).toBe(1);
    expect(probeBefore.legalEscalatedLatestId).toBe(escalated.caseId);

    // 5. PC 端老板标记已妥善处理后即时退出 908 驾驶舱雷达
    const resolved = await ledgerService.resolveDispute(ownerCtx, escalated.caseId as never, {
      resolutionNote: '已电话致歉并妥善和解',
    });
    expect(resolved.status).toBe('RESOLVED');

    const probeAfter = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      dashboardAlertsRepository.probeAlerts(tx, tenantId, [storeM1, storeM2], new Date(), {
        includeLegalProbes: true,
        isOwner: true,
        isPartialStoreScope: false,
      }),
    );
    expect(probeAfter.legalEscalatedOpenCount).toBe(0);
  });
});
