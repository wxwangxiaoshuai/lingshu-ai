import { publicCheckFields } from '@lingshu/core-domains/geo';
import {
  IdFactory,
  RedisKeys,
  type GeoAnchorPageId,
  type GeoProbeResultId,
  type GeoSyndicateContentId,
  type Logger,
  type PlanCode,
  type StoreId,
  type SubscriptionStatus,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import {
  geoRepository,
  subscriptionRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  createGeoAnchorService,
  createGeoProbeService,createGeoBusinessProfileReader,
  createGeoSyndicateService,
  type DesktopProbeTerminalClass,
  type GeoComplianceCheckPort,
  type GeoCreditPrecheckPort,
  type GeoDesktopDispatchPort,
  type GeoJobEnqueuePort,
  type GeoPublicCachePort,
  type GeoSubscriptionReaderPort,
} from '@lingshu/core-domains/geo';
import type { JobHandler, RedisHandle } from '@lingshu/redis';

type RedisClient = RedisHandle['client'];

export interface GeoAsyncHandlersDeps {
  readonly db: LingShuDb;
  readonly redis: RedisClient;
  readonly logger: Logger;
  readonly publicBaseUrl: string;
  readonly complianceCheck: GeoComplianceCheckPort;
  readonly creditPrecheck?: GeoCreditPrecheckPort;
  readonly desktopDispatch?: GeoDesktopDispatchPort;
  readonly jobEnqueue?: GeoJobEnqueuePort;
}

/** 计算新旧快照之间的字段级真实 Diff */
function computeSnapshotFieldDiff(
  current: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, { readonly before: unknown; readonly after: unknown }> {
  const diff: Record<string, { readonly before: unknown; readonly after: unknown }> = {};
  for (const [k, nextVal] of Object.entries(incoming)) {
    if (nextVal === undefined) continue;
    const prevVal = current[k];
    if (JSON.stringify(prevVal ?? null) !== JSON.stringify(nextVal ?? null)) {
      diff[k] = { before: prevVal ?? null, after: nextVal };
    }
  }
  return diff;
}

/**
 * GEO 租户级异步事件处理器集：
 * 1. geo.lifecycle-reconcile：订阅升降级/到期/续费即时触发
 * 2. geo.anchor-freshness-check：947/976 变更乐观锁保鲜检查（真实 Diff + 980 合规 + 自动保鲜分支）
 * 3. geo.desktop-exec-settled：935 全终态出口幂等结算（推进探针接力 + 回填稿件发布态）
 */
export function createGeoAsyncHandlers(deps: GeoAsyncHandlersDeps): {
  readonly lifecycleReconcile: JobHandler;
  readonly anchorFreshnessCheck: JobHandler;
  readonly desktopExecSettled: JobHandler;
  readonly syndicateDelayedDispatch: JobHandler;
  readonly syndicateBackfillUrl: JobHandler;
  readonly probeService: ReturnType<typeof createGeoProbeService>;
  readonly syndicateService: ReturnType<typeof createGeoSyndicateService>;
} {
  const publicCache: GeoPublicCachePort = {
    async invalidateAnchorSlug(tenantSlug: string, storeSlug?: string | null) {
      await deps.redis.del(RedisKeys.geoSsrPage(tenantSlug, storeSlug), RedisKeys.geoLlmsTxt(tenantSlug, storeSlug));
    },
    async bumpIndexVersion() {
      return deps.redis.incr(RedisKeys.geoIndexVersion());
    },
    async recordCrawlerHit(anchorPageId: GeoAnchorPageId, dayKey: string) {
      await deps.redis.hincrby(RedisKeys.geoCrawlerHitsDay(dayKey), anchorPageId, 1);
    },
  };
  const subscriptionReader: GeoSubscriptionReaderPort = {
    async getTenantSubscriptionSnapshot(tenantId: TenantId) {
      const sub = await withTenantTransaction(deps.db, tenantId, (tx) =>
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

  const anchorService = createGeoAnchorService({
    profileReader: createGeoBusinessProfileReader(deps.db),
    db: deps.db,
    subscriptionReader,
    complianceCheck: deps.complianceCheck,
    publicCache,
  });
  const probeService = createGeoProbeService({
    profileReader:createGeoBusinessProfileReader(deps.db),
    db: deps.db,
    publicBaseUrl: deps.publicBaseUrl,
    subscriptionReader,
    creditPrecheck: deps.creditPrecheck,
    desktopDispatch: deps.desktopDispatch,
    jobEnqueue: deps.jobEnqueue,
  });
  const syndicateService = createGeoSyndicateService({
    profileReader: createGeoBusinessProfileReader(deps.db),
    db: deps.db,
    publicBaseUrl: deps.publicBaseUrl,
    subscriptionReader,
    complianceCheck: deps.complianceCheck,
    creditPrecheck: deps.creditPrecheck,
    desktopDispatch: deps.desktopDispatch,
    jobEnqueue: deps.jobEnqueue,
  });

  const lifecycleReconcile: JobHandler = async (ctx) => {
    const raw = (ctx.envelope.payload ?? {}) as { tenantId?: string };
    const tenantId = (raw.tenantId ?? ctx.envelope.tenantId) as TenantId;
    if (!tenantId || tenantId === ('SYSTEM' as unknown)) return { skipped: true };
    const res = await anchorService.reconcileTenantLifecycle(tenantId);
    return { ok: true, ...res };
  };

  const anchorFreshnessCheck: JobHandler = async (ctx) => {
    const raw = (ctx.envelope.payload ?? {}) as {
      tenantId?: string;
      anchorPageId?: string;
      storeId?: string | null;
      expectedSnapshotVersion?: number;
      changedFields?: Record<string, unknown>;
      diffPayload?: Record<string, unknown>;
      source?: string;
    };
    const tenantId = (raw.tenantId ?? ctx.envelope.tenantId) as TenantId;
    if (!tenantId || tenantId === ('SYSTEM' as unknown)) return { skipped: true };

    const candidatePages = await withTenantTransaction(deps.db, tenantId, async (tx) => {
      if (raw.anchorPageId) {
        const one = await geoRepository.findAnchorPageById(tx, tenantId, raw.anchorPageId as GeoAnchorPageId);
        return one ? [one] : [];
      }
      const all = await geoRepository.listAnchorPages(tx, tenantId);
      if (raw.storeId) return all.filter((p) => p.storeId === raw.storeId);
      return all;
    });
    if (candidatePages.length === 0) return { ok: true, updated: false, autoRefreshed: 0 };

    const incomingFields = raw.changedFields ?? raw.diffPayload ?? {};
    const sysCtx: TenantContext = {
      tenantId,
      userId: 'usr_system' as UserId,
      role: 'tenant_owner',
      traceId: IdFactory.trace(),
    };

    let updatedCount = 0;
    let autoRefreshedCount = 0;
    const invalidatedSlugs: Array<{ tenantSlug: string; storeSlug: string | null }> = [];

    for (const candidate of candidatePages) {
      if (candidate.adminForceOffline) continue;
      const baseSnapshot = (candidate.publishedSnapshotJson ?? candidate.draftSnapshotJson ?? {}) as Record<string, unknown>;
      const realDiff = computeSnapshotFieldDiff(baseSnapshot, incomingFields);
      if (Object.keys(realDiff).length === 0) continue;

      const mergedSnapshot: Record<string, unknown> = { ...baseSnapshot, ...incomingFields };
      const textFields=publicCheckFields(mergedSnapshot);
      const complianceRes = await deps.complianceCheck.checkFields(sysCtx, textFields);

      const applied = await withTenantTransaction(deps.db, tenantId, async (tx) => {
        const locked = await geoRepository.lockAnchorPageById(tx, tenantId, candidate.id as GeoAnchorPageId);
        if (!locked || locked.adminForceOffline || locked.snapshotVersion !== candidate.snapshotVersion) return null;
        if (raw.expectedSnapshotVersion !== undefined && locked.snapshotVersion !== raw.expectedSnapshotVersion) {
          return null; // 乐观锁冲突：期间有手动编辑或下线，安全放弃覆盖
        }
        if (locked.autoRefreshOnCompliancePass && locked.indexState === 'INDEXABLE' && locked.approvedForPublish && complianceRes.passed &&
          JSON.stringify(locked.draftSnapshotJson) === JSON.stringify(locked.publishedSnapshotJson)) {
          const row = await geoRepository.updateAnchorPage(tx, tenantId, locked.id as GeoAnchorPageId, {
            draftSnapshotJson: mergedSnapshot,
            publishedSnapshotJson: mergedSnapshot,
            complianceState: 'PASS',
            pendingDiffJson: null,
            snapshotVersion: locked.snapshotVersion + 1,
          });
          return row ? { mode: 'auto_refreshed' as const, row } : null;
        }
        const row = await geoRepository.updateAnchorPage(tx, tenantId, locked.id as GeoAnchorPageId, {
          pendingDiffJson: {
            source: raw.source ?? 'profile_sync',
            detectedAt: new Date().toISOString(),
            compliancePassed: complianceRes.passed,
            complianceReasons: [...complianceRes.reasons],
            diff: realDiff,
            proposedSnapshot: mergedSnapshot,
          },
        });
        return row ? { mode: 'pending_review' as const, row } : null;
      });

      if (applied) {
        updatedCount += 1;
        if (applied.mode === 'auto_refreshed') {
          autoRefreshedCount += 1;
          invalidatedSlugs.push({ tenantSlug: applied.row.tenantSlug, storeSlug: applied.row.storeSlug });
        }
      }
    }

    if (invalidatedSlugs.length > 0) {
      await Promise.all(invalidatedSlugs.map((s) => publicCache.invalidateAnchorSlug(s.tenantSlug, s.storeSlug)));
      await publicCache.bumpIndexVersion();
    }
    return { ok: true, updated: updatedCount > 0, updatedCount, autoRefreshed: autoRefreshedCount };
  };

  const desktopExecSettled: JobHandler = async (ctx) => {
    const raw = (ctx.envelope.payload ?? {}) as {
      tenantId?: string;
      desktopExecutionId?: string;
      probeResultId?: string;
      actionCode?: string;
      contentId?: string;
      backfillAttempt?: 1 | 2 | 3;
      errorCode?: string;
      terminalClass?: DesktopProbeTerminalClass;
      evidence?: Record<string, unknown>;
      publishedUrl?: string | null;
      draftSaved?: boolean;
    };
    const tenantId = (raw.tenantId ?? ctx.envelope.tenantId) as TenantId;
    if (!tenantId || !raw.terminalClass) return { skipped: true };

    // 933：小红书/抖音审核中二次回查驱动独立路由至 onBackfillUrlSettled（不走普通发布状态机）
    if (raw.actionCode?.endsWith('.backfill_url') && raw.contentId) {
      const ev = (raw.evidence ?? {}) as { found?: boolean; publishedUrl?: string | null };
      const backfillRes = await syndicateService.onBackfillUrlSettled(tenantId, {
        contentId: raw.contentId as GeoSyndicateContentId,
        attempt: raw.backfillAttempt ?? 1,
        found: raw.terminalClass === 'SUCCEEDED' && Boolean(ev.found ?? ev.publishedUrl ?? raw.publishedUrl),
        publishedUrl: ev.publishedUrl ?? raw.publishedUrl ?? null,
      });
      return { ok: true, backfillRes };
    }

    const probeOutcome = await probeService.onDesktopExecutionSettled({
      tenantId,
      desktopExecutionId: raw.desktopExecutionId,
      probeResultId: raw.probeResultId as GeoProbeResultId | undefined,
      terminalClass: raw.terminalClass,
      // 若携带 probeResultId 却未命中，抛可重试错误由 BullMQ 退避重试，消除早到回执竞态
      throwIfUnmatched: Boolean(raw.probeResultId),
      evidence: raw.evidence as never,
    });

    let syndicateMatched = false;
    if (!probeOutcome.matched && raw.desktopExecutionId) {
      const ev = (raw.evidence ?? {}) as { publishedUrl?: string | null; draftSaved?: boolean };
      syndicateMatched = await syndicateService.onSyndicateExecutionSettled(tenantId, raw.desktopExecutionId, {
        succeeded: raw.terminalClass === 'SUCCEEDED',
        publishedUrl: raw.publishedUrl ?? ev.publishedUrl ?? null,
        draftSaved: raw.draftSaved ?? ev.draftSaved,
        errorCode: raw.errorCode,
      });
    }

    return { ok: true, probeOutcome, syndicateMatched };
  };

  /** 933：错峰延迟派发消费端（凭 scheduleNonce 原子 CAS 防取消重排后误消费） */
  const syndicateDelayedDispatch: JobHandler = async (ctx) => {
    const raw = (ctx.envelope.payload ?? {}) as {
      tenantId?: string;
      contentId?: string;
      scheduleNonce?: string;
      actorUserId?: string;
      actorRole?: TenantContext['role'];
      actorStoreId?: string | null;
    };
    const tenantId = (raw.tenantId ?? ctx.envelope.tenantId) as TenantId;
    if (!tenantId || !raw.contentId || !raw.scheduleNonce) return { skipped: true };
    const actorCtx: TenantContext = {
      tenantId,
      userId: (raw.actorUserId ?? 'usr_system') as UserId,
      role: raw.actorRole ?? 'store_manager',
      storeId: (raw.actorStoreId ?? undefined) as StoreId | undefined,
      traceId: ctx.envelope.traceId,
    };
    const res = await syndicateService.executeScheduledDispatch(
      tenantId,
      raw.contentId as GeoSyndicateContentId,
      raw.scheduleNonce,
      actorCtx,
    );
    return { ok: true, ...res };
  };

  /** 933：小红书/抖音审核中作品直链二次回查消费端（15min→2h→6h，禁用离线队列） */
  const syndicateBackfillUrl: JobHandler = async (ctx) => {
    const raw = (ctx.envelope.payload ?? {}) as {
      tenantId?: string;
      contentId?: string;
      attempt?: 1 | 2 | 3;
    };
    const tenantId = (raw.tenantId ?? ctx.envelope.tenantId) as TenantId;
    if (!tenantId || !raw.contentId) return { skipped: true };
    const res = await syndicateService.executeBackfillUrlAttempt(
      tenantId,
      raw.contentId as GeoSyndicateContentId,
      raw.attempt ?? 1,
    );
    return { ok: true, ...res };
  };

  return {
    lifecycleReconcile,
    anchorFreshnessCheck,
    desktopExecSettled,
    syndicateDelayedDispatch,
    syndicateBackfillUrl,
    probeService,
    syndicateService,
  };
}
