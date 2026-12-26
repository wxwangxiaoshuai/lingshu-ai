import { z } from 'zod';
import {
  MapPoiRadarSnapshotIdSchema,
  MapSearchBatchIdSchema,
  SessionIdSchema,
  StoreIdSchema,
  type MapPoiRadarSnapshotId,
  type MapSearchBatchId,
  type StoreId,
} from './ids.js';

/**
 * 923 地图拓客全闭环（B2B 官方地图找客与 C 端门店 POI 竞品雷达）SSOT 共享契约
 */

export const MAP_PROVIDER_CODES = ['AMAP', 'BAIDU_MAP', 'PAYG_LBS'] as const;
export const MapProviderCodeSchema = z.enum(MAP_PROVIDER_CODES);
export type MapProviderCode = z.infer<typeof MapProviderCodeSchema>;

export const MAP_PROVIDER_LABELS: Readonly<Record<MapProviderCode, string>> = {
  AMAP: '高德地图',
  BAIDU_MAP: '百度地图',
  PAYG_LBS: '合规按量位置服务',
};

export const MAP_ROUTE_TRAVEL_MODES = ['WALKING', 'DRIVING'] as const;
export const MapRouteTravelModeSchema = z.enum(MAP_ROUTE_TRAVEL_MODES);
export type MapRouteTravelMode = z.infer<typeof MapRouteTravelModeSchema>;

export const MAP_DESKTOP_ENHANCEMENT_STATUSES = ['NONE', 'PENDING', 'COMPLETED', 'DEGRADED'] as const;
export const MapDesktopEnhancementStatusSchema = z.enum(MAP_DESKTOP_ENHANCEMENT_STATUSES);
export type MapDesktopEnhancementStatus = z.infer<typeof MapDesktopEnhancementStatusSchema>;

export const MAP_RADAR_TRIGGER_SOURCES = ['CHAT', 'GEO_PANEL', 'PROACTIVE_ROUTINE'] as const;
export const MapRadarTriggerSourceSchema = z.enum(MAP_RADAR_TRIGGER_SOURCES);
export type MapRadarTriggerSource = z.infer<typeof MapRadarTriggerSourceSchema>;

export const MAP_POI_AUDIT_SOURCE_MODES = [
  'OFFICIAL_MAP_API',
  'DESKTOP_VERIFIED',
  'OPEN_WEB_FALLBACK',
] as const;
export const MapPoiAuditSourceModeSchema = z.enum(MAP_POI_AUDIT_SOURCE_MODES);
export type MapPoiAuditSourceMode = z.infer<typeof MapPoiAuditSourceModeSchema>;

export const MAP_OWN_POI_PLATFORMS = ['AMAP', 'BAIDU_MAP', 'DIANPING', 'DOUYIN_POI'] as const;
export const MapOwnPoiPlatformSchema = z.enum(MAP_OWN_POI_PLATFORMS);
export type MapOwnPoiPlatform = z.infer<typeof MapOwnPoiPlatformSchema>;

export const MAP_OWN_POI_PLATFORM_LABELS: Readonly<Record<MapOwnPoiPlatform, string>> = {
  AMAP: '高德地图',
  BAIDU_MAP: '百度地图',
  DIANPING: '大众点评',
  DOUYIN_POI: '抖音门店',
};

/** 923 地图拓客与 POI 雷达四档套餐权益规格（SSOT） */
export interface MapRadarPlanEntitlements {
  /** 月度（TRIAL 为终身体验）有效检索与体检总配额 */
  readonly monthlySearchLimit: number;
  /** B2B 单次检索返回上限（TRIAL 返回最多 10 家但仅解锁前 3 家） */
  readonly maxB2bResultCount: number;
  /** B2B 解锁完整详情上限（TRIAL=3，正式版=maxB2bResultCount） */
  readonly maxB2bUnlockedCount: number;
  /** 是否允许批量入 944 线索池 */
  readonly allowBatchImportLeads: boolean;
  /** 是否允许单店公域摸底（map_prospect_inspect_store） */
  readonly allowStoreInspect: boolean;
  /** C 端竞品雷达展示家数上限 */
  readonly maxCompetitorCount: number;
  /** C 端竞品雷达解锁详情家数（TRIAL=1） */
  readonly maxUnlockedCompetitorCount: number;
  /** 是否允许开启 946 定期商圈巡检（MAP_DISTRICT_PATROL） */
  readonly allowDistrictPatrolRoutine: boolean;
}

