import {
  AppError,
  PLATFORM_TENANT_ID,
  evaluateRoutingProfileContract,
  type CanaryConfig,
  type FileId,
  type ModelAsyncCapabilityFamily,
  type ModelAsyncJobId,
  type ModelAsyncJobStatus,
  type ModelBillingMode,
  type ModelInvocationLogId,
  type ModelInvocationStatus,
  type PricingMeterEntity,
  type ResolveUnknownDispatchCommand,
  type TenantContext,
  type TenantId,
  type TierDecisionSource,
} from '@lingshu/shared';
import {
  auditRepository,
  modelAssetRepository,
  modelAsyncJobRepository,
  modelInvocationAnalyticsRepository,
  modelInvocationLogRepository,
  modelProviderRepository,
  modelRoutingProfileRepository,
  recoveryRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type CanaryLaneAggregateRow,
  type LingShuDb,
} from '@lingshu/db';
import { toAsyncJobSnapshot, type ModelConfigCache, type ModelRuntimeClient } from '@lingshu/model-runtime';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  DIRECT_MODEL_PROFILE_LABEL,
  loadReadableNameResolver,
} from './model-gateway-bff.helpers.js';
import { toPolicyAssetRef, toPolicyProfileRef } from './model-gateway-contract.helpers.js';

/** 955 BR-08 ④：全 BigInt 零浮点计算提示词缓存净节省微元（扣除显式缓存写入溢价；未配价调用不计入） */
export function computeCacheNetSavingsMicros(
  modelAggs: readonly {
    readonly modelKey: string;
    readonly cachedTokens: bigint;
    readonly cacheWriteTokens: bigint;
    readonly callsWithCache: number;
  }[],
  metersMap: ReadonlyMap<string, PricingMeterEntity>,
): { readonly netSavingsMicros: number | null; readonly pricedCalls: number } {
  let totalMicros = 0n;
  let pricedCalls = 0;

  for (const row of modelAggs) {
    if (row.cachedTokens <= 0n && row.cacheWriteTokens <= 0n) continue;
    const meter = metersMap.get(row.modelKey);
    if (!meter || meter.status !== 'ACTIVE' || meter.costConfig.mode !== 'LLM_TOKEN') continue;
    const uncached = meter.costConfig.inputUncachedPricePerMillionMicros;
    const cached = meter.costConfig.inputCachedPricePerMillionMicros;
    if (typeof uncached !== 'number' || typeof cached !== 'number') continue;

    const uncachedRate = BigInt(uncached);
    const cachedRate = BigInt(cached);
    const writeRate = BigInt(meter.costConfig.cacheWritePricePerMillionMicros ?? uncached);

    const readSaved = (row.cachedTokens * (uncachedRate - cachedRate)) / 1_000_000n;
    const writePremiumRate = writeRate > uncachedRate ? writeRate - uncachedRate : 0n;
    const writePenalty = (row.cacheWriteTokens * writePremiumRate) / 1_000_000n;

    totalMicros += readSaved - writePenalty;
    pricedCalls += row.callsWithCache;
  }

  return {
    netSavingsMicros: pricedCalls > 0 ? Number(totalMicros) : null,
    pricedCalls,
  };
}

function toBps(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 10_000);
}

function toBigIntBps(numerator: bigint, denominator: bigint): number | null {
  if (denominator <= 0n) return null;
  return Number((numerator * 10_000n) / denominator);
}

function toCanaryLaneStats(row: CanaryLaneAggregateRow | undefined) {
  if (!row || row.calls === 0) {
    return {
      calls: 0,
      successRateBps: null as number | null,
      ttftP95Ms: null as number | null,
      tpotP50TokensPerSec: null as number | null,
      cacheHitRateBps: null as number | null,
      jsonRepairRateBps: null as number | null,
      avgCostCnyMicros: null as number | null,
      fallbackCalls: 0,
    };
  }
  return {
    calls: row.calls,
    successRateBps: toBps(row.succeededCalls, row.calls),
    ttftP95Ms: row.ttftP95Ms,
    tpotP50TokensPerSec: row.tpotP50TokensPerSec,
    cacheHitRateBps: toBigIntBps(row.cachedTokens, row.inputTokens),
    jsonRepairRateBps: toBps(row.jsonRepairedCalls, row.jsonEligibleCalls),
    avgCostCnyMicros: Math.round(row.totalCostMicros / row.calls),
    fallbackCalls: row.canaryFallbackCalls,
  };
}

