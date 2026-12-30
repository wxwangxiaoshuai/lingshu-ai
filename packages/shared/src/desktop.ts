import { z } from 'zod';
import {
  AssetIdSchema,
  DesktopAssetFolderIdSchema,
  DesktopAssetSyncBatchIdSchema,
  type AssetId,
  type DesktopAssetSyncBatchId,
} from './ids.js';
import {
  AssetComplianceStatusSchema,
  AssetMediaTypeSchema,
  type AssetComplianceStatus,
  type AssetMediaType,
} from './assets.js';
import { isAllowedMerchantPath } from './a2ui-actions.js';

/**
 * 935/933 桌面端执行平台枚举（SSOT，全小写规范）
 * 供 apps/api 路由、packages/core-domains 适配器与前端桌面端控制台共用
 */
export const DESKTOP_PLATFORMS = [
  'zhihu',
  'baijiahao',
  'wechat_mp',
  'toutiao',
  'xiaohongshu',
  'sohu',
  'douyin',
  'wechat_channels',
  'dianping',
  'generic',
] as const;

export const DesktopPlatformSchema = z.enum(DESKTOP_PLATFORMS);
export type DesktopPlatform = z.infer<typeof DesktopPlatformSchema>;

/** 桌面端平台中文展示名（严禁界面暴露英文枚举） */
export const DESKTOP_PLATFORM_LABELS: Readonly<Record<DesktopPlatform, string>> = {
  zhihu: '知乎',
  baijiahao: '百家号',
  wechat_mp: '微信公众号',
  toutiao: '今日头条',
  xiaohongshu: '小红书',
  sohu: '搜狐号',
  douyin: '抖音',
  wechat_channels: '视频号',
  dianping: '大众点评',
  generic: '通用浏览',
};

/** 925 公域站内搜爆款与单条深挖支持的平台（按默认优先级排序：抖音 > 小红书 > 知乎） */
export const CONTENT_INTEL_PLATFORMS = ['douyin', 'xiaohongshu', 'zhihu'] as const;
export const ContentIntelPlatformSchema = z.enum(CONTENT_INTEL_PLATFORMS);
export type ContentIntelPlatform = z.infer<typeof ContentIntelPlatformSchema>;

/** 925 追爆作品真实效果回采支持的平台（视频号仅限创作者后台自家作品回采） */
export const VIRAL_METRICS_PLATFORMS = ['douyin', 'xiaohongshu', 'zhihu', 'wechat_channels'] as const;
export type ViralMetricsPlatform = (typeof VIRAL_METRICS_PLATFORMS)[number];

/** 925 桌面端新增内容情报与多引擎 GEO 实时探针动作码 */
export const DESKTOP_INTEL_ACTION_CODES = [
  'content.search',
  'content.inspect',
  'geo.probe.batch',
] as const;
export const DesktopIntelActionCodeSchema = z.enum(DESKTOP_INTEL_ACTION_CODES);
export type DesktopIntelActionCode = z.infer<typeof DesktopIntelActionCodeSchema>;

/** 924 桌面端公域评论区只读巡检与安全辅助预填动作码（物理零自动发送） */
export const DESKTOP_COMMENT_ACTION_CODES = [
  'comments.scan',
  'comments.prefill_reply',
] as const;
export const DesktopCommentActionCodeSchema = z.enum(DESKTOP_COMMENT_ACTION_CODES);
export type DesktopCommentActionCode = z.infer<typeof DesktopCommentActionCodeSchema>;

/** 923 桌面端门店 POI 与公开评价只读采集动作码（物理零写操作） */
export const DESKTOP_MAP_POI_ACTION_CODES = ['poi.reviews.scan'] as const;
export const DesktopMapPoiActionCodeSchema = z.enum(DESKTOP_MAP_POI_ACTION_CODES);
export type DesktopMapPoiActionCode = z.infer<typeof DesktopMapPoiActionCodeSchema>;

/** 922 桌面端本机授权目录同步动作码（DEVICE_LOCAL 作用域，严禁传绝对路径） */
export const DESKTOP_LOCAL_ACTION_CODES = ['folder.sync'] as const;
export const DesktopLocalActionCodeSchema = z.enum(DESKTOP_LOCAL_ACTION_CODES);
export type DesktopLocalActionCode = z.infer<typeof DesktopLocalActionCodeSchema>;

/** 922 授权目录状态 */
export const DESKTOP_ASSET_FOLDER_STATUSES = ['ACTIVE', 'DIRECTORY_MISSING', 'REMOVED'] as const;
export const DesktopAssetFolderStatusSchema = z.enum(DESKTOP_ASSET_FOLDER_STATUSES);
export type DesktopAssetFolderStatus = z.infer<typeof DesktopAssetFolderStatusSchema>;

