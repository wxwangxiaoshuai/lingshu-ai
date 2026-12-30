import { z } from 'zod';
import { isAllowedMerchantPath } from './a2ui-actions.js';
import { HitlApprovalResolvedStateSchema } from './hitl-handoff.js';
import {
  AssetIdSchema,
  LeadActivityIdSchema,
  LeadIdSchema,
  StoreIdSchema,
  TenantIdSchema,
  WecomChannelEntryIdSchema,
  WecomGroupBroadcastDispatchIdSchema,
  WecomGroupBroadcastIdSchema,
  WecomGroupWelcomeTemplateIdSchema,
  WecomMemberIdSchema,
  type AssetId,
  type LeadActivityId,
  type LeadId,
  type StoreId,
  type WecomChannelEntryId,
  type WecomGroupBroadcastDispatchId,
  type WecomGroupBroadcastId,
  type WecomMemberId,
} from './ids.js';
import { LeadIntentLevelSchema, LeadLostReasonSchema, LeadStatusSchema } from './lead.js';
import type { ComplianceAnnotationItem } from './realtime.js';
import { WecomGroupHealthStatusSchema } from './wecom.js';

/**
 * 企微聊天侧边栏 AI 销冠副驾驶与客户群轻运营闭环（Feature 927）SSOT 共享契约
 */

export const WECOM_SIDEBAR_EVENT_KINDS = [
  'BRIEF_VIEW',
  'AI_REPLY_ADOPTED',
  'AI_POLISH_ADOPTED',
  'ASSET_SENT',
  'BRAND_CARD_SENT',
  'CRM_PROGRESS',
] as const;
export const WecomSidebarEventKindSchema = z.enum(WECOM_SIDEBAR_EVENT_KINDS);
export type WecomSidebarEventKind = z.infer<typeof WecomSidebarEventKindSchema>;

export const WECOM_GROUP_BROADCAST_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'DISPATCHING',
  'SENT',
  'COMPLETED',
  'PARTIAL_FAILED',
  'FAILED',
  'CANCELLED',
] as const;
export const WecomGroupBroadcastStatusSchema = z.enum(WECOM_GROUP_BROADCAST_STATUSES);
export type WecomGroupBroadcastStatus = z.infer<typeof WecomGroupBroadcastStatusSchema>;

export const WECOM_GROUP_BROADCAST_DISPATCH_STATUSES = [
  'PENDING',
  'DISPATCHED',
  'CONFIRMED',
  'PARTIAL_FAILED',
  'FAILED',
  'UNKNOWN',
] as const;
export const WecomGroupBroadcastDispatchStatusSchema = z.enum(WECOM_GROUP_BROADCAST_DISPATCH_STATUSES);
export type WecomGroupBroadcastDispatchStatus = z.infer<typeof WecomGroupBroadcastDispatchStatusSchema>;

export const WECOM_GROUP_BROADCAST_TARGET_STATUSES = [
  'QUEUED',
  'DELIVERED',
  'REJECTED_DAILY_LIMIT',
  'FAILED',
] as const;
export const WecomGroupBroadcastTargetStatusSchema = z.enum(WECOM_GROUP_BROADCAST_TARGET_STATUSES);
export type WecomGroupBroadcastTargetStatus = z.infer<typeof WecomGroupBroadcastTargetStatusSchema>;

export const WECOM_SIDEBAR_PROGRESS_ACTIONS = [
  'SET_FOLLOW_UP',
  'COMPLETE_FOLLOW_UP',
  'CLEAR_FOLLOW_UP',
  'MARK_WON',
  'APPEND_DEAL_AMOUNT',
  'MARK_LOST',
  'SET_INTENT_LEVEL',
] as const;
export const WecomSidebarProgressActionSchema = z.enum(WECOM_SIDEBAR_PROGRESS_ACTIONS);
export type WecomSidebarProgressAction = z.infer<typeof WecomSidebarProgressActionSchema>;

