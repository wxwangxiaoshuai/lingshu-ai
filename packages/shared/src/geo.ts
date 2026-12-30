import { z } from 'zod';
import {
  GeoAnchorPageIdSchema,
  GeoKeywordIdSchema,
  GeoProbeResultIdSchema,
  GeoSyndicateContentIdSchema,
} from './ids.js';
import { HitlApprovalResolvedStateSchema } from './hitl-handoff.js';

/**
 * 无官网 GEO 三明治获客系统（Feature 934）核心枚举、权益与 A2UI 卡片契约（SSOT）
 */

export const GEO_PROBE_MODES = ['CLOUD_LIGHT', 'DESKTOP_REAL'] as const;
export const GeoProbeModeSchema = z.enum(GEO_PROBE_MODES);
export type GeoProbeMode = z.infer<typeof GeoProbeModeSchema>;

export const GEO_PROBE_MODE_LABELS: Readonly<Record<GeoProbeMode, string>> = {
  CLOUD_LIGHT: '云端快检',
  DESKTOP_REAL: '桌面端真探针',
};

export const GEO_PROBE_TRIGGER_SOURCES = ['COLD_START', 'MANUAL', 'PROACTIVE_ROUTINE'] as const;
export const GeoProbeTriggerSourceSchema = z.enum(GEO_PROBE_TRIGGER_SOURCES);
export type GeoProbeTriggerSource = z.infer<typeof GeoProbeTriggerSourceSchema>;

export const GEO_PROBE_RUN_STATUSES = [
  'RUNNING',
  'SUCCEEDED',
  'PARTIAL_FAILED',
  'FAILED',
  'CANCELLED',
] as const;
export const GeoProbeRunStatusSchema = z.enum(GEO_PROBE_RUN_STATUSES);
export type GeoProbeRunStatus = z.infer<typeof GeoProbeRunStatusSchema>;

export const DESKTOP_PROBE_ENGINES = ['DOUBAO', 'DEEPSEEK', 'YUANBAO'] as const;
export const DesktopProbeEngineSchema = z.enum(DESKTOP_PROBE_ENGINES);
export type DesktopProbeEngine = z.infer<typeof DesktopProbeEngineSchema>;

export const GEO_PROBE_ENGINES = [...DESKTOP_PROBE_ENGINES, 'CLOUD_OPEN_WEB'] as const;
export const GeoProbeEngineSchema = z.enum(GEO_PROBE_ENGINES);
export type GeoProbeEngine = z.infer<typeof GeoProbeEngineSchema>;

export const GEO_PROBE_ENGINE_LABELS: Readonly<Record<GeoProbeEngine, string>> = {
  DOUBAO: '豆包',
  DEEPSEEK: 'DeepSeek',
  YUANBAO: '腾讯元宝',
  CLOUD_OPEN_WEB: '全网云端检索',
};

/** 935 桌面端 GEO 探针与寄生分发动作码集合（含 933 四渠道发布 + 二次回查，均走 935 零积分） */
export const GEO_DESKTOP_ACTION_CODES = [
  'geo.probe.doubao',
  'geo.probe.deepseek',
  'geo.probe.yuanbao',
  'zhihu.article',
  'baijiahao.article',
  'wechat_mp.article',
  'toutiao.article',
  'xiaohongshu.note',
  'sohu.article',
  'douyin.imagetext',
  'xiaohongshu.backfill_url',
  'douyin.backfill_url',
] as const;

const GEO_DESKTOP_ACTION_CODE_SET = new Set<string>(GEO_DESKTOP_ACTION_CODES);

/** 判断桌面端动作码是否归属 GEO 探针或寄生分发链路 */
export function isGeoDesktopActionCode(actionCode: string | null | undefined): boolean {
  return Boolean(actionCode && GEO_DESKTOP_ACTION_CODE_SET.has(actionCode));
}

