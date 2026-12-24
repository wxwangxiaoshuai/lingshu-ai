import { z } from 'zod';
import { isAllowedMerchantPath } from './a2ui-actions.js';
import {
  AssetIdSchema,
  DesktopSlotIdSchema,
  FileIdSchema,
  HitlApprovalIdSchema,
  StoreIdSchema,
  ViralApprovalIdSchema,
  ViralDraftIdSchema,
  ViralGeneIdSchema,
  ViralMonitorIdSchema,
  ViralPublishItemIdSchema,
  ViralRadarItemIdSchema,
  ViralRenderJobIdSchema,
  ViralTaskIdSchema,
  WecomChannelEntryIdSchema,
  type AssetId,
  type DesktopSlotId,
  type FileId,
  type StoreId,
  type TenantId,
  type UserId,
  type ViralApprovalId,
  type ViralDraftId,
  type ViralGeneId,
  type ViralMonitorId,
  type ViralPublishItemId,
  type ViralRadarItemId,
  type ViralRenderJobId,
  type ViralTaskId,
} from './ids.js';
import { HitlApprovalResolvedStateSchema } from './hitl-handoff.js';

/**
 * 一键追爆内容工厂与多平台矩阵发布闭环（Feature 931）SSOT 共享契约
 */

/** 追爆内容来源枚举 */
export const VIRAL_SOURCE_TYPES = [
  'MANUAL_LINK',
  'MANUAL_IMAGE',
  'MANUAL_TEXT',
  'RADAR_KEYWORD',
  'RADAR_BENCHMARK',
  'GENE_REUSE',
] as const;
export const ViralSourceTypeSchema = z.enum(VIRAL_SOURCE_TYPES);
export type ViralSourceType = z.infer<typeof ViralSourceTypeSchema>;

export const VIRAL_SOURCE_TYPE_LABELS: Readonly<Record<ViralSourceType, string>> = {
  MANUAL_LINK: '手动链接',
  MANUAL_IMAGE: '手动截图',
  MANUAL_TEXT: '手动口播文',
  RADAR_KEYWORD: '行业词雷达',
  RADAR_BENCHMARK: '对标账号巡检',
  GENE_REUSE: '复用爆款基因',
};

/** 追爆支持的目标平台（与 935 DesktopPlatform 保持全小写一致） */
export const VIRAL_PLATFORMS = [
  'douyin',
  'xiaohongshu',
  'wechat_channels',
  'wechat_mp',
  'toutiao',
] as const;
export const ViralPlatformSchema = z.enum(VIRAL_PLATFORMS);
export type ViralPlatform = z.infer<typeof ViralPlatformSchema>;

export const VIRAL_PLATFORM_LABELS: Readonly<Record<ViralPlatform, string>> = {
  douyin: '抖音',
  xiaohongshu: '小红书',
  wechat_channels: '视频号',
  wechat_mp: '公众号',
  toutiao: '今日头条',
};

/** 追爆内容形态 */
export const VIRAL_CONTENT_FORMATS = ['IMAGE_NOTE', 'LIGHT_VIDEO', 'SPOKEN_SCRIPT'] as const;
export const ViralContentFormatSchema = z.enum(VIRAL_CONTENT_FORMATS);
export type ViralContentFormat = z.infer<typeof ViralContentFormatSchema>;

export const VIRAL_CONTENT_FORMAT_LABELS: Readonly<Record<ViralContentFormat, string>> = {
  IMAGE_NOTE: '图文笔记',
  LIGHT_VIDEO: '轻量短视频',
  SPOKEN_SCRIPT: '口播脚本',
};

/** 零时间轴轻量自动成片 3 条确定性路径 */
export const LIGHT_VIDEO_PATHS = ['PHOTO_KEN_BURNS', 'CLIPS_MONTAGE', 'TALKING_HEAD_WRAP'] as const;
export const LightVideoPathSchema = z.enum(LIGHT_VIDEO_PATHS);
export type LightVideoPath = z.infer<typeof LightVideoPathSchema>;

export const LIGHT_VIDEO_PATH_LABELS: Readonly<Record<LightVideoPath, string>> = {
  PHOTO_KEN_BURNS: '实拍图动态口播',
  CLIPS_MONTAGE: '碎毛片一键混剪',
  TALKING_HEAD_WRAP: '真人原片字幕包装',
};