/** 客户群活码确认卡 Props Schema（lingshu.business，HITL_DECISION 收敛） */
export const WecomGroupCodeConfirmCardPropsSchema = z
  .object({
    approvalId: z.string().startsWith('hitl_'),
    canDecide: z.boolean(),
    cannotDecideReason: z.string().max(200).optional(),
    resolvedState: HitlApprovalResolvedStateSchema.optional(),
    name: z.string().min(1).max(60),
    storeId: StoreIdSchema,
    storeName: z.string().min(1).max(80),
    sourceChannel: z.string().min(1).max(40),
    groupChatIds: z.array(z.string().min(1).max(128)).min(1).max(5),
    groupNames: z.array(z.string().min(1).max(120)).min(1).max(5),
    autoCreateRoom: z.boolean(),
    roomBaseName: z.string().max(40).nullable().optional(),
    secretCode: z.string().max(32).nullable().optional(),
    createdEntryId: WecomChannelEntryIdSchema.optional(),
    createdQrUrl: z.string().url().optional(),
    deepLinkPath: z
      .string()
      .refine(isAllowedMerchantPath, '必须为合法商家端站内路径')
      .optional(),
  })
  .strict();
export type WecomGroupCodeConfirmCardProps = z.infer<typeof WecomGroupCodeConfirmCardPropsSchema>;

/** 客户群精准合规群发确认卡 Props Schema（lingshu.business，支持 APPROVED_WITH_EDITS 仅改 contentText） */
export const WecomGroupBroadcastConfirmCardPropsSchema = z
  .object({
    broadcastId: WecomGroupBroadcastIdSchema,
    approvalId: z.string().startsWith('hitl_'),
    canDecide: z.boolean(),
    cannotDecideReason: z.string().max(200).optional(),
    resolvedState: HitlApprovalResolvedStateSchema.optional(),
    title: z.string().min(1).max(120),
    storeId: StoreIdSchema.nullable().optional(),
    storeName: z.string().max(80).optional(),
    contentText: z.string().min(1).max(2000),
    targetGroupCount: z.number().int().nonnegative(),
    targetGroupNames: z.array(z.string().min(1).max(120)).max(20),
    ownerCount: z.number().int().nonnegative(),
    skippedDailyLimitCount: z.number().int().nonnegative().default(0),
    assets: z
      .array(
        z
          .object({
            assetId: AssetIdSchema,
            title: z.string().min(1).max(120),
            thumbUrl: z.string().min(1).max(1000).optional(),
          })
          .strict(),
      )
      .max(9)
      .default([]),
    complianceSummary: z.string().max(120).optional(),
    quotaRemainingAfter: z.number().int().nonnegative(),
    deepLinkPath: z
      .string()
      .refine(isAllowedMerchantPath, '必须为合法商家端站内路径')
      .optional(),
  })
  .strict();
export type WecomGroupBroadcastConfirmCardProps = z.infer<typeof WecomGroupBroadcastConfirmCardPropsSchema>;

/** Agent 工具入参 Schema（927 客户群活码与精准合规群发，SSOT 供 agent-runtime 与 agent-worker 共享） */
export const GenerateGroupBroadcastDraftToolArgsSchema = z
  .object({
    storeId: StoreIdSchema.nullable().optional(),
    title: z.string().trim().min(1).max(120),
    topicPrompt: z.string().trim().min(2).max(500),
    targetChatIds: z.array(z.string().trim().min(1).max(128)).min(1).max(50),
    assetIds: z.array(AssetIdSchema).max(9).optional(),
  })
  .strict();

export const CreateGroupJoinWayToolArgsSchema = z
  .object({
    storeId: StoreIdSchema,
    name: z.string().trim().min(1).max(60),
    sourceChannel: z.string().trim().min(1).max(40).default('DOUYIN'),
    chatIdList: z.array(z.string().trim().min(1).max(128)).min(1).max(5),
    autoCreateRoom: z.boolean().default(true),
    roomBaseName: z.string().trim().max(40).optional(),
    roomBaseId: z.number().int().min(1).max(999).default(1),
    remark: z.string().trim().max(200).optional(),
  })
  .strict();

export const DraftGroupBroadcastToolArgsSchema = z
  .object({
    broadcastId: WecomGroupBroadcastIdSchema,
    storeId: StoreIdSchema.nullable().optional(),
    contentText: z.string().trim().min(1).max(2000).optional(),
  })
  .strict();

/** 侧边栏 H5 鉴权与业务 API 入参 Schema */
export const SidebarAuthorizeQuerySchema = z.object({
  corpId: z.string().trim().min(4).max(64),
  redirectPath: z.string().trim().min(1).max(256).default('/wecom-sidebar'),
});

export const SidebarExchangeBodySchema = z
  .object({
    corpId: z.string().trim().min(4).max(64),
    code: z.string().trim().min(1).max(256),
    state: z.string().trim().min(8).max(512),
  })
  .strict();

