import { z } from 'zod';
import { HitlApprovalResolvedStateSchema } from './hitl-handoff.js';
import {
  AssetIdSchema,
  StoreIdSchema,
  WecomFeedbackInsightIdSchema,
  WecomMomentsTaskIdSchema,
  WecomWakeupCampaignIdSchema,
} from './ids.js';

/**
 * 企微智能沉默唤醒、合规朋友圈养熟与私域反哺闭环（Feature 928）核心枚举、API 契约与 A2UI 业务卡 Schema（SSOT）
 */

export const WECOM_WAKEUP_TIERS = ['D3', 'D7', 'D15'] as const;
export const WecomWakeupTierSchema = z.enum(WECOM_WAKEUP_TIERS);
export type WecomWakeupTier = z.infer<typeof WecomWakeupTierSchema>;

export const WECOM_WAKEUP_TIER_LABELS: Readonly<Record<WecomWakeupTier, string>> = {
  D3: '3天热追',
  D7: '7天破冰',
  D15: '15天温情唤醒',
};

export const WECOM_CONTACT_SYNC_STATUSES = [
  'RUNNING',
  'PAUSED_RATE_LIMIT',
  'COMPLETED',
  'CAP_REACHED',
  'FAILED',
  'CANCELLED',
] as const;
export const WecomContactSyncStatusSchema = z.enum(WECOM_CONTACT_SYNC_STATUSES);
export type WecomContactSyncStatus = z.infer<typeof WecomContactSyncStatusSchema>;

export const WECOM_CAMPAIGN_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'DISPATCHING',
  'SENT',
  'PARTIAL_FAILED',
  'FAILED',
  'UNKNOWN',
  'CANCELLED',
] as const;
export const WecomCampaignStatusSchema = z.enum(WECOM_CAMPAIGN_STATUSES);
export type WecomCampaignStatus = z.infer<typeof WecomCampaignStatusSchema>;

export const WECOM_WAKEUP_DISPATCH_STATUSES = [
  'PENDING',
  'DISPATCHED',
  'CONFIRMED',
  'PARTIAL_REJECTED',
  'FAILED',
  'UNKNOWN',
  'STAFF_RESIGNED',
] as const;
export const WecomWakeupDispatchStatusSchema = z.enum(WECOM_WAKEUP_DISPATCH_STATUSES);
export type WecomWakeupDispatchStatus = z.infer<typeof WecomWakeupDispatchStatusSchema>;

export const WECOM_RECIPIENT_RECEIPT_STATUSES = [
  'QUEUED',
  'DELIVERED',
  'REJECTED_MONTHLY_LIMIT',
  'REJECTED_DAILY_LIMIT',
  'REJECTED_NOT_FRIEND',
  'FAILED',
] as const;
export const WecomRecipientReceiptStatusSchema = z.enum(WECOM_RECIPIENT_RECEIPT_STATUSES);
export type WecomRecipientReceiptStatus = z.infer<typeof WecomRecipientReceiptStatusSchema>;

export const WECOM_MOMENTS_RHYTHMS = ['DAILY_LIFE', 'CASE_QA', 'LIGHT_OFFER'] as const;
export const WecomMomentsRhythmSchema = z.enum(WECOM_MOMENTS_RHYTHMS);
export type WecomMomentsRhythm = z.infer<typeof WecomMomentsRhythmSchema>;

export const WECOM_MOMENTS_RHYTHM_LABELS: Readonly<Record<WecomMomentsRhythm, string>> = {
  DAILY_LIFE: '门店日常',
  CASE_QA: '案例答疑',
  LIGHT_OFFER: '轻量福利',
};

export const WECOM_FEEDBACK_KINDS = ['KF_BLIND_SPOT', 'LOST_OBJECTION', 'SIDEBAR_QA_CANDIDATE'] as const;
export const WecomFeedbackKindSchema = z.enum(WECOM_FEEDBACK_KINDS);
export type WecomFeedbackKind = z.infer<typeof WecomFeedbackKindSchema>;

export const WECOM_FEEDBACK_TARGETS = ['KB_QA', 'GEO_FAQ_DRAFT', 'VIRAL_TOPIC_DRAFT'] as const;
export const WecomFeedbackTargetSchema = z.enum(WECOM_FEEDBACK_TARGETS);
export type WecomFeedbackTarget = z.infer<typeof WecomFeedbackTargetSchema>;

