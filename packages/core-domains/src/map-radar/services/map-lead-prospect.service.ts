import {
  AppError,
  RedisKeys,
  computeGeoDistanceMeters,
  type BatchImportMapLeadsBody,
  type BatchImportMapLeadsResultDto,
  type MapLeadRadarCardProps,
  type MapProspectBatchDetailDto,
  type MapProspectItem,
  type MapSearchBatchId,
  type PlanCode,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import { getMapRadarPlanEntitlements } from '@lingshu/billing';
import {
  mapRadarRepository,
  withTenantTransaction,
  type LingShuDb,
  type MapProspectBatchRow,
} from '@lingshu/db';
import { createRedisLock, type RedisHandle } from '@lingshu/redis';

type RedisLike = RedisHandle['client'];
import type { LeadDedupePort, LeadIngestPort } from '../../lead/ports.js';
import { buildMapGridCacheKey, resolveMapRadiusBucket } from '../domain/grid-cache-key.js';
import { cleanProspectPois, normalizeBrandRoot } from '../domain/lead-cleaner.js';
import { assertMapStoreAccess } from '../domain/store-access.js';
import type {
  MapAiGeneratorPort,
  MapBusinessProfilePort,
  MapCardStateSyncPort,
  MapCompliancePort,
  MapCreditPrecheckPort,
  MapEntitlementPort,
  MapGridCachePort,
  MapProviderPort,
  NormalizedPoiRecord,
} from '../ports.js';

const MAP_PROSPECT_MIN_POINTS = 10;
const DEFAULT_GRID_CACHE_TTL_SECONDS = 86_400;
const CARD_INLINE_MAX_ITEMS = 20;
const CARD_SCRIPT_PREVIEW_MAX_LEN = 200;

export interface MapLeadProspectServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisLike;
  readonly mapProvider: MapProviderPort;
  readonly gridCache: MapGridCachePort;
  readonly entitlementPort: MapEntitlementPort;
  readonly creditPrecheck: MapCreditPrecheckPort;
  readonly leadDedupePort: LeadDedupePort;
  readonly leadIngestPort: LeadIngestPort;
  readonly compliancePort: MapCompliancePort;
  readonly aiGenerator?: MapAiGeneratorPort;
  readonly businessProfilePort: MapBusinessProfilePort;
  readonly cardStateSyncPort?: MapCardStateSyncPort;
  readonly gridCacheTtlSeconds?: number;
  readonly logger?: {
    info(obj: Record<string, unknown>, msg: string): void;
    warn(obj: Record<string, unknown>, msg: string): void;
    error(obj: Record<string, unknown>, msg: string): void;
  };
}

export interface MapProspectSearchInput {
  readonly city?: string;
  readonly district?: string;
  readonly industryKeyword?: string;
  readonly radiusMeters?: number;
  readonly includeChains?: boolean;
  readonly includeNoPhone?: boolean;
  readonly storeId?: StoreId | null;
}

export type MapProspectSearchResult =
  | {
      readonly kind: 'EMPTY';
      readonly quotaConsumed: false;
      readonly message: string;
      readonly stats: {
        readonly totalRaw: number;
        readonly chainFiltered: number;
        readonly existingFiltered: number;
        readonly noPhoneCount: number;
      };
    }
  | {
      readonly kind: 'READY';
      readonly quotaConsumed: true;
      readonly batchId: MapSearchBatchId;
      readonly cardProps: MapLeadRadarCardProps;
    };