/** B2B 找客批次内单家商户完整持久化结构 */
export const MapProspectItemSchema = z.object({
  poiFingerprint: z.string().min(1),
  providerPoiId: z.string().min(1),
  name: z.string().min(1).max(120),
  city: z.string().max(64),
  district: z.string().max(80),
  address: z.string().max(240),
  lat: z.number(),
  lng: z.number(),
  distanceMeters: z.number().int().nonnegative(),
  publicPhone: z.string().nullable(),
  noPublicPhone: z.boolean(),
  isSuspectedChain: z.boolean(),
  rating: z.number().nullable(),
  category: z.string().max(120),
  callScript: z.string().max(600),
  visitScript: z.string().max(600),
});
export type MapProspectItem = z.infer<typeof MapProspectItemSchema>;

export const MapProspectStatsSchema = z.object({
  totalRaw: z.number().int().nonnegative(),
  chainFiltered: z.number().int().nonnegative(),
  existingFiltered: z.number().int().nonnegative(),
  noPhoneCount: z.number().int().nonnegative(),
  unlockedCount: z.number().int().nonnegative(),
  lockedCount: z.number().int().nonnegative(),
});
export type MapProspectStats = z.infer<typeof MapProspectStatsSchema>;

/** C 端自家门店 4 平台核查项 */
export const MapOwnPoiItemSchema = z.object({
  platform: MapOwnPoiPlatformSchema,
  platformLabel: z.string().min(1).max(40),
  auditStatus: z.enum(['CONSISTENT', 'MISMATCH', 'NOT_FOUND']),
  diffSummary: z.string().max(240).optional(),
  fixCopyPack: z.string().max(600).optional(),
  claimSteps: z.array(z.string().max(200)).max(4).optional(),
  claimUrl: z.string().max(300).optional(),
});
export type MapOwnPoiItem = z.infer<typeof MapOwnPoiItemSchema>;

/** C 端商圈竞品软肋与合规反杀卖点 */
export const MapCompetitorPainPointSchema = z.object({
  weakness: z.string().min(1).max(160),
  counterAngle: z.string().min(1).max(200),
});
export type MapCompetitorPainPoint = z.infer<typeof MapCompetitorPainPointSchema>;

export const MapCompetitorRadarItemSchema = z.object({
  poiFingerprint: z.string().min(1).optional(),
  name: z.string().min(1).max(120),
  address: z.string().max(240).optional(),
  distanceMeters: z.number().int().nonnegative(),
  rating: z.number().nullable(),
  sourceLabel: z.string().max(40).optional(),
  painPoints: z.array(MapCompetitorPainPointSchema).max(3),
  locked: z.boolean(),
});
export type MapCompetitorRadarItem = z.infer<typeof MapCompetitorRadarItemSchema>;