/** 922 同步触发来源 */
export const DESKTOP_FOLDER_SYNC_TRIGGERS = [
  'MANUAL',
  'AUTO_WATCH',
  'WEB_REMOTE',
  'AGENT_CHAT',
  'DRAG_DROP',
] as const;
export const DesktopFolderSyncTriggerSchema = z.enum(DESKTOP_FOLDER_SYNC_TRIGGERS);
export type DesktopFolderSyncTrigger = z.infer<typeof DesktopFolderSyncTriggerSchema>;

/** 922 素材理解模式（防积分刺客双保险） */
export const DESKTOP_SYNC_UNDERSTAND_MODES = ['LATEST_20', 'ALL', 'STORED_ONLY'] as const;
export const DesktopSyncUnderstandModeSchema = z.enum(DESKTOP_SYNC_UNDERSTAND_MODES);
export type DesktopSyncUnderstandMode = z.infer<typeof DesktopSyncUnderstandModeSchema>;

/** 922 同步批次状态 */
export const DESKTOP_SYNC_BATCH_STATUSES = [
  'SYNCING',
  'COMPLETED',
  'PARTIAL_BLOCKED',
  'FAILED',
  'CANCELLED',
] as const;
export const DesktopSyncBatchStatusSchema = z.enum(DESKTOP_SYNC_BATCH_STATUSES);
export type DesktopSyncBatchStatus = z.infer<typeof DesktopSyncBatchStatusSchema>;

/** 922 批次播报处理状态 */
export const DESKTOP_SYNC_BROADCAST_STATUSES = [
  'PENDING',
  'EMITTED',
  'SKIPPED_RATE_LIMIT',
  'SKIPPED_PLAN',
  'SKIPPED_EMPTY',
] as const;
export const DesktopSyncBroadcastStatusSchema = z.enum(DESKTOP_SYNC_BROADCAST_STATUSES);
export type DesktopSyncBroadcastStatus = z.infer<typeof DesktopSyncBroadcastStatusSchema>;

/** 922 套餐播报能力阶梯 */
export const DESKTOP_SYNC_BROADCAST_MODES = ['NONE', 'BASIC', 'OPPORTUNITY'] as const;
export const DesktopSyncBroadcastModeSchema = z.enum(DESKTOP_SYNC_BROADCAST_MODES);
export type DesktopSyncBroadcastMode = z.infer<typeof DesktopSyncBroadcastModeSchema>;

/** 922 商业机会确定性诊断类型 */
export const ASSET_GROWTH_OPPORTUNITY_TYPES = [
  'GEO_ANCHOR_GAP',
  'VIRAL_CONTENT_READY',
  'WECOM_MOMENTS_READY',
] as const;
export const AssetGrowthOpportunityTypeSchema = z.enum(ASSET_GROWTH_OPPORTUNITY_TYPES);
export type AssetGrowthOpportunityType = z.infer<typeof AssetGrowthOpportunityTypeSchema>;

/** 922 四档订阅套餐桌面素材同步权益规格（SSOT） */
export interface DesktopAssetSyncPlanEntitlements {
  readonly maxFoldersPerDevice: number;
  readonly allowAutoWatch: boolean;
  readonly broadcastMode: DesktopSyncBroadcastMode;
}

/** 922 WSS DEVICE_LOCAL 同步指令参数契约（.strict() 强制拒绝任何未知键如 path/dir/glob） */
export const DesktopFolderSyncDispatchArgsSchema = z
  .object({
    actionScope: z.literal('DEVICE_LOCAL'),
    actionCode: z.literal('folder.sync'),
    batchId: DesktopAssetSyncBatchIdSchema,
    /** 仅允许传脱敏目录 ID 或 null（同步本设备全部已授权目录），严禁出现任何路径字段 */
    folderId: DesktopAssetFolderIdSchema.nullable(),
    understandMode: DesktopSyncUnderstandModeSchema.default('LATEST_20'),
    triggerSource: z.enum(['WEB_REMOTE', 'AGENT_CHAT']),
  })
  .strict();
export type DesktopFolderSyncDispatchArgs = z.infer<typeof DesktopFolderSyncDispatchArgsSchema>;

/** 922 同步批次统计摘要 */
export const DesktopAssetSyncStatsSchema = z
  .object({
    uploaded: z.number().int().nonnegative(),
    dedupSkipped: z.number().int().nonnegative(),
    filterSkipped: z.number().int().nonnegative(),
    quotaBlocked: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative().default(0),
    storedOnly: z.number().int().nonnegative().default(0),
    complianceBlocked: z.number().int().nonnegative().default(0),
  })
  .strict();
export type DesktopAssetSyncStats = z.infer<typeof DesktopAssetSyncStatsSchema>;

/** 922 跳过原因采样条目（去研发化脱敏文件名与中文原因） */
export const DesktopAssetSyncSkipReasonSchema = z
  .object({
    fileName: z.string().trim().min(1).max(160),
    reasonZh: z.string().trim().min(1).max(200),
  })
  .strict();