/** 对标监控类型与高潜灵敏度 */
export const VIRAL_MONITOR_TYPES = ['KEYWORD', 'BENCHMARK_ACCOUNT'] as const;
export const ViralMonitorTypeSchema = z.enum(VIRAL_MONITOR_TYPES);
export type ViralMonitorType = z.infer<typeof ViralMonitorTypeSchema>;

export const VIRAL_MONITOR_STATUSES = ['ACTIVE', 'PAUSED_OVER_QUOTA', 'DISABLED'] as const;
export const ViralMonitorStatusSchema = z.enum(VIRAL_MONITOR_STATUSES);
export type ViralMonitorStatus = z.infer<typeof ViralMonitorStatusSchema>;

export const VIRAL_SENSITIVITIES = ['LOOSE', 'STANDARD', 'STRICT'] as const;
export const ViralSensitivitySchema = z.enum(VIRAL_SENSITIVITIES);
export type ViralSensitivity = z.infer<typeof ViralSensitivitySchema>;

export const VIRAL_SENSITIVITY_LABELS: Readonly<Record<ViralSensitivity, string>> = {
  LOOSE: '宽松（互动 ≥ 1.5 倍）',
  STANDARD: '标准（互动 ≥ 2 倍）',
  STRICT: '严格（互动 ≥ 3 倍）',
};

/** 平台内置免版权 BGM 清单（COS 路径 platform/viral/bgm/{id}.mp3） */
export const VIRAL_BGM_IDS = [
  'bgm_none',
  'bgm_rhythm',
  'bgm_warm',
  'bgm_knowledge',
  'bgm_store_lively',
  'bgm_fresh_seed',
] as const;
export const ViralBgmIdSchema = z.enum(VIRAL_BGM_IDS);
export type ViralBgmId = z.infer<typeof ViralBgmIdSchema>;

export interface ViralBgmManifestEntry {
  readonly id: ViralBgmId;
  readonly label: string;
  readonly cosKey: string | null;
}

export const VIRAL_BGM_MANIFEST: readonly ViralBgmManifestEntry[] = [
  { id: 'bgm_none', label: '无背景音乐', cosKey: null },
  { id: 'bgm_rhythm', label: '轻快节奏（探店/种草）', cosKey: 'platform/viral/bgm/bgm_rhythm.mp3' },
  { id: 'bgm_warm', label: '温暖治愈（案例/故事）', cosKey: 'platform/viral/bgm/bgm_warm.mp3' },
  { id: 'bgm_knowledge', label: '干货科普（口播/测评）', cosKey: 'platform/viral/bgm/bgm_knowledge.mp3' },
  { id: 'bgm_store_lively', label: '门店烟火（餐饮/美业）', cosKey: 'platform/viral/bgm/bgm_store_lively.mp3' },
  { id: 'bgm_fresh_seed', label: '清新种草（生活/日用）', cosKey: 'platform/viral/bgm/bgm_fresh_seed.mp3' },
] as const;

/** 无紫色 3 款字幕预设 */
export const VIRAL_SUBTITLE_STYLES = [
  'sub_clean_stroke',
  'sub_warm_highlight',
  'sub_white_capsule',
] as const;
export const ViralSubtitleStyleSchema = z.enum(VIRAL_SUBTITLE_STYLES);
export type ViralSubtitleStyle = z.infer<typeof ViralSubtitleStyleSchema>;

export const VIRAL_SUBTITLE_STYLE_LABELS: Readonly<Record<ViralSubtitleStyle, string>> = {
  sub_clean_stroke: '清爽白字黑边',
  sub_warm_highlight: '暖金重点高亮',
  sub_white_capsule: '白底黑字胶囊',
};

/** 追爆任务汇总态、审批态、渲染态与发布明细态 */
export const VIRAL_TASK_STATUSES = [
  'DECONSTRUCTING',
  'DECONSTRUCT_FAILED',
  'DRAFTING',
  'READY',
  'PENDING_APPROVAL',
  'PUBLISHING',
  'NEED_HUMAN',
  'NEEDS_RECONCILE',
  'PUBLISHED',
  'PARTIAL_SUCCESS',
  'FAILED',
  'CANCELLED',
] as const;
export const ViralTaskStatusSchema = z.enum(VIRAL_TASK_STATUSES);
export type ViralTaskStatus = z.infer<typeof ViralTaskStatusSchema>;

