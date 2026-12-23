import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  AppError,
  IdFactory,
  createLogger,
  type AssetId,
  type DesktopSlotId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type ViralDraftId,
  type ViralPublishItemId,
  type ViralTaskId,
} from '@lingshu/shared';
import { requireTestEnv } from '@lingshu/shared/test-env';
import {
  cleanupViralTestTenantFixtures,
  createDbPool,
  viralRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
} from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import { createLeadAttributionQueryService, createLeadAttributionRuleSyncService } from '../lead/index.js';
import { createViralDraftService } from './services/viral-draft.service.js';
import { createViralPublishService } from './services/viral-publish.service.js';
import { createViralRadarService } from './services/viral-radar.service.js';
import { createViralRoiService } from './services/viral-roi.service.js';

describe('Feature 931 真机 PG + Redis 集成测试（配额锁 / 审批互斥 / 素材占位 / 逾额 / 撤权 / 超时核实 / BR-16 / TRIAL / 零残留）', () => {
  const tenantId = `tn_test931_${Date.now().toString(36)}` as TenantId;
  const storeId = IdFactory.store();
  const otherStoreId = IdFactory.store();
  const ownerId = IdFactory.user();
  const operatorId = IdFactory.user();
  let dbPool: ReturnType<typeof createDbPool> | null = null;
  let redisHandle: ReturnType<typeof createRedisClient> | null = null;

  afterAll(async () => {
    if (dbPool) {
      await cleanupViralTestTenantFixtures(dbPool.db, tenantId, {
        redis: redisHandle?.client,
        includeRelatedTenantData: true,
      });
      await dbPool.close();
    }
    if (redisHandle) {
      await redisHandle.close();
    }
  });

  function setupDeps(overrides?: {
    spendablePoints?: number;
    actorActive?: boolean;
    authorizerActive?: boolean;
    trialLimit?: number | null;
    cancelSpy?: ReturnType<typeof vi.fn>;
    syncAssetRefSysSpy?: ReturnType<typeof vi.fn>;
    recordUsageSpy?: ReturnType<typeof vi.fn>;
  }) {
    const cancelSpy = overrides?.cancelSpy ?? vi.fn().mockResolvedValue(undefined);
    const syncAssetRefSysSpy = overrides?.syncAssetRefSysSpy ?? vi.fn().mockResolvedValue({ count: 0 });
    const recordUsageSpy = overrides?.recordUsageSpy ?? vi.fn().mockResolvedValue({});
    const fixedPeriodStart = new Date(Date.now() - 3_600_000);
    const fixedPeriodEnd = new Date(Date.now() + 7 * 86_400_000);
    const entitlements = {
      resolve: async () => ({
        planCode: 'TRIAL' as const,
        viral: {
          maxKeywords: 2,
          maxBenchmarkAccounts: 2,
          sweepCadence: 'WEEKLY_2' as const,
          allowAutoMatrixSchedule: false,
          trialManualPublishLimit: overrides?.trialLimit === undefined ? 3 : overrides.trialLimit,
        },
        currentPeriodStart: fixedPeriodStart,
        currentPeriodEnd: fixedPeriodEnd,
      }),
    };
    const actorVerifier = {
      assertActorAndTenantActiveInTx: async () => {
        if (overrides?.actorActive === false) {
          throw AppError.of({ code: 'AUTH_ACCOUNT_DISABLED', httpStatus: 403, message: '账号已停用或撤权' });
        }
      },
      assertAuthorizerActiveInTx: async () => {
        if (overrides?.authorizerActive === false) {
          throw AppError.of({ code: 'AUTH_ACCOUNT_DISABLED', httpStatus: 403, message: '授权人已撤权' });
        }
      },
    };
    return {
      db: dbPool!.db,
      creditGate: { getSpendablePoints: async () => overrides?.spendablePoints ?? 500 },
      compliance: { checkFields: async () => ({ status: 'PASS' as const, hits: [] }) },
      assets: {
        syncAssetReferencesInTx: async () => ({ count: 0 }),
        syncAssetReferencesSystemInTx: syncAssetRefSysSpy,
        recordAssetUsageSystemInTx: recordUsageSpy,
        syncWorkAttributionContributionInTx: async () => {},
      },
      hands: {
        assertSlotAuthorizedForPublish: async () => ({ accountDisplayName: '静安店抖音主号' }),
        cancelExecutionBestEffort: cancelSpy,
      },
      entitlements,
      actorVerifier,
      leadRuleSync: createLeadAttributionRuleSyncService(),
      leadQuery: createLeadAttributionQueryService({ db: dbPool!.db }),
      spies: { cancelSpy, syncAssetRefSysSpy, recordUsageSpy },
    };
  }

  it('TC-03/11/12/20: PG 咨询锁防超配、审批互斥、逾额前置拦截、改稿作废旧审批与租户隔离', async () => {
    const env = requireTestEnv({ database: true, redis: true });
    const logger = createLogger('viral-931-it', 'silent');
    dbPool = createDbPool({ connectionString: env.databaseUrl!, logger });
    redisHandle = createRedisClient({ url: env.redisUrl!, purpose: 'general', logger });

    const ownerCtx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId,
      storeId,
      userId: ownerId,
      role: 'tenant_owner',
    };
    const operatorCtx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId,
      storeId,
      userId: operatorId,
      role: 'store_operator',
    };

    // 0. 最前置余额不足（402 BILLING_INSUFFICIENT_CREDITS）直接拦截，零 DB 落库
    const lowCreditDraftSvc = createViralDraftService(setupDeps({ spendablePoints: 5 }));
    await expect(
      lowCreditDraftSvc.feedAndDeconstruct(operatorCtx, {
        storeId,
        inputType: 'MANUAL_TEXT',
        referenceText: '余额不足不应落库',
        idempotencyKey: `low_feed_${Date.now()}`,
      }),
    ).rejects.toMatchObject({ code: 'BILLING_INSUFFICIENT_CREDITS', httpStatus: 402 });

    const deps = setupDeps();
    const radarSvc = createViralRadarService(deps);
    const draftSvc = createViralDraftService(deps);
    const pubSvc = createViralPublishService(deps);
    const roiSvc = createViralRoiService(deps);

    // 1. 配额并发防超配（TRIAL 上限 2 词）
    await radarSvc.saveMonitors(ownerCtx, {
      storeId,
      sensitivity: 'STANDARD',
      keywords: [{ value: '口腔种植', status: 'ACTIVE' }],
      benchmarkAccounts: [],
    });
    const concurrentSave = await Promise.allSettled([
      radarSvc.saveMonitors(ownerCtx, {
        storeId,
        sensitivity: 'STANDARD',
        keywords: [{ value: '隐形矫正', status: 'ACTIVE' }],
        benchmarkAccounts: [],
      }),
      radarSvc.saveMonitors(ownerCtx, {
        storeId,
        sensitivity: 'STANDARD',
        keywords: [{ value: '牙齿贴面', status: 'ACTIVE' }],
        benchmarkAccounts: [],
      }),
    ]);
    expect(concurrentSave.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(concurrentSave.filter((r) => r.status === 'rejected')).toHaveLength(1);

    // 2. 投喂 -> 生成 -> 运营重复送审防双单 -> 改稿作废旧审批（SUPERSEDED）
    const task = await draftSvc.feedAndDeconstruct(operatorCtx, {
      storeId,
      inputType: 'MANUAL_TEXT',
      referenceText: '同城口腔实测避坑分享口播文案',
      idempotencyKey: `feed_${Date.now()}`,
    });
    const gen = await draftSvc.generateDrafts(operatorCtx, task.id as ViralTaskId, {
      platforms: ['douyin'],
      formats: ['IMAGE_NOTE'],
      attributionHookType: 'SECRET_CODE',
      idempotencyKey: `gen_${Date.now()}`,
    });
    const draft = gen.drafts[0]!;
    const slotId = IdFactory.desktopSlot() as DesktopSlotId;

    const appRes = await Promise.allSettled([
      pubSvc.submitOrPublish(operatorCtx, task.id as ViralTaskId, {
        targets: [
          {
            draftId: draft.id as ViralDraftId,
            expectedVersion: draft.version,
            contentSnapshotHash: draft.contentSnapshotHash,
            accountSlotId: slotId,
          },
        ],
        idempotencyKey: `app_1_${Date.now()}`,
      }),
      pubSvc.submitOrPublish(operatorCtx, task.id as ViralTaskId, {
        targets: [
          {
            draftId: draft.id as ViralDraftId,
            expectedVersion: draft.version,
            contentSnapshotHash: draft.contentSnapshotHash,
            accountSlotId: slotId,
          },
        ],
        idempotencyKey: `app_2_${Date.now()}`,
      }),
    ]);
    const wonSubmit = appRes.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{
      approvals: Array<{ id: string }>;
    }>;
    expect(appRes.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const staleApprovalId = wonSubmit.value.approvals[0]!.id;

    // 改稿递增版本号 -> 原审批单应自动作废 SUPERSEDED，延迟审批必报 VIRAL_APPROVAL_SUPERSEDED
    const assetA = `ast_${Date.now().toString(36)}a` as AssetId;
    const updatedDraft = await draftSvc.updateDraft(operatorCtx, draft.id as ViralDraftId, {
      expectedVersion: draft.version,
      title: '静安门店实拍新标题',
      storyboard: [{ segmentId: 's1', order: 1, timeRangeLabel: '0-10s', assetId: assetA, spokenText: '新版口播' }],
    });
    expect(updatedDraft?.version).toBe(draft.version + 1);
    await expect(
      pubSvc.decideApproval(ownerCtx, { approvalId: staleApprovalId as never, decision: 'APPROVED' }),
    ).rejects.toMatchObject({ code: 'VIRAL_APPROVAL_SUPERSEDED' });

    // 3. 真实素材占位冲突 + 超时转 NEEDS_RECONCILE + cancelExecution + 核实释放 932 引用
    const pub1 = await pubSvc.submitOrPublish(ownerCtx, task.id as ViralTaskId, {
      targets: [
        {
          draftId: updatedDraft!.id as ViralDraftId,
          expectedVersion: updatedDraft!.version,
          contentSnapshotHash: updatedDraft!.contentSnapshotHash,
          accountSlotId: slotId,
        },
      ],
      idempotencyKey: `pub_real_1_${Date.now()}`,
    });
    const item1Id = pub1.publishItems[0]!.id as ViralPublishItemId;

    // 同账号同素材并发二次发布必撞 VIRAL_ASSET_RESERVATION_CONFLICT
    await expect(
      pubSvc.submitOrPublish(ownerCtx, task.id as ViralTaskId, {
        targets: [
          {
            draftId: updatedDraft!.id as ViralDraftId,
            expectedVersion: updatedDraft!.version,
            contentSnapshotHash: updatedDraft!.contentSnapshotHash,
            accountSlotId: slotId,
          },
        ],
        idempotencyKey: `pub_real_conflict_${Date.now()}`,
      }),
    ).rejects.toMatchObject({ code: 'VIRAL_ASSET_RESERVATION_CONFLICT' });

    // 模拟已派发 PUBLISHING，校验 preSubmitCheck Fail-Closed（executionId 不匹配 / 授权人撤权均拒绝）
    await withTenantTransaction(dbPool.db, tenantId, (tx) =>
      viralRepository.updatePublishItem(tx, tenantId, item1Id, {
        status: 'PUBLISHING',
        desktopExecutionId: 'dexec_bound_1',
      }),
    );
    const wrongExecCheck = await pubSvc.preSubmitCheck(tenantId, {
      desktopExecutionId: 'dexec_wrong',
      publishItemId: item1Id,
    });
    expect(wrongExecCheck.allowed).toBe(false);

    const revokedPubSvc = createViralPublishService(setupDeps({ authorizerActive: false }));
    const revokedCheck = await revokedPubSvc.preSubmitCheck(tenantId, {
      desktopExecutionId: 'dexec_bound_1',
      publishItemId: item1Id,
    });
    expect(revokedCheck.allowed).toBe(false);

    const validCheck = await pubSvc.preSubmitCheck(tenantId, {
      desktopExecutionId: 'dexec_bound_1',
      publishItemId: item1Id,
    });
    expect(validCheck.allowed).toBe(true);

    // 超时转 NEEDS_RECONCILE 且触发 cancelExecutionBestEffort
    await pubSvc.settlePublishOutcome(tenantId, {
      publishItemId: item1Id,
      outcome: 'TIMEOUT_OR_DISCONNECTED',
    });
    expect(deps.spies.cancelSpy).toHaveBeenCalledWith(tenantId, 'dexec_bound_1', 'TIMEOUT_OR_DISCONNECTED');

    // 无证明确认未发维持防重发保护；有提交前中止证明则解锁并释放 932 引用
    const deniedReconcile = await pubSvc.reconcilePublishItem(ownerCtx, item1Id, {
      action: 'MANUAL_CONFIRM',
      conclusion: 'CONFIRMED_UNSUBMITTED',
      evidenceRef: {},
    });
    expect(deniedReconcile.unlocked).toBe(false);

    const unlockedReconcile = await pubSvc.reconcilePublishItem(ownerCtx, item1Id, {
      action: 'MANUAL_CONFIRM',
      conclusion: 'CONFIRMED_UNSUBMITTED',
      evidenceRef: { preSubmitAbortProof: true },
    });
    expect(unlockedReconcile.unlocked).toBe(true);
    expect(deps.spies.syncAssetRefSysSpy).toHaveBeenCalled();

    // 4. 撤权旧会话在写服务（reconcile / promoteTaskToGene）必被 DB 级 actorVerifier 拦停
    const revokedRoiSvc = createViralRoiService(setupDeps({ actorActive: false }));
    await expect(revokedRoiSvc.promoteTaskToGene(ownerCtx, task.id as ViralTaskId, {})).rejects.toMatchObject({
      code: 'AUTH_ACCOUNT_DISABLED',
      httpStatus: 403,
    });

    // 5. 跨门店操作拦停（非老板不可访问其他门店）
    const crossStoreOp: TenantContext = { ...operatorCtx, storeId: otherStoreId };
    await expect(
      draftSvc.generateDrafts(crossStoreOp, task.id as ViralTaskId, {
        platforms: ['douyin'],
        formats: ['IMAGE_NOTE'],
        attributionHookType: 'NONE',
        idempotencyKey: `cross_${Date.now()}`,
      }),
    ).rejects.toMatchObject({ httpStatus: 403 });

    // 6. BR-16 跨平台差异化校验（仅改平台名/暗号的高度相似稿件应标 BLOCKED）
    const diffTask = await draftSvc.feedAndDeconstruct(ownerCtx, {
      storeId,
      inputType: 'MANUAL_TEXT',
      referenceText: '双平台差异化校验测试文案',
      idempotencyKey: `feed_diff_${Date.now()}`,
    });
    const diffGen = await draftSvc.generateDrafts(ownerCtx, diffTask.id as ViralTaskId, {
      platforms: ['douyin', 'xiaohongshu'],
      formats: ['IMAGE_NOTE', 'IMAGE_NOTE'],
      attributionHookType: 'SECRET_CODE',
      idempotencyKey: `gen_diff_${Date.now()}`,
    });
    const [d1, d2] = diffGen.drafts;
    const sameSections = {
      opening: '静安门店实测体验分享给同城朋友参考',
      body: '全程公开透明价目无任何隐形消费项目非常省心',
      cta: '评论区留言即可预约本周体验名额',
    };
    await draftSvc.updateDraft(ownerCtx, d1!.id as ViralDraftId, {
      expectedVersion: d1!.version,
      sections: { ...sameSections, opening: `抖音 ${sameSections.opening}` },
    });
    const afterSame = await draftSvc.updateDraft(ownerCtx, d2!.id as ViralDraftId, {
      expectedVersion: d2!.version,
      sections: { ...sameSections, opening: `小红书 ${sameSections.opening}` },
    });
    expect(afterSame?.diffCheckStatus).toBe('BLOCKED');

    // 7. TRIAL 体验周期 3 次上限：第 4 次发布报 403 VIRAL_TRIAL_QUOTA_EXHAUSTED
    const trialPubSvc = createViralPublishService(setupDeps({ trialLimit: 1 }));
    await trialPubSvc.submitOrPublish(ownerCtx, task.id as ViralTaskId, {
      targets: [
        {
          draftId: updatedDraft!.id as ViralDraftId,
          expectedVersion: updatedDraft!.version,
          contentSnapshotHash: updatedDraft!.contentSnapshotHash,
          accountSlotId: IdFactory.desktopSlot() as DesktopSlotId,
        },
      ],
      idempotencyKey: `trial_ok_${Date.now()}`,
    });
    await expect(
      trialPubSvc.submitOrPublish(ownerCtx, task.id as ViralTaskId, {
        targets: [
          {
            draftId: updatedDraft!.id as ViralDraftId,
            expectedVersion: updatedDraft!.version,
            contentSnapshotHash: updatedDraft!.contentSnapshotHash,
            accountSlotId: IdFactory.desktopSlot() as DesktopSlotId,
          },
        ],
        idempotencyKey: `trial_exceed_${Date.now()}`,
      }),
    ).rejects.toMatchObject({ code: 'VIRAL_TRIAL_QUOTA_EXHAUSTED', httpStatus: 403 });

    // 8. ROI 汇总批量查询零报错、非 owner 缺 storeId 必 403（R2-P1-3）& 租户隔离
    const roi = await roiSvc.getRoiOverview(ownerCtx, storeId as StoreId);
    expect(roi.canViewLeads).toBe(true);
    const noStoreOp: TenantContext = { ...operatorCtx, storeId: undefined };
    await expect(roiSvc.getRoiOverview(noStoreOp)).rejects.toMatchObject({ httpStatus: 403 });
    const otherTenantId = `tn_other_${Date.now().toString(36)}` as TenantId;
    const leaked = await withTenantTransaction(dbPool.db, otherTenantId, (tx) =>
      viralRepository.findTaskById(tx, otherTenantId, task.id as ViralTaskId),
    );
    expect(leaked).toBeNull();

    // 9. R2-P1-1：DISPATCHING 30s 超时扫表防复发回归（35s 前 DISPATCHING 必命中，10s 前不命中）
    const now = new Date();
    const staleDispId = IdFactory.viralPublishItem();
    const freshDispId = IdFactory.viralPublishItem();
    await withTenantTransaction(dbPool.db, tenantId, async (tx) => {
      await viralRepository.insertPublishItem(tx, tenantId, {
        id: staleDispId,
        storeId,
        taskId: task.id,
        draftId: updatedDraft!.id,
        draftVersion: updatedDraft!.version,
        targetSnapshotHash: 'snap_stale_35s',
        platform: 'douyin',
        accountSlotId: IdFactory.desktopSlot(),
        accountDisplayName: '超时测试号',
        authorizerUserId: ownerCtx.userId,
        status: 'DISPATCHING',
        stageStartedAt: new Date(now.getTime() - 35_000),
        idempotencyKey: `disp_stale_${Date.now()}`,
      });
      await viralRepository.insertPublishItem(tx, tenantId, {
        id: freshDispId,
        storeId,
        taskId: task.id,
        draftId: updatedDraft!.id,
        draftVersion: updatedDraft!.version,
        targetSnapshotHash: 'snap_fresh_10s',
        platform: 'douyin',
        accountSlotId: IdFactory.desktopSlot(),
        accountDisplayName: '在途测试号',
        authorizerUserId: ownerCtx.userId,
        status: 'DISPATCHING',
        stageStartedAt: new Date(now.getTime() - 10_000),
        idempotencyKey: `disp_fresh_${Date.now()}`,
      });
    });
    const timedOut = await withPlatformAdminTransaction(dbPool.db, (tx) =>
      viralRepository.listTimedOutPublishCandidatesPlatform(tx, 100, { now }),
    );
    const timedOutIds = timedOut.map((r) => r.id);
    expect(timedOutIds).toContain(staleDispId);
    expect(timedOutIds).not.toContain(freshDispId);

    // 10. R2-P1-4：渲染请求同 idempotencyKey 重试复用同一 renderJobId（防多任务共享 Hold 竞态）
    const videoGen = await draftSvc.generateDrafts(ownerCtx, task.id as ViralTaskId, {
      platforms: ['douyin'],
      formats: ['LIGHT_VIDEO'],
      attributionHookType: 'NONE',
      idempotencyKey: `gen_video_${Date.now()}`,
    });
    const videoDraft = videoGen.drafts.find((d) => d.contentFormat === 'LIGHT_VIDEO')!;
    const renderIdemKey = `render_idem_${Date.now()}`;
    const firstRender = await draftSvc.prepareRenderJob(
      ownerCtx,
      videoDraft.id as ViralDraftId,
      { expectedVersion: videoDraft.version, idempotencyKey: renderIdemKey },
      async () => ({ holdId: `hold_fixed_${Date.now()}` }),
    );
    const secondRender = await draftSvc.prepareRenderJob(
      ownerCtx,
      videoDraft.id as ViralDraftId,
      { expectedVersion: videoDraft.version, idempotencyKey: renderIdemKey },
      async () => ({ holdId: `hold_should_not_create` }),
    );
    expect(firstRender.created).toBe(true);
    expect(secondRender.created).toBe(false);
    expect(secondRender.job.id).toBe(firstRender.job.id);
    expect(secondRender.job.holdId).toBe(firstRender.job.holdId);

    // 评审 P1-A：同幂等键用于另一草稿 / 另一版本必须 409，不得返回他人任务与 Hold
    const videoGen2 = await draftSvc.generateDrafts(ownerCtx, task.id as ViralTaskId, {
      platforms: ['wechat_channels'],
      formats: ['LIGHT_VIDEO'],
      attributionHookType: 'NONE',
      idempotencyKey: `gen_video2_${Date.now()}`,
    });
    const otherDraft = videoGen2.drafts.find((d) => d.contentFormat === 'LIGHT_VIDEO' && d.id !== videoDraft.id)!;
    await expect(
      draftSvc.prepareRenderJob(
        ownerCtx,
        otherDraft.id as ViralDraftId,
        { expectedVersion: otherDraft.version, idempotencyKey: renderIdemKey },
        async () => ({ holdId: 'hold_should_not_create' }),
      ),
    ).rejects.toMatchObject({ httpStatus: 409 });
    await expect(
      draftSvc.prepareRenderJob(
        ownerCtx,
        videoDraft.id as ViralDraftId,
        { expectedVersion: videoDraft.version + 1, idempotencyKey: renderIdemKey },
        async () => ({ holdId: 'hold_should_not_create' }),
      ),
    ).rejects.toMatchObject({ httpStatus: 409 });
  });
});
