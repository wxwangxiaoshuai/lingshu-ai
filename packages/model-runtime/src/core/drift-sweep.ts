import type { Redis } from 'ioredis';
import {
  AppError,
  type LlmModelConfig,
  type Logger,
  type ModelAssetId,
  type ModelDriftCheckStatus,
  type ModelProviderId,
} from '@lingshu/shared';
import {
  modelAssetRepository,
  modelProviderRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
  type ModelAssetRow,
} from '@lingshu/db';
import type { DistributedLockPort } from '@lingshu/redis';
import type {
  DecryptedProviderAccount,
  DiscoveredUnifiedDomainStatus,
  DiscoveredUnifiedResult,
  ModelDriftSweepResult,
} from '../types.js';
import type { ModelConfigCache } from '../infra/config-cache.js';
import { getOpenCatalog, type OpenCatalogResult } from '../protocols/open-catalog.js';
import { discoverUnifiedProviderModels } from '../protocols/unified-discovery.js';
import { evaluateDomainAssetDrifts, type EvaluatedAssetDrift } from '../domain/drift-detector.js';

const DRIFT_SWEEP_LOCK_TTL_MS = 120_000;
const DRIFT_SWEEP_CONCURRENCY = 4;
const DRIFT_SWEEP_PROVIDER_TIMEOUT_MS = 8_000;

export interface DriftSweepDeps {
  readonly db: LingShuDb;
  readonly redis: Redis;
  readonly redisLock: DistributedLockPort;
  readonly configCache: ModelConfigCache;
  readonly logger: Logger;
  readonly openCatalogPrimaryUrl?: string;
  readonly openCatalogMirrorUrl?: string;
  readonly openCatalogFetch?: typeof fetch;
  /** 可注入发现函数，便于单测确定性模拟多域成功/失败/不支持场景 */
  readonly discoverProvider?: (
    account: DecryptedProviderAccount,
    options: { readonly catalog: OpenCatalogResult; readonly timeoutMs: number },
  ) => Promise<DiscoveredUnifiedResult>;
}

/** 汇总单渠道多能力域的巡检结果状态（优先级：FAILED_TIMEOUT/FAILED_ERROR > SKIPPED_UNSUPPORTED > OK） */
function summarizeProviderCheckStatus(domains: readonly DiscoveredUnifiedDomainStatus[]): {
  readonly status: ModelDriftCheckStatus;
  readonly message: string | null;
} {
  if (domains.length === 0) {
    return { status: 'SKIPPED_UNSUPPORTED', message: '该渠道协议不支持 /models 自动发现' };
  }
  const timedOut = domains.find((d) => d.checkStatus === 'FAILED_TIMEOUT');
  if (timedOut) {
    return { status: 'FAILED_TIMEOUT', message: timedOut.message ?? '探测超时（>8s）' };
  }
  const errored = domains.find((d) => d.checkStatus === 'FAILED_ERROR');
  if (errored) {
    return { status: 'FAILED_ERROR', message: errored.message ?? '拉取上游 /models 失败' };
  }
  const hasOk = domains.some((d) => d.checkStatus === 'OK');
  if (!hasOk) {
    const skipped = domains.find((d) => d.checkStatus === 'SKIPPED_UNSUPPORTED');
    return { status: 'SKIPPED_UNSUPPORTED', message: skipped?.message ?? '上游不支持 /models 清单' };
  }
  return { status: 'OK', message: null };
}

function extractContextWindow(asset: ModelAssetRow): number | null {
  if (asset.modelType !== 'llm') return null;
  const cfg = asset.configJson as Partial<LlmModelConfig> | null | undefined;
  return typeof cfg?.contextWindowTokens === 'number' ? cfg.contextWindowTokens : null;
}

/** 有界并发工具，避免同时向过多上游渠道并发发起探测 */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx]!);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * 955 共享上游模型漂移巡检执行器（P0-1 下沉至 packages/model-runtime，由 api 与 job-worker 薄封装复用）：
 * - 分布式防重锁（TTL 120s），冲突抛 AppError.conflict；
 * - 有界并发 4、单渠道 8s 超时；
 * - 按 modelType 能力域严格隔离比对，失败/超时/跳过域绝不改写本地模型漂移状态。
 */