export const VIRAL_TASK_STATUS_LABELS: Readonly<Record<ViralTaskStatus, string>> = {
  DECONSTRUCTING: '拆解中',
  DECONSTRUCT_FAILED: '拆解失败',
  DRAFTING: '草稿微调中',
  READY: '待发布',
  PENDING_APPROVAL: '待审批',
  PUBLISHING: '发布中',
  NEED_HUMAN: '待人工验证',
  NEEDS_RECONCILE: '待核实防重发',
  PUBLISHED: '已发布',
  PARTIAL_SUCCESS: '部分发布成功',
  FAILED: '发布失败',
  CANCELLED: '已取消',
};

export const VIRAL_APPROVAL_STATUSES = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'SUPERSEDED',
  'CANCELLED',
] as const;
export const ViralApprovalStatusSchema = z.enum(VIRAL_APPROVAL_STATUSES);
export type ViralApprovalStatus = z.infer<typeof ViralApprovalStatusSchema>;

export const VIRAL_RENDER_JOB_STATUSES = [
  'QUEUED',
  'RUNNING',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
] as const;
export const ViralRenderJobStatusSchema = z.enum(VIRAL_RENDER_JOB_STATUSES);
export type ViralRenderJobStatus = z.infer<typeof ViralRenderJobStatusSchema>;

export const VIRAL_PUBLISH_ITEM_STATUSES = [
  'SCHEDULED',
  'DISPATCHING',
  'PUBLISHING',
  'NEED_HUMAN',
  'NEEDS_RECONCILE',
  'PUBLISHED',
  'FAILED',
  'CANCELLED',
] as const;
export const ViralPublishItemStatusSchema = z.enum(VIRAL_PUBLISH_ITEM_STATUSES);
export type ViralPublishItemStatus = z.infer<typeof ViralPublishItemStatusSchema>;

export const VIRAL_PUBLISH_ITEM_STATUS_LABELS: Readonly<Record<ViralPublishItemStatus, string>> = {
  SCHEDULED: '已排期',
  DISPATCHING: '派发中',
  PUBLISHING: '发布中',
  NEED_HUMAN: '待人工验证',
  NEEDS_RECONCILE: '待核实',
  PUBLISHED: '已发布',
  FAILED: '发布失败',
  CANCELLED: '已取消',
};

export const VIRAL_METRICS_WINDOWS = ['24H', '72H', '168H', 'MANUAL'] as const;
export const ViralMetricsWindowSchema = z.enum(VIRAL_METRICS_WINDOWS);
export type ViralMetricsWindow = z.infer<typeof ViralMetricsWindowSchema>;

export const VIRAL_COMPLIANCE_STATUSES = ['PASS', 'WARNING', 'BLOCKED'] as const;
export const ViralComplianceStatusSchema = z.enum(VIRAL_COMPLIANCE_STATUSES);
export type ViralComplianceStatus = z.infer<typeof ViralComplianceStatusSchema>;

export const VIRAL_DIFF_CHECK_STATUSES = ['PASS', 'BLOCKED'] as const;
export const ViralDiffCheckStatusSchema = z.enum(VIRAL_DIFF_CHECK_STATUSES);
export type ViralDiffCheckStatus = z.infer<typeof ViralDiffCheckStatusSchema>;

export const VIRAL_DESKTOP_ACTION_CODES = [
  'douyin.video',
  'wechat_channels.video',
  'viral.benchmark_sweep',
  'viral.metrics_collect',
] as const;
export type ViralDesktopActionCode = (typeof VIRAL_DESKTOP_ACTION_CODES)[number];

const VIRAL_DESKTOP_ACTION_CODE_SET = new Set<string>(VIRAL_DESKTOP_ACTION_CODES);

export function isViralDesktopActionCode(actionCode: string | null | undefined): boolean {
  return Boolean(actionCode && VIRAL_DESKTOP_ACTION_CODE_SET.has(actionCode));
}