export const SidebarJsSdkSignBodySchema = z
  .object({
    url: z.string().trim().min(1).max(2000),
    forceRefresh: z.boolean().optional(),
  })
  .strict();

export const SidebarSingleBriefQuerySchema = z.object({
  externalUserId: z.string().trim().min(1).max(128),
});

export const SidebarArchiveContactBodySchema = z
  .object({
    externalUserId: z.string().trim().min(1).max(128),
    storeId: StoreIdSchema.optional(),
  })
  .strict();

export const SidebarAiAssistBodySchema = z
  .object({
    externalUserId: z.string().trim().min(1).max(128),
    storeId: StoreIdSchema.optional(),
    mode: z.enum(['REPLY', 'POLISH']),
    capsuleKey: z.string().trim().min(1).max(64).optional(),
    customerMessage: z.string().trim().max(1000).optional(),
    draftText: z.string().trim().max(1000).optional(),
    idempotencyKey: z.string().trim().min(6).max(128).optional(),
  })
  .strict();

export const SidebarAiAdoptBodySchema = z
  .object({
    externalUserId: z.string().trim().min(1).max(128),
    mode: z.enum(['REPLY', 'POLISH', 'GROUP_REPLY']),
    capsuleKey: z.string().trim().max(64).optional(),
    candidateIndex: z.number().int().min(0).max(5),
  })
  .strict();

export const SidebarAssetsQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  externalUserId: z.string().trim().max(128).optional(),
  chatId: z.string().trim().max(128).optional(),
  limit: z.coerce.number().int().min(1).max(30).default(12),
});

export const SidebarPrepareMediaBodySchema = z
  .object({
    kind: z.enum(['ASSET', 'BRAND_CARD']),
    assetId: AssetIdSchema.optional(),
    storeId: StoreIdSchema.optional(),
    externalUserId: z.string().trim().max(128).optional(),
    chatId: z.string().trim().max(128).optional(),
  })
  .strict();

export const SidebarProgressBodySchema = z
  .object({
    externalUserId: z.string().trim().min(1).max(128),
    storeId: StoreIdSchema.optional(),
    action: WecomSidebarProgressActionSchema,
    nextFollowUpAt: z.string().datetime({ offset: true }).nullable().optional(),
    dealAmountCents: z.number().int().positive().max(999_999_999_00).optional(),
    lostReason: LeadLostReasonSchema.optional(),
    note: z.string().trim().max(600).optional(),
    intentLevel: LeadIntentLevelSchema.optional(),
    idempotencyKey: z.string().trim().min(6).max(128),
  })
  .strict();

export const SidebarProgressUndoBodySchema = z
  .object({
    externalUserId: z.string().trim().min(1).max(128),
    activityId: LeadActivityIdSchema,
    idempotencyKey: z.string().trim().min(6).max(128),
  })
  .strict();

export const SidebarUpdateTagsBodySchema = z
  .object({
    externalUserId: z.string().trim().min(1).max(128),
    addTagIds: z.array(z.string().trim().min(1).max(128)).max(20).default([]),
    removeTagIds: z.array(z.string().trim().min(1).max(128)).max(20).default([]),
  })
  .strict();

export const SidebarAiNoteExtractBodySchema = z
  .object({
    externalUserId: z.string().trim().min(1).max(128),
    storeId: StoreIdSchema.optional(),
    rawText: z.string().trim().min(2).max(1200),
    idempotencyKey: z.string().trim().min(6).max(128).optional(),
  })
  .strict();

export const SidebarAiNoteCommitBodySchema = z
  .object({
    externalUserId: z.string().trim().min(1).max(128),
    storeId: StoreIdSchema.optional(),
    summary: z.string().trim().min(1).max(1000),
    intentLevel: LeadIntentLevelSchema.optional(),
    nextFollowUpAt: z.string().datetime({ offset: true }).nullable().optional(),
    addTagIds: z.array(z.string().trim().min(1).max(128)).max(20).optional(),
    idempotencyKey: z.string().trim().min(6).max(128),
  })
  .strict();

export const SidebarGroupOverviewQuerySchema = z.object({
  chatId: z.string().trim().min(1).max(128),
});

export const SidebarGroupAiAssistBodySchema = z
  .object({
    chatId: z.string().trim().min(1).max(128),
    questionText: z.string().trim().min(1).max(1000),
    idempotencyKey: z.string().trim().min(6).max(128).optional(),
  })
  .strict();