export async function sweepModelDrifts(
  deps: DriftSweepDeps,
  options?: { readonly providerId?: string },
): Promise<ModelDriftSweepResult> {
  const lease = await deps.redisLock.acquire({
    target: { scope: 'system', resource: 'model_runtime:drift_sweep' },
    ttlMs: DRIFT_SWEEP_LOCK_TTL_MS,
    maxDurationMs: 900_000,
    autoRenew: true,
    waitTimeoutMs: 0,
  });
  if (!lease) {
    throw AppError.conflict('巡检正在进行中，请稍候', 'RESOURCE_CONFLICT');
  }

  try {
    const checkedAt = new Date();
    const snapshot = await deps.configCache.getSnapshot();
    const allAssets = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAssetRepository.listPlatform(tx, { status: 'ACTIVE' }),
    );

    const targetAccounts = [...snapshot.providersById.values()].filter(
      (p) => !options?.providerId || p.id === options.providerId,
    );

    await lease.checkpoint('remote');
    const catalog = await getOpenCatalog(deps.redis, {
      primaryUrl: deps.openCatalogPrimaryUrl,
      mirrorUrl: deps.openCatalogMirrorUrl,
      fetchImpl: deps.openCatalogFetch,
    });

    const discoverFn =
      deps.discoverProvider ??
      ((account, opts) =>
        discoverUnifiedProviderModels(account, { catalog: opts.catalog, timeoutMs: opts.timeoutMs }));

    const assetsByProvider = new Map<string, ModelAssetRow[]>();
    for (const asset of allAssets) {
      const list = assetsByProvider.get(asset.providerId) ?? [];
      list.push(asset);
      assetsByProvider.set(asset.providerId, list);
    }

    const providerResults = await mapWithConcurrency(
      targetAccounts,
      DRIFT_SWEEP_CONCURRENCY,
      async (account) => {
        await lease.checkpoint('remote');
        const discovered = await discoverFn(account, {
          catalog,
          timeoutMs: DRIFT_SWEEP_PROVIDER_TIMEOUT_MS,
        });
        const summary = summarizeProviderCheckStatus(discovered.domains);
        const providerAssets = assetsByProvider.get(account.id) ?? [];

        const evaluatedDrifts: EvaluatedAssetDrift[] = [];
        for (const domainStatus of discovered.domains) {
          // P0-2 防误报核心：仅当该域明确 OK 且上游返回非空模型列表时才对该域本地资产执行比对
          if (domainStatus.checkStatus !== 'OK' || domainStatus.modelCount <= 0) continue;
          const domainAssets = providerAssets.filter((a) => a.modelType === domainStatus.domain);
          if (domainAssets.length === 0) continue;

          const upstreamMap = new Map<
            string,
            { readonly capabilities: readonly import('@lingshu/shared').ModelCapability[]; readonly contextWindowTokens: number | null }
          >();
          for (const m of discovered.models) {
            if (m.modelType !== domainStatus.domain) continue;
            upstreamMap.set(m.providerModelId, {
              capabilities: m.capabilities,
              contextWindowTokens: m.contextWindowTokens ?? null,
            });
          }

          const domainResults = evaluateDomainAssetDrifts({
            modelType: domainStatus.domain,
            localAssets: domainAssets.map((a) => ({
              id: a.id,
              modelKey: a.modelKey,
              providerModelId: a.providerModelId,
              capabilities: a.capabilities,
              contextWindowTokens: extractContextWindow(a),
              lockedFields: a.lockedFieldsJson,
            })),
            upstreamByProviderModelId: upstreamMap,
          });
          evaluatedDrifts.push(...domainResults);
        }

        return {
          providerId: account.id as ModelProviderId,
          checkStatus: summary.status,
          checkMessage: summary.message,
          evaluatedDrifts,
        };
      },
    );

    const prevAssetMap = new Map<string, ModelAssetRow>(allAssets.map((a) => [a.id, a]));
    let scannedProviders = 0;
    let skippedProviders = 0;
    let failedProviders = 0;
    let missingCount = 0;
    let capabilityDriftCount = 0;
    let newlyDetectedCount = 0;

    await withPlatformAdminTransaction(deps.db, async (tx) => {
      for (const pr of providerResults) {
        await lease.checkpoint('remote');
        if (pr.checkStatus === 'OK') scannedProviders += 1;
        else if (pr.checkStatus === 'SKIPPED_UNSUPPORTED') skippedProviders += 1;
        else failedProviders += 1;

        await modelProviderRepository.updateDriftCheckResultPlatform(tx, pr.providerId, {
          status: pr.checkStatus,
          message: pr.checkMessage,
          checkedAt,
        });

        for (const item of pr.evaluatedDrifts) {
          const prev = prevAssetMap.get(item.assetId);
          const isIgnored =
            item.driftFingerprint !== null && prev?.ignoredDriftFingerprint === item.driftFingerprint;
          if (item.driftStatus === 'UPSTREAM_MISSING' && !isIgnored) missingCount += 1;
          if (item.driftStatus === 'CAPABILITY_DRIFT' && !isIgnored) capabilityDriftCount += 1;
          if (
            item.driftStatus !== 'NORMAL' &&
            item.driftFingerprint !== prev?.driftFingerprint &&
            !isIgnored
          ) {
            newlyDetectedCount += 1;
          }

          await modelAssetRepository.updateDriftStatusPlatform(tx, item.assetId as ModelAssetId, {
            driftStatus: item.driftStatus,
            driftFingerprint: item.driftFingerprint,
            driftDetailsJson:
              item.diffs.length > 0
                ? { checkedAt: checkedAt.toISOString(), diffs: item.diffs }
                : null,
            driftDetectedAt: item.driftStatus === 'NORMAL' ? null : checkedAt,
            clearIgnore: item.shouldClearIgnore,
          });
        }
      }
    });

    deps.logger.info(
      {
        scannedProviders,
        skippedProviders,
        failedProviders,
        missingCount,
        capabilityDriftCount,
        newlyDetectedCount,
      },
      'model_drift_sweep_completed',
    );

    return {
      scannedProviders,
      skippedProviders,
      failedProviders,
      missingCount,
      capabilityDriftCount,
      newlyDetectedCount,
      checkedAt: checkedAt.toISOString(),
    };
  } finally {
    await lease.release().catch(() => undefined);
  }
}
