import {
  AppError,
  assertPermission,
  IdFactory,
  type PutViralMonitorsBody,
  type StoreId,
  type TenantContext,
  type ViralRadarItemId,
} from '@lingshu/shared';
import { viralRepository, withTenantTransaction } from '@lingshu/db';
import type { ViralCoreDeps } from '../ports.js';
import { syncViralSweepRoutinesInTx } from './viral-sweep-routine.sync.js';

function resolveEffectiveStoreId(ctx: TenantContext, requestedStoreId?: StoreId | null): StoreId {
  if (ctx.role === 'tenant_owner') {
    const resolved = requestedStoreId ?? ctx.storeId;
    if (!resolved) throw AppError.forbidden('请先指定所属门店');
    return resolved;
  }
  if (!ctx.storeId) throw AppError.forbidden('当前账号缺少归属门店');
  if (requestedStoreId && requestedStoreId !== ctx.storeId) {
    throw AppError.forbidden('不可跨门店操作其他门店数据');
  }
  return ctx.storeId;
}

/** 931 监控配置与爆款雷达服务（含 PG 咨询锁防并发超配与降级 PAUSED_OVER_QUOTA 保护） */
export function createViralRadarService(deps: Pick<ViralCoreDeps, 'db' | 'entitlements' | 'actorVerifier'>) {
  return {
    async listMonitors(ctx: TenantContext, requestedStoreId?: StoreId | null) {
      assertPermission(ctx, 'content.generate');
      const scopedStoreId = ctx.role === 'tenant_owner' ? (requestedStoreId ?? null) : resolveEffectiveStoreId(ctx, requestedStoreId);
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [ent, items] = await Promise.all([
          deps.entitlements.resolve(tx, ctx.tenantId),
          viralRepository.listMonitors(tx, ctx.tenantId, scopedStoreId),
        ]);
        const activeKeywords = await viralRepository.countActiveMonitorsByType(tx, ctx.tenantId, 'KEYWORD');
        const activeAccounts = await viralRepository.countActiveMonitorsByType(tx, ctx.tenantId, 'BENCHMARK_ACCOUNT');
        return {
          quota: {
            planCode: ent.planCode,
            usedKeywords: activeKeywords,
            maxKeywords: ent.viral.maxKeywords,
            usedBenchmarkAccounts: activeAccounts,
            maxBenchmarkAccounts: ent.viral.maxBenchmarkAccounts,
            sweepCadence: ent.viral.sweepCadence,
          },
          items,
        };
      });
    },

    /** PUT /monitors：PG 事务咨询锁串行校验全租户跨店 ACTIVE 总数，超限返回 409 PLAN_QUOTA_EXCEEDED（AC-02） */
    async saveMonitors(ctx: TenantContext, body: PutViralMonitorsBody) {
      assertPermission(ctx, 'content.publish');
      const storeId = resolveEffectiveStoreId(ctx, body.storeId);
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        await deps.actorVerifier.assertActorAndTenantActiveInTx(tx, ctx, storeId, ['content.publish']);
        await viralRepository.acquireQuotaLock(tx, ctx.tenantId);
        const ent = await deps.entitlements.resolve(tx, ctx.tenantId);

        // 先落盘本次变更，再复核全租户跨店 ACTIVE 总数，超限则整个事务回滚并抛出 409 PLAN_QUOTA_EXCEEDED
        for (const kw of body.keywords) {
          await viralRepository.upsertMonitor(tx, ctx.tenantId, {
            id: kw.id,
            storeId,
            monitorType: 'KEYWORD',
            platform: null,
            targetValue: kw.value.trim(),
            displayName: kw.value.trim(),
            sensitivity: body.sensitivity,
            status: kw.status,
            createdBy: ctx.userId,
          });
        }
        for (const acc of body.benchmarkAccounts) {
          await viralRepository.upsertMonitor(tx, ctx.tenantId, {
            id: acc.id,
            storeId,
            monitorType: 'BENCHMARK_ACCOUNT',
            platform: acc.platform,
            targetValue: acc.targetValue.trim(),
            displayName: acc.displayName.trim(),
            sensitivity: body.sensitivity,
            status: acc.status,
            createdBy: ctx.userId,
          });
        }

        const [activeKeywords, activeAccounts] = await Promise.all([
          viralRepository.countActiveMonitorsByType(tx, ctx.tenantId, 'KEYWORD'),
          viralRepository.countActiveMonitorsByType(tx, ctx.tenantId, 'BENCHMARK_ACCOUNT'),
        ]);
        if (activeKeywords > ent.viral.maxKeywords) {
          throw AppError.conflict(
            `当前套餐最多启用 ${ent.viral.maxKeywords} 个行业关键词（当前 ${activeKeywords} 个）`,
            'PLAN_QUOTA_EXCEEDED',
          );
        }
        if (activeAccounts > ent.viral.maxBenchmarkAccounts) {
          throw AppError.conflict(
            `当前套餐最多启用 ${ent.viral.maxBenchmarkAccounts} 个对标账号（当前 ${activeAccounts} 个）`,
            'PLAN_QUOTA_EXCEEDED',
          );
        }

        await syncViralSweepRoutinesInTx(
          tx,
          ctx,
          ent.viral.sweepCadence,
          activeKeywords + activeAccounts > 0,
        );

        const items = await viralRepository.listMonitors(tx, ctx.tenantId, storeId);
        return {
          usedKeywords: activeKeywords,
          maxKeywords: ent.viral.maxKeywords,
          usedBenchmarkAccounts: activeAccounts,
          maxBenchmarkAccounts: ent.viral.maxBenchmarkAccounts,
          items,
        };
      });
    },

    async listRadarItems(
      ctx: TenantContext,
      filter: { readonly storeId?: StoreId | null; readonly includeIgnored?: boolean },
    ) {
      assertPermission(ctx, 'content.generate');
      const scopedStoreId = ctx.role === 'tenant_owner' ? (filter.storeId ?? null) : resolveEffectiveStoreId(ctx, filter.storeId);
      return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        viralRepository.listRadarItems(tx, ctx.tenantId, {
          storeId: scopedStoreId,
          includeIgnored: filter.includeIgnored,
        }),
      );
    },

    async setRadarItemStatus(ctx: TenantContext, radarId: ViralRadarItemId, status: 'NEW' | 'IGNORED') {
      assertPermission(ctx, 'content.generate');
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const updated = await viralRepository.updateRadarStatus(tx, ctx.tenantId, radarId, status);
        if (!updated) throw AppError.notFound('雷达推荐条目不存在');
        if (ctx.role !== 'tenant_owner' && updated.storeId !== ctx.storeId) {
          throw AppError.forbidden('无权操作其他门店的雷达推荐');
        }
        await deps.actorVerifier.assertActorAndTenantActiveInTx(
          tx,
          ctx,
          updated.storeId as StoreId,
          ['content.generate'],
        );
        return updated;
      });
    },

    /** 928 私域流失抗拒点一键反哺：幂等写入 931 破抗拒选题草稿池（BR-09） */
    async createObjectionTopicDraft(
      ctx: TenantContext,
      input: {
        readonly storeId: StoreId;
        readonly title: string;
        readonly objectionSummary: string;
        readonly idempotencyKey: string;
      },
    ) {
      assertPermission(ctx, 'content.generate');
      const storeId = resolveEffectiveStoreId(ctx, input.storeId);
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        await deps.actorVerifier.assertActorAndTenantActiveInTx(tx, ctx, storeId, ['content.generate']);
        return viralRepository.upsertRadarItem(tx, ctx.tenantId, {
          id: IdFactory.viralRadarItem(),
          tenantId: ctx.tenantId,
          storeId,
          platform: 'douyin',
          sourceType: 'RADAR_KEYWORD',
          sourceExternalId: `wecom_obj:${input.idempotencyKey}`,
          canonicalDedupKey: `wecom_obj:${input.idempotencyKey}`,
          title: input.title.trim().slice(0, 120),
          authorName: '私域破抗拒选题',
          highPotentialReason: input.objectionSummary.trim().slice(0, 500),
          isHighPotential: true,
          status: 'NEW',
        });
      });
    },

    /** 928 朋友圈养熟排期参考：只读拉取近期高分爆款卖点 */
    async listTopConvertingHooks(
      ctx: TenantContext,
      input: { readonly storeId?: StoreId | null; readonly limit?: number },
    ): Promise<readonly { readonly title: string; readonly summary: string }[]> {
      const scopedStoreId =
        ctx.role === 'tenant_owner' ? (input.storeId ?? null) : resolveEffectiveStoreId(ctx, input.storeId);
      const items = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        viralRepository.listRadarItems(tx, ctx.tenantId, { storeId: scopedStoreId, includeIgnored: false }),
      );
      return items.slice(0, input.limit ?? 5).map((item) => ({
        title: item.title,
        summary: item.highPotentialReason ?? item.title,
      }));
    },
  };
}
