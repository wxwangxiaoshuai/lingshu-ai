import type {
  MapProviderCode,
  PlanCode,
  PoiReviewsScanArgs,
  SessionId,
  StoreId,
  TenantContext,
  TenantId,
} from '@lingshu/shared';

/**
 * 923 地图拓客与门店 POI 竞品雷达端口定义（Ports）
 */

export interface NormalizedPoiRecord {
  readonly providerCode: MapProviderCode;
  readonly providerPoiId: string;
  readonly name: string;
  readonly city: string;
  readonly district: string;
  readonly address: string;
  /** 统一归一化为 GCJ-02 坐标系（百度 BD-09 在适配器层完成转换） */
  readonly lat: number;
  readonly lng: number;
  /** 仅允许官方开放平台返回的公开服务电话/座机，严禁非公开个人手机号 */
  readonly publicPhone: string | null;
  readonly category: string;
  readonly rating: number | null;
  readonly businessHours: string | null;
}

export class MapProviderHttpError extends Error {
  constructor(
    readonly providerCode: MapProviderCode,
    readonly httpStatus: number,
    message: string,
  ) {
    super(message);
    this.name = 'MapProviderHttpError';
  }
}

export interface MapProviderPort {
  readonly providerCode: MapProviderCode;
  geocode(
    input: { readonly address: string; readonly city?: string },
    signal?: AbortSignal,
  ): Promise<{ readonly lat: number; readonly lng: number } | null>;
  searchAround(
    input: {
      readonly city: string;
      readonly lat: number;
      readonly lng: number;
      readonly radiusMeters: number;
      readonly keyword: string;
      readonly limit: number;
    },
    signal?: AbortSignal,
  ): Promise<readonly NormalizedPoiRecord[]>;
  searchText(
    input: { readonly city: string; readonly keyword: string; readonly limit: number },
    signal?: AbortSignal,
  ): Promise<readonly NormalizedPoiRecord[]>;
}

/** 平台级 24h 脱敏网格缓存端口（严格仅存公开 POI 基础元数据，零租户私有态） */
export interface MapGridCachePort {
  get(key: string): Promise<readonly NormalizedPoiRecord[] | null>;
  set(key: string, records: readonly NormalizedPoiRecord[], ttlSeconds: number): Promise<void>;
}

/** 租户生效套餐查询端口 */
export interface MapEntitlementPort {
  getActivePlanCode(tenantId: TenantId): Promise<PlanCode>;
}

/** 积分余额只读预检端口（最前置拦截，严禁先外调再报余额不足） */
export interface MapCreditPrecheckPort {
  assertSufficientPoints(tenantId: TenantId, minRequiredPoints: number): Promise<void>;
}

/** 980 合规文本检查端口 */
export interface MapCompliancePort {
  checkText(
    ctx: TenantContext,
    text: string,
  ): Promise<{ readonly passed: boolean; readonly sanitizedText?: string }>;
}

/** 结构化 AI 文案生成端口（由外部注入 model-runtime 适配器） */
export interface MapAiGeneratorPort {
  generateProspectScripts(
    ctx: TenantContext,
    input: {
      readonly businessSummary: string;
      readonly targets: ReadonlyArray<{
        readonly poiFingerprint: string;
        readonly name: string;
        readonly district: string;
        readonly category: string;
        readonly noPublicPhone: boolean;
      }>;
    },
  ): Promise<
    ReadonlyMap<string, { readonly callScript: string; readonly visitScript: string }>
  >;

  extractCompetitorPainPoints(
    ctx: TenantContext,
    input: {
      readonly storeName: string;
      readonly industry: string;
      readonly competitors: ReadonlyArray<{
        readonly name: string;
        readonly rating: number | null;
        readonly webSnippets: readonly string[];
        readonly negativeSnippets: readonly string[];
      }>;
    },
  ): Promise<
    ReadonlyMap<string, ReadonlyArray<{ readonly weakness: string; readonly counterAngle: string }>>
  >;
}

/** 公网公开口碑摘要端口（open_web 底座，保证无桌面端时 100% 可用） */
export interface MapOpenWebSnippetPort {
  searchStoreReviews(
    ctx: TenantContext,
    input: { readonly storeName: string; readonly city: string },
  ): Promise<readonly string[]>;
}

/** 桌面端异步增强派发端口（检查在线+槽位+冷却后异步派发 poi.reviews.scan） */
export interface MapDesktopPoiScanPort {
  dispatchReviewsScanIfEligible(
    ctx: TenantContext,
    input: {
      readonly args: PoiReviewsScanArgs;
      readonly sourceSessionId?: SessionId | null;
      readonly sourceSurfaceId?: string | null;
    },
  ): Promise<
    | { readonly dispatched: true; readonly executionId: string }
    | { readonly dispatched: false; readonly reason: string }
  >;
}

/** 会话 card/state_updated 持久化与 SSE 通知端口 */
export interface MapCardStateSyncPort {
  publishLeadRadarImported(
    ctx: TenantContext,
    input: {
      readonly sessionId: SessionId;
      readonly batchId: string;
      readonly importedPoiKeys: readonly string[];
    },
  ): Promise<void>;

  publishPoiRadarUpdated(
    ctx: TenantContext,
    input: {
      readonly sessionId: SessionId;
      readonly snapshotId: string;
      readonly patch: {
        readonly desktopEnhanced: boolean;
        readonly enhancementStatus: 'NONE' | 'PENDING' | 'COMPLETED' | 'DEGRADED';
        readonly healthScore?: number;
        readonly ownPoiItems?: unknown[];
        readonly competitors?: unknown[];
      };
    },
  ): Promise<void>;
}

/** 947 租户经营画像与门店档案只读端口 */
export interface MapBusinessProfilePort {
  getTenantProfileSummary(tenantId: TenantId): Promise<{
    readonly industry: string;
    readonly defaultCity: string;
    readonly defaultDistrict: string;
    readonly businessSummary: string;
  }>;
  getStoreInfo(
    tenantId: TenantId,
    storeId?: StoreId | null,
  ): Promise<{
    readonly id: StoreId;
    readonly name: string;
    readonly city: string;
    readonly address: string;
    readonly latitude: number | null;
    readonly longitude: number | null;
  } | null>;
}