export const WECOM_FEEDBACK_STATUSES = ['PENDING', 'FEEDBACK_APPLIED', 'IGNORED'] as const;
export const WecomFeedbackStatusSchema = z.enum(WECOM_FEEDBACK_STATUSES);
export type WecomFeedbackStatus = z.infer<typeof WecomFeedbackStatusSchema>;

export const WECOM_FEEDBACK_INSIGHT_SCOPES = ['SANDBOX', 'TOP3_READONLY', 'FULL_WITH_FEEDBACK'] as const;
export const WecomFeedbackInsightScopeSchema = z.enum(WECOM_FEEDBACK_INSIGHT_SCOPES);
export type WecomFeedbackInsightScope = z.infer<typeof WecomFeedbackInsightScopeSchema>;

/** 沉默唤醒分组摘要（持久化于 wecom_wakeup_campaigns.groups_json，严禁冗余全量客户数组） */
export const WecomWakeupGroupSummarySchema = z
  .object({
    groupKey: z.string().min(1).max(64),
    label: z.string().min(1).max(80),
    reasonBasis: z.string().min(1).max(160),
    text: z.string().min(1).max(1000),
    assetIds: z.array(AssetIdSchema).max(9).default([]),
    customerCount: z.number().int().nonnegative(),
    enabled: z.boolean().default(true),
  })
  .strict();
export type WecomWakeupGroupSummary = z.infer<typeof WecomWakeupGroupSummarySchema>;

export const WecomAssetPreviewSchema = z
  .object({
    assetId: z.string().min(1),
    title: z.string().min(1).max(120),
    thumbUrl: z.string().min(1).nullable().optional(),
  })
  .strict();
export type WecomAssetPreviewDto = z.infer<typeof WecomAssetPreviewSchema>;

/** 928 新增 3 张 A2UI 业务卡 .strict() Props Schema（由 a2ui-catalog.ts 引用注册） */

export const WecomWakeupConfirmCardPropsSchema = z
  .object({
    campaignId: WecomWakeupCampaignIdSchema,
    approvalId: z.string().startsWith('hitl_'),
    campaignTitle: z.string().min(1).max(120),
    storeName: z.string().max(80).optional(),
    eligibleCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    groupSummaries: z
      .array(
        z
          .object({
            label: z.string().min(1).max(80),
            customerCount: z.number().int().nonnegative(),
            previewText: z.string().min(1).max(500),
            assetCount: z.number().int().min(0).max(9),
            assets: z.array(WecomAssetPreviewSchema).max(9).optional(),
          })
          .strict(),
      )
      .max(5),
    quotaRemainingAfter: z.number().int().nonnegative(),
    canDecide: z.boolean(),
    cannotDecideReason: z.string().max(200).optional(),
    complianceSummary: z.string().max(120).optional(),
    resolvedState: HitlApprovalResolvedStateSchema.optional(),
  })
  .strict();
export type WecomWakeupConfirmCardProps = z.infer<typeof WecomWakeupConfirmCardPropsSchema>;

export const WecomMomentsConfirmCardPropsSchema = z
  .object({
    taskId: WecomMomentsTaskIdSchema,
    approvalId: z.string().startsWith('hitl_'),
    taskTitle: z.string().min(1).max(120),
    storeName: z.string().max(80).optional(),
    scheduledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    rhythmLabel: z.string().min(1).max(40),
    contentPreview: z.string().min(1).max(600),
    assetCount: z.number().int().min(0).max(9),
    assets: z.array(WecomAssetPreviewSchema).max(9).optional(),
    targetStaffNames: z.array(z.string().min(1).max(60)).max(50),
    canDecide: z.boolean(),
    cannotDecideReason: z.string().max(200).optional(),
    complianceSummary: z.string().max(120).optional(),
    resolvedState: HitlApprovalResolvedStateSchema.optional(),
  })
  .strict();
export type WecomMomentsConfirmCardProps = z.infer<typeof WecomMomentsConfirmCardPropsSchema>;

export const WecomFeedbackDigestCardPropsSchema = z
  .object({
    windowDays: z.union([z.literal(7), z.literal(30)]),
    canApplyKb: z.boolean(),
    canApplyFeedback: z.boolean(),
    items: z
      .array(
        z
          .object({
            insightId: WecomFeedbackInsightIdSchema,
            kind: WecomFeedbackKindSchema,
            title: z.string().min(1).max(120),
            hitCount: z.number().int().positive(),
            suggestedTarget: WecomFeedbackTargetSchema,
            status: WecomFeedbackStatusSchema,
            sampleQuote: z.string().max(200).nullable().optional(),
          })
          .strict(),
      )
      .max(10),
  })
  .strict();