/** 平台脱敏信源图谱内容形态中文标签（禁止在管理端/C 端直接暴露英文枚举） */
export const GEO_CONTENT_FORM_LABELS: Readonly<Record<string, string>> = {
  QA_DEEP_ARTICLE: '知乎深度问答',
  NEWS_EXPLAINER: '百科/百家号解说',
  OFFICIAL_ARTICLE: '公众号官方文章',
  LOCAL_POI: '本地生活门店页',
  WEB_AUTHORITY: '全网高权重权威页',
};

/** 公开名录与信源图谱行业中文标签 */
export { TENANT_INDUSTRY_LABELS as GEO_INDUSTRY_LABELS } from './enums.js';

export const GEO_PROBE_RESULT_STATUSES = [
  'PENDING',
  'DISPATCHING',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
] as const;
export const GeoProbeResultStatusSchema = z.enum(GEO_PROBE_RESULT_STATUSES);
export type GeoProbeResultStatus = z.infer<typeof GeoProbeResultStatusSchema>;

export const GEO_KEYWORD_CATEGORIES = [
  'COMPARISON',
  'LOCAL_RECOMMEND',
  'PRICE_INQUIRY',
  'BRAND_TRUST',
  'SOLUTION_GUIDE',
  'GENERAL',
] as const;
export const GeoKeywordCategorySchema = z.enum(GEO_KEYWORD_CATEGORIES);
export type GeoKeywordCategory = z.infer<typeof GeoKeywordCategorySchema>;

export const GEO_KEYWORD_CATEGORY_LABELS: Readonly<Record<GeoKeywordCategory, string>> = {
  COMPARISON: '品牌对比',
  LOCAL_RECOMMEND: '本地推荐',
  PRICE_INQUIRY: '价格报价',
  BRAND_TRUST: '口碑避坑',
  SOLUTION_GUIDE: '方案选型',
  GENERAL: '通用买单词',
};

export const GEO_KEYWORD_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export const GeoKeywordStatusSchema = z.enum(GEO_KEYWORD_STATUSES);
export type GeoKeywordStatus = z.infer<typeof GeoKeywordStatusSchema>;

export const GEO_TEMPLATE_CODES = ['LOCAL_STORE', 'B2B_SERVICE', 'GENERAL'] as const;
export const GeoTemplateCodeSchema = z.enum(GEO_TEMPLATE_CODES);
export type GeoTemplateCode = z.infer<typeof GeoTemplateCodeSchema>;

export const GEO_TEMPLATE_LABELS: Readonly<Record<GeoTemplateCode, string>> = {
  LOCAL_STORE: '本地生活门店',
  B2B_SERVICE: 'B2B 企业服务',
  GENERAL: '通用标准名片',
};

export const GEO_INDEX_STATES = [
  'PREVIEW_NOINDEX',
  'INDEXABLE',
  'BLOCKED_NOINDEX',
  'DOWNGRADED_NOINDEX',
] as const;
export const GeoIndexStateSchema = z.enum(GEO_INDEX_STATES);
export type GeoIndexState = z.infer<typeof GeoIndexStateSchema>;

export const GEO_INDEX_STATE_LABELS: Readonly<Record<GeoIndexState, string>> = {
  PREVIEW_NOINDEX: '预览保护中（未开放收录）',
  INDEXABLE: '已开放全网 AI 收录',
  BLOCKED_NOINDEX: '合规/风控保护下线',
  DOWNGRADED_NOINDEX: '套餐限额暂停收录',
};

export const GEO_COMPLIANCE_STATES = ['PENDING', 'PASS', 'REJECTED'] as const;
export const GeoComplianceStateSchema = z.enum(GEO_COMPLIANCE_STATES);
export type GeoComplianceState = z.infer<typeof GeoComplianceStateSchema>;

export const GEO_SYNDICATE_CHANNELS = [
  'ZHIHU',
  'BAIJIAHAO',
  'WECHAT_MP',
  'TOUTIAO',
  'XIAOHONGSHU',
  'SOHU',
  'DOUYIN_IMAGETEXT',
  'MANUAL_PACK',
] as const;
export const GeoSyndicateChannelSchema = z.enum(GEO_SYNDICATE_CHANNELS);
export type GeoSyndicateChannel = z.infer<typeof GeoSyndicateChannelSchema>;

