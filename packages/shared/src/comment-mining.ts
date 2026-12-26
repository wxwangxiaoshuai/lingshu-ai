import { z } from 'zod';
import {
  CommentLeadItemIdSchema,
  CommentScanBatchIdSchema,
  DesktopSlotIdSchema,
  LeadIdSchema,
} from './ids.js';
import { LeadIntentLevelSchema } from './lead.js';
import { isSafeExternalHttpUrl } from './open-execution.js';

/**
 * Feature 924：公域评论区高意向线索挖掘与私域承接闭环 SSOT 共享契约
 */

export const COMMENT_PLATFORMS = ['douyin', 'xiaohongshu', 'wechat_channels', 'zhihu'] as const;
export const CommentPlatformSchema = z.enum(COMMENT_PLATFORMS);
export type CommentPlatform = z.infer<typeof CommentPlatformSchema>;

export const COMMENT_PLATFORM_LABELS: Readonly<Record<CommentPlatform, string>> = {
  douyin: '抖音',
  xiaohongshu: '小红书',
  wechat_channels: '视频号',
  zhihu: '知乎',
};

export const COMMENT_SCAN_MODES = ['OWN_WORKS', 'TARGET_WORK'] as const;
export const CommentScanModeSchema = z.enum(COMMENT_SCAN_MODES);
export type CommentScanMode = z.infer<typeof CommentScanModeSchema>;

export const COMMENT_ACTION_STATUSES = ['PENDING', 'REPLIED', 'IGNORED'] as const;
export const CommentActionStatusSchema = z.enum(COMMENT_ACTION_STATUSES);
export type CommentActionStatus = z.infer<typeof CommentActionStatusSchema>;

export const COMMENT_REPLY_MODES = ['LIGHT_COPY', 'DESKTOP_PREFILL'] as const;
export const CommentReplyModeSchema = z.enum(COMMENT_REPLY_MODES);
export type CommentReplyMode = z.infer<typeof CommentReplyModeSchema>;

export const COMMENT_BATCH_STATUSES = ['RUNNING', 'COMPLETED', 'PARTIAL_RISK', 'FAILED'] as const;
export const CommentBatchStatusSchema = z.enum(COMMENT_BATCH_STATUSES);
export type CommentBatchStatus = z.infer<typeof CommentBatchStatusSchema>;

export const COMMENT_TRIGGER_SOURCES = ['MANUAL', 'ROUTINE'] as const;
export const CommentTriggerSourceSchema = z.enum(COMMENT_TRIGGER_SOURCES);
export type CommentTriggerSource = z.infer<typeof CommentTriggerSourceSchema>;

export const COMMENT_COLD_START_STAGES = [
  'STAGE_A_NO_DEVICE',
  'STAGE_B_PEER_ICEBREAKER',
  'STAGE_C_OWN_WORKS_READY',
] as const;
export const CommentColdStartStageSchema = z.enum(COMMENT_COLD_START_STAGES);
export type CommentColdStartStage = z.infer<typeof CommentColdStartStageSchema>;

/** 桌面端 comments.scan 抓取到的单条原始评论结构 */
export const RawScannedCommentSchema = z.object({
  externalCommentId: z.string().trim().max(128).nullable().optional(),
  workId: z.string().trim().min(1).max(128).optional(),
  workUrl: z.string().trim().max(1000).optional(),
  workTitle: z.string().trim().max(240).optional(),
  workAuthorName: z.string().trim().max(120).optional(),
  authorNickname: z.string().trim().min(1).max(120),
  authorProfileUrl: z.string().trim().max(1000).nullable().optional(),
  externalAccountId: z.string().trim().max(128).nullable().optional(),
  ipLocation: z.string().trim().max(64).nullable().optional(),
  commentText: z.string().trim().min(1).max(1000),
  publishedAtIso: z.string().trim().max(64).nullable().optional(),
  likeCount: z.number().int().nonnegative().default(0),
  replyCount: z.number().int().nonnegative().default(0),
});
export type RawScannedComment = z.infer<typeof RawScannedCommentSchema>;

/** 工作台 CommentLeadRadarCard 单条评论项 Props */
export const CommentLeadRadarItemSchema = z.object({
  itemId: CommentLeadItemIdSchema,
  authorNickname: z.string().min(1).max(80),
  ipLocation: z.string().max(40).nullable().optional(),
  isLocalMatch: z.boolean(),
  commentText: z.string().min(1).max(600),
  publishedAtLabel: z.string().max(40).optional(),
  intentLevel: LeadIntentLevelSchema,
  intentTags: z.array(z.string().max(24)).max(4),
  targetCommentUrl: z.string().refine(isSafeExternalHttpUrl, '评论链接必须为合法 http/https 地址'),
  publicReplyFriendly: z.string().max(500).optional(),
  publicReplyProfessional: z.string().max(500).optional(),
  privateReplyScript: z.string().max(500).optional(),
  editedReplyText: z.string().max(500).nullable().optional(),
  compliancePassed: z.boolean(),
  actionStatus: CommentActionStatusSchema,
  leadId: LeadIdSchema.nullable().optional(),
  isLockedByPlan: z.boolean().default(false),
});
export type CommentLeadRadarItem = z.infer<typeof CommentLeadRadarItemSchema>;

