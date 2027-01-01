import type {
  AssetId,
  DesktopProbeEngine,
  DesktopSlotId,
  FileId,
  GeoAnchorPageId,
  GeoProbeResultId,
  GeoSyndicateChannel,
  GeoSyndicateContentId,
  GeoSyndicatePublishMode,
  PlanCode,
  StoreId,
  SubscriptionStatus,
  TenantContext,
  TenantId,
  TenantIndustry,
  TenantSubIndustry,
} from '@lingshu/shared';
import type { DesktopProbeTerminalClass } from './domain/geo-downgrade.js';

/** 公开 SSR / llms.txt / sitemap / directory Redis 缓存失效端口（零进程内缓存） */
export interface GeoPublicCachePort {
  invalidateAnchorSlug(tenantSlug: string, storeSlug?: string | null): Promise<void>;
  bumpIndexVersion(): Promise<number>;
  recordCrawlerHit(anchorPageId: GeoAnchorPageId, dayKey: string): Promise<void>;
}

/** 933 干货信息卡单页数据结构 */
export interface GeoInfoCardSlide {
  readonly heading: string;
  readonly bullets: readonly string[];
  readonly footerLabel: string;
}

/** 933 干货信息卡离线渲染端口（由 Infra Adapter 实现，域层零依赖 @resvg/resvg-js） */
export interface GeoInfoCardRendererPort {
  renderSlidePng(slide: GeoInfoCardSlide): Promise<Buffer>;
}

/** 933 干货信息卡生成并落盘 COS 端口 */
export interface GeoInfoCardServicePort {
  renderAndStoreCardSet(
    ctx: TenantContext,
    input: {
      readonly brandName: string;
      readonly slides: readonly GeoInfoCardSlide[];
    },
  ): Promise<FileId[]>;
}

/** 933 竞品引用跟写上下文（PRO/ENTERPRISE 专属） */
export interface GeoCompetitorCitationContext {
  readonly domain: string;
  readonly title?: string;
  readonly url?: string;
  readonly snippet?: string;
}

/** 933 真实模型一稿多态改写输出 */
export interface GeoChannelVariantOutput {
  readonly title: string;
  readonly summary: string;
  readonly bodyMarkdown: string;
  readonly tags: readonly string[];
  readonly infoCardSlides: readonly GeoInfoCardSlide[];
  readonly chargedPoints: number;
}

/** 933 真实模型一稿多态改写端口（对接 @lingshu/model-runtime） */
export interface GeoContentRewriterPort {
  estimateMaxHoldPointsPerVariant(ctx: TenantContext, input: Parameters<GeoContentRewriterPort['rewriteForChannel']>[1]): Promise<number>;
  rewriteForChannel(
    ctx: TenantContext,
    input: {
      readonly keyword: string;
      readonly channel: GeoSyndicateChannel;
      readonly industry: TenantIndustry;
      readonly subIndustry: TenantSubIndustry | null;
      readonly brandName: string;
      readonly city?: string;
      readonly mainBusiness?: string;
      readonly formula: string;
      readonly competitorCitationContext?: GeoCompetitorCitationContext;
      readonly softAttributionCode?: string;
      readonly billingMode: 'TRIAL_WAIVED' | 'TENANT_METERED';
      readonly idempotencyKey: string;
      /** 流式预览：模型边写边回传标题/正文，供审核弹窗即时渲染 */
      readonly onProgress?: (partial: { readonly title?: string; readonly bodyMarkdown?: string }) => void;
    },
  ): Promise<GeoChannelVariantOutput>;
}

/** 935/933 桌面端执行派发端口（由 apps/api / job-worker 注入真实 DesktopHandsGateway） */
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
    tenantIdOrCtx: TenantId | TenantContext,
    input: {
      readonly executionId: string;
      readonly contentId: GeoSyndicateContentId;
      readonly channel: Exclude<GeoSyndicateChannel, 'MANUAL_PACK'>;
      readonly publishMode: Exclude<GeoSyndicatePublishMode, 'MANUAL_COPY_PACK'>;
      readonly title: string;
      readonly bodyMarkdown: string;
      readonly tags?: readonly string[];
      readonly mediaFileIds?: readonly string[];
      readonly targetSlotId?: DesktopSlotId | null;
      readonly allowOfflineQueue?: boolean;
      readonly idempotencyKey: string;
    },
  ): Promise<{ readonly executionId: string; readonly queuedOffline: boolean; readonly slotId?: DesktopSlotId }>;

  /** 933：小红书/抖音审核中作品列表直链二次回查（严格禁用 allowOfflineQueue，0 积分） */
  dispatchBackfillUrl?(
    ctx: TenantContext,
    input: {
      readonly executionId: string;
      readonly contentId: GeoSyndicateContentId;
      readonly channel: 'XIAOHONGSHU' | 'DOUYIN_IMAGETEXT';
      readonly targetSlotId?: DesktopSlotId | null;
      readonly expectedTitle: string;
      readonly backfillAttempt: 1 | 2 | 3;
      readonly idempotencyKey: string;
    },
  ): Promise<{ readonly executionId: string; readonly dispatched: boolean; readonly reason?: string }>;
}

