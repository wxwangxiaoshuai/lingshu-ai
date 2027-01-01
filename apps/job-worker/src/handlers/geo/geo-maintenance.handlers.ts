import {
  IdFactory,
  RedisKeys,
  type GeoAnchorPageId,
  type GeoProbeResultId,
  type Logger,
  type PlanCode,
  type SubscriptionStatus,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import {
  geoProbeRepository,
  geoPublicRepository,
  subscriptionRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  createGeoBusinessProfileReader,
  createGeoAnchorService,
  createGeoProbeService,
  createGeoSyndicateService,
  createSourceGraphAccumulator,
  formatShanghaiDay,
  type GeoComplianceCheckPort,
  type GeoDesktopDispatchPort,
  type GeoJobEnqueuePort,
  type GeoPublicCachePort,
  type GeoSubscriptionReaderPort,
} from '@lingshu/core-domains/geo';
import type { LeadAttributionQueryPort } from '@lingshu/core-domains/lead';
import type { DistributedLockPort, JobHandler, RedisHandle } from '@lingshu/redis';

type RedisClient = RedisHandle['client'];

export interface GeoMaintenanceHandlersDeps {
  readonly db: LingShuDb;
  readonly redis: RedisClient;
  readonly lock: DistributedLockPort;
  readonly logger: Logger;
  readonly publicBaseUrl: string;
  readonly complianceCheck: GeoComplianceCheckPort;
  readonly leadAttributionQuery?: LeadAttributionQueryPort;
  readonly desktopDispatch?: GeoDesktopDispatchPort;
  readonly jobEnqueue?: GeoJobEnqueuePort;
}

const TENANT_PAGE_SIZE = 200;
const CITATION_PAGE_SIZE = 2000;

function createWorkerGeoCachePort(redis: RedisClient): GeoPublicCachePort {
  return {
    async invalidateAnchorSlug(tenantSlug: string, storeSlug?: string | null) {
      await redis.del(RedisKeys.geoSsrPage(tenantSlug, storeSlug), RedisKeys.geoLlmsTxt(tenantSlug, storeSlug));
    },
    async bumpIndexVersion() {
      return redis.incr(RedisKeys.geoIndexVersion());
    },
    async recordCrawlerHit(anchorPageId: GeoAnchorPageId, dayKey: string) {
      await redis.hincrby(RedisKeys.geoCrawlerHitsDay(dayKey), anchorPageId, 1);
    },
  };
}

function createWorkerSubReader(db: LingShuDb): GeoSubscriptionReaderPort {
  return {
    async getTenantSubscriptionSnapshot(tenantId: TenantId) {
      const sub = await withTenantTransaction(db, tenantId, (tx) =>
        subscriptionRepository.findByTenant(tx, tenantId),
      );
      if (!sub) return { planCode: 'TRIAL' as PlanCode, status: 'TRIAL' as SubscriptionStatus, gracePeriodEnd: null };
      return {
        planCode: sub.planCode as PlanCode,
        status: sub.status as SubscriptionStatus,
        gracePeriodEnd: sub.gracePeriodEnd ?? null,
      };
    },
  };
}

/**
 * GEO 周期守护处理器集：
 * 1. geo.lifecycle-sweep：游标分页全量巡检降级宽限期（接入 944 近 30 天门店线索数）+ 独立扫全租户 DISPATCHING 孤儿
 * 2. geo.source-graph-rebuild：游标分页全量扫描近 30/90 天脱敏引用样本，按 500 行分片重算信源图谱
 * 3. geo.crawler-stats-flush：单次 Redis Pipeline 拉取 30 天分桶 + 单事务批量刷库与 30 天无抓取归零
 */
export function createGeoMaintenanceHandlers(deps: GeoMaintenanceHandlersDeps): {
  readonly lifecycleSweep: JobHandler;
  readonly sourceGraphRebuild: JobHandler;
  readonly crawlerStatsFlush: JobHandler;
  readonly syndicateScheduleSweep: JobHandler;
} {
  const publicCache = createWorkerGeoCachePort(deps.redis);
  const subscriptionReader = createWorkerSubReader(deps.db);
  const anchorService = createGeoAnchorService({
    profileReader: createGeoBusinessProfileReader(deps.db),
    db: deps.db,
    subscriptionReader,
    complianceCheck: deps.complianceCheck,
    publicCache,
  });
  const probeService = createGeoProbeService({
    db: deps.db,
    publicBaseUrl: deps.publicBaseUrl,
    subscriptionReader,
    desktopDispatch: deps.desktopDispatch,
    jobEnqueue: deps.jobEnqueue,
  });
  const syndicateService = createGeoSyndicateService({
    profileReader: createGeoBusinessProfileReader(deps.db),
    db: deps.db,
    publicBaseUrl: deps.publicBaseUrl,
    subscriptionReader,
    complianceCheck: deps.complianceCheck,
    desktopDispatch: deps.desktopDispatch,
    jobEnqueue: deps.jobEnqueue,
  });

  async function loadStoreGeoLeads30d(tenantId: TenantId, now: Date): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (!deps.leadAttributionQuery) return map;
    const from = new Date(now.getTime() - 30 * 24 * 60 * 60_000);
    const sysCtx: TenantContext = {
      tenantId,
      userId: 'usr_system' as UserId,
      role: 'tenant_owner',
      traceId: IdFactory.trace(),
    };
    const summary = await deps.leadAttributionQuery.queryAttributionSummary(sysCtx, {
      attributionModel: 'FIRST_TOUCH',
      groupBy: 'storeId',
      sourceChannels: ['GEO_PAGE', 'GEO_CONTENT'],
      dateFromIso: from.toISOString(),
      dateToIso: now.toISOString(),
    });
    for (const g of summary.groups) {
      if (g.groupKey && g.groupKey !== 'UNKNOWN') {
        map.set(g.groupKey, g.totalCount);
      }
    }
    return map;
  }

  const lifecycleSweep: JobHandler = async (ctx) => {
    const lockHandle = await deps.lock.acquire({
      target: { scope: 'system', resource: 'geo:lifecycle_sweep_lock' },
      ttlMs: 60_000,
      maxDurationMs: 600_000,
      waitTimeoutMs: 0,
      autoRenew: true,
      traceId: ctx.envelope.traceId,
    });
    if (!lockHandle) return { skipped: true, reason: 'lock_busy' };

    try {
      const now = new Date();
      const staleCutoff = new Date(now.getTime() - 2 * 60_000);
      let processed = 0;
      let demotedTotal = 0;
      let recoveredOrphans = 0;

      // 阶段 A：稳定主键游标分页遍历全部生命周期候选租户（彻底消除 200 租户硬截断饿死）
      let lifecycleCursor: TenantId | undefined;
      for (;;) {
        await lockHandle.checkpoint('remote');
        const tenantIds = await withPlatformAdminTransaction(deps.db, (ptx) =>
          geoPublicRepository.listLifecycleCandidateTenantsPlatform(ptx, now, TENANT_PAGE_SIZE, lifecycleCursor),
        );
        if (tenantIds.length === 0) break;
        lifecycleCursor = tenantIds[tenantIds.length - 1];

        for (const tenantId of tenantIds) {
          await lockHandle.checkpoint('remote');
          try {
            const leadsByStore = await loadStoreGeoLeads30d(tenantId, now);
            const res = await anchorService.reconcileTenantLifecycle(tenantId, leadsByStore, now);
            demotedTotal += res.demotedCount;
            processed += 1;
          } catch (err) {
            deps.logger.warn({ err, tenantId }, 'GEO 生命周期巡检单租户异常（已隔离跳过）');
          }
        }
        if (tenantIds.length < TENANT_PAGE_SIZE) break;
      }

      // 阶段 B：独立按游标扫描全平台存在滞留 DISPATCHING 孤儿探针的租户（覆盖未上线名片页的租户）
      let orphanCursor: TenantId | undefined;
      for (;;) {
        await lockHandle.checkpoint('remote');
        const orphanTenantIds = await withPlatformAdminTransaction(deps.db, (ptx) =>
          geoPublicRepository.listStaleDispatchingTenantsPlatform(ptx, staleCutoff, TENANT_PAGE_SIZE, orphanCursor),
        );
        if (orphanTenantIds.length === 0) break;
        orphanCursor = orphanTenantIds[orphanTenantIds.length - 1];

        for (const tenantId of orphanTenantIds) {
          await lockHandle.checkpoint('remote');
          try {
            const staleRows = await withTenantTransaction(deps.db, tenantId, (tx) =>
              geoProbeRepository.listStaleDispatchingResults(tx, tenantId, staleCutoff),
            );
            for (const row of staleRows) {
              await probeService.onDesktopExecutionSettled({
                tenantId,
                probeResultId: row.id as GeoProbeResultId,
                terminalClass: 'FAILED_NOT_DISPATCHED',
              });
              recoveredOrphans += 1;
            }
          } catch (err) {
            deps.logger.warn({ err, tenantId }, 'GEO 孤儿探针回收单租户异常（已隔离跳过）');
          }
        }
        if (orphanTenantIds.length < TENANT_PAGE_SIZE) break;
      }

      return { skipped: false, processed, demotedTotal, recoveredOrphans };
    } finally {
      await lockHandle.release().catch((err) => {
        deps.logger.warn({ err }, '释放 geo:lifecycle_sweep_lock 分布式锁失败');
      });
    }
  };

  const sourceGraphRebuild: JobHandler = async (ctx) => {
    const lockHandle = await deps.lock.acquire({
      target: { scope: 'system', resource: 'geo:source_graph_rebuild_lock' },
      ttlMs: 60_000,
      maxDurationMs: 600_000,
      waitTimeoutMs: 0,
      autoRenew: true,
      traceId: ctx.envelope.traceId,
    });
    if (!lockHandle) return { skipped: true, reason: 'lock_busy' };

    try {
      const now = new Date();
      let totalWritten = 0;
      for (const windowDays of [30, 90] as const) {
        await lockHandle.checkpoint('remote');
        const since = new Date(now.getTime() - windowDays * 24 * 60 * 60_000);
        // 933：按 (created_at, id) 游标分页流式归并，杜绝全量样本 push 进数组 OOM（P1-2）
        const accumulator = createSourceGraphAccumulator();
        let cursor: { readonly createdAt: Date; readonly id: string } | undefined;
        for (;;) {
          await lockHandle.checkpoint('remote');
          const batch = await withPlatformAdminTransaction(deps.db, (ptx) =>
            geoPublicRepository.listAnonymizedProbeCitationsPlatform(ptx, since, CITATION_PAGE_SIZE, cursor),
          );
          if (batch.length === 0) break;
          const last = batch[batch.length - 1]!;
          cursor = { createdAt: last.createdAt, id: last.id };
          accumulator.addBatch(batch);
          if (batch.length < CITATION_PAGE_SIZE) break;
        }
        const aggregated = accumulator.finalize();
        await withPlatformAdminTransaction(deps.db, (ptx) =>
          geoPublicRepository.replaceSourceGraphWindowPlatform(ptx, windowDays, aggregated, now),
        );
        totalWritten += aggregated.length;
      }
      return { skipped: false, totalWritten };
    } finally {
      await lockHandle.release().catch((err) => {
        deps.logger.warn({ err }, '释放 geo:source_graph_rebuild_lock 分布式锁失败');
      });
    }
  };

  const crawlerStatsFlush: JobHandler = async (ctx) => {
    const lockHandle = await deps.lock.acquire({
      target: { scope: 'system', resource: 'geo:crawler_stats_flush_lock' },
      ttlMs: 60_000,
      maxDurationMs: 300_000,
      waitTimeoutMs: 0,
      autoRenew: true,
      traceId: ctx.envelope.traceId,
    });
    if (!lockHandle) return { skipped: true, reason: 'lock_busy' };

    try {
      const now = new Date();
      // 单次 Redis Pipeline 拉取近 30 天按日分桶（1 次 RTT 替代 30 次串行 RTT）
      const pipeline = deps.redis.pipeline();
      for (let d = 0; d < 30; d += 1) {
        const dayKey = formatShanghaiDay(new Date(now.getTime() - d * 24 * 60 * 60_000));
        pipeline.hgetall(RedisKeys.geoCrawlerHitsDay(dayKey));
      }
      const pipeResults = await pipeline.exec();
      const totals = new Map<GeoAnchorPageId, number>();
      if (pipeResults) {
        for (const [err, bucket] of pipeResults) {
          if (err || !bucket || typeof bucket !== 'object') continue;
          for (const [pageId, countStr] of Object.entries(bucket as Record<string, string>)) {
            const n = Number.parseInt(countStr, 10);
            if (Number.isFinite(n) && n > 0) {
              const id = pageId as GeoAnchorPageId;
              totals.set(id, (totals.get(id) ?? 0) + n);
            }
          }
        }
      }

      const updates = Array.from(totals.entries()).map(([anchorPageId, hits30d]) => ({
        anchorPageId,
        hits30d,
      }));
      const activePageIds = updates.map((u) => u.anchorPageId);

      await lockHandle.checkpoint('remote');
      const flushed = await withPlatformAdminTransaction(deps.db, async (ptx) => {
        const updatedCount = await geoPublicRepository.batchUpdateCrawlerHits30dPlatform(ptx, updates, now);
        // 30 天无新抓取但历史非零的页面统一归零，防止 30 天滑动窗口衰减失效
        await geoPublicRepository.resetStaleCrawlerHits30dPlatform(ptx, activePageIds, now);
        return updatedCount;
      });
      return { skipped: false, flushed };
    } finally {
      await lockHandle.release().catch((err) => {
        deps.logger.warn({ err }, '释放 geo:crawler_stats_flush_lock 分布式锁失败');
      });
    }
  };

  /** 933：每 5 分钟扫描到点漏派的 SCHEDULED 错峰排队稿件并补派（防 PG/Redis 非原子双写卡死） */
  const syndicateScheduleSweep: JobHandler = async (ctx) => {
    const lockHandle = await deps.lock.acquire({
      target: { scope: 'system', resource: 'geo:syndicate_schedule_sweep_lock' },
      ttlMs: 60_000,
      maxDurationMs: 300_000,
      waitTimeoutMs: 0,
      autoRenew: true,
      traceId: ctx.envelope.traceId,
    });
    if (!lockHandle) return { skipped: true, reason: 'lock_busy' };

    try {
      const cutoff = new Date(Date.now() - 60_000);
      let scanned = 0;
      let dispatchedCount = 0;
      let skippedCount = 0;
      let afterId: import('@lingshu/shared').GeoSyndicateContentId | undefined;
      for (let page = 0; page < 20; page++) {
        const dueRows = await withPlatformAdminTransaction(deps.db, (ptx) =>
          geoPublicRepository.listDueScheduledSyndicateContentsPlatform(ptx, cutoff, 100, afterId),
        );
        if (dueRows.length === 0) break;
        afterId = dueRows[dueRows.length - 1]!.id;
        scanned += dueRows.length;

        for (const row of dueRows) {
          await lockHandle.checkpoint('remote');
          try {
            const res = await syndicateService.executeScheduledDispatch(
              row.tenantId,
              row.id,
              row.scheduleNonce,
            );
            if (res.skipped) skippedCount += 1;
            else dispatchedCount += 1;
          } catch (err) {
            deps.logger.warn({ err, tenantId: row.tenantId, contentId: row.id }, '错峰扫表补派单条失败（已隔离跳过）');
          }
        }
        if (dueRows.length < 100) break;
      }
      return { skipped: false, scanned, dispatchedCount, skippedCount };
    } finally {
      await lockHandle.release().catch((err) => {
        deps.logger.warn({ err }, '释放 geo:syndicate_schedule_sweep_lock 分布式锁失败');
      });
    }
  };

  return { lifecycleSweep, sourceGraphRebuild, crawlerStatsFlush, syndicateScheduleSweep };
}