export const GEO_SYNDICATE_CHANNEL_LABELS: Readonly<Record<GeoSyndicateChannel, string>> = {
  ZHIHU: '知乎',
  BAIJIAHAO: '百家号',
  WECHAT_MP: '微信公众号',
  TOUTIAO: '今日头条',
  XIAOHONGSHU: '小红书',
  SOHU: '搜狐号',
  DOUYIN_IMAGETEXT: '抖音图文',
  MANUAL_PACK: '人工图文包',
};

/** 单槽位每日安全发布软护栏阈值（按东八区自然日统计） */
export const GEO_CHANNEL_DAILY_SOFT_LIMITS: Readonly<Record<GeoSyndicateChannel, number>> = {
  XIAOHONGSHU: 2,
  DOUYIN_IMAGETEXT: 2,
  TOUTIAO: 5,
  SOHU: 5,
  ZHIHU: 5,
  BAIJIAHAO: 5,
  WECHAT_MP: 1,
  MANUAL_PACK: Number.MAX_SAFE_INTEGER,
};

/** 寄生分发配图来源 */
export const GEO_MEDIA_SOURCES = [
  'NONE',
  'STORE_PHOTO',
  'UPLOADED',
  'INFOCARD_AUTO',
  'AI_GENERATED',
] as const;
export const GeoMediaSourceSchema = z.enum(GEO_MEDIA_SOURCES);
export type GeoMediaSource = z.infer<typeof GeoMediaSourceSchema>;

export const GEO_SYNDICATE_PUBLISH_MODES = [
  'AUTO_PUBLISH',
  'AUTO_DRAFT',
  'WECHAT_MASS_SEND',
  'WECHAT_DRAFT_ONLY',
  'MANUAL_COPY_PACK',
] as const;
export const GeoSyndicatePublishModeSchema = z.enum(GEO_SYNDICATE_PUBLISH_MODES);
export type GeoSyndicatePublishMode = z.infer<typeof GeoSyndicatePublishModeSchema>;

export const GEO_SYNDICATE_PUBLISH_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'SCHEDULED',
  'APPROVED',
  'DISPATCHING',
  'PUBLISHED',
  'DRAFT_SAVED',
  'FAILED',
  'CANCELLED',
  'NEED_HUMAN',
] as const;
export const GeoSyndicatePublishStatusSchema = z.enum(GEO_SYNDICATE_PUBLISH_STATUSES);
export type GeoSyndicatePublishStatus = z.infer<typeof GeoSyndicatePublishStatusSchema>;

export const GEO_POI_PLATFORMS = ['AMAP', 'BAIDU_MAP', 'DIANPING', 'DOUYIN_POI'] as const;
export const GeoPoiPlatformSchema = z.enum(GEO_POI_PLATFORMS);
export type GeoPoiPlatform = z.infer<typeof GeoPoiPlatformSchema>;

export const GEO_POI_PLATFORM_LABELS: Readonly<Record<GeoPoiPlatform, string>> = {
  AMAP: '高德地图',
  BAIDU_MAP: '百度地图',
  DIANPING: '大众点评',
  DOUYIN_POI: '抖音门店',
};

export const GEO_POI_AUDIT_STATUSES = ['CONSISTENT', 'MISMATCH', 'NOT_FOUND'] as const;
export const GeoPoiAuditStatusSchema = z.enum(GEO_POI_AUDIT_STATUSES);
export type GeoPoiAuditStatus = z.infer<typeof GeoPoiAuditStatusSchema>;

export const GEO_POI_AUDIT_SCOPES = ['NONE', 'PRIMARY_STORE', 'ALL_STORES'] as const;
export const GeoPoiAuditScopeSchema = z.enum(GEO_POI_AUDIT_SCOPES);
export type GeoPoiAuditScope = z.infer<typeof GeoPoiAuditScopeSchema>;