export function createModelGatewayObservabilityOps(deps: {
  readonly db: LingShuDb;
  readonly runtimeClient: ModelRuntimeClient;
  readonly configCache: ModelConfigCache;
  readonly loadAllModelMetersMap: () => Promise<Map<string, PricingMeterEntity>>;
  readonly fileQueryPort?: FileQueryPort;
}) {
  async function writeAudit(
    ctx: TenantContext,
    action: string,
    targetType: string,
    targetId: string,
    metadata: Record<string, unknown>,
  ) {
    await withPlatformAdminTransaction(deps.db, async (tx) => {
      await auditRepository.append(tx, {
        tenantId: PLATFORM_TENANT_ID,
        actorUserId: ctx.userId,
        action,
        targetType,
        targetId,
        traceId: ctx.traceId,
        clientIp: ctx.clientIp ?? null,
        afterSnapshot: metadata,
      });
    });
  }

  return {
    /** 955 FR-05：全 PG SQL 精细聚合运行大盘（零内存拉全表） */
    async getOverviewMetrics(input: {
      readonly window: '24h' | '7d' | '30d';
      readonly trafficSource: 'all' | 'merchant' | 'platform';
      readonly profileKey?: string;
      readonly modelKey?: string;
    }) {
      const hours = input.window === '24h' ? 24 : input.window === '7d' ? 168 : 720;
      const since = new Date(Date.now() - hours * 60 * 60 * 1000);
      const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

      const [agg, activeAsyncJobsCount, async24h, canaryWindowProfileKeys, allProfiles, metersMap] =
        await Promise.all([
          withPlatformAdminTransaction(deps.db, (tx) =>
            modelInvocationAnalyticsRepository.getOverviewAggregatePlatform(tx, {
              since,
              trafficSource: input.trafficSource,
              profileKey: input.profileKey,
              modelKey: input.modelKey,
              bucketBy: input.window === '24h' ? 'hour' : 'day',
            }),
          ),
          withPlatformAdminTransaction(deps.db, (tx) => modelAsyncJobRepository.countActivePlatform(tx)),
          withPlatformAdminTransaction(deps.db, (tx) =>
            modelAsyncJobRepository.getSuccessRate24hPlatform(tx, since24h),
          ),
          withPlatformAdminTransaction(deps.db, (tx) =>
            modelInvocationAnalyticsRepository.listCanaryActiveProfileKeysPlatform(tx, {
              since,
              trafficSource: input.trafficSource,
            }),
          ),
          withPlatformAdminTransaction(deps.db, (tx) => modelRoutingProfileRepository.listPlatform(tx)),
          deps.loadAllModelMetersMap(),
        ]);

      const nameResolver = await loadReadableNameResolver(deps.db, {
        needModels: true,
        needProfiles: true,
      });

      const { core } = agg;
      const totalChargedPoints = core.totalDirectPoints + core.totalAggregatedPoints;
      const cacheSavings = computeCacheNetSavingsMicros(agg.models, metersMap);
      const primaryTotalCalls = Math.max(0, core.totalCalls - core.canaryTotalCalls);

      // 当前启用灰度或窗口内有灰度流量的策略清单（支撑第 3 层按需显隐）
      const canaryWindowSet = new Set(canaryWindowProfileKeys);
      const activeCanaryProfiles = allProfiles
        .filter((p) => Boolean(p.canaryConfigJson?.enabled) || canaryWindowSet.has(p.profileKey))
        .map((p) => {
          const c = p.canaryConfigJson;
          return {
            profileKey: p.profileKey,
            displayName: p.displayName,
            routingMode: p.routingMode,
            enabled: Boolean(c?.enabled),
            percent: c?.percent ?? 0,
            whitelistCount: c?.whitelistTenantIds.length ?? 0,
            canaryStartedAt: c?.startedAt ?? null,
            hasFixedCanary: Boolean(c?.fixedModelKey),
            hasFastCanary: Boolean(c?.fastModelKey),
            hasProCanary: Boolean(c?.proModelKey),
          };
        });

      return {
        kpis: {
          totalCalls: core.totalCalls,
          failedCalls: core.failedCalls,
          successRateBps: core.totalCalls > 0 ? Math.round((core.succeededCalls / core.totalCalls) * 10_000) : 10_000,
          p95LatencyMs: core.p95LatencyMs,
          totalCostCnyMicros: core.totalCostMicros,
          totalChargedPoints,
          totalDirectChargedPoints: core.totalDirectPoints,
          totalAggregatedComputedPoints: core.totalAggregatedPoints,
          fallbackRateBps:
            core.totalCalls > 0
              ? Math.round(((core.primaryFallbackCalls + core.canaryFallbackCalls) / core.totalCalls) * 10_000)
              : 0,
          activeAsyncJobsCount,
          asyncSuccessRate24h: async24h.successRate,
          asyncFinished24h: async24h.totalFinished,
        },
        experienceKpis: {
          ttftP50Ms: core.ttftP50Ms,
          ttftP95Ms: core.ttftP95Ms,
          tpotP50TokensPerSec: core.tpotP50TokensPerSec,
          cacheHitRateBps: toBigIntBps(core.totalCachedTokens, core.totalInputTokens),
          cacheNetSavingsMicros: cacheSavings.netSavingsMicros,
          cacheSavingsPricedCalls: cacheSavings.pricedCalls,
          stickyHitRateBps: toBps(core.stickyHitCalls, core.stickyEligibleCalls),
          stickyHitCalls: core.stickyHitCalls,
          stickyEligibleCalls: core.stickyEligibleCalls,
        },
        governance: {
          tierBreakdown: {
            fastCalls: core.fastCalls,
            proCalls: core.proCalls,
            jevDecidedCalls: core.jevTotalCalls,
            totalAutoTierCalls: core.autoTierCalls,
          },
          jevObservability: {
            totalCalls: core.jevTotalCalls,
            fastCalls: core.jevFastCalls,
            proCalls: core.jevProCalls,
            fallbackCalls: core.jevFallbackCalls,
            fallbackRateBps: toBps(core.jevFallbackCalls, core.jevTotalCalls),
            p95LatencyMs: core.jevP95LatencyMs,
          },
          failover: {
            primaryFallbackCalls: core.primaryFallbackCalls,
            primaryFallbackRateBps: toBps(core.primaryFallbackCalls, primaryTotalCalls),
            canaryFallbackCalls: core.canaryFallbackCalls,
            canaryFallbackRateBps: toBps(core.canaryFallbackCalls, core.canaryTotalCalls),
          },
          jsonRepair: {
            totalEligibleCalls: core.jsonEligibleCalls,
            totalRepairedCalls: core.jsonRepairedCalls,
            totalRateBps: toBps(core.jsonRepairedCalls, core.jsonEligibleCalls),
            l1RateBps: toBps(core.jsonL1Calls, core.jsonEligibleCalls),
            l2RateBps: toBps(core.jsonL2Calls, core.jsonEligibleCalls),
            l3RateBps: toBps(core.jsonL3Calls, core.jsonEligibleCalls),
          },
        },
        capabilityCostBreakdown: agg.capabilities.map((c) => ({
          capabilityFamily: c.capabilityFamily,
          calls: c.calls,
          costMicros: c.costCnyMicros,
          points: c.directPoints + c.aggregatedPoints,
        })),
        modelDistribution: agg.models.slice(0, 6).map((m) => ({
          modelKey: m.modelKey,
          ...nameResolver.resolveRequiredModel(m.modelKey),
          calls: m.calls,
          costMicros: m.costCnyMicros,
          tokens: m.totalTokens,
        })),
        profileRanking: agg.profiles.slice(0, 8).map((p) => {
          const resolvedKey = p.profileKey === 'direct_model' ? DIRECT_MODEL_PROFILE_LABEL : p.profileKey;
          return {
            profileKey: resolvedKey,
            ...nameResolver.resolveOverviewProfile(resolvedKey),
            calls: p.calls,
            costMicros: p.costCnyMicros,
            points: p.points,
            ttftP95Ms: p.ttftP95Ms,
            cacheHitRateBps: toBigIntBps(p.cachedTokens, p.inputTokens),
            routingMode: p.routingMode,
          };
        }),
        trend: agg.trend,
        activeCanaryProfiles,
      };
    },

    /** 955 FR-06：按策略与档位并排对比主链 vs 灰度核心体验与成本指标 */
    async getCanaryCompare(input: {
      readonly profileKey: string;
      readonly tier: 'fixed' | 'fast' | 'pro';
      readonly window: '24h' | '7d' | '30d';
      readonly trafficSource: 'all' | 'merchant' | 'platform';
    }) {
      const hours = input.window === '24h' ? 24 : input.window === '7d' ? 168 : 720;
      const windowSince = new Date(Date.now() - hours * 60 * 60 * 1000);

      const profile = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelRoutingProfileRepository.findByProfileKeyPlatform(tx, input.profileKey),
      );
      if (!profile) throw AppError.notFound(`路由策略 ${input.profileKey} 不存在`);

      const c = profile.canaryConfigJson;
      const startedAtDate = c?.startedAt ? new Date(c.startedAt) : null;
      const effectiveSince =
        startedAtDate && !Number.isNaN(startedAtDate.getTime()) && startedAtDate > windowSince
          ? startedAtDate
          : windowSince;

      const [rows, nameResolver] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) =>
          modelInvocationAnalyticsRepository.getCanaryComparePlatform(tx, {
            profileKey: input.profileKey,
            tier: input.tier,
            since: effectiveSince,
            trafficSource: input.trafficSource,
          }),
        ),
        loadReadableNameResolver(deps.db, { needModels: true }),
      ]);

      const primaryRow = rows.find((r) => r.trafficLane === 'primary');
      const canaryRow = rows.find((r) => r.trafficLane === 'canary');
      const primaryStats = toCanaryLaneStats(primaryRow);
      const canaryStats = toCanaryLaneStats(canaryRow);

      const primaryModelKey =
        input.tier === 'fixed'
          ? (profile.fixedChainJson[0] ?? null)
          : input.tier === 'fast'
            ? (profile.fastChainJson[0] ?? null)
            : (profile.proChainJson[0] ?? null);
      const canaryModelKey =
        input.tier === 'fixed'
          ? (c?.fixedModelKey ?? null)
          : input.tier === 'fast'
            ? (c?.fastModelKey ?? null)
            : (c?.proModelKey ?? null);

      const ruleParts: string[] = [];
      if (c?.percent && c.percent > 0) ruleParts.push(`${c.percent}% 流量`);
      if (c?.whitelistTenantIds.length) ruleParts.push(`${c.whitelistTenantIds.length} 家测试商家`);

      const fallbackRateBps = toBps(canaryStats.fallbackCalls, canaryStats.calls) ?? 0;

      return {
        profileKey: profile.profileKey,
        profileDisplayName: profile.displayName,
        routingMode: profile.routingMode,
        tier: input.tier,
        startedAt: c?.startedAt ?? null,
        ruleSummary: ruleParts.length > 0 ? ruleParts.join(' + ') : '未启用分流',
        primaryModel: primaryModelKey
          ? { modelKey: primaryModelKey, ...nameResolver.resolveRequiredModel(primaryModelKey) }
          : null,
        canaryModel: canaryModelKey
          ? { modelKey: canaryModelKey, ...nameResolver.resolveRequiredModel(canaryModelKey) }
          : null,
        primary: primaryStats,
        canary: canaryStats,
        lowSampleWarning: canaryStats.calls < 50,
        highFallbackWarning: fallbackRateBps > 500,
      };
    },

    /** 955 FR-06 / BR-04：Canary 一键全量切主（灰度置首、原主顺延第一备选、关闭该档灰度、审计与缓存失效） */
    async promoteCanary(
      ctx: TenantContext,
      input: { readonly profileKey: string; readonly tier: 'fixed' | 'fast' | 'pro' },
    ) {
      const result = await withPlatformAdminTransaction(deps.db, async (tx) => {
        await modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx);
        const allProviders = await modelProviderRepository.listPlatform(tx);
        const allAssets = await modelAssetRepository.listPlatform(tx);
        const allProfiles = await modelRoutingProfileRepository.listPlatform(tx);
        const profile = allProfiles.find((p) => p.profileKey === input.profileKey);
        if (!profile) throw AppError.notFound('路由策略不存在');

        const canary = profile.canaryConfigJson;
        const fieldKey =
          input.tier === 'fixed'
            ? 'fixedModelKey'
            : input.tier === 'fast'
              ? 'fastModelKey'
              : 'proModelKey';
        const canaryModelKey = canary?.enabled ? canary[fieldKey] : null;
        if (!canaryModelKey) {
          throw AppError.validation({ tier: ['当前档位未配置启用中的灰度模型'] });
        }

        const promoteChain = (chain: readonly string[], promoted: string): string[] => [
          promoted,
          ...chain.filter((k) => k !== promoted),
        ];

        const nextFixed =
          input.tier === 'fixed' ? promoteChain(profile.fixedChainJson, canaryModelKey) : profile.fixedChainJson;
        const nextFast =
          input.tier === 'fast' ? promoteChain(profile.fastChainJson, canaryModelKey) : profile.fastChainJson;
        const nextPro =
          input.tier === 'pro' ? promoteChain(profile.proChainJson, canaryModelKey) : profile.proChainJson;

        const nextCanary: CanaryConfig = {
          ...canary!,
          [fieldKey]: null,
        };
        const hasRemaining = Boolean(
          nextCanary.fixedModelKey || nextCanary.fastModelKey || nextCanary.proModelKey,
        );
        const finalCanary: CanaryConfig = {
          ...nextCanary,
          enabled: hasRemaining,
          startedAt: hasRemaining ? nextCanary.startedAt : null,
        };

        // 复核 958 策略强一致契约
        const activeProviderIds = new Set(allProviders.filter((p) => p.status === 'ACTIVE').map((p) => p.id));
        const assetRefsByKey = new Map(
          allAssets.map((a) => [
            a.modelKey,
            toPolicyAssetRef(activeProviderIds.has(a.providerId) ? a : { ...a, status: 'DISABLED' }),
          ]),
        );
        const profileRefsByKey = new Map(allProfiles.map((p) => [p.profileKey, toPolicyProfileRef(p)]));
        const candidateRef = {
          ...toPolicyProfileRef(profile),
          fixedChainJson: nextFixed,
          fastChainJson: nextFast,
          proChainJson: nextPro,
          canaryConfigJson: finalCanary,
        };
        profileRefsByKey.set(profile.profileKey, candidateRef);
        const contractRes = evaluateRoutingProfileContract(candidateRef, assetRefsByKey, profileRefsByKey);
        if (!contractRes.valid) {
          throw AppError.of({
            code: 'MODEL_POLICY_CONTRACT_VIOLATION',
            httpStatus: 409,
            message: contractRes.violations.map((v) => v.message).join('；'),
            meta: { violations: contractRes.violations },
          });
        }

        const updated = await modelRoutingProfileRepository.updateByProfileKeyPlatform(tx, profile.profileKey, {
          fixedChainJson: nextFixed,
          fastChainJson: nextFast,
          proChainJson: nextPro,
          canaryConfigJson: finalCanary,
          updatedBy: ctx.userId,
        });

        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: ctx.userId,
          action: 'model_gateway.canary.promote',
          targetType: 'model_routing_profile',
          targetId: profile.id,
          traceId: ctx.traceId,
          clientIp: ctx.clientIp ?? null,
          beforeSnapshot: {
            fixedChainJson: profile.fixedChainJson,
            fastChainJson: profile.fastChainJson,
            proChainJson: profile.proChainJson,
            canaryConfigJson: profile.canaryConfigJson,
          },
          afterSnapshot: {
            tier: input.tier,
            promotedModelKey: canaryModelKey,
            fixedChainJson: nextFixed,
            fastChainJson: nextFast,
            proChainJson: nextPro,
            canaryConfigJson: finalCanary,
          },
        });

        return {
          profileKey: profile.profileKey,
          tier: input.tier,
          promotedModelKey: canaryModelKey,
          canaryConfigJson: updated?.canaryConfigJson ?? finalCanary,
        };
      });

      await deps.configCache.invalidateAllInstances();
      return result;
    },

    /** 955 FR-06 / BR-10：一键停止灰度（关闭灰度配置、写审计快照与刷新缓存） */
    async stopCanary(
      ctx: TenantContext,
      input: { readonly profileKey: string; readonly tier?: 'fixed' | 'fast' | 'pro' },
    ) {
      const result = await withPlatformAdminTransaction(deps.db, async (tx) => {
        await modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx);
        const profile = await modelRoutingProfileRepository.findByProfileKeyPlatform(tx, input.profileKey);
        if (!profile) throw AppError.notFound('路由策略不存在');

        const canary = profile.canaryConfigJson;
        let finalCanary: CanaryConfig | null = null;
        if (canary) {
          if (input.tier) {
            const fieldKey =
              input.tier === 'fixed'
                ? 'fixedModelKey'
                : input.tier === 'fast'
                  ? 'fastModelKey'
                  : 'proModelKey';
            const nextCanary: CanaryConfig = { ...canary, [fieldKey]: null };
            const hasRemaining = Boolean(
              nextCanary.fixedModelKey || nextCanary.fastModelKey || nextCanary.proModelKey,
            );
            finalCanary = {
              ...nextCanary,
              enabled: hasRemaining && canary.enabled,
              startedAt: hasRemaining && canary.enabled ? canary.startedAt : null,
            };
          } else {
            finalCanary = { ...canary, enabled: false, startedAt: null };
          }
        }

        await modelRoutingProfileRepository.updateByProfileKeyPlatform(tx, profile.profileKey, {
          canaryConfigJson: finalCanary,
          updatedBy: ctx.userId,
        });

        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: ctx.userId,
          action: 'model_gateway.canary.stop',
          targetType: 'model_routing_profile',
          targetId: profile.id,
          traceId: ctx.traceId,
          clientIp: ctx.clientIp ?? null,
          beforeSnapshot: { canaryConfigJson: canary },
          afterSnapshot: { tier: input.tier ?? 'all', canaryConfigJson: finalCanary },
        });

        return { profileKey: profile.profileKey, canaryConfigJson: finalCanary };
      });

      await deps.configCache.invalidateAllInstances();
      return result;
    },

    /** 955 FR-08：调用明细分页 + 统一标识检索（traceId/sessionId/turnId）与会话聚合摘要 */
    async listInvocations(filter: {
      readonly page: number;
      readonly pageSize: number;
      readonly window?: '24h' | '7d' | '30d';
      readonly trafficSource?: 'all' | 'merchant' | 'platform';
      readonly profileKey?: string;
      readonly modelKey?: string;
      readonly status?: ModelInvocationStatus;
      readonly traceId?: string;
      readonly keyword?: string;
      readonly trafficLane?: 'all' | 'primary' | 'canary' | 'canary_fallback' | 'jev_fallback';
      readonly tierDecisionSource?: TierDecisionSource;
      readonly capabilityFamily?: string;
      readonly billingMode?: ModelBillingMode;
      readonly parentBizKey?: string;
      readonly parentHoldId?: string;
    }) {
      const hours = filter.window === '24h' ? 24 : filter.window === '7d' ? 168 : filter.window === '30d' ? 720 : null;
      const since = hours ? new Date(Date.now() - hours * 60 * 60 * 1000) : undefined;
      const pageRes = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelInvocationLogRepository.listPlatform(tx, { ...filter, since }),
      );

      // 若 keyword 命中了 sessionId 或 turnId，并行聚合顶部会话/轮次摘要条
      const kw = filter.keyword?.trim();
      let sessionSummary: {
        readonly matchType: 'session' | 'turn';
        readonly matchValue: string;
        readonly totalCalls: number;
        readonly cacheHitRateBps: number | null;
        readonly totalInputTokens: number;
        readonly totalOutputTokens: number;
        readonly totalCostCnyMicros: number;
        readonly totalChargedPoints: number;
      } | null = null;

      if (kw && pageRes.items.length > 0) {
        const matchedSession = pageRes.items.some((r) => r.agentTraceJson?.sessionId === kw);
        const matchedTurn = !matchedSession && pageRes.items.some((r) => r.agentTraceJson?.turnId === kw);
        if (matchedSession || matchedTurn) {
          const matchType = matchedSession ? 'session' : 'turn';
          const agg = await withPlatformAdminTransaction(deps.db, (tx) =>
            modelInvocationAnalyticsRepository.getSessionSummaryPlatform(tx, {
              matchType,
              matchValue: kw,
              since,
              trafficSource: filter.trafficSource,
            }),
          );
          sessionSummary = {
            matchType,
            matchValue: kw,
            totalCalls: agg.totalCalls,
            cacheHitRateBps: toBigIntBps(agg.cachedTokens, agg.totalInputTokens),
            totalInputTokens: Number(agg.totalInputTokens),
            totalOutputTokens: agg.totalOutputTokens,
            totalCostCnyMicros: agg.totalCostCnyMicros,
            totalChargedPoints: agg.totalChargedPoints,
          };
        }
      }

      const nameResolver = await loadReadableNameResolver(deps.db, {
        needModels: true,
        needProfiles: true,
        tenantIds: pageRes.items.map((r) => r.tenantId),
      });
      return {
        total: pageRes.total,
        items: pageRes.items.map((r) => ({
          ...r,
          ...nameResolver.resolveRequiredModel(r.modelKey),
          ...nameResolver.resolveProfile(r.profileKey),
          tenantName: nameResolver.resolveTenant(r.tenantId),
        })),
        sessionSummary,
      };
    },

    /** 955 UI-02：白名单租户远程候选搜索（仅返回非敏感展示字段，最多 20 条） */
    async searchTenantOptions(input: { readonly q?: string; readonly ids?: readonly string[] }) {
      return withPlatformAdminTransaction(deps.db, async (tx) => {
        if (input.ids && input.ids.length > 0) {
          const nameMap = await tenantRepository.findNamesByIdsPlatform(tx, input.ids as TenantId[]);
          return input.ids.map((id) => ({
            tenantId: id,
            tenantName: nameMap.get(id) ?? id,
            status: 'ACTIVE' as const,
          }));
        }
        const paged = await tenantRepository.listPagedFiltered(tx, {
          page: 1,
          pageSize: 20,
          keyword: input.q?.trim() || undefined,
        });
        return paged.items.map((t) => ({
          tenantId: t.id,
          tenantName: t.name,
          status: t.status,
        }));
      });
    },

    async getInvocationDetail(id: ModelInvocationLogId) {
      const row = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelInvocationLogRepository.findByIdPlatform(tx, id),
      );
      if (!row) throw AppError.notFound('调用记录不存在');
      const nameResolver = await loadReadableNameResolver(deps.db, {
        needModels: true,
        needProfiles: true,
        tenantIds: [row.tenantId],
      });
      return {
        ...row,
        ...nameResolver.resolveRequiredModel(row.modelKey),
        ...nameResolver.resolveProfile(row.profileKey),
        tenantName: nameResolver.resolveTenant(row.tenantId),
      };
    },

    async listAsyncJobs(filter: {
      readonly page: number;
      readonly pageSize: number;
      readonly status?: ModelAsyncJobStatus;
      readonly activeOnly?: boolean;
      readonly capabilityFamily?: ModelAsyncCapabilityFamily;
      readonly tenantId?: string;
      readonly jobId?: string;
    }) {
      const { items, total } = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAsyncJobRepository.listPagePlatform(tx, filter),
      );
      const snapshots = items.map(toAsyncJobSnapshot);
      const nameResolver = await loadReadableNameResolver(deps.db, {
        needModels: true,
        needProfiles: true,
        tenantIds: snapshots.map((s) => s.tenantId),
      });
      return {
        items: snapshots.map((s) => ({
          ...s,
          ...nameResolver.resolveModel(s.modelKey),
          ...nameResolver.resolveProfile(s.profileKey),
          tenantName: nameResolver.resolveTenant(s.tenantId),
        })),
        total,
      };
    },

    async getAsyncJobDetail(ctx: TenantContext, jobId: ModelAsyncJobId) {
      const row = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAsyncJobRepository.findByIdPlatform(tx, jobId),
      );
      if (!row) {
        throw AppError.of({ code: 'MODEL_ASYNC_JOB_NOT_FOUND', httpStatus: 404, message: '异步模型作业不存在' });
      }
      const snapshot = toAsyncJobSnapshot(row);
      const [previewFiles, nameResolver] = await Promise.all([
        Promise.all(
          snapshot.outputFiles.map(async (f) => {
            if (!deps.fileQueryPort) return { ...f, previewUrl: null as string | null };
            try {
              const signed = await deps.fileQueryPort.getSignedReadUrlPlatform({fileId:f.fileId as FileId,actorUserId:ctx.userId,traceId:ctx.traceId,clientIp:ctx.clientIp ?? null,ttlSeconds:300});
              return { ...f, previewUrl: signed.url };
            } catch {
              return { ...f, previewUrl: null as string | null };
            }
          }),
        ),
        loadReadableNameResolver(deps.db, {
          needModels: true,
          needProfiles: true,
          tenantIds: [snapshot.tenantId],
        }),
      ]);
      if (previewFiles.some((f) => f.previewUrl !== null)) {
        await writeAudit(ctx, 'model_gateway.async_job.preview', 'model_async_job', row.id, {
          targetTenantId: row.tenantId,
          fileCount: previewFiles.length,
        });
      }
      return {
        ...snapshot,
        ...nameResolver.resolveModel(snapshot.modelKey),
        ...nameResolver.resolveProfile(snapshot.profileKey),
        tenantName: nameResolver.resolveTenant(snapshot.tenantId),
        outputFiles: previewFiles,
      };
    },

    async retryAsyncJob(ctx: TenantContext, jobId: ModelAsyncJobId) {
      const handle = await deps.runtimeClient.asyncOps.retryJobPlatform(jobId, {
        userId: ctx.userId,
        traceId: ctx.traceId,
      });
      await writeAudit(ctx, 'model_gateway.async_job.retry', 'model_async_job', jobId, {
        newJobId: handle.jobId,
      });
      return handle;
    },

    async releaseAsyncJobHold(ctx: TenantContext, jobId: ModelAsyncJobId, reason?: string) {
      const updated = await deps.runtimeClient.asyncOps.releaseStuckHoldPlatform(jobId, {
        userId: ctx.userId,
        traceId: ctx.traceId,
        reason,
      });
      await writeAudit(ctx, 'model_gateway.async_job.release_hold', 'model_async_job', jobId, {
        targetTenantId: updated.tenantId,
        holdId: updated.holdId,
        reason: reason ?? '管理员人工释放预扣',
      });
      return updated;
    },

    /** 937：平台管理员对 UNKNOWN / 迟到成功异步作业的三态带证据裁决，并自动联动 952 recovery_cases 发起 REQUEST_REVIEW */
    async resolveUnknownAsyncJob(
      ctx: TenantContext,
      jobId: ModelAsyncJobId,
      command: ResolveUnknownDispatchCommand,
    ) {
      const before = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAsyncJobRepository.findByIdPlatform(tx, jobId),
      );
      const updated = await deps.runtimeClient.asyncOps.resolveUnknownDispatchPlatform(
        jobId,
        { userId: ctx.userId, traceId: ctx.traceId },
        command,
      );
      const targetTenantId = updated.tenantId as TenantId;

      // 自动对关联 OPEN/ASSIGNED 的 952 异常案件发起 REQUEST_REVIEW（并发 ASSIGN 冲突受控降级，保证主裁决审计必落盘）
      const requestedReviewCaseIds: string[] = [];
      const failedReviewCaseIds: string[] = [];
      try {
        await withTenantTransaction(deps.db, targetTenantId, async (tx) => {
          const openCases = await recoveryRepository.listOpenByObjectAndKinds(tx, targetTenantId, jobId, [
            'MODEL_ASYNC_DISPATCH_UNKNOWN',
            'MODEL_ASYNC_LATE_SUCCESS',
          ]);
          for (const row of openCases) {
            try {
              await recoveryRepository.command(
                tx,
                targetTenantId,
                {
                  tenantId: targetTenantId,
                  caseId: row.id,
                  round: row.round,
                  revision: row.revision,
                  action: 'REQUEST_REVIEW',
                  evidenceRef: command.evidenceRef,
                  idempotencyKey: `resolve:${jobId}:${command.action}:${command.evidenceRef}`,
                },
                ctx.userId,
              );
              requestedReviewCaseIds.push(row.id);
            } catch {
              failedReviewCaseIds.push(row.id);
            }
          }
        });
      } catch {
        // 联动案件异常不回滚已生效的裁决，审计日志记录状态供后续人工/巡检复核
      }

      await writeAudit(ctx, 'model_gateway.async_job.resolve_unknown', 'model_async_job', jobId, {
        targetTenantId,
        action: command.action,
        evidenceRef: command.evidenceRef,
        reason: command.reason,
        beforeSnapshot: before ? { status: before.status, vendorTaskId: before.vendorTaskId, phase: before.dispatchState?.phase ?? null } : null,
        afterSnapshot: { status: updated.status, vendorTaskId: updated.vendorTaskId, requestedReviewCaseIds, failedReviewCaseIds },
      });
      return updated;
    },
  };
}