/** 933 桌面端终态回调信封（透传 actionCode / contentId / backfillAttempt / errorCode） */
export interface GeoDesktopSettledEnqueuePayload {
  readonly tenantId: TenantId;
  readonly desktopExecutionId?: string;
  readonly probeResultId?: GeoProbeResultId;
  readonly actionCode?: string;
  readonly contentId?: GeoSyndicateContentId;
  readonly backfillAttempt?: 1 | 2 | 3;
  readonly errorCode?: string;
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
    readonly draftSaved?: boolean;
    readonly needsBackfillUrl?: boolean;
    readonly found?: boolean;
    readonly skippedReason?: string;
  };
}

/** GEO 异步任务入队端口（用于异常异步结算接力、错峰延迟派发与二次回查） */
export interface GeoJobEnqueuePort {
  enqueueDesktopExecSettled(payload: GeoDesktopSettledEnqueuePayload): Promise<void>;

  enqueueDelayedSyndicateDispatch?(payload: {
    readonly tenantId: TenantId;
    readonly contentId: GeoSyndicateContentId;
    readonly scheduleNonce: string;
    readonly delayMs: number;
    readonly idempotencyKey: string;
    readonly actorUserId?: string;
    readonly actorRole?: TenantContext['role'];
    readonly actorStoreId?: StoreId | null;
  }): Promise<void>;

  enqueueBackfillUrl?(payload: {
    readonly tenantId: TenantId;
    readonly contentId: GeoSyndicateContentId;
    readonly attempt: 1 | 2 | 3;
    readonly delayMs: number;
    readonly idempotencyKey: string;
  }): Promise<void>;
}

/** 980 合规检查端口（933 扩展可选 industry / channel，向后兼容 934 调用） */
export interface GeoComplianceCheckPort {
  checkFields(
    ctx: TenantContext,
    fields: Record<string, string>,
    options?: {
      readonly industry?: TenantIndustry;
      readonly channel?: GeoSyndicateChannel;
    },
  ): Promise<{ readonly passed: boolean; readonly blockCount: number; readonly reasons: readonly string[] }>;
}

/** 积分只读预检端口（严禁越过逾额预校验最前置红线，支持 TenantContext 以同时校验账户冻结与退款暂停桶） */
export interface GeoCreditPrecheckPort {
  assertSufficientPoints(tenantIdOrCtx: TenantId | TenantContext, requiredPoints: number): Promise<void>;
}

/** 云端快检真实扣费端口（用于 CLOUD_LIGHT 付费探测计量扣费；支持动态读取 pricing_meters 与执行前 Hold） */
export interface GeoCreditDeductPort {
  estimateCloudProbePoints?(ctx: TenantContext, keywordCount: number): Promise<number>;
  /** 执行前真实预冻结（PLATFORM_ABSORBED 时返回 holdId: null） */
  reserveCloudProbeHold?(
    ctx: TenantContext,
    input: { readonly keywordCount: number; readonly idempotencyKey: string },
  ): Promise<{ readonly holdId: string | null; readonly estimatedPoints: number }>;
  /** 按实际成功搜索词数结算 Hold（幂等由 holdId 保证） */
  settleCloudProbeHold?(
    ctx: TenantContext,
    input: { readonly holdId: string; readonly keywordCount: number },
  ): Promise<void>;
  /** 0 词结果或异常时强制释放 Hold（底层传 forceCancel: true） */
  releaseCloudProbeHold?(
    ctx: TenantContext,
    input: { readonly holdId: string; readonly reason: string },
  ): Promise<void>;
  chargeCloudProbePoints(
    ctx: TenantContext,
    input: { readonly points?: number; readonly idempotencyKey: string; readonly keywordCount: number },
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

/** 商家经营资料读取端口（复用 947 门店档案 + 976 记忆，933 补齐 subIndustry 与 brandName） */
export interface GeoBusinessProfileReaderPort {
  readStoreProfile(
    tenantId: TenantId,
    storeId?: StoreId | null,
  ): Promise<{
    readonly storeId?: StoreId | null;
    readonly brandName?: string;
    readonly storeName?: string;
    readonly mainBusiness?: string;
    readonly city?: string;
    readonly address?: string;
    readonly contactPhone?: string;
    readonly businessHours?: string;
    readonly industryCode?: string;
    readonly subIndustryCode?: TenantSubIndustry | null;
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

export interface GeoAssetReferenceInput {
  readonly idempotencyKey: string;
  readonly assetId: AssetId;
  readonly refType: 'GEO_ANCHOR_COVER' | 'GEO_ANCHOR_QR' | 'GEO_SYNDICATE_MEDIA';
  readonly refId: string;
  readonly displayName: string;
  readonly active: boolean;
  readonly sequence: number;
}

/** 932 素材库闭环端口：GEO 品牌名片与内容分发通过标准端口登记/释放引用保护与记录使用 */
export interface GeoAssetIntegrationPort {
  registerOrReleaseReference(ctx: TenantContext, input: GeoAssetReferenceInput): Promise<void>;
  /** 在名片发布同一租户事务内原子批量校验（存在性/门店兼容/非 BLOCKED）并登记释放引用 */
  syncReferencesInTx?(
    tx: import('@lingshu/db').TenantTx,
    ctx: TenantContext,
    items: readonly GeoAssetReferenceInput[],
    options?: { readonly targetStoreId?: StoreId | null },
  ): Promise<void>;
  recordUsage?(
    ctx: TenantContext,
    input: {
      readonly idempotencyKey: string;
      readonly assetId: AssetId;
      readonly platform: string;
      readonly accountId: string;
      readonly publishedAt: string;
    },
  ): Promise<void>;
}