function formatShanghaiYearMonth(now: Date): string {
  const cst = new Date(now.getTime() + 8 * 60 * 60_000);
  const y = cst.getUTCFullYear();
  const m = String(cst.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function formatBatchTag(district: string, radiusMeters: number, keyword: string, now: Date): string {
  const cst = new Date(now.getTime() + 8 * 60 * 60_000);
  const mm = String(cst.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(cst.getUTCDate()).padStart(2, '0');
  const km = radiusMeters >= 1000 ? `${Math.round((radiusMeters / 1000) * 10) / 10}km` : `${radiusMeters}m`;
  return `${mm}/${dd} ${district}${km}${keyword}扫街`.slice(0, 120);
}

function buildFallbackScripts(name: string, district: string, noPublicPhone: boolean) {
  const callScript = noPublicPhone
    ? `顺路到店拜访${name}，可先与前台交换名片并了解近期客流与合作需求。`
    : `您好，这边也在${district}周边服务本地商户，看到贵店口碑很好，想简短沟通下合作方案。`;
  const visitScript = `您好，路过${district}看到${name}环境不错，带了一份周边同行合作参考资料，方便留给负责人看一眼吗？`;
  return { callScript, visitScript };
}

function truncatePreview(text: string): string {
  return text.length > CARD_SCRIPT_PREVIEW_MAX_LEN
    ? `${text.slice(0, CARD_SCRIPT_PREVIEW_MAX_LEN - 1)}…`
    : text;
}

function assertBatchStoreAccess(ctx: TenantContext, batchStoreId: string | null): void {
  assertMapStoreAccess(ctx, batchStoreId);
}

function buildCardProps(
  batch: MapProspectBatchRow,
  planCode: PlanCode,
  unlockedCount: number,
): MapLeadRadarCardProps {
  const isTrialPlan = planCode === 'TRIAL';
  const allItems = batch.itemsJson ?? [];
  const lockedCount = Math.max(0, allItems.length - unlockedCount);
  const previewItems = allItems.slice(0, CARD_INLINE_MAX_ITEMS).map((item, idx) => {
    const locked = isTrialPlan && idx >= unlockedCount;
    return {
      poiFingerprint: item.poiFingerprint,
      name: locked ? `${item.name.slice(0, 2)}***` : item.name,
      address: locked ? `${item.district || batch.districtLabel}（升级后查看完整地址）` : item.address,
      distanceMeters: item.distanceMeters,
      publicPhone: locked ? null : item.publicPhone,
      noPublicPhone: item.noPublicPhone,
      isSuspectedChain: item.isSuspectedChain,
      rating: item.rating,
      callScriptPreview: locked ? '升级后解锁专属电联破冰话术' : truncatePreview(item.callScript),
      visitScriptPreview: locked ? '升级后解锁专属到店破冰话术' : truncatePreview(item.visitScript),
      locked,
    };
  });

  return {
    batchId: batch.id as MapSearchBatchId,
    city: batch.city,
    districtLabel: batch.districtLabel,
    industryKeyword: batch.industryKeyword,
    radiusMeters: batch.radiusMeters,
    batchTag: batch.batchTag,
    totalCount: allItems.length,
    stats: {
      totalRaw: batch.statsJson.totalRaw,
      chainFiltered: batch.statsJson.chainFiltered,
      existingFiltered: batch.statsJson.existingFiltered,
      noPhoneCount: batch.statsJson.noPhoneCount,
    },
    items: previewItems,
    isTrialPlan,
    lockedCount,
    importedPoiKeys: batch.importedPoiKeysJson ?? [],
  };
}

export function createMapLeadProspectService(deps: MapLeadProspectServiceDeps) {
  const cacheTtlSeconds = deps.gridCacheTtlSeconds ?? DEFAULT_GRID_CACHE_TTL_SECONDS;

  async function fetchPoisWithGridCache(query: {
    readonly city: string;
    readonly centerLat: number;
    readonly centerLng: number;
    readonly radiusMeters: number;
    readonly keyword: string;
    readonly limit: number;
  }): Promise<{ readonly rawPois: readonly NormalizedPoiRecord[]; readonly cacheHit: boolean }> {
    const radiusBucket = resolveMapRadiusBucket(query.radiusMeters);
    const cacheKey = buildMapGridCacheKey({
      providerGroup: deps.mapProvider.providerCode,
      city: query.city,
      centerLat: query.centerLat,
      centerLng: query.centerLng,
      radiusMeters: query.radiusMeters,
      industryKeyword: query.keyword,
    });

    const cached = await deps.gridCache.get(cacheKey);
    if (cached) {
      const filtered = cached.filter(
        (p) =>
          computeGeoDistanceMeters(
            { lat: query.centerLat, lng: query.centerLng },
            { lat: p.lat, lng: p.lng },
          ) <= query.radiusMeters,
      );
      return { rawPois: filtered, cacheHit: true };
    }

    const fetched = await deps.mapProvider.searchAround({
      city: query.city,
      lat: query.centerLat,
      lng: query.centerLng,
      radiusMeters: radiusBucket,
      keyword: query.keyword,
      limit: Math.max(query.limit, 50),
    });

    if (fetched.length > 0) {
      await deps.gridCache.set(cacheKey, fetched, cacheTtlSeconds).catch((err) => {
        deps.logger?.warn({ err, cacheKey }, 'map.grid_cache.write_failed');
      });
    }

    const filtered = fetched.filter(
      (p) =>
        computeGeoDistanceMeters(
          { lat: query.centerLat, lng: query.centerLng },
          { lat: p.lat, lng: p.lng },
        ) <= query.radiusMeters,
    );
    return { rawPois: filtered, cacheHit: false };
  }

  return {
    /** B2B 官方地图找客主链路（最前置积分预检 + reserved_count 原子预占 + 零白扣） */
    async searchProspects(
      ctx: TenantContext,
      input: MapProspectSearchInput,
    ): Promise<MapProspectSearchResult> {
      // 多门店属地越权校验（最前置，未授权直接 403 且不碰配额）
      assertMapStoreAccess(ctx, input.storeId);
      const requestedStore = input.storeId
        ? await deps.businessProfilePort.getStoreInfo(ctx.tenantId, input.storeId)
        : null;
      if (input.storeId && !requestedStore) {
        throw AppError.of({
          code: 'RESOURCE_NOT_FOUND',
          httpStatus: 404,
          message: '目标门店不存在或不属于当前企业',
        });
      }

      const planCode = await deps.entitlementPort.getActivePlanCode(ctx.tenantId);
      const entitlements = getMapRadarPlanEntitlements(planCode);
      const periodKey = planCode === 'TRIAL' ? 'TRIAL_LIFETIME' : formatShanghaiYearMonth(new Date());

      // 1. 逾额预校验最前置：积分余额只读快筛
      await deps.creditPrecheck.assertSufficientPoints(ctx.tenantId, MAP_PROSPECT_MIN_POINTS);

      // 2. 配额账本行锁原子预占 1 次（封死同租户并发穿透）
      const reserved = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const ledger = await mapRadarRepository.lockOrCreateQuotaLedger(tx, ctx.tenantId, periodKey);
        const effectiveLimit = ledger.customLimitOverride ?? entitlements.monthlySearchLimit;
        if (ledger.usedCount + ledger.reservedCount >= effectiveLimit) {
          return false;
        }
        await mapRadarRepository.reserveQuota(tx, ctx.tenantId, periodKey, 1);
        return true;
      });

      if (!reserved) {
        throw AppError.of({
          code: 'MAP_QUOTA_EXHAUSTED',
          httpStatus: 403,
          message:
            planCode === 'TRIAL'
              ? '体验版 2 次免费商圈首探已用完，升级套餐后解锁每月高频地图拓客'
              : '本月地图检索配额已用完，升级套餐可获取更高月度配额',
        });
      }

      let committed = false;
      try {
        const profile = await deps.businessProfilePort.getTenantProfileSummary(ctx.tenantId);
        const store = await deps.businessProfilePort.getStoreInfo(ctx.tenantId, input.storeId ?? ctx.storeId);
        const city = input.city?.trim() || store?.city || profile.defaultCity || '北京';
        const districtLabel = input.district?.trim() || profile.defaultDistrict || store?.name || city;
        const industryKeyword = input.industryKeyword?.trim() || profile.industry || '实体门店';
        const radiusMeters = Math.min(5000, Math.max(500, input.radiusMeters ?? 3000));

        // 解析中心点坐标（优先 geocode 指定商圈，次选门店坐标）
        let centerLat = store?.latitude ?? null;
        let centerLng = store?.longitude ?? null;
        if (input.district?.trim() || centerLat === null || centerLng === null) {
          const geocoded = await deps.mapProvider
            .geocode({ address: `${city}${districtLabel}`, city })
            .catch(() => {
              throw AppError.of({
                code: 'MAP_PROVIDER_UNAVAILABLE',
                httpStatus: 503,
                message: '地图服务暂时不可用，本次未消耗配额与积分，请稍后重试',
              });
            });
          if (geocoded) {
            centerLat = geocoded.lat;
            centerLng = geocoded.lng;
          }
        }
        const resolvedLat = centerLat ?? 39.9342;
        const resolvedLng = centerLng ?? 116.4551;

        let rawPois: readonly NormalizedPoiRecord[];
        let cacheHit: boolean;
        try {
          const fetched = await fetchPoisWithGridCache({
            city,
            centerLat: resolvedLat,
            centerLng: resolvedLng,
            radiusMeters,
            keyword: industryKeyword,
            limit: entitlements.maxB2bResultCount,
          });
          rawPois = fetched.rawPois;
          cacheHit = fetched.cacheHit;
        } catch {
          throw AppError.of({
            code: 'MAP_PROVIDER_UNAVAILABLE',
            httpStatus: 503,
            message: '地图服务暂时不可用，本次未消耗配额与积分，请稍后重试',
          });
        }

        // 3. 944 域内加密安全批量防撞单（不扫全表、不解密密文）
        const dedupeMatches = await deps.leadDedupePort.findExistingMatches(ctx, {
          phones: rawPois.map((p) => p.publicPhone).filter((p): p is string => Boolean(p)),
          normalizedCustomerNames: rawPois.map((p) => normalizeBrandRoot(p.name)),
        });

        const cleaned = cleanProspectPois({
          rawPois,
          dedupeMatches,
          includeChains: input.includeChains ?? false,
          includeNoPhone: input.includeNoPhone ?? true,
          maxItems: entitlements.maxB2bResultCount,
        });

        if (cleaned.candidates.length === 0) {
          return {
            kind: 'EMPTY',
            quotaConsumed: false,
            message: '当前范围内未找到符合条件的新商户（已自动剔除强连锁与线索池老客），本次未消耗配额，建议扩大半径至 5 公里重试',
            stats: cleaned.stats,
          };
        }

        // 4. 批量生成电联/到店双破冰话术 + 980 合规闸门复检
        const scriptMap = deps.aiGenerator
          ? await deps.aiGenerator
              .generateProspectScripts(ctx, {
                businessSummary: profile.businessSummary,
                targets: cleaned.candidates.slice(0, 15).map((c) => ({
                  poiFingerprint: c.poiFingerprint,
                  name: c.poi.name,
                  district: c.poi.district || districtLabel,
                  category: c.poi.category || industryKeyword,
                  noPublicPhone: c.noPublicPhone,
                })),
              })
              .catch(() => new Map<string, { readonly callScript: string; readonly visitScript: string }>())
          : new Map<string, { readonly callScript: string; readonly visitScript: string }>();

        const enrichedItems: MapProspectItem[] = [];
        for (const c of cleaned.candidates) {
          const fallback = buildFallbackScripts(c.poi.name, c.poi.district || districtLabel, c.noPublicPhone);
          const aiScripts = scriptMap.get(c.poiFingerprint);
          const rawCall = aiScripts?.callScript || fallback.callScript;
          const rawVisit = aiScripts?.visitScript || fallback.visitScript;
          const [callCheck, visitCheck] = await Promise.all([
            deps.compliancePort.checkText(ctx, rawCall),
            deps.compliancePort.checkText(ctx, rawVisit),
          ]);
          const distanceMeters = computeGeoDistanceMeters(
            { lat: resolvedLat, lng: resolvedLng },
            { lat: c.poi.lat, lng: c.poi.lng },
          );
          enrichedItems.push({
            poiFingerprint: c.poiFingerprint,
            providerPoiId: c.poi.providerPoiId,
            name: c.poi.name,
            city: c.poi.city || city,
            district: c.poi.district || districtLabel,
            address: c.poi.address,
            lat: c.poi.lat,
            lng: c.poi.lng,
            distanceMeters,
            publicPhone: c.poi.publicPhone,
            noPublicPhone: c.noPublicPhone,
            isSuspectedChain: c.isSuspectedChain,
            rating: c.poi.rating,
            category: c.poi.category || industryKeyword,
            callScript: callCheck.passed ? rawCall : (callCheck.sanitizedText ?? fallback.callScript),
            visitScript: visitCheck.passed ? rawVisit : (visitCheck.sanitizedText ?? fallback.visitScript),
          });
        }

        const unlockedCount = Math.min(enrichedItems.length, entitlements.maxB2bUnlockedCount);
        const lockedCount = Math.max(0, enrichedItems.length - unlockedCount);
        const batchTag = formatBatchTag(districtLabel, radiusMeters, industryKeyword, new Date());

        // 5. 单事务原子提交配额 + 落盘批次快照
        const batch = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          await mapRadarRepository.commitReservedQuota(tx, ctx.tenantId, periodKey, 1);
          return mapRadarRepository.createProspectBatch(tx, ctx.tenantId, {
            storeId: (input.storeId ?? store?.id ?? ctx.storeId ?? null) as StoreId | null,
            createdByUserId: ctx.userId,
            city,
            districtLabel,
            industryKeyword,
            radiusMeters,
            centerLat: resolvedLat,
            centerLng: resolvedLng,
            providerCode: deps.mapProvider.providerCode,
            cacheHit,
            batchTag,
            stats: {
              ...cleaned.stats,
              unlockedCount,
              lockedCount,
            },
            items: enrichedItems,
          });
        });
        committed = true;

        return {
          kind: 'READY',
          quotaConsumed: true,
          batchId: batch.id as MapSearchBatchId,
          cardProps: buildCardProps(batch, planCode, unlockedCount),
        };
      } finally {
        if (!committed) {
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            mapRadarRepository.releaseReservedQuota(tx, ctx.tenantId, periodKey, 1),
          ).catch((releaseErr) => {
            deps.logger?.error(
              { err: releaseErr, tenantId: ctx.tenantId, periodKey },
              'map.quota.release_failed',
            );
          });
        }
      }
    },

    /** 查询扫街批次完整详情（供 MapRoutePlannerModal 按需加载全量 ≤50 家与完整话术） */
    async getBatchDetail(
      ctx: TenantContext,
      batchId: MapSearchBatchId,
    ): Promise<MapProspectBatchDetailDto> {
      const planCode = await deps.entitlementPort.getActivePlanCode(ctx.tenantId);
      const entitlements = getMapRadarPlanEntitlements(planCode);
      const isTrialPlan = planCode === 'TRIAL';

      const batch = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        mapRadarRepository.findProspectBatchById(tx, ctx.tenantId, batchId),
      );
      if (!batch) {
        throw AppError.of({ code: 'MAP_BATCH_NOT_FOUND', httpStatus: 404, message: '地图找客批次不存在' });
      }
      assertBatchStoreAccess(ctx, batch.storeId);

      const items = (batch.itemsJson ?? []).map((item, idx) => {
        const locked = isTrialPlan && idx >= entitlements.maxB2bUnlockedCount;
        if (!locked) return { ...item, locked: false };
        return {
          ...item,
          name: `${item.name.slice(0, 2)}***`,
          address: `${item.district || batch.districtLabel}（升级后查看完整地址）`,
          publicPhone: null,
          callScript: '升级后解锁专属电联破冰话术',
          visitScript: '升级后解锁专属到店破冰话术',
          locked: true,
        };
      });

      return {
        batchId: batch.id as MapSearchBatchId,
        storeId: (batch.storeId as StoreId | null) ?? null,
        city: batch.city,
        districtLabel: batch.districtLabel,
        industryKeyword: batch.industryKeyword,
        radiusMeters: batch.radiusMeters,
        centerLat: batch.centerLat,
        centerLng: batch.centerLng,
        providerCode: batch.providerCode,
        cacheHit: batch.cacheHit,
        batchTag: batch.batchTag,
        isTrialPlan,
        stats: batch.statsJson,
        items,
        importedPoiKeys: batch.importedPoiKeysJson ?? [],
        importedAt: batch.importedAt?.toISOString() ?? null,
        createdAt: batch.createdAt.toISOString(),
      };
    },

    /** 一键幂等批量入 944 线索池，并同步 card/state_updated 防刷新复活 */
    async batchImportLeads(
      ctx: TenantContext,
      batchId: MapSearchBatchId,
      body: BatchImportMapLeadsBody,
    ): Promise<BatchImportMapLeadsResultDto> {
      const planCode = await deps.entitlementPort.getActivePlanCode(ctx.tenantId);
      const entitlements = getMapRadarPlanEntitlements(planCode);
      if (!entitlements.allowBatchImportLeads) {
        throw AppError.of({
          code: 'MAP_TRIAL_IMPORT_LOCKED',
          httpStatus: 403,
          message: '面试体验版不支持批量导入线索池，升级轻量获客组及以上套餐后即可一键入池跟进',
        });
      }

      const lock = createRedisLock(deps.redis);
      return lock.withLock(
        {
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: `map:import:${batchId}` },
          ttlMs: 15_000,
          conflictMessage: '当前批次正在导入线索池，请稍候',
        },
        async () => {
        const batch = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          mapRadarRepository.findProspectBatchById(tx, ctx.tenantId, batchId),
        );
        if (!batch) {
          throw AppError.of({ code: 'MAP_BATCH_NOT_FOUND', httpStatus: 404, message: '地图找客批次不存在' });
        }
        assertBatchStoreAccess(ctx, batch.storeId);

        const targetStoreId = (body.storeId ?? batch.storeId ?? ctx.storeId ?? null) as StoreId | null;
        if (targetStoreId) {
          assertBatchStoreAccess(ctx, targetStoreId);
        }

        const itemMap = new Map(batch.itemsJson.map((item) => [item.poiFingerprint, item]));
        const existingKeys = new Set(batch.importedPoiKeysJson ?? []);
        let importedCount = 0;
        let skippedDuplicateCount = 0;

        for (const fp of body.poiFingerprints) {
          const item = itemMap.get(fp);
          if (!item) continue;
          if (existingKeys.has(fp)) {
            skippedDuplicateCount += 1;
            continue;
          }
          const ingestRes = await deps.leadIngestPort.ingestLead(ctx, {
            idempotencyKey: `map_import:${ctx.tenantId}:${fp}`,
            storeId: targetStoreId,
            customerName: item.name,
            phone: item.publicPhone,
            contactNote: item.noPublicPhone
              ? '暂无公开电话 · 适合顺路登门'
              : `${item.district || batch.districtLabel} · ${item.address}`,
            sourceChannel: 'MAP_PROSPECT',
            sourceObjectType: 'MAP_BATCH',
            sourceObjectId: batchId,
            sourceObjectName: batch.batchTag,
            intentTag: `${batch.industryKeyword}潜在客户`,
            intentLevel: item.noPublicPhone ? 'C' : 'B',
            autoHandoff: false,
            metadata: {
              districtLabel: item.district || batch.districtLabel,
              distanceMeters: item.distanceMeters,
              lat: item.lat,
              lng: item.lng,
              noPublicPhone: item.noPublicPhone,
              callScript: item.callScript,
              visitScript: item.visitScript,
            },
          });
          if (ingestRes.isIdempotentReplay || ingestRes.isMerged) {
            skippedDuplicateCount += 1;
          } else {
            importedCount += 1;
          }
          existingKeys.add(fp);
        }

        const nextImportedKeys = Array.from(existingKeys);
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          mapRadarRepository.updateBatchImportedPoiKeys(tx, ctx.tenantId, batchId, nextImportedKeys),
        );

        if (body.sourceSessionId && deps.cardStateSyncPort) {
          await deps.cardStateSyncPort.publishLeadRadarImported(ctx, {
            sessionId: body.sourceSessionId,
            batchId,
            importedPoiKeys: nextImportedKeys,
          });
        }

        return {
          importedCount,
          skippedDuplicateCount,
          importedPoiKeys: nextImportedKeys,
          batchTag: batch.batchTag,
        };
      },
      );
    },
  };
}