export type WecomFeedbackDigestCardProps = z.infer<typeof WecomFeedbackDigestCardPropsSchema>;

/** 928 商家端 REST API 入参校验 Schema */

export const TriggerScrmContactSyncBodySchema = z
  .object({
    filterTagIds: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  })
  .strict();
export type TriggerScrmContactSyncBody = z.infer<typeof TriggerScrmContactSyncBodySchema>;

export const DraftScrmWakeupBodySchema = z
  .object({
    storeId: StoreIdSchema.optional(),
    tiers: z.array(WecomWakeupTierSchema).min(1).max(3).default(['D3', 'D7', 'D15']),
    intentLevels: z.array(z.enum(['A', 'B', 'C'])).min(1).max(3).optional(),
    title: z.string().trim().min(1).max(80).optional(),
    idempotencyKey: z.string().trim().min(8).max(64),
  })
  .strict();
export type DraftScrmWakeupBody = z.infer<typeof DraftScrmWakeupBodySchema>;

export const UpdateScrmWakeupBodySchema = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    groups: z
      .array(
        z
          .object({
            groupKey: z.string().min(1).max(64),
            enabled: z.boolean().optional(),
            text: z.string().trim().min(1).max(1000).optional(),
            assetIds: z.array(AssetIdSchema).max(9).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(5),
  })
  .strict();
export type UpdateScrmWakeupBody = z.infer<typeof UpdateScrmWakeupBodySchema>;

export const WecomNurtureApproveBodySchema = z
  .object({
    decision: z.enum(['APPROVED', 'REJECTED']),
    reason: z.string().trim().max(200).optional(),
    idempotencyKey: z.string().trim().min(8).max(64),
  })
  .strict();
export type WecomNurtureApproveBody = z.infer<typeof WecomNurtureApproveBodySchema>;

export const DraftScrmMomentsBodySchema = z
  .object({
    storeId: StoreIdSchema.optional(),
    mode: z.enum(['SINGLE', 'WEEKLY']).default('SINGLE'),
    rhythm: WecomMomentsRhythmSchema.optional(),
    scheduledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    targetWecomUserIds: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
    visibleTagIds: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
    idempotencyKey: z.string().trim().min(8).max(64),
  })
  .strict();
export type DraftScrmMomentsBody = z.infer<typeof DraftScrmMomentsBodySchema>;

export const UpdateScrmMomentsBodySchema = z
  .object({
    contentText: z.string().trim().min(1).max(2000).optional(),
    assetIds: z.array(AssetIdSchema).max(9).optional(),
    scheduledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    targetWecomUserIds: z.array(z.string().trim().min(1).max(64)).min(1).max(50).optional(),
    visibleTagIds: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  })
  .strict();
export type UpdateScrmMomentsBody = z.infer<typeof UpdateScrmMomentsBodySchema>;

export const UpdateScrmNurtureAutomationBodySchema = z
  .object({
    autoWakeupEnabled: z.boolean().optional(),
    autoMomentsEnabled: z.boolean().optional(),
  })
  .strict();
export type UpdateScrmNurtureAutomationBody = z.infer<typeof UpdateScrmNurtureAutomationBodySchema>;

export const ListScrmFeedbackInsightsQuerySchema = z.object({
  windowDays: z.coerce.number().int().refine((v) => v === 7 || v === 30, '仅支持 7 或 30 天').default(7),
  status: WecomFeedbackStatusSchema.optional(),
  kind: WecomFeedbackKindSchema.optional(),
});
export type ListScrmFeedbackInsightsQuery = z.infer<typeof ListScrmFeedbackInsightsQuerySchema>;

export const ApplyScrmFeedbackBodySchema = z
  .object({
    target: WecomFeedbackTargetSchema,
    title: z.string().trim().min(1).max(120),
    content: z.string().trim().min(1).max(2000),
    storeId: StoreIdSchema.optional(),
    idempotencyKey: z.string().trim().min(8).max(64),
  })
  .strict();
export type ApplyScrmFeedbackBody = z.infer<typeof ApplyScrmFeedbackBodySchema>;
