import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createCreditQueryPort, createPgCreditStore } from '@lingshu/core-domains/credit';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentEventRepository,
  agentTurnRepository,
  createDbPool,
  mediaAssets,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  type AssetId,
  type FileId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { assertTestPing, requireTestEnv, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { createMerchantAgentService } from './agent.service.js';
import { toQueuedTurnViewDto } from './agent-session-snapshot.service.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

describe('Feature 920 工作台输入区直选企业素材库（真机 PG + Redis 集成测试）', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const logger = createLogger('test:agent-920', 'silent');
  const suffix = Date.now().toString(36);
  const tenantA = `tn_ag920a_${suffix}` as TenantId;
  const tenantB = `tn_ag920b_${suffix}` as TenantId;
  const userA = `usr_ag920a_${suffix}` as UserId;
  const store1 = `st_ag920_1_${suffix}` as StoreId;
  const store2 = `st_ag920_2_${suffix}` as StoreId;
  let availablePoints = 100;

  const ctxStore1: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: tenantA,
    userId: userA,
    role: 'store_manager',
    storeId: store1,
    entitlements: { planCode: 'PRO', cloudConcurrencyLimit: 5 },
  };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, applicationName: 'agent-920-test' });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
  });
  beforeEach(async () => {
    await ensureSuiteReady();
    availablePoints = 100;
  });

  afterAll(async () => {
    try {
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        for (const tid of [tenantA, tenantB]) {
          await tx.execute(`DELETE FROM agent_ledger_entries WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM agent_events WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM agent_thread_states WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM agent_runs WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM agent_turns WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM agent_threads WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM agent_sessions WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM media_assets WHERE tenant_id = '${tid}'`);
        }
      });
    } finally {
      await redisHandle?.close();
      await dbHandle?.close();
    }
  });

  function buildService() {
    const creditStore = createPgCreditStore(dbHandle.db);
    const realCredit = createCreditQueryPort(creditStore);
    const fileQueryPort = {
      getConfirmedFile: async () => null,
      getConfirmedFilesBatch: async () => [],
      getSignedReadUrl: async () => ({ url: 'https://example.invalid', expiresAt: new Date().toISOString() }),
      getObjectBuffer: async () => ({ buffer: Buffer.from(''), mimeType: 'image/jpeg', originalFileName: 'x.jpg' }),
      getSignedReadUrlPlatform: async () => ({ url: 'https://example.invalid', expiresAt: new Date().toISOString() }),
      markFileDeleted: async () => undefined,
    } as unknown as FileQueryPort;
    return createMerchantAgentService({
      db: dbHandle.db,
      redis: redisHandle.client,
      fileQueryPort,
      creditQueryPort: {
        ...realCredit,
        getAccountSummary: async () => ({
          tenantId: tenantA,
          status: 'ACTIVE',
          availablePoints,
          signedNetAvailablePoints: availablePoints,
          heldPoints: 0,
          overdraftPoints: 0,
          expiringWithin7DaysPoints: 0,
          frozenReason: null,
          frozenAt: null,
          updatedAt: null,
        }),
      },
      logger,
    });
  }

  async function seedAsset(params: {
    readonly tenantId: TenantId;
    readonly id: AssetId;
    readonly title: string;
    readonly scope?: 'BRAND_SHARED' | 'STORE_ONLY';
    readonly storeId?: StoreId | null;
    readonly status?: 'ACTIVE' | 'TRASHED' | 'PURGED' | 'ARCHIVED_REF';
    readonly light?: 'UNCHECKED' | 'PASS' | 'WARNING' | 'BLOCKED';
    readonly mediaType?: 'IMAGE' | 'VIDEO' | 'AUDIO';
  }) {
    await withTenantTransaction(dbHandle.db, params.tenantId, async (tx) => {
      await tx.insert(mediaAssets).values({
        id: params.id,
        tenantId: params.tenantId,
        scope: params.scope ?? 'BRAND_SHARED',
        storeId: params.storeId ?? null,
        source: 'WEB_UPLOAD',
        mediaType: params.mediaType ?? 'IMAGE',
        mimeType: 'image/jpeg',
        fileId: `fil_${params.id}` as FileId,
        fingerprint: `fp_${params.id}`,
        hasAudio: false,
        title: params.title,
        description: '',
        tags: [],
        semanticTags: [],
        shotRole: 'GENERAL',
        analysis: 'STORED_ONLY',
        mediaComplete: true,
        visualLight: params.light ?? 'PASS',
        textLight: params.light ?? 'PASS',
        sizeBytes: 1024,
        status: params.status ?? 'ACTIVE',
        light: params.light ?? 'PASS',
        usageCount: 0,
        leads: 0,
        impressions: 0,
        revision: 1,
        uploadedBy: userA,
      });
    });
  }

  it('AC-02 / AC-03 / AC-04：仅选素材直发、多租户/门店/状态/合规校验、积分预检最前置与幂等冲突', async () => {
    const astPass = `ast_pass_${suffix}` as AssetId;
    const astWarn = `ast_warn_${suffix}` as AssetId;
    const astBlocked = `ast_blk_${suffix}` as AssetId;
    const astTrashed = `ast_tr_${suffix}` as AssetId;
    const astOtherStore = `ast_st2_${suffix}` as AssetId;
    const astOtherTenant = `ast_tnb_${suffix}` as AssetId;

    await Promise.all([
      seedAsset({ tenantId: tenantA, id: astPass, title: '门店门头图', scope: 'STORE_ONLY', storeId: store1, light: 'PASS' }),
      seedAsset({ tenantId: tenantA, id: astWarn, title: '促销活动海报', scope: 'BRAND_SHARED', light: 'WARNING' }),
      seedAsset({ tenantId: tenantA, id: astBlocked, title: '违规极限词海报', light: 'BLOCKED' }),
      seedAsset({ tenantId: tenantA, id: astTrashed, title: '已删实拍图', status: 'TRASHED' }),
      seedAsset({ tenantId: tenantA, id: astOtherStore, title: '二店专属图', scope: 'STORE_ONLY', storeId: store2 }),
      seedAsset({ tenantId: tenantB, id: astOtherTenant, title: '他企素材' }),
    ]);

    const svc = buildService();
    const session = await svc.createSession(ctxStore1, {});

    // 1. 积分不足最前置拦截（402）
    availablePoints = 0;
    await expect(
      svc.sendMessage(ctxStore1, session.id, {
        content: '',
        selectedAssetIds: [astPass],
        clientRequestId: `req_zero_${suffix}`,
      }),
    ).rejects.toMatchObject({ code: 'BILLING_INSUFFICIENT_CREDITS', httpStatus: 402 });
    availablePoints = 100;

    // 2. 跨租户、跨门店、已删除、合规 BLOCKED 全部拦截
    await expect(
      svc.sendMessage(ctxStore1, session.id, {
        content: '用他企素材',
        selectedAssetIds: [astOtherTenant],
        clientRequestId: `req_tnb_${suffix}`,
      }),
    ).rejects.toMatchObject({ code: 'ASSET_NOT_ACCESSIBLE', httpStatus: 400 });

    await expect(
      svc.sendMessage(ctxStore1, session.id, {
        content: '用二店素材',
        selectedAssetIds: [astOtherStore],
        clientRequestId: `req_st2_${suffix}`,
      }),
    ).rejects.toMatchObject({ code: 'ASSET_NOT_ACCESSIBLE', httpStatus: 400 });

    await expect(
      svc.sendMessage(ctxStore1, session.id, {
        content: '用已删素材',
        selectedAssetIds: [astTrashed],
        clientRequestId: `req_tr_${suffix}`,
      }),
    ).rejects.toMatchObject({ code: 'ASSET_UNAVAILABLE', httpStatus: 400 });

    await expect(
      svc.sendMessage(ctxStore1, session.id, {
        content: '用违规素材',
        selectedAssetIds: [astBlocked],
        clientRequestId: `req_blk_${suffix}`,
      }),
    ).rejects.toMatchObject({ code: 'ASSET_COMPLIANCE_BLOCKED', httpStatus: 400 });

    // 3. 超过 6 项返回 422
    const sevenIds = Array.from({ length: 7 }, (_, i) => `ast_x${i}_${suffix}` as AssetId);
    await expect(
      svc.sendMessage(ctxStore1, session.id, {
        content: '超上限',
        selectedAssetIds: sevenIds,
        clientRequestId: `req_7_${suffix}`,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', httpStatus: 422 });

    // 4. 仅选素材（无正文）+ WARNING 放行，持久化并正确幂等重放/篡改冲突
    const reqId = `req_ok_${suffix}`;
    const receipt1 = await svc.sendMessage(ctxStore1, session.id, {
      content: '',
      selectedAssetIds: [astPass, astWarn],
      clientRequestId: reqId,
    });
    expect(receipt1.status).toBe('QUEUED');

    // 同键同参重放返回同一 turnId
    const receipt2 = await svc.sendMessage(ctxStore1, session.id, {
      content: '',
      selectedAssetIds: [astPass, astWarn],
      clientRequestId: reqId,
    });
    expect(receipt2.turnId).toBe(receipt1.turnId);

    // 同键篡改素材列表报冲突 409
    await expect(
      svc.sendMessage(ctxStore1, session.id, {
        content: '',
        selectedAssetIds: [astPass],
        clientRequestId: reqId,
      }),
    ).rejects.toMatchObject({ code: 'AGENT_TURN_REQUEST_CONFLICT', httpStatus: 409 });

    // 核实 PG Turn 的 executionOptionsJson 与排队视图
    const turnRow = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      agentTurnRepository.findById(tx, tenantA, receipt1.turnId),
    );
    expect((turnRow?.executionOptionsJson as Record<string, unknown>)?.selectedAssetIds).toEqual([astPass, astWarn]);

    // 5. AC-06：历史回放批量投影（正常 + 已删 + 已下线脱敏）
    await withTenantTransaction(dbHandle.db, tenantA, async (tx) => {
      await agentEventRepository.appendEventsAtomic(tx, tenantA, {
        sessionId: session.id,
        threadId: receipt1.threadId,
        turnId: receipt1.turnId,
        runId: null,
        events: [
          {
            eventType: 'user/message',
            payloadJson: {
              text: '历史素材测试',
              selectedAssetIds: [astPass, astTrashed, astBlocked],
            },
          },
        ],
      });
    });

    const detail = await svc.getSessionDetail(ctxStore1, session.id);
    const userMsg = detail.messages.find((m) => m.role === 'user' && m.content === '历史素材测试');
    expect(userMsg?.selectedAssets).toEqual([
      { assetId: astPass, title: '门店门头图', mediaType: 'IMAGE', light: 'PASS' },
      { assetId: astTrashed, title: '已移除素材', mediaType: 'IMAGE', light: 'UNCHECKED', unavailableReason: 'DELETED' },
      { assetId: astBlocked, title: '已下线素材', mediaType: 'IMAGE', light: 'BLOCKED', unavailableReason: 'BLOCKED' },
    ]);
    // 核实 PG Turn 投影为 QueuedTurnViewDto 时携带 selectedAssetCount=2 与 selectedAssetIds
    const queuedDto = toQueuedTurnViewDto(turnRow!, true);
    expect(queuedDto.selectedAssetCount).toBe(2);
    expect(queuedDto.selectedAssetIds).toEqual([astPass, astWarn]);
  });
});