export const SidebarGroupKbCandidateBodySchema = z
  .object({
    chatId: z.string().trim().min(1).max(128),
    question: z.string().trim().min(2).max(300),
    answer: z.string().trim().min(2).max(1500),
    idempotencyKey: z.string().trim().min(6).max(128),
  })
  .strict();

/** 903：企微侧边栏单聊客诉急救 4 大高频场景枚举 */
export const WECOM_COMPLAINT_SCENES = [
  'REFUND_DEMAND',
  'THREAT_12315',
  'QUALITY_DOUBT',
  'SUSPECTED_FRAUD',
] as const;
export const WecomComplaintSceneSchema = z.enum(WECOM_COMPLAINT_SCENES);
export type WecomComplaintScene = z.infer<typeof WecomComplaintSceneSchema>;

export const WECOM_COMPLAINT_SCENE_LABELS: Readonly<Record<WecomComplaintScene, string>> = {
  REFUND_DEMAND: '要求退费',
  THREAT_12315: '扬言12315',
  QUALITY_DOUBT: '质疑质量/效果',
  SUSPECTED_FRAUD: '疑似打假',
};

export const SidebarComplaintFirstAidBodySchema = z
  .object({
    externalUserId: z.string().trim().min(1).max(128),
    storeId: StoreIdSchema.optional(),
    scene: WecomComplaintSceneSchema,
    customerMessage: z.string().trim().min(1, '请输入或带入顾客原话').max(1500),
    idempotencyKey: z.string().trim().min(6).max(128).optional(),
  })
  .strict();
export type SidebarComplaintFirstAidBody = z.infer<typeof SidebarComplaintFirstAidBodySchema>;

export const SidebarComplaintSafeScriptSchema = z.object({
  styleLabel: z.string().min(1).max(40),
  text: z.string().min(1).max(1000),
  compliancePassed: z.boolean(),
});
export type SidebarComplaintSafeScript = z.infer<typeof SidebarComplaintSafeScriptSchema>;

export const SidebarComplaintEscalateBodySchema = z
  .object({
    externalUserId: z.string().trim().min(1).max(128),
    storeId: StoreIdSchema.optional(),
    scene: WecomComplaintSceneSchema,
    customerMessage: z.string().trim().min(1).max(1500),
    firstAidPayload: z
      .object({
        forbiddenPhrases: z.array(z.string().max(300)).max(6),
        safeScripts: z.array(SidebarComplaintSafeScriptSchema).max(4),
        evidenceTips: z.array(z.string().max(300)).max(6),
        degraded: z.boolean().optional(),
      })
      .optional(),
  })
  .strict();
export type SidebarComplaintEscalateBody = z.infer<typeof SidebarComplaintEscalateBodySchema>;

/** 商家端 PC /scrm 侧边栏与客户群增量 API 入参 Schema */
export const UpdateScrmSidebarConfigBodySchema = z
  .object({
    sidebarDomain: z.string().trim().max(253).nullable().optional(),
    sidebarAllowAllActiveMembers: z.boolean().optional(),
  })
  .strict();

export const UploadScrmVerifyFileBodySchema = z
  .object({
    fileName: z
      .string()
      .trim()
      .regex(/^WW_verify_[A-Za-z0-9_-]{8,64}\.txt$/, '校验文件名须为 WW_verify_*.txt 格式'),
    fileContent: z.string().trim().min(1).max(1024, '校验文件内容不能超过 1KB'),
  })
  .strict();

export const AssignMembersByDepartmentBodySchema = z
  .object({
    mappings: z
      .array(
        z
          .object({
            departmentId: z.number().int().positive(),
            storeId: StoreIdSchema,
          })
          .strict(),
      )
      .min(1)
      .max(200),
    dryRun: z.boolean().default(false),
    conflictResolutions: z.record(WecomMemberIdSchema, StoreIdSchema).optional(),
  })
  .strict();

export const ReplaceGroupJoinWayChatsBodySchema = z
  .object({
    chatIds: z.array(z.string().trim().min(1).max(128)).min(1).max(5),
    roomBaseName: z.string().trim().min(1).max(40).optional(),
    roomBaseId: z.coerce.number().int().min(1).max(9999).optional(),
  })
  .strict();