/** 工作台 A2UI 业务卡 comment_lead_radar 完整 Props（四形态统一收口） */
export const CommentLeadRadarCardPropsSchema = z
  .object({
    cardMode: z.enum(['REAL_RESULT', 'DEMO_DRILL', 'ZERO_INTENT', 'QUOTA_BLOCKED']),
    batchId: CommentScanBatchIdSchema.optional(),
    scanMode: CommentScanModeSchema,
    platform: CommentPlatformSchema,
    platformLabel: z.string().min(1).max(24),
    workTitle: z.string().min(1).max(200),
    workUrl: z.string().refine(isSafeExternalHttpUrl, '作品链接必须为合法 http/https 地址').optional(),
    totalScanned: z.number().int().nonnegative(),
    highIntentCount: z.number().int().nonnegative(),
    localHighCount: z.number().int().nonnegative(),
    showLocalFilter: z.boolean(),
    riskCircuitOpen: z.boolean().default(false),
    replyMode: CommentReplyModeSchema.default('LIGHT_COPY'),
    canTogglePrefill: z.boolean().default(false),
    lockedCount: z.number().int().nonnegative().default(0),
    atmosphereSummary: z.string().max(400).optional(),
    hookSuggestion: z.string().max(400).optional(),
    quotaBlockReasonZh: z.string().max(300).optional(),
    items: z.array(CommentLeadRadarItemSchema).max(60),
  })
  .strict();
export type CommentLeadRadarCardProps = z.infer<typeof CommentLeadRadarCardPropsSchema>;

/** 商家端 HTTP API 请求校验 Schema */
export const UpdateCommentReplyModeBodySchema = z.object({
  replyMode: CommentReplyModeSchema,
  riskAcknowledged: z.boolean().optional(),
});
export type UpdateCommentReplyModeBody = z.infer<typeof UpdateCommentReplyModeBodySchema>;

export const UpdateCommentPatrolSlotsBodySchema = z.object({
  slotIds: z.array(DesktopSlotIdSchema).max(10),
});
export type UpdateCommentPatrolSlotsBody = z.infer<typeof UpdateCommentPatrolSlotsBodySchema>;

export const IngestCommentItemsBodySchema = z
  .object({
    batchId: CommentScanBatchIdSchema.optional(),
    itemIds: z.array(CommentLeadItemIdSchema).min(1).max(100).optional(),
    initialStatus: z.enum(['NEW', 'CONTACTING']).optional(),
  })
  .refine((v) => Boolean(v.batchId || (v.itemIds && v.itemIds.length > 0)), {
    message: '必须提供 batchId 或至少一条 itemIds',
  });
export type IngestCommentItemsBody = z.infer<typeof IngestCommentItemsBodySchema>;

export const UpdateCommentItemStatusBodySchema = z.object({
  actionStatus: z.enum(['REPLIED', 'IGNORED']),
});
export type UpdateCommentItemStatusBody = z.infer<typeof UpdateCommentItemStatusBodySchema>;

export const RecheckCommentReplyBodySchema = z.object({
  replyText: z.string().trim().min(1, '回复话术不能为空').max(500, '回复话术不能超过 500 字'),
});
export type RecheckCommentReplyBody = z.infer<typeof RecheckCommentReplyBodySchema>;

export const PrefillCommentReplyBodySchema = z.object({
  replyText: z.string().trim().min(1).max(500).optional(),
  slotId: DesktopSlotIdSchema.optional(),
});
export type PrefillCommentReplyBody = z.infer<typeof PrefillCommentReplyBodySchema>;

export const SoftAttributionQuerySchema = z.object({
  nickname: z.string().trim().min(1).max(120),
  days: z.coerce.number().int().min(1).max(30).default(7),
});
export type SoftAttributionQuery = z.infer<typeof SoftAttributionQuerySchema>;

export const MergeCommentAttributionBodySchema = z.object({
  targetLeadId: LeadIdSchema,
});
export type MergeCommentAttributionBody = z.infer<typeof MergeCommentAttributionBodySchema>;

/** 927 侧边栏与 944 详情展示的 7 天软归因候选 DTO */
export interface SoftAttributionCandidateDto {
  readonly itemId: string;
  readonly platform: CommentPlatform;
  readonly platformLabel: string;
  readonly workTitle: string;
  readonly authorNickname: string;
  readonly commentText: string;
  readonly repliedAt: string;
  readonly similarityScore: number;
}
