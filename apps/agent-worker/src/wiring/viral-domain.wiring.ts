import { getViralPlanEntitlements } from '@lingshu/billing';
import { createLeadAttributionRuleSyncService } from '@lingshu/core-domains/lead';
import {
  createViralBenchmarkSweepExecutor,
  createViralCreditGateAdapter,
  createViralDesktopDispatchAdapter,
  createViralDraftService,
  createViralMeteringSettlementAdapter,
  createViralPublishService,
  createViralRadarService,
  createViralRoiService,
  type ViralCoreDeps,
} from '@lingshu/core-domains/viral';
import {
  desktopRepository,
  listAssets,
  subscriptionRepository,
  tenantRepository,
  userRepository,
  withTenantTransaction,
} from '@lingshu/db';
import type { BuildAgentWorkerAppOptions } from '../worker-app.js';
import type { WorkerBaseContext } from './infra-and-org.wiring.js';

/** 装配 Viral 追爆域服务、944 归因冲正订阅与 sys_viral 能力包依赖 */
export function wireViralDomain(opts: BuildAgentWorkerAppOptions, base: WorkerBaseContext) {
  const { dbHandle, redisHandle, logger, complianceGuard, desktopHandsGateway, assetDistribution } = base;

  const viralDesktopDispatch = createViralDesktopDispatchAdapter({
    db: dbHandle.db,
    redis: redisHandle.client,
    handsGateway: desktopHandsGateway,
    logger,
  });

  base.lateHooks.viralBenchmarkSweepFn = createViralBenchmarkSweepExecutor({
    db: dbHandle.db,
    webSearchProvider: base.webSearchProvider ?? undefined,
    dispatchBenchmarkSweep: viralDesktopDispatch.dispatchBenchmarkSweep,
    logger,
  });

  const viralCoreDeps: ViralCoreDeps = {
    db: dbHandle.db,
    // 统一复用 createViralCreditGateAdapter：强制走 getSpendableSummary 拦截 FROZEN 与退款暂停桶
    creditGate: createViralCreditGateAdapter(base.creditQueryPort),
    compliance: {
      async checkFields(tCtx, fields) {
        const res = await complianceGuard.checkFields(tCtx, {
          channel: 'GENERAL',
          fields,
          scene: 'public_publish',
        });
        const status = res.decision === 'BLOCK' ? 'BLOCKED' : res.decision === 'WARN' ? 'WARNING' : 'PASS';
        return {
          status,
          hits: res.fields.flatMap((f) =>
            f.hits.map((h) => ({ field: f.fieldPath, matchedText: h.matchedText, severity: h.severity })),
          ),
        };
      },
    },
    assets: {
      async syncAssetReferencesInTx(tx, tenantId, tCtx, items, options) {
        await assetDistribution.syncAssetReferencesInTx(tx, tenantId, tCtx, items, options);
        return { count: items.length };
      },
      syncAssetReferencesSystemInTx: (tx, tenantId, items) =>
        assetDistribution.syncAssetReferencesSystemInTx(tx, tenantId, items),
      recordAssetUsageSystemInTx: (tx, tenantId, item) =>
        assetDistribution.recordAssetUsageSystemInTx(tx, tenantId, item),
      syncWorkAttributionContributionInTx: (tx, tenantId, input) =>
        assetDistribution.syncWorkAttributionContributionInTx(tx, tenantId, input),
      async pickCandidateAssets(tx, tenantId, input) {
        const res = await listAssets(tx, tenantId, input.storeId, {
          sort: 'latest',
          status: 'ACTIVE',
          limit: input.limit,
        });
        return res.items.map((item) => ({
          id: item.id as import('@lingshu/shared').AssetId,
          title: item.title,
        }));
      },
    },
    hands: {
      async assertSlotAuthorizedForPublish(tx, tenantId, input) {
        const slot = await desktopRepository.findSlotById(tx, tenantId, input.slotId);
        if (!slot) throw new Error('目标桌面端账号槽位不存在');
        if (slot.storeId && slot.storeId !== input.storeId) throw new Error('目标账号槽位不属于当前门店');
        if (slot.platform !== input.platform) throw new Error('目标账号槽位与发布平台不匹配');
        const dev = await desktopRepository.findDeviceById(tx, tenantId, slot.deviceId as never);
        if (!dev || dev.status !== 'ACTIVE') throw new Error('目标桌面设备已离线或停用');
        return { accountDisplayName: slot.accountLabel || `${slot.platform}账号` };
      },
      dispatchPublishExecution: viralDesktopDispatch.dispatchPublishExecution,
      async cancelExecutionBestEffort(tenantId, desktopExecutionId, reason) {
        await desktopHandsGateway
          .sendCancel(
            {
              traceId: `viral_cancel_${desktopExecutionId}` as import('@lingshu/shared').TraceId,
              tenantId,
              userId: 'usr_system' as import('@lingshu/shared').UserId,
              role: 'tenant_owner',
            },
            { executionId: desktopExecutionId as never, reason },
          )
          .catch(() => {});
      },
    },
    entitlements: {
      async resolve(tx, tenantId) {
        const [tenant, sub] = await Promise.all([
          tenantRepository.findById(tx, tenantId),
          subscriptionRepository.findByTenant(tx, tenantId),
        ]);
        const planCode = (sub?.planCode ?? 'TRIAL') as import('@lingshu/shared').PlanCode;
        const baseViral = getViralPlanEntitlements(planCode);
        const snap = (tenant?.entitlementsSnapshot ?? {}) as {
          viral?: Partial<import('@lingshu/shared').ViralPlanEntitlements>;
        };
        const now = new Date();
        return {
          planCode,
          viral: { ...baseViral, ...(snap.viral ?? {}) },
          currentPeriodStart: sub?.currentPeriodStart ?? new Date(now.getTime() - 86_400_000),
          currentPeriodEnd: sub?.currentPeriodEnd ?? new Date(now.getTime() + 30 * 86_400_000),
        };
      },
    },
    actorVerifier: {
      async assertActorAndTenantActiveInTx(tx, tCtx, storeId, requiredPermissions) {
        const [tenant, user] = await Promise.all([
          tenantRepository.findById(tx, tCtx.tenantId),
          userRepository.findById(tx, tCtx.tenantId, tCtx.userId),
        ]);
        if (!tenant || tenant.status === 'FROZEN_READONLY' || tenant.status === 'ARCHIVED' || tenant.status === 'INACTIVE') {
          throw new Error('TENANT_FROZEN_READONLY');
        }
        if (!user || user.status !== 'ACTIVE') throw new Error('AUTH_ACCOUNT_DISABLED');
        const { hasAllPermissions } = await import('@lingshu/shared');
        if (!hasAllPermissions(user.role, requiredPermissions)) throw new Error('FORBIDDEN');
        if (user.role !== 'tenant_owner' && user.storeId !== storeId) throw new Error('FORBIDDEN');
      },
    },
    creditSettlement:
      opts.pricingService && opts.meteringService
        ? createViralMeteringSettlementAdapter({
            pricingService: opts.pricingService,
            meteringService: opts.meteringService,
          })
        : opts.creditService
          ? {
              async reserveHold(tCtx, input) {
                const res = await opts.creditService!.holdCredits(tCtx, {
                  meterKey: input.meterKey,
                  estimatedPoints: input.estimatedPoints,
                  bizRefId: input.idempotencyKey,
                  idempotencyKey: input.idempotencyKey,
                });
                return { holdId: res.holdId };
              },
              async settleHold(tCtx, input) {
                await opts.creditService!.commitHold(tCtx, {
                  holdId: input.holdId as import('@lingshu/shared').HoldId,
                  actualPoints: input.actualPoints,
                  costCnyMicros: 0,
                });
              },
              async releaseHold(tCtx, input) {
                await opts.creditService!.releaseHold(tCtx, {
                  holdId: input.holdId as import('@lingshu/shared').HoldId,
                  reason: input.reason,
                });
              },
            }
          : undefined,
    leadRuleSync: createLeadAttributionRuleSyncService(),
    leadQuery: base.leadAttributionQueryPort,
  };

  const viralRadarService = createViralRadarService(viralCoreDeps);
  const viralDraftService = createViralDraftService(viralCoreDeps);
  const viralPublishService = createViralPublishService(viralCoreDeps);
  const viralRoiService = createViralRoiService(viralCoreDeps);

  base.leadEventBus.onAttributionChanged(async (ev) => {
    await viralRoiService
      .recalcAttributionForSourceObjects(ev.tenantId, [...ev.affectedSourceObjectIds])
      .catch((err: unknown) => {
        logger.warn({ err, tenantId: ev.tenantId, leadId: ev.leadId }, 'agent-worker 931 归因冲正重算失败');
      });
  });

  const viralPackDeps: import('../system-packs/sys-viral.pack.js').SysViralPackDeps = {
    async feedAndDeconstruct(tCtx, input) {
      const inputType = input.referenceLink ? 'MANUAL_LINK' : 'MANUAL_TEXT';
      const task = await viralDraftService.feedAndDeconstruct(tCtx, {
        inputType,
        referenceLink: input.referenceLink,
        referenceText: input.referenceText,
        idempotencyKey: `agent_viral_feed_${tCtx.traceId}_${Date.now()}`,
      });
      const deconstruct = (task.deconstructJson ?? {}) as { hookType?: string; rhythmSegments?: string[] };
      return {
        id: task.id,
        title: task.title,
        hookType: deconstruct.hookType,
        highlights: deconstruct.rhythmSegments,
      };
    },
    async generateDrafts(tCtx, input) {
      const res = await viralDraftService.generateDrafts(tCtx, input.taskId, {
        platforms: [...input.platforms],
        formats: [...input.formats],
        attributionHookType: 'SECRET_CODE',
        idempotencyKey: `agent_viral_gen_${tCtx.traceId}_${Date.now()}`,
      });
      return {
        taskId: res.taskId,
        drafts: res.drafts.map((d) => ({
          id: d.id as import('@lingshu/shared').ViralDraftId,
          version: d.version,
          platform: d.platform,
          contentFormat: d.contentFormat,
          title: d.title,
          bodyText: d.bodyText,
          complianceStatus: d.complianceStatus as 'PASS' | 'WARNING' | 'BLOCKED',
          diffCheckStatus: d.diffCheckStatus as 'PASS' | 'BLOCKED',
        })),
      };
    },
    async submitOrPublish(tCtx, input) {
      const { viralRepository } = await import('@lingshu/db');
      const { drafts, slots } = await withTenantTransaction(dbHandle.db, tCtx.tenantId, async (tx) => {
        const [d, s] = await Promise.all([
          viralRepository.listDraftsByTask(tx, tCtx.tenantId, input.taskId),
          desktopRepository.listSlots(tx, tCtx.tenantId, {}),
        ]);
        return { drafts: d, slots: s };
      });
      const targets = drafts
        .map((d) => {
          const slot = slots.find((s) => s.platform === d.platform && s.health === 'READY');
          if (!slot) return null;
          return {
            draftId: d.id as import('@lingshu/shared').ViralDraftId,
            expectedVersion: d.version,
            contentSnapshotHash: d.contentSnapshotHash,
            accountSlotId: slot.id as import('@lingshu/shared').DesktopSlotId,
          };
        })
        .filter((t): t is NonNullable<typeof t> => t !== null);
      if (targets.length === 0) {
        return {
          mode: 'APPROVAL_REQUESTED' as const,
          summaryText: '当前暂无与草稿平台匹配的已就绪桌面端账号，请先在桌面端绑定账号或在追爆中心指定账号发布。',
          items: [],
        };
      }
      const res = await viralPublishService.submitOrPublish(tCtx, input.taskId, {
        targets,
        idempotencyKey: `agent_viral_pub_${tCtx.traceId}_${Date.now()}`,
      });
      if (res.mode === 'APPROVAL_REQUESTED') {
        return {
          mode: 'APPROVAL_REQUESTED' as const,
          summaryText: `已提交 ${res.approvals.length} 条发布审批单，请等待老板或店长审批。`,
          items: res.approvals.map((a) => ({
            publishItemId: a.id,
            platform: a.platform,
            platformLabel: a.platform,
            accountDisplayName: a.accountSlotId,
            status: a.status,
          })),
        };
      }
      return {
        mode: 'PUBLISHED_ENQUEUED' as const,
        summaryText: `已向桌面端派发 ${res.publishItems.length} 条矩阵发布任务。`,
        items: res.publishItems.map((it) => ({
          publishItemId: it.id,
          platform: it.platform,
          platformLabel: it.platform,
          accountDisplayName: it.accountDisplayName,
          status: it.status,
        })),
      };
    },
    async queryRadar(tCtx) {
      const items = await viralRadarService.listRadarItems(tCtx, { includeIgnored: false });
      return items.map((r) => ({ id: r.id, title: r.title, isHighPotential: r.isHighPotential }));
    },
    async queryRoi(tCtx) {
      const roi = await viralRoiService.getRoiOverview(tCtx);
      return { publishedCount: roi.summary.publishedCount, totalExposure: roi.summary.totalExposure };
    },
  };

  return { viralPackDeps };
}
