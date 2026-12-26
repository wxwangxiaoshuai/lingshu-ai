import {
  AppError,
  computeGeoDistanceMeters,
  type MapCompetitorRadarItem,
  type MapDesktopEnhancementStatus,
  type MapOwnPoiItem,
  type MapOwnPoiPlatform,
  type MapPoiCompetitorRadarCardProps,
  type MapPoiRadarSnapshotDto,
  type MapPoiRadarSnapshotId,
  type MapRadarTriggerSource,
  type PoiReviewsScanResult,
  type SessionId,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import { getMapRadarPlanEntitlements } from '@lingshu/billing';
import {
  geoRepository,
  mapRadarRepository,
  withTenantTransaction,
  type GeoPoiAuditRow,
  type LingShuDb,
  type MapPoiRadarSnapshotRow,
} from '@lingshu/db';
import { buildPoiFingerprint, normalizeBrandRoot } from '../domain/lead-cleaner.js';
import { computePoiHealthScore, evaluateOwnPoiOnPlatform } from '../domain/poi-diff.js';
import { assertMapStoreAccess } from '../domain/store-access.js';
import type {
  MapAiGeneratorPort,
  MapBusinessProfilePort,
  MapCardStateSyncPort,
  MapCompliancePort,
  MapCreditPrecheckPort,
  MapDesktopPoiScanPort,
  MapEntitlementPort,
  MapOpenWebSnippetPort,
  MapProviderPort,
  NormalizedPoiRecord,
} from '../ports.js';

const MAP_RADAR_MIN_POINTS = 10;

export interface MapPoiRadarServiceDeps {
  readonly db: LingShuDb;
  readonly mapProvider: MapProviderPort;
  readonly entitlementPort: MapEntitlementPort;
  readonly creditPrecheck: MapCreditPrecheckPort;
  readonly compliancePort: MapCompliancePort;
  readonly businessProfilePort: MapBusinessProfilePort;
  readonly aiGenerator?: MapAiGeneratorPort;
  readonly openWebSnippetPort?: MapOpenWebSnippetPort;
  readonly desktopPoiScanPort?: MapDesktopPoiScanPort;
  readonly cardStateSyncPort?: MapCardStateSyncPort;
  readonly logger?: {
    info(obj: Record<string, unknown>, msg: string): void;
    warn(obj: Record<string, unknown>, msg: string): void;
    error(obj: Record<string, unknown>, msg: string): void;
  };
}

export interface RunStorePoiRadarInput {
  readonly storeId?: StoreId | null;
  readonly storeName?: string;
  readonly address?: string;
  readonly radiusMeters?: 3000 | 5000;
  readonly triggerSource: MapRadarTriggerSource;
  readonly sourceSessionId?: SessionId | null;
  readonly sourceSurfaceId?: string | null;
}

export type RunStorePoiRadarResult =
  | {
      readonly kind: 'NEEDS_STORE_ADDRESS';
      readonly quotaConsumed: false;
      readonly message: string;
    }
  | {
      readonly kind: 'READY';
      readonly quotaConsumed: true;
      readonly audits: readonly GeoPoiAuditRow[];
      readonly snapshot: MapPoiRadarSnapshotDto;
      readonly cardProps: MapPoiCompetitorRadarCardProps;
      readonly quotaRemaining: number;
    };

function formatShanghaiYearMonth(now: Date): string {
  const cst = new Date(now.getTime() + 8 * 60 * 60_000);
  return `${cst.getUTCFullYear()}-${String(cst.getUTCMonth() + 1).padStart(2, '0')}`;
}

function toSnapshotDto(row: MapPoiRadarSnapshotRow): MapPoiRadarSnapshotDto {
  return {
    id: row.id as MapPoiRadarSnapshotId,
    storeId: row.storeId as StoreId,
    triggerSource: row.triggerSource,
    actualRadiusMeters: row.actualRadiusMeters,
    expandedTo5km: row.expandedTo5km,
    desktopEnhanced: row.desktopEnhanced,
    enhancementStatus: row.enhancementStatus,
    healthScore: row.healthScore,
    ownPoiItems: row.ownPoiSummaryJson ?? [],
    competitors: row.competitorsJson ?? [],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function buildDefaultPainPoints(compName: string, rating: number | null) {
  return [
    {
      weakness: rating !== null && rating < 4.5 ? '高峰期候诊/等位偏长，服务响应不稳定' : '套餐说明偏复杂，新客决策门槛偏高',
      counterAngle: `突出本店透明报价与预约免排队体验，对比${compName}打造省心首单钩子`,
    },
  ];
}

export function createMapPoiRadarService(deps: MapPoiRadarServiceDeps) {
  return {
    /** C 端门店 POI 一致性体检与 3km/5km 商圈竞品雷达（方案 A 同步首版 + 方案 B 桌面端异步增强） */
    async runStorePoiAuditAndRadar(
      ctx: TenantContext,
      input: RunStorePoiRadarInput,
    ): Promise<RunStorePoiRadarResult> {
      // 多门店属地越权校验：非企业主理人禁止访问非授权门店
      assertMapStoreAccess(ctx, input.storeId);
      const requestedStoreId = input.storeId ?? ctx.storeId;
      const store = await deps.businessProfilePort.getStoreInfo(ctx.tenantId, requestedStoreId);
      if (input.storeId && !store) {
        throw AppError.of({
          code: 'RESOURCE_NOT_FOUND',
          httpStatus: 404,
          message: '目标门店不存在或不属于当前企业',
        });
      }
      const profile = await deps.businessProfilePort.getTenantProfileSummary(ctx.tenantId);

      const resolvedStoreId = store?.id ?? ctx.storeId;
      assertMapStoreAccess(ctx, resolvedStoreId);
      const resolvedStoreName = input.storeName?.trim() || store?.name || '本店';
      const resolvedAddress = input.address?.trim() || store?.address || '';
      const resolvedCity = store?.city || profile.defaultCity || '北京';

      // 冷启动缺地址：轻声追问，绝不预占配额
      if (!resolvedStoreId || !resolvedAddress) {
        return {
          kind: 'NEEDS_STORE_ADDRESS',
          quotaConsumed: false,
          message: '请先补充您门店的详细经营地址（如「北京市朝阳区三里屯路19号」），我就能立刻为您完成四平台 POI 核验与周边 3 公里竞品体检。',
        };
      }

      const planCode = await deps.entitlementPort.getActivePlanCode(ctx.tenantId);
      const entitlements = getMapRadarPlanEntitlements(planCode);
      const periodKey = planCode === 'TRIAL' ? 'TRIAL_LIFETIME' : formatShanghaiYearMonth(new Date());

      // 1. 逾额最前置预检 + 原子预占
      await deps.creditPrecheck.assertSufficientPoints(ctx.tenantId, MAP_RADAR_MIN_POINTS);

      let effectiveLimit = entitlements.monthlySearchLimit;
      let usedAfterReserve = 0;
      const reserved = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const ledger = await mapRadarRepository.lockOrCreateQuotaLedger(tx, ctx.tenantId, periodKey);
        effectiveLimit = ledger.customLimitOverride ?? entitlements.monthlySearchLimit;
        if (ledger.usedCount + ledger.reservedCount >= effectiveLimit) {
          return false;
        }
        await mapRadarRepository.reserveQuota(tx, ctx.tenantId, periodKey, 1);
        usedAfterReserve = ledger.usedCount + 1;
        return true;
      });

      if (!reserved) {
        throw AppError.of({
          code: 'MAP_QUOTA_EXHAUSTED',
          httpStatus: 403,
          message:
            planCode === 'TRIAL'
              ? '体验版 2 次免费商圈首探已用完，升级套餐即可解锁高频门店 POI 体检与竞品雷达'
              : '本月地图检索与 POI 体检配额已用完，升级套餐可获取更高配额',
        });
      }

      let committed = false;
      try {
        // 2. 事务外：地理编码 + 官方地图核验自家 POI + 3km/5km 竞品圈选
        let lat = store?.latitude ?? null;
        let lng = store?.longitude ?? null;
        let coordsUpdated = false;
        if (lat === null || lng === null) {
          const geocoded = await deps.mapProvider
            .geocode({ address: `${resolvedCity}${resolvedAddress}`, city: resolvedCity })
            .catch(() => {
              throw AppError.of({
                code: 'MAP_PROVIDER_UNAVAILABLE',
                httpStatus: 503,
                message: '地图服务暂时不可用，本次未消耗配额与积分，请稍后重试',
              });
            });
          if (geocoded) {
            lat = geocoded.lat;
            lng = geocoded.lng;
            coordsUpdated = true;
          }
        }
        const centerLat = lat ?? 39.9342;
        const centerLng = lng ?? 116.4551;

        let ownSearchResults: readonly NormalizedPoiRecord[];
        let around3km: readonly NormalizedPoiRecord[];
        try {
          [ownSearchResults, around3km] = await Promise.all([
            deps.mapProvider.searchText({ city: resolvedCity, keyword: resolvedStoreName, limit: 5 }),
            deps.mapProvider.searchAround({
              city: resolvedCity,
              lat: centerLat,
              lng: centerLng,
              radiusMeters: input.radiusMeters ?? 3000,
              keyword: profile.industry || resolvedStoreName,
              limit: 20,
            }),
          ]);
        } catch {
          throw AppError.of({
            code: 'MAP_PROVIDER_UNAVAILABLE',
            httpStatus: 503,
            message: '地图服务暂时不可用，本次未消耗配额与积分，请稍后重试',
          });
        }

        const ownRoot = normalizeBrandRoot(resolvedStoreName);
        const ownMatchedPoi =
          ownSearchResults.find((p) => normalizeBrandRoot(p.name).includes(ownRoot) || ownRoot.includes(normalizeBrandRoot(p.name))) ??
          null;

        // 3km 有效竞品不足 3 家自动扩圈至 5km
        let actualRadiusMeters: number = input.radiusMeters ?? 3000;
        let expandedTo5km = false;
        const filterCompetitors = (list: readonly NormalizedPoiRecord[]) =>
          list.filter((p) => normalizeBrandRoot(p.name) !== ownRoot);

        let rawCompetitors = filterCompetitors(around3km);
        if (rawCompetitors.length < 3 && actualRadiusMeters < 5000) {
          const around5km = await deps.mapProvider
            .searchAround({
              city: resolvedCity,
              lat: centerLat,
              lng: centerLng,
              radiusMeters: 5000,
              keyword: profile.industry || resolvedStoreName,
              limit: 20,
            })
            .catch(() => []);
          const expanded = filterCompetitors(around5km);
          if (expanded.length > rawCompetitors.length) {
            rawCompetitors = expanded;
            actualRadiusMeters = 5000;
            expandedTo5km = true;
          }
        }

        const topCompetitors = rawCompetitors.slice(0, entitlements.maxCompetitorCount);

        // 3. 同步 open_web 口碑摘要 + AI 提炼软肋 + 980 合规闸门
        const webSnippetsByComp = new Map<string, readonly string[]>();
        if (deps.openWebSnippetPort && topCompetitors.length > 0) {
          await Promise.all(
            topCompetitors.map(async (comp) => {
              const snippets = await deps.openWebSnippetPort!
                .searchStoreReviews(ctx, { storeName: comp.name, city: resolvedCity })
                .catch(() => []);
              webSnippetsByComp.set(comp.name, snippets);
            }),
          );
        }

        const aiPainMap = deps.aiGenerator
          ? await deps.aiGenerator
              .extractCompetitorPainPoints(ctx, {
                storeName: resolvedStoreName,
                industry: profile.industry,
                competitors: topCompetitors.map((c) => ({
                  name: c.name,
                  rating: c.rating,
                  webSnippets: webSnippetsByComp.get(c.name) ?? [],
                  negativeSnippets: [],
                })),
              })
              .catch(() => new Map<string, ReadonlyArray<{ readonly weakness: string; readonly counterAngle: string }>>())
          : new Map<string, ReadonlyArray<{ readonly weakness: string; readonly counterAngle: string }>>();

        const competitors: MapCompetitorRadarItem[] = [];
        const flatPainPoints: Array<{ competitorName: string; weakness: string; counterAngle: string }> = [];

        for (let idx = 0; idx < topCompetitors.length; idx++) {
          const comp = topCompetitors[idx]!;
          const locked = idx >= entitlements.maxUnlockedCompetitorCount;
          const rawPoints = aiPainMap.get(comp.name) ?? buildDefaultPainPoints(comp.name, comp.rating);
          const safePoints: Array<{ weakness: string; counterAngle: string }> = [];
          for (const pt of rawPoints.slice(0, 3)) {
            const check = await deps.compliancePort.checkText(ctx, `${pt.weakness} ${pt.counterAngle}`);
            if (check.passed) {
              safePoints.push({ weakness: pt.weakness, counterAngle: pt.counterAngle });
            } else {
              safePoints.push({
                weakness: pt.weakness,
                counterAngle: '突出本店透明服务与真实口碑体验，降低新客决策成本',
              });
            }
          }
          for (const sp of safePoints) {
            flatPainPoints.push({ competitorName: comp.name, ...sp });
          }
          const distanceMeters = computeGeoDistanceMeters(
            { lat: centerLat, lng: centerLng },
            { lat: comp.lat, lng: comp.lng },
          );
          competitors.push({
            poiFingerprint: buildPoiFingerprint(comp.city || resolvedCity, comp.name, comp.address),
            name: locked ? `${comp.name.slice(0, 2)}***` : comp.name,
            address: locked ? undefined : comp.address,
            distanceMeters,
            rating: comp.rating,
            sourceLabel: '官方地图 + 公网口碑',
            painPoints: locked ? [] : safePoints,
            locked,
          });
        }

        // 4. 自家 4 平台 POI 一致性核查
        const platforms: readonly MapOwnPoiPlatform[] = ['AMAP', 'BAIDU_MAP', 'DIANPING', 'DOUYIN_POI'];
        const ownEvaluations = platforms.map((platform) => {
          const observed = platform === 'AMAP' || platform === 'BAIDU_MAP' ? ownMatchedPoi : null;
          return evaluateOwnPoiOnPlatform({
            platform,
            expected: {
              storeName: resolvedStoreName,
              address: resolvedAddress,
              lat: centerLat,
              lng: centerLng,
            },
            observed,
          });
        });

        const ownPoiItems: MapOwnPoiItem[] = ownEvaluations.map((e) => e.item);
        const healthScore = computePoiHealthScore(ownPoiItems);

        // 5. 单事务提交：配额提交 + upsert geo_poi_audits + insert snapshot + 回写门店坐标
        const { audits, snapshotRow } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          await mapRadarRepository.commitReservedQuota(tx, ctx.tenantId, periodKey, 1);
          if (coordsUpdated && lat !== null && lng !== null) {
            await mapRadarRepository.updateStoreCoordinates(tx, ctx.tenantId, resolvedStoreId, {
              latitude: lat,
              longitude: lng,
            });
          }
          const savedAudits: GeoPoiAuditRow[] = [];
          for (const ev of ownEvaluations) {
            const auditRow = await geoRepository.upsertPoiAudit(tx, ctx.tenantId, {
              storeId: resolvedStoreId,
              platform: ev.item.platform,
              auditStatus: ev.item.auditStatus,
              diffItemsJson: ev.diffItems,
              fixCopyPack: ev.item.fixCopyPack ?? '',
              sourceMode:
                ev.item.platform === 'AMAP' || ev.item.platform === 'BAIDU_MAP'
                  ? 'OFFICIAL_MAP_API'
                  : 'OPEN_WEB_FALLBACK',
              claimGuideJson: ev.item.claimSteps ?? [],
            });
            savedAudits.push(auditRow);
          }
          const snap = await mapRadarRepository.createPoiRadarSnapshot(tx, ctx.tenantId, {
            storeId: resolvedStoreId,
            triggerSource: input.triggerSource,
            actualRadiusMeters,
            expandedTo5km,
            desktopEnhanced: false,
            enhancementStatus: 'NONE',
            sourceSessionId: input.sourceSessionId ?? null,
            sourceSurfaceId: input.sourceSurfaceId ?? null,
            healthScore,
            ownPoiItems,
            competitors,
            painPoints: flatPainPoints,
          });
          return { audits: savedAudits, snapshotRow: snap };
        });
        committed = true;

        // 6. 方案 B：非静默巡检且有桌面端派发端口时，异步尝试派发 poi.reviews.scan（绝不阻塞首版返回）
        let finalStatus: MapDesktopEnhancementStatus = 'NONE';
        if (input.triggerSource !== 'PROACTIVE_ROUTINE' && deps.desktopPoiScanPort && topCompetitors.length > 0) {
          const targets = [
            {
              poiFingerprint: buildPoiFingerprint(resolvedCity, resolvedStoreName, resolvedAddress),
              storeName: resolvedStoreName,
              city: resolvedCity,
              address: resolvedAddress,
            },
            ...topCompetitors.slice(0, 4).map((c) => ({
              poiFingerprint: buildPoiFingerprint(c.city || resolvedCity, c.name, c.address),
              storeName: c.name,
              city: resolvedCity,
              address: c.address,
            })),
          ];
          const dispatchRes = await deps.desktopPoiScanPort
            .dispatchReviewsScanIfEligible(ctx, {
              args: {
                platform: 'dianping',
                targets,
                maxReviewsPerStore: 10,
                snapshotId: snapshotRow.id as MapPoiRadarSnapshotId,
              },
              sourceSessionId: input.sourceSessionId ?? null,
              sourceSurfaceId: input.sourceSurfaceId ?? null,
            })
            .catch(() => ({ dispatched: false as const, reason: 'DISPATCH_ERROR' }));

          finalStatus = dispatchRes.dispatched ? 'PENDING' : 'DEGRADED';
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            mapRadarRepository.bindSnapshotDesktopExecution(tx, ctx.tenantId, snapshotRow.id as MapPoiRadarSnapshotId, {
              desktopExecutionId: dispatchRes.dispatched ? dispatchRes.executionId : null,
              enhancementStatus: finalStatus,
            }),
          );
        }

        const snapshotDto: MapPoiRadarSnapshotDto = {
          ...toSnapshotDto(snapshotRow),
          enhancementStatus: finalStatus,
        };

        const cardProps: MapPoiCompetitorRadarCardProps = {
          snapshotId: snapshotDto.id,
          storeId: resolvedStoreId,
          storeName: resolvedStoreName,
          storeAddress: resolvedAddress,
          healthScore,
          actualRadiusMeters,
          expandedTo5km,
          desktopEnhanced: false,
          enhancementStatus: finalStatus,
          canEnablePatrol: entitlements.allowDistrictPatrolRoutine,
          ownPoiItems,
          competitors,
        };

        return {
          kind: 'READY',
          quotaConsumed: true,
          audits,
          snapshot: snapshotDto,
          cardProps,
          quotaRemaining: Math.max(0, effectiveLimit - usedAfterReserve),
        };
      } finally {
        if (!committed) {
          await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
            mapRadarRepository.releaseReservedQuota(tx, ctx.tenantId, periodKey, 1),
          ).catch((releaseErr) => {
            deps.logger?.error(
              { err: releaseErr, tenantId: ctx.tenantId, periodKey },
              'map.radar.quota_release_failed',
            );
          });
        }
      }
    },

    /** R2-P1-1：桌面端 poi.reviews.scan 异步回执结算（由 job-worker 消费者调用，事务外调 AI/合规，短事务落盘 + SSE） */
    async settleDesktopPoiReviews(
      ctx: TenantContext,
      input: {
        readonly snapshotId: MapPoiRadarSnapshotId;
        readonly status: 'COMPLETED' | 'FAILED' | 'CANCELLED';
        readonly platform: 'dianping' | 'douyin';
        readonly result?: PoiReviewsScanResult;
      },
    ): Promise<{ readonly settled: boolean; readonly enhancementStatus: MapDesktopEnhancementStatus }> {
      const snapshot = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        mapRadarRepository.findPoiRadarSnapshotById(tx, ctx.tenantId, input.snapshotId),
      );
      if (!snapshot) {
        return { settled: false, enhancementStatus: 'DEGRADED' };
      }
      // 幂等保护：已终态（COMPLETED）重复投递直接跳过
      if (snapshot.enhancementStatus === 'COMPLETED') {
        return { settled: true, enhancementStatus: 'COMPLETED' };
      }

      if (input.status !== 'COMPLETED' || !input.result || input.result.items.length === 0) {
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          mapRadarRepository.updatePoiRadarSnapshotEnhancement(tx, ctx.tenantId, input.snapshotId, {
            desktopEnhanced: false,
            enhancementStatus: 'DEGRADED',
          }),
        );
        if (snapshot.sourceSessionId && deps.cardStateSyncPort) {
          await deps.cardStateSyncPort.publishPoiRadarUpdated(ctx, {
            sessionId: snapshot.sourceSessionId as SessionId,
            snapshotId: snapshot.id,
            patch: { desktopEnhanced: false, enhancementStatus: 'DEGRADED' },
          });
        }
        return { settled: true, enhancementStatus: 'DEGRADED' };
      }

      // 事务外：合并大众点评/抖音真实评价并经 AI 增量提炼 + 980 合规复检
      const resultByFp = new Map(input.result.items.map((it) => [it.poiFingerprint, it]));
      const updatedCompetitors: MapCompetitorRadarItem[] = [];
      const flatPainPoints: Array<{ competitorName: string; weakness: string; counterAngle: string }> = [];

      const store = await deps.businessProfilePort.getStoreInfo(ctx.tenantId, snapshot.storeId as StoreId);
      const profile = await deps.businessProfilePort.getTenantProfileSummary(ctx.tenantId);

      const aiEnhancedMap = deps.aiGenerator
        ? await deps.aiGenerator
            .extractCompetitorPainPoints(ctx, {
              storeName: store?.name ?? '本店',
              industry: profile.industry,
              competitors: snapshot.competitorsJson
                .filter((c) => !c.locked)
                .map((c) => {
                  const matched = c.poiFingerprint ? resultByFp.get(c.poiFingerprint) : undefined;
                  return {
                    name: c.name,
                    rating: matched?.rating ?? c.rating,
                    webSnippets: matched?.reviewHighlights ?? [],
                    negativeSnippets: matched?.negativeSnippets ?? [],
                  };
                }),
            })
            .catch(() => new Map<string, ReadonlyArray<{ readonly weakness: string; readonly counterAngle: string }>>())
        : new Map<string, ReadonlyArray<{ readonly weakness: string; readonly counterAngle: string }>>();

      for (const comp of snapshot.competitorsJson) {
        const matched = comp.poiFingerprint ? resultByFp.get(comp.poiFingerprint) : undefined;
        if (comp.locked) {
          updatedCompetitors.push(comp);
          continue;
        }
        const enhancedPoints = aiEnhancedMap.get(comp.name);
        const rawPoints =
          enhancedPoints && enhancedPoints.length > 0
            ? enhancedPoints
            : matched && matched.negativeSnippets.length > 0
              ? matched.negativeSnippets.slice(0, 2).map((neg) => ({
                  weakness: neg.slice(0, 120),
                  counterAngle: '针对周边门店该短板强化本店标准化交付与公开口碑保障',
                }))
              : comp.painPoints;

        const safePoints: Array<{ weakness: string; counterAngle: string }> = [];
        for (const pt of rawPoints.slice(0, 3)) {
          const check = await deps.compliancePort.checkText(ctx, `${pt.weakness} ${pt.counterAngle}`);
          safePoints.push({
            weakness: pt.weakness,
            counterAngle: check.passed ? pt.counterAngle : '突出本店标准化透明服务与真实评价口碑',
          });
        }
        for (const sp of safePoints) {
          flatPainPoints.push({ competitorName: comp.name, ...sp });
        }
        updatedCompetitors.push({
          ...comp,
          rating: matched?.rating ?? comp.rating,
          sourceLabel: input.platform === 'dianping' ? '大众点评实测' : '抖音门店实测',
          painPoints: safePoints,
        });
      }

      // 精准匹配自家门店回执（按本店 poiFingerprint 严格过滤，严禁竞品命中误判自家 POI 一致）
      const targetOwnPlatform: MapOwnPoiPlatform = input.platform === 'dianping' ? 'DIANPING' : 'DOUYIN_POI';
      const resolvedCity = store?.city || profile.defaultCity || '北京';
      const resolvedStoreName = store?.name || '本店';
      const resolvedAddress = store?.address || '';
      const ownPoiFingerprint = buildPoiFingerprint(resolvedCity, resolvedStoreName, resolvedAddress);
      const ownResult = resultByFp.get(ownPoiFingerprint);
      const ownEval =
        ownResult && ownResult.found
          ? evaluateOwnPoiOnPlatform({
              platform: targetOwnPlatform,
              expected: {
                storeName: resolvedStoreName,
                address: resolvedAddress,
                lat: store?.latitude ?? null,
                lng: store?.longitude ?? null,
              },
              observed: {
                providerCode: 'AMAP',
                providerPoiId: ownResult.poiFingerprint,
                name: ownResult.officialName || resolvedStoreName,
                city: resolvedCity,
                district: '',
                address: ownResult.address || resolvedAddress,
                lat: store?.latitude ?? 0,
                lng: store?.longitude ?? 0,
                publicPhone: ownResult.phone ?? null,
                category: '',
                rating: ownResult.rating ?? null,
                businessHours: ownResult.businessHours ?? null,
              },
            })
          : null;

      const updatedOwnPoiItems: MapOwnPoiItem[] = snapshot.ownPoiSummaryJson.map((item) => {
        if (item.platform !== targetOwnPlatform || !ownEval) return item;
        return ownEval.item;
      });
      const updatedHealthScore = computePoiHealthScore(updatedOwnPoiItems);

      // 短事务落盘快照 + geo_poi_audits
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        await mapRadarRepository.updatePoiRadarSnapshotEnhancement(tx, ctx.tenantId, input.snapshotId, {
          desktopEnhanced: true,
          enhancementStatus: 'COMPLETED',
          healthScore: updatedHealthScore,
          ownPoiItems: updatedOwnPoiItems,
          competitors: updatedCompetitors,
          painPoints: flatPainPoints,
        });
        if (ownEval) {
          await geoRepository.upsertPoiAudit(tx, ctx.tenantId, {
            storeId: snapshot.storeId as StoreId,
            platform: targetOwnPlatform,
            auditStatus: ownEval.item.auditStatus,
            diffItemsJson: ownEval.diffItems,
            fixCopyPack: ownEval.item.fixCopyPack ?? '',
            sourceMode: 'DESKTOP_VERIFIED',
            claimGuideJson: ownEval.item.claimSteps ?? [],
          });
        }
      });

      if (snapshot.sourceSessionId && deps.cardStateSyncPort) {
        await deps.cardStateSyncPort.publishPoiRadarUpdated(ctx, {
          sessionId: snapshot.sourceSessionId as SessionId,
          snapshotId: snapshot.id,
          patch: {
            desktopEnhanced: true,
            enhancementStatus: 'COMPLETED',
            healthScore: updatedHealthScore,
            ownPoiItems: updatedOwnPoiItems,
            competitors: updatedCompetitors,
          },
        });
      }

      return { settled: true, enhancementStatus: 'COMPLETED' };
    },

    /** 查询指定门店最新 POI 核查与竞品雷达快照（供 /geo GeoPoiPanel 展示） */
    async getLatestStoreRadar(
      ctx: TenantContext,
      storeId: StoreId,
    ): Promise<{ readonly audits: readonly GeoPoiAuditRow[]; readonly latestSnapshot: MapPoiRadarSnapshotDto | null }> {
      // 多门店属地越权校验
      assertMapStoreAccess(ctx, storeId);
      const store = await deps.businessProfilePort.getStoreInfo(ctx.tenantId, storeId);
      if (!store) {
        throw AppError.of({
          code: 'RESOURCE_NOT_FOUND',
          httpStatus: 404,
          message: '目标门店不存在或不属于当前企业',
        });
      }
      return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [audits, snapshot] = await Promise.all([
          geoRepository.listPoiAudits(tx, ctx.tenantId, storeId),
          mapRadarRepository.findLatestPoiRadarSnapshot(tx, ctx.tenantId, storeId),
        ]);
        return {
          audits,
          latestSnapshot: snapshot ? toSnapshotDto(snapshot) : null,
        };
      });
    },
  };
}