export type DesktopAssetSyncSkipReason = z.infer<typeof DesktopAssetSyncSkipReasonSchema>;

/** 922 工作台 A2UI 卡片状态 */
export const DESKTOP_ASSET_SYNC_CARD_STATES = [
  'SYNCING',
  'COMPLETED',
  'PARTIAL_BLOCKED',
  'OFFLINE_GUIDANCE',
  'FAILED',
] as const;
export const DesktopAssetSyncCardStateSchema = z.enum(DESKTOP_ASSET_SYNC_CARD_STATES);
export type DesktopAssetSyncCardState = z.infer<typeof DesktopAssetSyncCardStateSchema>;

/** 922 工作台 A2UI 卡片 Props Schema（SSOT） */
export const DesktopAssetSyncCardPropsSchema = z
  .object({
    batchId: DesktopAssetSyncBatchIdSchema.optional(),
    executionId: z.string().min(1).max(128).optional(),
    state: DesktopAssetSyncCardStateSchema,
    deviceName: z.string().trim().min(1).max(80).optional(),
    folderName: z.string().trim().min(1).max(80).optional(),
    folderId: DesktopAssetFolderIdSchema.optional(),
    stats: z
      .object({
        uploaded: z.number().int().nonnegative(),
        dedupSkipped: z.number().int().nonnegative(),
        filterSkipped: z.number().int().nonnegative(),
        quotaBlocked: z.number().int().nonnegative(),
        complianceBlocked: z.number().int().nonnegative(),
      })
      .optional(),
    /** 仅传最多 6 张预览摘要（缩略图经受控 preview 路由加载，不裸露 COS 签名） */
    previewAssets: z
      .array(
        z.object({
          assetId: AssetIdSchema,
          title: z.string().min(1).max(120),
          mediaType: AssetMediaTypeSchema,
          light: AssetComplianceStatusSchema,
        }),
      )
      .max(6)
      .default([]),
    /** 仅传合规 PASS 的资产 ID，供 AGENT_CONTINUE 续聊按钮直接透传 */
    passAssetIds: z.array(AssetIdSchema).max(50).default([]),
    summaryZh: z.string().trim().min(1).max(300),
    guidanceActionPath: z.string().refine(isAllowedMerchantPath, '必须是白名单站内路由').optional(),
  })
  .strict();
export type DesktopAssetSyncCardProps = z.infer<typeof DesktopAssetSyncCardPropsSchema>;

/** 922 card/state_updated 增量补丁结构 */
export interface DesktopAssetSyncCardPatch {
  readonly state: DesktopAssetSyncCardState;
  readonly batchId?: DesktopAssetSyncBatchId;
  readonly stats?: {
    readonly uploaded: number;
    readonly dedupSkipped: number;
    readonly filterSkipped: number;
    readonly quotaBlocked: number;
    readonly complianceBlocked: number;
  };
  readonly previewAssets?: readonly {
    readonly assetId: AssetId;
    readonly title: string;
    readonly mediaType: AssetMediaType;
    readonly light: AssetComplianceStatus;
  }[];
  readonly passAssetIds?: readonly AssetId[];
  readonly summaryZh?: string;
}

/** 921 桌面端本机预处理阶段枚举（仅本机队列快照展示） */
export const DESKTOP_PREPROCESS_STAGES = [
  'IDLE',
  'DOWNLOADING_BIN',
  'PROBING',
  'COMPRESSING',
  'WAITING_DECISION',
  'UPLOADING',
] as const;
export const DesktopPreprocessStageSchema = z.enum(DESKTOP_PREPROCESS_STAGES);
export type DesktopPreprocessStage = z.infer<typeof DesktopPreprocessStageSchema>;

/** 921 超长视频商家决策动作 */
export const OVERLENGTH_VIDEO_DECISIONS = ['TRIM_HEAD', 'SKIP'] as const;
export const OverlengthVideoDecisionSchema = z.enum(OVERLENGTH_VIDEO_DECISIONS);
export type OverlengthVideoDecision = z.infer<typeof OverlengthVideoDecisionSchema>;

/** 921 按需转码组件本地状态 */
export const DESKTOP_PREPROCESS_BIN_STATUSES = [
  'NOT_INSTALLED',
  'DOWNLOADING',
  'READY',
  'ERROR',
] as const;
export const DesktopPreprocessBinStatusSchema = z.enum(DESKTOP_PREPROCESS_BIN_STATUSES);
export type DesktopPreprocessBinStatus = z.infer<typeof DesktopPreprocessBinStatusSchema>;

/** 921 桌面端本机预处理全局偏好（视频默认开，图片默认关由商家自主确认） */
export const PreprocessPreferencesSchema = z
  .object({
    compressVideo: z.boolean().default(true),
    compressImage: z.boolean().default(false),
  })
  .strict();
export type PreprocessPreferences = z.infer<typeof PreprocessPreferencesSchema>;