/** 公开托管根路径保留字（严禁租户/门店占用） */
export const GEO_RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'robots.txt',
  'sitemap.xml',
  'directory',
  'llms.txt',
  'api',
  'admin',
  'app',
  'health',
  'healthz',
  'metrics',
  'static',
  'assets',
  'favicon.ico',
  'p',
  'growth',
  'geo',
  'viral',
  'login',
  'register',
  'www',
  'settings',
  'workbench',
  'crm',
]);

/** 四档套餐 GEO 权益规格（由 packages/billing PlanSpec.geo 统一填充） */
export interface GeoPlanEntitlements {
  readonly maxIndexedStores: number;
  readonly maxIntentKeywords: number;
  readonly monthlyDesktopProbeWords: number;
  /** 工作台即兴桌面端 AI 搜店真机实测频控上限（TRIAL 为体验期总计，正式档为每日自然日上限） */
  readonly impromptuDesktopProbeLimit: number;
  readonly impromptuDesktopProbeWindow: 'TRIAL_LIFETIME' | 'DAILY_CST';
  readonly trialDiagnosisLimit: number;
  readonly trialDraftLimit: number;
  readonly poiAuditScope: GeoPoiAuditScope;
  readonly allowAutoRoutine: boolean;
  readonly allowFullRoiFunnel: boolean;
  readonly allowAutoPublish: boolean;
}

/** A2UI 业务卡 1：AI 搜店首诊与失分词体检卡 Props Schema */
export const GeoDiagnosisCardPropsSchema = z
  .object({
    diagnosisId: z.string().min(1).max(64),
    validCount:z.number().int().nonnegative().optional(),
    mentionRatePct: z.number().int().min(0).max(100),
    probeMode: GeoProbeModeSchema,
    lostKeywords: z
      .array(
        z
          .object({
            keyword: z.string().min(1).max(120),
            topCompetitor: z.string().max(80).optional(),
            probeResultId: z.string().min(1).max(64),
          })
          .strict(),
      )
      .max(10),
    previewAnchorPageId: z.string().min(1).max(64).optional(),
    previewAnchorUrl: z.string().url().optional(),
    upgradeHint: z.string().max(240).optional(),
  })
  .strict();
export type GeoDiagnosisCardProps = z.infer<typeof GeoDiagnosisCardPropsSchema>;

/** A2UI 业务卡 2：托管名片页活页同步与 L2 上线确认卡 Props Schema */
export const GeoAnchorSyncCardPropsSchema = z
  .object({
    anchorPageId: z.string().min(1).max(64),
    storeName: z.string().min(1).max(120),
    publicUrl: z.string().url(),
    diffFields: z
      .array(
        z
          .object({
            fieldLabel: z.string().min(1).max(64),
            before: z.string().max(400),
            after: z.string().max(400),
          })
          .strict(),
      )
      .max(8),
    compliancePassed: z.boolean(),
    approvalId: z.string().min(1).max(64),
    canDecide: z.boolean(),
    cannotDecideReason: z.string().max(200).optional(),
    resolvedState: z
      .enum(['PENDING', 'APPROVED', 'APPROVED_WITH_EDITS', 'REJECTED', 'EXPIRED', 'CANCELLED'])
      .default('PENDING'),
  })
  .strict();
export type GeoAnchorSyncCardProps = z.infer<typeof GeoAnchorSyncCardPropsSchema>;