/** A2UI 卡片 1：B2B 地图找客与扫街路线卡（内联预览限 20 家，完整 50 家由弹窗按需拉取） */
export const MapLeadRadarCardPropsSchema = z
  .object({
    batchId: MapSearchBatchIdSchema,
    city: z.string().min(1).max(64),
    districtLabel: z.string().min(1).max(120),
    industryKeyword: z.string().min(1).max(80),
    radiusMeters: z.number().int().positive(),
    batchTag: z.string().min(1).max(120),
    totalCount: z.number().int().nonnegative(),
    stats: z.object({
      totalRaw: z.number().int().nonnegative(),
      chainFiltered: z.number().int().nonnegative(),
      existingFiltered: z.number().int().nonnegative(),
      noPhoneCount: z.number().int().nonnegative(),
    }),
    items: z
      .array(
        z.object({
          poiFingerprint: z.string().min(1),
          name: z.string().min(1).max(120),
          address: z.string().max(240),
          distanceMeters: z.number().int().nonnegative(),
          publicPhone: z.string().nullable(),
          noPublicPhone: z.boolean(),
          isSuspectedChain: z.boolean(),
          rating: z.number().nullable(),
          callScriptPreview: z.string().max(200),
          visitScriptPreview: z.string().max(200),
          locked: z.boolean(),
        }),
      )
      .max(20),
    isTrialPlan: z.boolean(),
    lockedCount: z.number().int().nonnegative(),
    importedPoiKeys: z.array(z.string()).default([]),
  })
  .strict();
export type MapLeadRadarCardProps = z.infer<typeof MapLeadRadarCardPropsSchema>;

/** A2UI 卡片 2：C 端门店 POI 体检与商圈竞品雷达卡 */
export const MapPoiCompetitorRadarCardPropsSchema = z
  .object({
    snapshotId: MapPoiRadarSnapshotIdSchema,
    storeId: StoreIdSchema,
    storeName: z.string().min(1).max(120),
    storeAddress: z.string().max(240),
    healthScore: z.number().int().min(0).max(100),
    actualRadiusMeters: z.number().int().positive(),
    expandedTo5km: z.boolean(),
    desktopEnhanced: z.boolean(),
    enhancementStatus: MapDesktopEnhancementStatusSchema,
    canEnablePatrol: z.boolean(),
    ownPoiItems: z.array(MapOwnPoiItemSchema),
    competitors: z.array(MapCompetitorRadarItemSchema),
  })
  .strict();
export type MapPoiCompetitorRadarCardProps = z.infer<typeof MapPoiCompetitorRadarCardPropsSchema>;

/** card/state_updated 持久化事件补丁（会话快照回放与前端 SSE reducer 共享） */
export const MapLeadRadarCardPatchSchema = z
  .object({
    importedPoiKeys: z.array(z.string()),
  })
  .strict();
export type MapLeadRadarCardPatch = z.infer<typeof MapLeadRadarCardPatchSchema>;

export const MapPoiRadarCardPatchSchema = z
  .object({
    desktopEnhanced: z.boolean(),
    enhancementStatus: MapDesktopEnhancementStatusSchema,
    healthScore: z.number().int().min(0).max(100).optional(),
    ownPoiItems: z.array(MapOwnPoiItemSchema).optional(),
    competitors: z.array(MapCompetitorRadarItemSchema).optional(),
  })
  .strict();
export type MapPoiRadarCardPatch = z.infer<typeof MapPoiRadarCardPatchSchema>;

/** 桌面端 poi.reviews.scan 只读采集入参与回执契约（T8 & R2-P1-1） */
export const PoiReviewsScanTargetSchema = z.object({
  poiFingerprint: z.string().min(1).max(180),
  storeName: z.string().trim().min(1).max(120),
  city: z.string().trim().min(1).max(64),
  address: z.string().trim().max(240).optional(),
});
export type PoiReviewsScanTarget = z.infer<typeof PoiReviewsScanTargetSchema>;

export const PoiReviewsScanArgsSchema = z.object({
  platform: z.enum(['dianping', 'douyin']),
  targets: z.array(PoiReviewsScanTargetSchema).min(1).max(5),
  maxReviewsPerStore: z.number().int().min(1).max(20).default(10),
  snapshotId: MapPoiRadarSnapshotIdSchema.optional(),
});
export type PoiReviewsScanArgs = z.infer<typeof PoiReviewsScanArgsSchema>;

