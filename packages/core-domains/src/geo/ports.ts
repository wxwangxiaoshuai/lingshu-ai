import type {
  DesktopProbeEngine,
  GeoAnchorPageId,
  GeoProbeResultId,
  GeoSyndicateContentId,
  PlanCode,
  SubscriptionStatus,
  TenantContext,
  TenantId,
} from '@lingshu/shared';
import type { DesktopProbeTerminalClass } from './domain/geo-downgrade.js';

/** 公开 SSR / llms.txt / sitemap / directory Redis 缓存失效端口（零进程内缓存） */
export interface GeoPublicCachePort {
  invalidateAnchorSlug(tenantSlug: string, storeSlug?: string | null): Promise<void>;
  bumpIndexVersion(): Promise<number>;
  recordCrawlerHit(anchorPageId: GeoAnchorPageId, dayKey: string): Promise<void>;
}

/** 935 桌面端执行派发端口（由 apps/api / job-worker 注入真实 DesktopHandsGateway） */
export interface GeoDesktopDispatchPort {
  dispatchProbeExecution(
    tenantId: TenantId,
    input: {
      readonly engine: DesktopProbeEngine;
      readonly keyword: string;
      readonly probeResultId: GeoProbeResultId;
      readonly idempotencyKey: string;
    },
  ): Promise<{ readonly executionId: string; readonly queuedOffline: boolean }>;

  dispatchSyndicatePublish(
    tenantId: TenantId,
    input: {
      readonly executionId: string;
      readonly contentId: GeoSyndicateContentId;
      readonly channel: 'ZHIHU' | 'BAIJIAHAO' | 'WECHAT_MP';
      readonly publishMode: 'AUTO_PUBLISH' | 'WECHAT_MASS_SEND' | 'WECHAT_DRAFT_ONLY';
      readonly title: string;
      readonly bodyMarkdown: string;
      readonly idempotencyKey: string;
    },
  ): Promise<{ readonly executionId: string; readonly queuedOffline: boolean }>;
}

/** GEO 异步任务入队端口（用于异常异步结算接力与生命周期自愈） */
export interface GeoJobEnqueuePort {
  enqueueDesktopExecSettled(payload: {
    readonly tenantId: TenantId;
    readonly desktopExecutionId?: string;
    readonly probeResultId?: GeoProbeResultId;
    readonly terminalClass: DesktopProbeTerminalClass;
    readonly evidence?: {
      readonly brandMentioned?: boolean;
      readonly brandRank?: number | null;
      readonly answerSummary?: string;
      readonly citedDomains?: string[];
      readonly citedUrlsJson?: Array<{ title?: string; url: string; domain: string }>;
      readonly competitorsMentioned?: string[];
      readonly screenshotCosKey?: string | null;
      readonly publishedUrl?: string | null;
    };
  }): Promise<void>;
}

/** 980 合规检查端口 */
export interface GeoComplianceCheckPort {
  checkFields(
    ctx: TenantContext,
    fields: Record<string, string>,
  ): Promise<{ readonly passed: boolean; readonly blockCount: number; readonly reasons: readonly string[] }>;
}

/** 积分只读预检端口（严禁越过逾额预校验最前置红线） */
export interface GeoCreditPrecheckPort {
  assertSufficientPoints(tenantId: TenantId, requiredPoints: number): Promise<void>;
}

/** 云端快检真实扣费端口（用于 CLOUD_LIGHT 付费探测 5 点/词计量扣费） */
export interface GeoCreditDeductPort {
  chargeCloudProbePoints(
    ctx: TenantContext,
    input: { readonly points: number; readonly idempotencyKey: string; readonly keywordCount: number },
  ): Promise<void>;
}

/** 云端公开检索端口（接入 open_web / WebSearchProvider，消除 CLOUD_LIGHT 占位返回） */
export interface GeoCloudSearchPort {
  searchPublicAnswers(query: string): Promise<{
    readonly answerSummary: string;
    readonly citedDomains: readonly string[];
    readonly citedUrls: ReadonlyArray<{ readonly title?: string; readonly url: string; readonly domain: string }>;
  }>;
}

/** 商家经营资料读取端口（复用 947 门店档案 + 976 记忆，消除冷启动首诊与 POI 体检硬编码） */
export interface GeoBusinessProfileReaderPort {
  readStoreProfile(
    tenantId: TenantId,
    storeId?: import('@lingshu/shared').StoreId | null,
  ): Promise<{
    readonly storeId?: import('@lingshu/shared').StoreId | null;
    readonly storeName?: string;
    readonly mainBusiness?: string;
    readonly city?: string;
    readonly address?: string;
    readonly contactPhone?: string;
    readonly businessHours?: string;
    readonly industryCode?: string;
  } | null>;
}

/** 订阅真源读取端口（不冗余存储 expiry_grace_deadline_at） */
export interface GeoSubscriptionReaderPort {
  getTenantSubscriptionSnapshot(tenantId: TenantId): Promise<{
    readonly planCode: PlanCode;
    readonly status: SubscriptionStatus;
    readonly gracePeriodEnd: Date | null;
  }>;
}
