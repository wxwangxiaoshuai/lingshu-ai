import {
  desktopRepository,
  viralRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  createViralPublishService,
  createViralRoiService,
  evaluateBenchmarkHighPotential,
  type EngagementSample,
} from '@lingshu/core-domains/viral';
import {
  IdFactory,
  type StoreId,
  type TenantId,
  type ViralMetricsWindow,
  type ViralMonitorId,
  type ViralPlatform,
  type ViralPublishItemId,
  type ViralRadarItemId,
  type ViralSensitivity,
} from '@lingshu/shared';

export interface ViralDesktopSettledJobPayload {
  readonly tenantId?: string;
  readonly desktopExecutionId?: string;
  readonly actionCode?: string;
  readonly storeId?: string;
  readonly platform?: string;
  readonly monitorId?: string;
  readonly windowType?: string;
  readonly publishItemId?: string;
  readonly outcome?: 'PUBLISHED' | 'PRE_SUBMIT_ABORTED' | 'PLATFORM_REJECTED' | 'TIMEOUT_OR_DISCONNECTED';
  readonly publishedUrl?: string | null;
  readonly platformWorkId?: string | null;
  readonly evidenceFileIds?: string[];
}

interface BenchmarkSweepItemData {
  readonly workId: string;
  readonly authorId?: string | null;
  readonly authorName?: string | null;
  readonly title: string;
  readonly url: string;
  readonly likes?: number | null;
  readonly collects?: number | null;
  readonly comments?: number | null;
  readonly publishedAtIso?: string | null;
}

interface BenchmarkSweepResultData {
  readonly degraded?: boolean;
  readonly items?: readonly BenchmarkSweepItemData[];
}

interface MetricsCollectResultData {
  readonly visibility?: 'AVAILABLE' | 'UNAVAILABLE';
  readonly riskCircuitOpen?: boolean;
  readonly degraded?: boolean;
  readonly impressions?: number | null;
  readonly plays?: number | null;
  readonly likes?: number | null;
  readonly collects?: number | null;
  readonly comments?: number | null;
  readonly shares?: number | null;
}