/** A2UI 业务卡 3：寄生分发（知乎/百家号/公众号一键群发）审批与扫码恢复卡 Props Schema */
export const GeoPublishApprovalCardPropsSchema = z
  .object({
    contentId: z.string().min(1).max(64),
    channel: GeoSyndicateChannelSchema,
    title: z.string().min(1).max(200),
    summaryPreview: z.string().max(600),
    expectedUpdatedAt:z.string().datetime().optional(),
    bodyMarkdown:z.string().max(40000).optional(),
    softAttributionCode: z.string().max(120).optional(),
    compliancePassed: z.boolean(),
    /** 公众号当日剩余群发次数（null 表示未知，UI 展示“以微信后台实扣为准”） */
    remainingMassSendQuota: z.number().int().min(0).nullable().optional(),
    approvalId: z.string().min(1).max(64),
    executionId: z.string().max(64).optional(),
    /** 仅由 API 实时签发的短效 120s URL，严禁持久化到 agent_events */
    verifyQrImageUrl: z.string().url().optional(),
    verifyQrExpiresAtIso: z.string().datetime().optional(),
    canDecide: z.boolean(),
    cannotDecideReason: z.string().max(200).optional(),
    resolvedState: z
      .enum([
        'PENDING',
        'APPROVED',
        'APPROVED_WITH_EDITS',
        'REJECTED',
        'EXPIRED',
        'CANCELLED',
        'SUCCEEDED',
        'FAILED',
        'NEED_HUMAN',
      ])
      .default('PENDING'),
  })
  .strict();
export type GeoPublishApprovalCardProps = z.infer<typeof GeoPublishApprovalCardPropsSchema>;

/** 933 一稿多态审批卡单渠道变体条目 Props Schema */
export const GeoMultiSyndicateVariantItemSchema = z
  .object({
    contentId: GeoSyndicateContentIdSchema,
    keywordId: GeoKeywordIdSchema,
    keywordText: z.string().min(1).max(120),
    channel: GeoSyndicateChannelSchema,
    channelLabel: z.string().min(1).max(32),
    title: z.string().min(1).max(160),
    summaryPreview: z.string().max(400),
    publishMode: GeoSyndicatePublishModeSchema,
    complianceState: GeoComplianceStateSchema,
    complianceReasons: z.array(z.string().max(200)).max(10),
    mediaSource: GeoMediaSourceSchema,
    mediaCount: z.number().int().min(0).max(9),
    coverPreviewUrl: z.string().optional(),
    slotId: z.string().startsWith('dslot_').nullable(),
    slotLabel: z.string().max(80).nullable(),
    slotOnline: z.boolean(),
    todayPublishedCount: z.number().int().min(0),
    dailySoftLimit: z.number().int().min(1),
    overDailyLimit: z.boolean(),
    expectedUpdatedAt: z.string().datetime(),
  })
  .strict();
export type GeoMultiSyndicateVariantItem = z.infer<typeof GeoMultiSyndicateVariantItemSchema>;

/** A2UI 业务卡 4（933）：服务端强事务一稿多态多渠道审批卡 Props Schema */
export const GeoMultiSyndicateCardPropsSchema = z
  .object({
    approvalId: z.string().min(1),
    batchGroupId: z.string().min(1),
    storeName: z.string().min(1).max(80).optional(),
    recommendationReason: z.string().max(300),
    effectiveWeightTier: z.enum(['SUB_REALTIME', 'INDUSTRY_REALTIME', 'PRIOR_FALLBACK']),
    totalChargedPoints: z.number().int().min(0),
    variants: z.array(GeoMultiSyndicateVariantItemSchema).min(1).max(20),
    failedChannels: z
      .array(
        z.object({
          keywordId: GeoKeywordIdSchema,
          channel: GeoSyndicateChannelSchema,
          reason: z.string().max(200),
        }),
      )
      .max(20),
    canPublishFormal: z.boolean(),
    canDecide: z.boolean(),
    cannotDecideReason: z.string().max(160).optional(),
    resolvedState: HitlApprovalResolvedStateSchema.optional(),
  })
  .strict();
export type GeoMultiSyndicateCardProps = z.infer<typeof GeoMultiSyndicateCardPropsSchema>;

export const _GeoIdSchemasRef = {
  GeoAnchorPageIdSchema,
  GeoKeywordIdSchema,
  GeoProbeResultIdSchema,
  GeoSyndicateContentIdSchema,
} as const;