export const ListScrmGroupsQuerySchema = z.object({
  storeId: StoreIdSchema.optional(),
  healthStatus: WecomGroupHealthStatusSchema.optional(),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export const UpdateScrmGroupStoreBodySchema = z
  .object({
    storeId: StoreIdSchema.nullable(),
  })
  .strict();

export const UpsertScrmGroupWelcomeTemplateBodySchema = z
  .object({
    id: WecomGroupWelcomeTemplateIdSchema.optional(),
    storeId: StoreIdSchema.nullable().optional(),
    name: z.string().trim().min(1).max(60),
    contentText: z.string().trim().min(1).max(2000),
    attachment: z
      .union([
        z.object({ kind: z.literal('ASSET'), assetId: AssetIdSchema }).strict(),
        z.object({ kind: z.literal('BRAND_CARD'), storeId: StoreIdSchema }).strict(),
      ])
      .nullable()
      .optional(),
  })
  .strict();

export const AiDraftGroupWelcomeBodySchema = z
  .object({
    storeId: StoreIdSchema.nullable().optional(),
    sceneHint: z.string().trim().max(200).optional(),
    idempotencyKey: z.string().trim().min(6).max(128),
  })
  .strict();

export const DraftScrmGroupBroadcastBodySchema = z
  .object({
    storeId: StoreIdSchema.nullable().optional(),
    title: z.string().trim().min(1).max(80).optional(),
    chatIds: z.array(z.string().trim().min(1).max(128)).min(1).max(500),
    contentText: z.string().trim().min(1).max(2000).optional(),
    topicPrompt: z.string().trim().max(300).optional(),
    assetIds: z.array(AssetIdSchema).max(9).default([]),
    useAiDraft: z.boolean().default(false),
    idempotencyKey: z.string().trim().min(6).max(128),
  })
  .strict();

export const UpdateScrmGroupBroadcastBodySchema = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    contentText: z.string().trim().min(1).max(2000).optional(),
    assetIds: z.array(AssetIdSchema).max(9).optional(),
  })
  .strict();

export const ApproveScrmGroupBroadcastBodySchema = z
  .object({
    decision: z.enum(['APPROVED', 'REJECTED']),
    reason: z.string().trim().max(200).optional(),
    idempotencyKey: z.string().trim().min(6).max(128),
  })
  .strict();

export const NudgeScrmGroupBroadcastBodySchema = z
  .object({
    dispatchId: WecomGroupBroadcastDispatchIdSchema.optional(),
  })
  .strict();

export const UpdateScrmGroupHealthPatrolBodySchema = z
  .object({
    enabled: z.boolean(),
  })
  .strict();

/** 952 管理端客户群群发 UNKNOWN 批次三态裁决入参（R3-P1-6） */
export const ResolveWecomGroupBroadcastRecoveryBodySchema = z
  .object({
    tenantId: TenantIdSchema,
    caseId: z.string().uuid(),
    dispatchId: WecomGroupBroadcastDispatchIdSchema,
    action: z.enum(['ATTACH_MSGID', 'CONFIRM_FAILED', 'CONFIRM_COMPLETED']),
    wecomMsgId: z.string().trim().max(128).optional(),
    reason: z.string().trim().max(300).optional(),
    round: z.number().int().positive(),
    revision: z.number().int().positive(),
    idempotencyKey: z.string().trim().min(6).max(128),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.action === 'ATTACH_MSGID' && (!val.wecomMsgId || val.wecomMsgId.trim().length === 0)) {
      ctx.addIssue({
        code: 'custom',
        path: ['wecomMsgId'],
        message: '补录企微消息 ID 时 wecomMsgId 不能为空',
      });
    }
  });
export type ResolveWecomGroupBroadcastRecoveryBody = z.infer<
  typeof ResolveWecomGroupBroadcastRecoveryBodySchema
>;

/** 常用响应 DTO 类型 */
export interface SidebarPresetCapsuleDto {
  readonly key: string;
  readonly label: string;
  readonly promptHint: string;
}