/** 931 桌面端超时常量（与 935 写入侧及 sweeper 严格对齐，单位 ms） */
export const VIRAL_DESKTOP_TIMEOUTS_MS = {
  /** 滑块/二次验证人工接管上限：15 分钟 */
  NEED_HUMAN: 15 * 60 * 1000,
  /** 短视频上传与发表上限：30 分钟 */
  RUNNING_UPLOAD: 30 * 60 * 1000,
  /** 派发等待桌面端 ACK 上限：30 秒 */
  DISPATCH_ACK: 30 * 1000,
} as const;

/** 三段式结构化正文（供 BR-16 跨平台差异化比对） */
export const ViralDraftSectionsSchema = z
  .object({
    opening: z.string().max(1000),
    body: z.string().max(5000),
    cta: z.string().max(1000),
  })
  .strict();
export type ViralDraftSections = z.infer<typeof ViralDraftSectionsSchema>;

/** 轻量短视频单张分镜卡片结构（3–6 段） */
export const ViralStoryboardSegmentSchema = z
  .object({
    segmentId: z.string().trim().min(1).max(64),
    order: z.number().int().min(1).max(6),
    timeRangeLabel: z.string().trim().max(32).optional(),
    assetId: AssetIdSchema.nullable().optional(),
    assetTitle: z.string().max(120).optional(),
    spokenText: z.string().trim().min(1).max(600),
    aiHookEnabled: z.boolean().optional(),
    durationSec: z.number().min(1).max(30).optional(),
  })
  .strict();
export type ViralStoryboardSegment = z.infer<typeof ViralStoryboardSegmentSchema>;

/** 视频包装参数 */
export const ViralVideoPackSchema = z
  .object({
    lightVideoPath: LightVideoPathSchema.default('PHOTO_KEN_BURNS'),
    voiceId: z.string().trim().min(1).max(64).default('voice_female_warm'),
    bgmId: ViralBgmIdSchema.default('bgm_rhythm'),
    subtitleStyle: ViralSubtitleStyleSchema.default('sub_clean_stroke'),
  })
  .strict();
export type ViralVideoPack = z.infer<typeof ViralVideoPackSchema>;

/** 四档套餐追爆权益规格（SSOT） */
export const ViralPlanEntitlementsSchema = z
  .object({
    maxKeywords: z.number().int().min(0).max(1000),
    maxBenchmarkAccounts: z.number().int().min(0).max(1000),
    sweepCadence: z.enum(['WEEKLY_2', 'DAILY_1', 'DAILY_2']),
    allowAutoMatrixSchedule: z.boolean(),
    /** null 表示不限次；TRIAL 固定为 3（按当前体验订阅区间 [periodStart, periodEnd) 计算） */
    trialManualPublishLimit: z.number().int().positive().nullable(),
  })
  .strict();
export type ViralPlanEntitlements = z.infer<typeof ViralPlanEntitlementsSchema>;

/** A2UI 卡片 1：爆款拆解卡 Props Schema */
export const ViralDeconstructCardPropsSchema = z
  .object({
    taskId: ViralTaskIdSchema,
    title: z.string().min(1).max(160),
    sourceLabel: z.string().min(1).max(64),
    hookType: z.string().min(1).max(64),
    recommendedFormat: ViralContentFormatSchema,
    highlights: z.array(z.string().min(1).max(200)).min(1).max(5),
    viralCenterPath: z.string().refine(isAllowedMerchantPath, '必须是商家端白名单站内路由'),
    resolvedState: z.enum(['ACTIVE', 'GENERATED', 'ERROR']).default('ACTIVE'),
  })
  .strict();
export type ViralDeconstructCardProps = z.infer<typeof ViralDeconstructCardPropsSchema>;

/** A2UI 卡片 2：追爆草稿与审批卡 Props Schema（严格对齐 R2-P1-1） */
export const ViralDraftCardPropsSchema = z
  .object({
    taskId: ViralTaskIdSchema,
    draftId: ViralDraftIdSchema,
    draftVersion: z.number().int().min(1),
    platform: ViralPlatformSchema,
    platformLabel: z.string().min(1).max(32),
    contentFormat: ViralContentFormatSchema,
    title: z.string().min(1).max(160),
    summaryPreview: z.string().max(400),
    complianceStatus: ViralComplianceStatusSchema,
    diffCheckStatus: ViralDiffCheckStatusSchema,
    storyboardThumbs: z.array(z.string().max(400)).max(6).default([]),
    approvalId: z.union([ViralApprovalIdSchema, HitlApprovalIdSchema]).optional(),
    canDecide: z.boolean().optional(),
    cannotDecideReason: z.string().max(200).optional(),
    resolvedState: HitlApprovalResolvedStateSchema.optional(),
  })
  .strict();