export const PoiReviewsScanItemResultSchema = z.object({
  poiFingerprint: z.string().min(1),
  found: z.boolean(),
  officialName: z.string().max(120).optional(),
  address: z.string().max(240).optional(),
  phone: z.string().max(48).optional(),
  businessHours: z.string().max(120).optional(),
  rating: z.number().min(0).max(5).nullable().optional(),
  reviewHighlights: z.array(z.string().max(240)).max(10).default([]),
  negativeSnippets: z.array(z.string().max(240)).max(10).default([]),
});
export type PoiReviewsScanItemResult = z.infer<typeof PoiReviewsScanItemResultSchema>;

export const PoiReviewsScanResultSchema = z.object({
  platform: z.enum(['dianping', 'douyin']),
  items: z.array(PoiReviewsScanItemResultSchema).max(5),
  degradedReason: z.string().max(240).optional(),
});
export type PoiReviewsScanResult = z.infer<typeof PoiReviewsScanResultSchema>;

/** BullMQ 异步队列 map.poi-reviews-settled 载荷（R2-P1-1） */
export const MapPoiReviewsSettledPayloadSchema = z.object({
  executionId: z.string().min(1),
  snapshotId: MapPoiRadarSnapshotIdSchema,
  status: z.enum(['COMPLETED', 'FAILED', 'CANCELLED']),
  platform: z.enum(['dianping', 'douyin']),
  result: PoiReviewsScanResultSchema.optional(),
  errorMessage: z.string().max(300).optional(),
});
export type MapPoiReviewsSettledPayload = z.infer<typeof MapPoiReviewsSettledPayloadSchema>;

/** 商家端 HTTP API 入参校验 Schema */
export const BatchImportMapLeadsBodySchema = z.object({
  poiFingerprints: z.array(z.string().min(1)).min(1).max(50),
  storeId: StoreIdSchema.optional(),
  idempotencyKey: z.string().trim().min(8).max(128),
  sourceSessionId: SessionIdSchema.optional(),
  surfaceId: z.string().trim().min(1).max(128).optional(),
});
export type BatchImportMapLeadsBody = z.infer<typeof BatchImportMapLeadsBodySchema>;

export const RunMapStoreRadarBodySchema = z.object({
  storeName: z.string().trim().max(120).optional(),
  address: z.string().trim().max(240).optional(),
  radiusMeters: z.union([z.literal(3000), z.literal(5000)]).optional(),
  sourceSessionId: SessionIdSchema.optional(),
  surfaceId: z.string().trim().min(1).max(128).optional(),
});
export type RunMapStoreRadarBody = z.infer<typeof RunMapStoreRadarBodySchema>;

/** 商家端 HTTP API 响应 DTO */
export interface MapProspectBatchDetailDto {
  readonly batchId: MapSearchBatchId;
  readonly storeId: StoreId | null;
  readonly city: string;
  readonly districtLabel: string;
  readonly industryKeyword: string;
  readonly radiusMeters: number;
  readonly centerLat: number | null;
  readonly centerLng: number | null;
  readonly providerCode: MapProviderCode;
  readonly cacheHit: boolean;
  readonly batchTag: string;
  readonly isTrialPlan: boolean;
  readonly stats: MapProspectStats;
  readonly items: ReadonlyArray<MapProspectItem & { readonly locked: boolean }>;
  readonly importedPoiKeys: readonly string[];
  readonly importedAt: string | null;
  readonly createdAt: string;
}

export interface BatchImportMapLeadsResultDto {
  readonly importedCount: number;
  readonly skippedDuplicateCount: number;
  readonly importedPoiKeys: readonly string[];
  readonly batchTag: string;
}

export interface MapPoiRadarSnapshotDto {
  readonly id: MapPoiRadarSnapshotId;
  readonly storeId: StoreId;
  readonly triggerSource: MapRadarTriggerSource;
  readonly actualRadiusMeters: number;
  readonly expandedTo5km: boolean;
  readonly desktopEnhanced: boolean;
  readonly enhancementStatus: MapDesktopEnhancementStatus;
  readonly healthScore: number;
  readonly ownPoiItems: readonly MapOwnPoiItem[];
  readonly competitors: readonly MapCompetitorRadarItem[];
  readonly createdAt: string;
  readonly updatedAt: string;
}
