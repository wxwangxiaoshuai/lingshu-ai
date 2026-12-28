import {
  AppError,
  IdFactory,
  assertPermission,
  hasAllPermissions,
  type AssetId,
  type StoreId,
  type TenantContext,
  type ViralDraftId,
  type ViralGeneId,
  type ViralMetricsWindow,
  type ViralPublishItemId,
  type ViralTaskId,
} from '@lingshu/shared';
import { viralRepository, withTenantTransaction } from '@lingshu/db';
import { mergeLatestMetricsSnapshot, type ViralWorkMetrics } from '../domain/metrics-window.js';
import { calculateAggregateEngagementRate } from '../domain/publish-state-machine.js';
import type { ViralCoreDeps } from '../ports.js';

function extractAssetIds(storyboard: readonly Record<string, unknown>[]): AssetId[] {
  const out: AssetId[] = [];
  for (const s of storyboard) {
    if (typeof s.assetId === 'string' && s.assetId.startsWith('ast_')) {
      out.push(s.assetId as AssetId);
    }
  }
  return [...new Set(out)];
}

/** 931 互动快照入库、932 同事务绝对贡献冲正、944 作品归因聚合与基因库沉淀服务 */
export function createViralRoiService(deps: ViralCoreDeps) {
  return {
    /**
     * 入库一次衰减窗口或手动互动快照，并在同一 TenantTx 内：
     * 1. 按 collectedAtMs/revision 合并最新有效指标（缺失不覆盖、0 为有效值、迟到不回退）
     * 2. 同事务调用 932 syncWorkAttributionContributionInTx 替换绝对贡献（无嵌套事务死锁/无截底漂移）
     * 3. 若关联爆款基因，按基线冲正基因库累计线索与成交
     */
    async ingestMetricsSnapshot(
      tenantId: TenantContext['tenantId'],
      input: {
        readonly publishItemId: ViralPublishItemId;
        readonly windowType: ViralMetricsWindow;
        readonly revision: number;
        readonly collectedAt: Date;
        readonly status: 'COLLECTED' | 'SKIPPED' | 'UNAVAILABLE' | 'FAILED';
        readonly impressions: number | null;
        readonly plays: number | null;
        readonly likes: number | null;
        readonly collects: number | null;
        readonly comments: number | null;
        readonly shares: number | null;
      },
    ) {
      return withTenantTransaction(deps.db, tenantId, async (tx) => {
        const item = await viralRepository.findPublishItemById(tx, tenantId, input.publishItemId);
        if (!item) return null;

        await viralRepository.insertMetricsSnapshot(tx, tenantId, {
          id: IdFactory.viralMetricsSnapshot(),
          storeId: item.storeId,
          publishItemId: item.id,
          windowType: input.windowType,
          revision: input.revision,
          collectedAt: input.collectedAt,
          status: input.status,
          impressions: input.impressions,
          plays: input.plays,
          likes: input.likes,
          collects: input.collects,
          comments: input.comments,
          shares: input.shares,
        });

        if (input.status === 'UNAVAILABLE') {
          await viralRepository.updatePublishItem(tx, tenantId, item.id as ViralPublishItemId, {
            metricsStatus: 'UNAVAILABLE',
            nextCollectWindow: null,
            nextCollectDueAt: null,
          });
          return { status: 'UNAVAILABLE' as const };
        }

        if (input.status !== 'COLLECTED') {
          return { status: input.status };
        }

        const current = (item.latestMetricsJson ?? null) as ViralWorkMetrics | null;
        const merged = mergeLatestMetricsSnapshot(current, {
          impressions: input.impressions,
          plays: input.plays,
          likes: input.likes,
          collects: input.collects,
          comments: input.comments,
          shares: input.shares,
          collectedAtMs: input.collectedAt.getTime(),
          revision: input.revision,
        });

        if (merged.updated) {
          await viralRepository.updatePublishItem(tx, tenantId, item.id as ViralPublishItemId, {
            metricsStatus: 'COLLECTED',
            latestMetricsJson: merged.effective as unknown as Record<string, unknown>,
          });

          const draft = await viralRepository.findDraftById(tx, tenantId, item.draftId as ViralDraftId);
          if (draft) {
            const leadMap = await deps.leadQuery.queryViralAttributionMetrics(tx, tenantId, {
              storeId: item.storeId as StoreId,
              sourceObjectIds: [draft.attributionSourceObjectId],
              publishedWindows: item.publishedAt
                ? [{ sourceObjectId: draft.attributionSourceObjectId, publishedAt: item.publishedAt }]
                : undefined,
            });
            const leadStat = leadMap.get(draft.attributionSourceObjectId);
            const exposure = Math.max(merged.effective.plays ?? 0, merged.effective.impressions ?? 0);
            const assetIds = extractAssetIds(draft.storyboardJson);
            if (assetIds.length > 0) {
              await deps.assets.syncWorkAttributionContributionInTx(tx, tenantId, {
                assetIds,
                sourceType: 'VIRAL_CONTENT',
                sourceObjectId: item.id,
                impressions: exposure,
                leads: leadStat?.leadCount ?? 0,
              });
            }
            const task = await viralRepository.findTaskById(tx, tenantId, item.taskId as ViralTaskId);
            if (task?.geneId && leadStat) {
              await viralRepository.upsertGeneMetricBaselineAndApplyDelta(tx, tenantId, {
                storeId: item.storeId as StoreId,
                publishItemId: item.id as ViralPublishItemId,
                geneId: task.geneId as ViralGeneId,
                metricKey: 'LEAD',
                absoluteValue: leadStat.leadCount,
              });
              await viralRepository.upsertGeneMetricBaselineAndApplyDelta(tx, tenantId, {
                storeId: item.storeId as StoreId,
                publishItemId: item.id as ViralPublishItemId,
                geneId: task.geneId as ViralGeneId,
                metricKey: 'DEAL',
                absoluteValue: leadStat.wonDealCount,
              });
            }
          }
        }
        return { status: 'COLLECTED' as const, effective: merged.effective };
      });
    },

    /** GET /roi/summary & /roi/works：单次批量调 944 零 N+1；无 lead.view 权限时服务端剥离线索/成交/金额字段 */
    async getRoiOverview(ctx: TenantContext, requestedStoreId?: StoreId | null) {
      assertPermission(ctx, 'content.generate');
      const canViewLeads = hasAllPermissions(ctx.role, ['lead.view']);
      // R2-P1-3：非 owner 缺 storeId 或显式传他店一律 403，严禁退化全租户读
      let scopedStoreId: StoreId | null;
      if (ctx.role === 'tenant_owner') {
        scopedStoreId = requestedStoreId ?? null;
      } else {
        if (!ctx.storeId) {
          throw AppError.forbidden('当前账号缺少归属门店，禁止读取跨门店数据');
        }
        if (requestedStoreId && requestedStoreId !== ctx.storeId) {
          throw AppError.forbidden('无权查看其他门店的 ROI 复盘数据');
        }
        scopedStoreId = ctx.storeId;
      }

      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const works = await viralRepository.listPublishedWorks(tx, ctx.tenantId, scopedStoreId);
        // P1-6：单次批量查询关联草稿，彻底消除 N+1
        const draftIds = works.map((w) => w.draftId as ViralDraftId);
        const draftRows = await viralRepository.findDraftsByIds(tx, ctx.tenantId, draftIds);
        const draftById = new Map(draftRows.map((d) => [d.id, d]));
        const draftPairs = works.map((w) => ({
          work: w,
          draft: draftById.get(w.draftId) ?? null,
        }));
        const sourceObjectIds = draftPairs
          .map((p) => p.draft?.attributionSourceObjectId)
          .filter((x): x is string => Boolean(x));
        const publishedWindows = draftPairs
          .filter((p) => Boolean(p.draft?.attributionSourceObjectId && p.work.publishedAt))
          .map((p) => ({
            sourceObjectId: p.draft!.attributionSourceObjectId,
            publishedAt: p.work.publishedAt!,
          }));

        const leadMap = canViewLeads
          ? await deps.leadQuery.queryViralAttributionMetrics(tx, ctx.tenantId, {
              storeId: scopedStoreId,
              sourceObjectIds,
              publishedWindows,
            })
          : new Map();

        let totalExposure = 0;
        let totalLeads = 0;
        let totalIntentA = 0;
        let totalWonDeals = 0;
        let totalWonAmountCents = 0;

        const items = draftPairs.map(({ work, draft }) => {
          const m = (work.latestMetricsJson ?? {}) as Partial<ViralWorkMetrics>;
          const isVideo = draft?.contentFormat === 'LIGHT_VIDEO';
          const exposure = isVideo ? (m.plays ?? m.impressions ?? null) : (m.impressions ?? m.plays ?? null);
          totalExposure += exposure ?? 0;
          const attr = draft ? leadMap.get(draft.attributionSourceObjectId) : undefined;
          if (canViewLeads && attr) {
            totalLeads += attr.leadCount;
            totalIntentA += attr.intentACount;
            totalWonDeals += attr.wonDealCount;
            totalWonAmountCents += attr.wonAmountCents ?? 0;
          }
          return {
            publishItemId: work.id,
            taskId: work.taskId,
            storeId: work.storeId,
            platform: work.platform,
            accountDisplayName: work.accountDisplayName,
            title: draft?.title ?? '追爆作品',
            contentFormat: draft?.contentFormat ?? 'LIGHT_VIDEO',
            publishedUrl: work.publishedUrl,
            publishedAt: work.publishedAt?.toISOString() ?? null,
            metricsStatus: work.metricsStatus,
            exposure,
            plays: m.plays ?? null,
            impressions: m.impressions ?? null,
            likes: m.likes ?? null,
            collects: m.collects ?? null,
            comments: m.comments ?? null,
            shares: m.shares ?? null,
            ...(canViewLeads
              ? {
                  leadCount: attr?.leadCount ?? 0,
                  intentACount: attr?.intentACount ?? 0,
                  wonDealCount: attr?.wonDealCount ?? 0,
                  wonAmountCents: attr?.wonAmountCents ?? null,
                }
              : {}),
          };
        });

        const aggregateEngagementRate = calculateAggregateEngagementRate(
          items.map((i) => ({
            isVideo: i.contentFormat === 'LIGHT_VIDEO',
            plays: i.plays,
            impressions: i.impressions,
            likes: i.likes,
            collects: i.collects,
            comments: i.comments,
            shares: i.shares,
          })),
        );

        return {
          canViewLeads,
          summary: {
            publishedCount: items.length,
            totalExposure,
            aggregateEngagementRate,
            ...(canViewLeads
              ? { totalLeads, totalIntentA, totalWonDeals, totalWonAmountCents }
              : {}),
          },
          works: items,
        };
      });
    },

    /** 944 归因迁移冲正事件处理（P1-2）：重算受影响作品的 932 素材贡献与基因库基线 */
    async recalcAttributionForSourceObjects(
      tenantId: TenantContext['tenantId'],
      sourceObjectIds: readonly string[],
    ): Promise<{ readonly recalculatedCount: number }> {
      if (sourceObjectIds.length === 0) return { recalculatedCount: 0 };
      return withTenantTransaction(deps.db, tenantId, async (tx) => {
        const matched = await viralRepository.findPublishedItemsByAttributionSourceObjectIds(
          tx,
          tenantId,
          sourceObjectIds,
        );
        if (matched.length === 0) return { recalculatedCount: 0 };
        const leadMap = await deps.leadQuery.queryViralAttributionMetrics(tx, tenantId, {
          sourceObjectIds: matched.map((m) => m.draft.attributionSourceObjectId),
          publishedWindows: matched
            .filter((m) => Boolean(m.item.publishedAt))
            .map((m) => ({
              sourceObjectId: m.draft.attributionSourceObjectId,
              publishedAt: m.item.publishedAt!,
            })),
        });
        for (const { item, draft } of matched) {
          const leadStat = leadMap.get(draft.attributionSourceObjectId);
          const m = (item.latestMetricsJson ?? {}) as Partial<ViralWorkMetrics>;
          const exposure = Math.max(m.plays ?? 0, m.impressions ?? 0);
          const assetIds = extractAssetIds(draft.storyboardJson);
          if (assetIds.length > 0) {
            await deps.assets.syncWorkAttributionContributionInTx(tx, tenantId, {
              assetIds,
              sourceType: 'VIRAL_CONTENT',
              sourceObjectId: item.id,
              impressions: exposure,
              leads: leadStat?.leadCount ?? 0,
            });
          }
          const task = await viralRepository.findTaskById(tx, tenantId, item.taskId as ViralTaskId);
          if (task?.geneId) {
            await viralRepository.upsertGeneMetricBaselineAndApplyDelta(tx, tenantId, {
              storeId: item.storeId as StoreId,
              publishItemId: item.id as ViralPublishItemId,
              geneId: task.geneId as ViralGeneId,
              metricKey: 'LEAD',
              absoluteValue: leadStat?.leadCount ?? 0,
            });
            await viralRepository.upsertGeneMetricBaselineAndApplyDelta(tx, tenantId, {
              storeId: item.storeId as StoreId,
              publishItemId: item.id as ViralPublishItemId,
              geneId: task.geneId as ViralGeneId,
              metricKey: 'DEAL',
              absoluteValue: leadStat?.wonDealCount ?? 0,
            });
          }
        }
        return { recalculatedCount: matched.length };
      });
    },

    async promoteTaskToGene(
      ctx: TenantContext,
      taskId: ViralTaskId,
      input: { readonly name?: string; readonly scope?: 'BRAND_SHARED' | 'STORE_ONLY' },
    ) {
      assertPermission(ctx, 'content.generate');
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const task = await viralRepository.findTaskById(tx, ctx.tenantId, taskId);
        if (!task) throw AppError.notFound('追爆任务不存在');
        if (ctx.role !== 'tenant_owner' && task.storeId !== ctx.storeId) {
          throw AppError.forbidden('无权沉淀其他门店任务为基因');
        }
        await deps.actorVerifier.assertActorAndTenantActiveInTx(
          tx,
          ctx,
          task.storeId as StoreId,
          ['content.generate'],
        );
        const scope = input.scope === 'BRAND_SHARED' && ctx.role === 'tenant_owner' ? 'BRAND_SHARED' : 'STORE_ONLY';
        const decon = (task.deconstructJson ?? {}) as { hookType?: string; recommendedFormat?: 'IMAGE_NOTE' | 'LIGHT_VIDEO' | 'SPOKEN_SCRIPT' };
        return viralRepository.createGene(tx, ctx.tenantId, {
          id: IdFactory.viralGene(),
          storeId: scope === 'BRAND_SHARED' ? null : task.storeId,
          scope,
          name: input.name?.trim() || `${task.title.slice(0, 32)} · 基因模板`,
          hookType: decon.hookType ?? '痛点反差钩子',
          recommendedFormat: decon.recommendedFormat ?? 'LIGHT_VIDEO',
          structureJson: task.deconstructJson ?? {},
          sourceTaskId: task.id,
        });
      });
    },
  };
}