export type ViralDraftCardProps = z.infer<typeof ViralDraftCardPropsSchema>;

/** A2UI 卡片 3：追爆矩阵发布状态卡 Props Schema */
export const ViralPublishCardItemSchema = z
  .object({
    publishItemId: ViralPublishItemIdSchema,
    platform: ViralPlatformSchema,
    platformLabel: z.string().min(1).max(32),
    accountDisplayName: z.string().min(1).max(80),
    status: ViralPublishItemStatusSchema,
    canRetry: z.boolean().optional(),
    canReconcile: z.boolean().optional(),
    publishedUrl: z.string().max(500).nullable().optional(),
  })
  .strict();
export type ViralPublishCardItem = z.infer<typeof ViralPublishCardItemSchema>;

export const ViralPublishCardPropsSchema = z
  .object({
    taskId: ViralTaskIdSchema,
    taskStatus: ViralTaskStatusSchema,
    summaryText: z.string().min(1).max(240),
    items: z.array(ViralPublishCardItemSchema).min(1).max(20),
    roiRoutePath: z.string().refine(isAllowedMerchantPath, '必须是商家端白名单站内路由'),
  })
  .strict();
export type ViralPublishCardProps = z.infer<typeof ViralPublishCardPropsSchema>;

/** REST API 请求校验 Schema */
export const PutViralMonitorsBodySchema = z
  .object({
    storeId: StoreIdSchema.optional(),
    sensitivity: ViralSensitivitySchema.default('STANDARD'),
    keywords: z
      .array(
        z.object({
          id: ViralMonitorIdSchema.optional(),
          value: z.string().trim().min(1).max(60),
          status: ViralMonitorStatusSchema.default('ACTIVE'),
        }),
      )
      .max(200),
    benchmarkAccounts: z
      .array(
        z.object({
          id: ViralMonitorIdSchema.optional(),
          platform: ViralPlatformSchema,
          targetValue: z.string().trim().min(1).max(240),
          displayName: z.string().trim().min(1).max(80),
          status: ViralMonitorStatusSchema.default('ACTIVE'),
        }),
      )
      .max(200),
  })
  .strict();
export type PutViralMonitorsBody = z.infer<typeof PutViralMonitorsBodySchema>;

export const FeedViralTaskBodySchema = z
  .object({
    storeId: StoreIdSchema.optional(),
    inputType: z.enum(['MANUAL_LINK', 'MANUAL_IMAGE', 'MANUAL_TEXT']),
    referenceLink: z.string().trim().max(1000).optional(),
    imageFileIds: z.array(FileIdSchema).max(6).optional(),
    referenceText: z.string().trim().max(5000).optional(),
    radarItemId: ViralRadarItemIdSchema.optional(),
    geneId: ViralGeneIdSchema.optional(),
    idempotencyKey: z.string().trim().min(4).max(128),
  })
  .strict();
export type FeedViralTaskBody = z.infer<typeof FeedViralTaskBodySchema>;

export const GenerateViralDraftsBodySchema = z
  .object({
    platforms: z.array(ViralPlatformSchema).min(1).max(5),
    formats: z.array(ViralContentFormatSchema).min(1).max(3),
    attributionHookType: z.enum(['SECRET_CODE', 'QRCODE', 'PAGE_PARAM', 'NONE']).default('SECRET_CODE'),
    geneId: ViralGeneIdSchema.optional(),
    idempotencyKey: z.string().trim().min(4).max(128),
  })
  .strict();
export type GenerateViralDraftsBody = z.infer<typeof GenerateViralDraftsBodySchema>;

export const UpdateViralDraftBodySchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    title: z.string().trim().min(1).max(200).optional(),
    bodyText: z.string().max(10000).optional(),
    sections: ViralDraftSectionsSchema.optional(),
    hashtags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    scriptText: z.string().max(10000).optional(),
    storyboard: z.array(ViralStoryboardSegmentSchema).min(1).max(6).optional(),
    videoPack: ViralVideoPackSchema.optional(),
    wecomChannelEntryId: WecomChannelEntryIdSchema.nullable().optional(),
  })
  .strict();