/** 统一解包 desktop_executions.resultJson（兼容新版 resultJson.data 与旧版 output JSON 信封） */
export function extractDesktopResultData<T>(
  resultJson: Record<string, unknown> | null | undefined,
): T | null {
  if (!resultJson) return null;
  if (resultJson.data && typeof resultJson.data === 'object') {
    return resultJson.data as T;
  }
  if (typeof resultJson.output === 'string' && resultJson.output.trim().startsWith('{')) {
    try {
      const env = JSON.parse(resultJson.output) as { data?: unknown };
      if (env && typeof env.data === 'object' && env.data !== null) return env.data as T;
      return env as unknown as T;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * 925/931 追爆桌面终态统一分流结算器（D-05 + R2-P1-1）：
 * - viral.benchmark_sweep：加载监控 sensitivity + 7 天历史样本 peers，评分入库并批量抢占首次播报权；
 * - viral.metrics_collect：写入真实互动快照（保留 null，UNAVAILABLE 停采）；
 * - 其余发布类动作码：交由 viralPublishService.settlePublishOutcome。
 */
export function createViralDesktopSettledHandler(deps: {
  readonly db: LingShuDb;
  readonly viralPublishService: Pick<ReturnType<typeof createViralPublishService>, 'settlePublishOutcome'>;
  readonly viralRoiService: Pick<ReturnType<typeof createViralRoiService>, 'ingestMetricsSnapshot'>;
}) {
  return async function handleViralDesktopSettled(p: ViralDesktopSettledJobPayload) {
    if (!p.tenantId) return { skipped: true };
    const tenantId = p.tenantId as TenantId;

    // 1. 对标账号低频巡检终态入 931 雷达池（R2-P1-1）
    if (p.actionCode === 'viral.benchmark_sweep' && p.desktopExecutionId) {
      const exec = await withTenantTransaction(deps.db, tenantId, (tx) =>
        desktopRepository.findLatestExecutionByLedgerId(tx, tenantId, p.desktopExecutionId!),
      );
      const data = extractDesktopResultData<BenchmarkSweepResultData>(exec?.resultJson);
      if (!exec || !data || data.degraded || !Array.isArray(data.items) || data.items.length === 0) {
        return { skipped: true, actionCode: 'viral.benchmark_sweep' };
      }

      const storeId = (p.storeId ?? exec.storeId ?? exec.argsJson?.['storeId']) as StoreId | undefined;
      if (!storeId) return { skipped: true, actionCode: 'viral.benchmark_sweep' };
      const platform = (p.platform ?? String(exec.argsJson?.['platform'] ?? 'douyin')) as ViralPlatform;
      const monitorId = (p.monitorId ??
        (typeof exec.argsJson?.['monitorId'] === 'string' ? exec.argsJson['monitorId'] : undefined)) as
        | ViralMonitorId
        | undefined;

      const highPotentialIds: ViralRadarItemId[] = [];
      let newlyHighPotentialCount = 0;

      await withTenantTransaction(deps.db, tenantId, async (tx) => {
        const monitor = monitorId ? await viralRepository.findMonitorById(tx, tenantId, monitorId) : null;
        const sensitivity: ViralSensitivity =
          (monitor?.sensitivity as ViralSensitivity | undefined) ?? 'STANDARD';

        const batchSamples: EngagementSample[] = data.items!.map((item) => {
          const parsedMs = item.publishedAtIso ? Date.parse(item.publishedAtIso) : NaN;
          return {
            workId: item.workId,
            authorId: item.authorId ?? null,
            publishedAtMs: Number.isFinite(parsedMs) ? parsedMs : Date.now(),
            likes: item.likes ?? null,
            collects: item.collects ?? null,
            comments: item.comments ?? null,
          };
        });
        const historySamples = await viralRepository.listRecentBenchmarkSamples(
          tx,
          tenantId,
          storeId,
          platform,
        );
        const allPeers: readonly EngagementSample[] = [...historySamples, ...batchSamples];

        for (let i = 0; i < data.items!.length; i += 1) {
          const item = data.items![i]!;
          const sample = batchSamples[i]!;
          const dedupKey = `${platform}:${item.workId}`;
          const scored = evaluateBenchmarkHighPotential(sample, allPeers, sensitivity);
          const publishedAt =
            item.publishedAtIso && Number.isFinite(Date.parse(item.publishedAtIso))
              ? new Date(item.publishedAtIso)
              : null;

          const saved = await viralRepository.upsertRadarItem(tx, tenantId, {
            id: IdFactory.viralRadarItem(),
            tenantId,
            storeId,
            monitorId: monitorId ?? null,
            platform,
            sourceType: 'RADAR_BENCHMARK',
            sourceExternalId: item.workId,
            canonicalDedupKey: dedupKey,
            sourceUrl: item.url,
            title: item.title.slice(0, 120),
            authorName: item.authorName ?? null,
            publishedAt,
            metricsJson: {
              authorId: item.authorId ?? null,
              likes: item.likes ?? null,
              collects: item.collects ?? null,
              comments: item.comments ?? null,
            },
            isHighPotential: scored.isHighPotential,
            highPotentialReason: scored.reason,
            status: 'NEW',
          });
          if (scored.isHighPotential) {
            highPotentialIds.push(saved.id as ViralRadarItemId);
          }
        }

        // 单次批量原子抢占首次高潜播报权（零 N+1）
        if (highPotentialIds.length > 0) {
          newlyHighPotentialCount = await viralRepository.claimRadarBroadcast(
            tx,
            tenantId,
            highPotentialIds,
          );
        }
      });

      return {
        ok: true,
        actionCode: 'viral.benchmark_sweep',
        inserted: data.items.length,
        newlyHighPotentialCount,
      };
    }

    // 2. 四大平台已发作品衰减窗口真实效果回采入 931 ROI
    if (p.actionCode === 'viral.metrics_collect' && p.desktopExecutionId && p.publishItemId) {
      const exec = await withTenantTransaction(deps.db, tenantId, (tx) =>
        desktopRepository.findLatestExecutionByLedgerId(tx, tenantId, p.desktopExecutionId!),
      );
      const data = extractDesktopResultData<MetricsCollectResultData>(exec?.resultJson);
      if (!data) return { skipped: true, actionCode: 'viral.metrics_collect' };
      // BR-05 / AC-07：强风控熔断或页面解析缺失降级时绝不按 COLLECTED 写入全 null 快照，避免污染 ROI 或错误推进回采窗口
      if (data.riskCircuitOpen) {
        return { skipped: true, actionCode: 'viral.metrics_collect', reason: 'RISK_CIRCUIT_OPEN' };
      }
      if (data.degraded) {
        return { skipped: true, actionCode: 'viral.metrics_collect', reason: 'METRICS_PARSE_DEGRADED' };
      }

      const windowType = (p.windowType ??
        (typeof exec?.argsJson?.['windowType'] === 'string' ? exec.argsJson['windowType'] : 'MANUAL')) as ViralMetricsWindow;

      await deps.viralRoiService.ingestMetricsSnapshot(tenantId, {
        publishItemId: p.publishItemId as ViralPublishItemId,
        windowType,
        revision: 1,
        collectedAt: new Date(),
        status: data.visibility === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'COLLECTED',
        impressions: data.impressions ?? null,
        plays: data.plays ?? null,
        likes: data.likes ?? null,
        collects: data.collects ?? null,
        comments: data.comments ?? null,
        shares: data.shares ?? null,
      });
      return { ok: true, actionCode: 'viral.metrics_collect', visibility: data.visibility ?? 'AVAILABLE' };
    }

    // 3. 既有发布类动作码（douyin.video / wechat_channels.video）
    if (!p.outcome) return { skipped: true };
    let targetPublishItemId = p.publishItemId as ViralPublishItemId | undefined;
    if (!targetPublishItemId && p.desktopExecutionId) {
      const found = await withTenantTransaction(deps.db, tenantId, (tx) =>
        viralRepository.findPublishItemByDesktopExecutionId(tx, tenantId, p.desktopExecutionId!),
      );
      targetPublishItemId = found?.id as ViralPublishItemId | undefined;
    }
    if (!targetPublishItemId) return { skipped: true };

    await deps.viralPublishService.settlePublishOutcome(tenantId, {
      publishItemId: targetPublishItemId,
      outcome: p.outcome,
      publishedUrl: p.publishedUrl,
      platformWorkId: p.platformWorkId,
      evidenceFileIds: p.evidenceFileIds,
    });
    return { ok: true };
  };
}