export interface SidebarUndoableActionDto {
  readonly activityId: LeadActivityId;
  readonly actionLabel: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface SidebarAiCandidateDto {
  readonly styleLabel: string;
  readonly text: string;
  readonly compliancePassed: boolean;
  readonly matchedAsset?: {
    readonly assetId: AssetId;
    readonly title: string;
    readonly mediaType: 'IMAGE' | 'VIDEO';
    readonly thumbUrl?: string;
  } | null;
}

export interface SidebarAiAssistResultDto {
  readonly cached: boolean;
  readonly candidates: readonly SidebarAiCandidateDto[];
  readonly complianceHighlights?: readonly ComplianceAnnotationItem[];
  readonly quotaRemaining: number | null;
}

export interface SidebarComplaintFirstAidResultDto {
  readonly degraded: boolean;
  readonly degradedNotice?: string;
  readonly forbiddenPhrases: readonly string[];
  readonly safeScripts: readonly SidebarComplaintSafeScript[];
  readonly evidenceTips: readonly string[];
  readonly disclaimer: string;
  readonly quotaRemaining: number | null;
}

export interface SidebarComplaintEscalateResultDto {
  readonly caseId: string;
  readonly deduplicated: boolean;
  readonly message: string;
}

export interface SidebarAssetItemDto {
  readonly assetId: AssetId;
  readonly title: string;
  readonly mediaType: 'IMAGE' | 'VIDEO';
  readonly mimeType: string;
  readonly fileSize: number;
  readonly thumbUrl: string;
  readonly sendMode: 'image' | 'video' | 'news';
  readonly degradedReason?: string;
}

export interface SidebarBrandCardDto {
  readonly published: boolean;
  readonly title: string;
  readonly desc: string;
  readonly url: string;
  readonly picurl: string;
  readonly storeId: StoreId;
  readonly storeName: string;
}

export interface SidebarSingleBriefDto {
  readonly archived: boolean;
  readonly contact: {
    readonly externalUserId: string;
    readonly leadId: LeadId | null;
    readonly displayName: string;
    readonly avatarUrl: string | null;
    readonly sourceChannelLabel: string | null;
    readonly storeId: StoreId | null;
    readonly storeName: string | null;
  };
  readonly promisedOffer: string | null;
  readonly briefLines: readonly string[];
  readonly isColdStart: boolean;
  readonly defaultOpener: string | null;
  readonly recommendedConcern: string | null;
  readonly presetCapsules: readonly SidebarPresetCapsuleDto[];
  readonly stage: z.infer<typeof LeadStatusSchema> | null;
  readonly nextFollowUpAt: string | null;
  readonly intentLevel: z.infer<typeof LeadIntentLevelSchema> | null;
  readonly dealAmountCents: number | null;
  readonly corpTags: readonly { readonly tagId: string; readonly name: string }[];
  readonly lastUndoableAction: SidebarUndoableActionDto | null;
  readonly aiQuotaState: {
    readonly limited: boolean;
    readonly used: number;
    readonly limit: number | null;
    readonly remaining: number | null;
    readonly canUpgradeHint: boolean;
  };
  readonly historyDetail: {
    readonly recentActivities: readonly {
      readonly id: string;
      readonly summary: string;
      readonly actorName: string;
      readonly createdAt: string;
    }[];
  };
}

export interface ScrmSidebarAnalyticsDto {
  readonly days: number;
  readonly totalAssistCount: number;
  readonly adoptedReplyCount: number;
  readonly assetSentCount: number;
  readonly crmProgressCount: number;
  readonly wonDealCount: number;
  readonly wonDealAmountCents: number;
  readonly crossStoreRanking?: readonly {
    readonly storeId: StoreId | null;
    readonly storeName: string;
    readonly activeMemberCount: number;
    readonly assistCount: number;
    readonly adoptedCount: number;
    readonly wonDealAmountCents: number;
  }[];
  readonly topAdoptedCapsules?: readonly {
    readonly capsuleKey: string;
    readonly label: string;
    readonly adoptCount: number;
  }[];
}

export const WECOM_GROUP_HEALTH_STATUS_LABELS: Readonly<Record<z.infer<typeof WecomGroupHealthStatusSchema>, string>> = {
  HEALTHY: '健康活跃',
  NEAR_FULL: '接近满员',
  URGENT_ROTATE: '末槽紧急换码',
  DORMANT: '沉寂待破冰',
};

export const WECOM_GROUP_BROADCAST_STATUS_LABELS: Readonly<Record<WecomGroupBroadcastStatus, string>> = {
  DRAFT: '草稿',
  PENDING_APPROVAL: '待审批',
  DISPATCHING: '派发中',
  SENT: '待群主确认',
  COMPLETED: '已完成',
  PARTIAL_FAILED: '部分失败',
  FAILED: '发送失败',
  CANCELLED: '已取消',
};