export type UpdateViralDraftBody = z.infer<typeof UpdateViralDraftBodySchema>;

export const RenderViralDraftBodySchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    idempotencyKey: z.string().trim().min(4).max(128),
  })
  .strict();
export type RenderViralDraftBody = z.infer<typeof RenderViralDraftBodySchema>;

export const PublishViralTaskBodySchema = z
  .object({
    targets: z
      .array(
        z
          .object({
            draftId: ViralDraftIdSchema,
            expectedVersion: z.number().int().min(1),
            contentSnapshotHash: z.string().trim().min(16).max(128),
            accountSlotId: DesktopSlotIdSchema,
            scheduledAt: z.string().datetime().nullable().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(20),
    idempotencyKey: z.string().trim().min(4).max(128),
  })
  .strict();
export type PublishViralTaskBody = z.infer<typeof PublishViralTaskBodySchema>;

export const DecideViralApprovalBodySchema = z
  .object({
    decision: z.enum(['APPROVED', 'REJECTED']),
    note: z.string().trim().max(400).optional(),
  })
  .strict();
export type DecideViralApprovalBody = z.infer<typeof DecideViralApprovalBodySchema>;

export const ReconcileViralPublishBodySchema = z
  .object({
    action: z.enum(['AUTO_CHECK', 'MANUAL_CONFIRM']),
    conclusion: z.enum(['CONFIRMED_PUBLISHED', 'CONFIRMED_UNSUBMITTED', 'STILL_UNKNOWN']).optional(),
    evidenceRef: z
      .object({
        publishedUrl: z.string().trim().max(500).optional(),
        platformWorkId: z.string().trim().max(128).optional(),
        proofNote: z.string().trim().max(400).optional(),
        preSubmitAbortProof: z.boolean().optional(),
        platformRejectProof: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type ReconcileViralPublishBody = z.infer<typeof ReconcileViralPublishBodySchema>;

export const DesktopPreSubmitCheckBodySchema = z
  .object({
    desktopExecutionId: z.string().trim().min(1).max(64),
    publishItemId: ViralPublishItemIdSchema,
  })
  .strict();
export type DesktopPreSubmitCheckBody = z.infer<typeof DesktopPreSubmitCheckBodySchema>;

/** 核心跨端 DTO */
export interface ViralMonitorDto {
  readonly id: ViralMonitorId;
  readonly tenantId: TenantId;
  readonly storeId: StoreId;
  readonly monitorType: ViralMonitorType;
  readonly platform: ViralPlatform | null;
  readonly targetValue: string;
  readonly displayName: string;
  readonly sensitivity: ViralSensitivity;
  readonly status: ViralMonitorStatus;
  readonly lastSweptAt: string | null;
}

export interface ViralPublishItemDto {
  readonly id: ViralPublishItemId;
  readonly tenantId: TenantId;
  readonly storeId: StoreId;
  readonly taskId: ViralTaskId;
  readonly draftId: ViralDraftId;
  readonly draftVersion: number;
  readonly targetSnapshotHash: string;
  readonly approvalId: ViralApprovalId | null;
  readonly platform: ViralPlatform;
  readonly accountSlotId: DesktopSlotId;
  readonly accountDisplayName: string;
  readonly authorizerUserId: UserId;
  readonly scheduledAt: string | null;
  readonly status: ViralPublishItemStatus;
  readonly desktopExecutionId: string | null;
  readonly failureConfirmedUnsubmitted: boolean;
  readonly publishedUrl: string | null;
  readonly platformWorkId: string | null;
  readonly metricsStatus: 'SCHEDULED' | 'COLLECTED' | 'UNAVAILABLE' | 'FAILED';
  readonly publishedAt: string | null;
  readonly createdAt: string;
}

export const _ViralIdSchemasRef = {
  ViralMonitorIdSchema,
  ViralRadarItemIdSchema,
  ViralGeneIdSchema,
  ViralTaskIdSchema,
  ViralDraftIdSchema,
  ViralApprovalIdSchema,
  ViralRenderJobIdSchema,
  ViralPublishItemIdSchema,
  AssetIdSchema,
  FileIdSchema,
} as const;
export type { AssetId, DesktopSlotId, FileId, StoreId, TenantId, UserId };
