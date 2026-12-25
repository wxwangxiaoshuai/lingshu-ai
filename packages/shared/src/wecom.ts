import { z } from 'zod';
import { isAllowedMerchantPath } from './a2ui-actions.js';
import { HitlApprovalResolvedStateSchema } from './hitl-handoff.js';
import {
  StoreIdSchema,
  WecomKfAccountIdSchema,
  WecomSessionIdSchema,
} from './ids.js';
import { WecomFeedbackInsightScopeSchema } from './wecom-nurture.js';

/**
 * 企微官方接入、活码归因与微信客服 7×24 AI 自动承接核心枚举、套餐权益与 A2UI 业务卡契约（SSOT）
 */

export const WECOM_CONNECT_MODES = ['SELF_BUILT', 'TEMPLATE_AUTH'] as const;
export const WecomConnectModeSchema = z.enum(WECOM_CONNECT_MODES);
export type WecomConnectMode = z.infer<typeof WecomConnectModeSchema>;

export const WECOM_CONNECTION_STATUSES = ['ACTIVE', 'DISCONNECTED', 'ERROR'] as const;
export const WecomConnectionStatusSchema = z.enum(WECOM_CONNECTION_STATUSES);
export type WecomConnectionStatus = z.infer<typeof WecomConnectionStatusSchema>;

export const STANDARD_WECOM_CHANNEL_ENTRY_TYPES = ['CONTACT_WAY', 'KF_LINK'] as const;
export const StandardWecomChannelEntryTypeSchema = z.enum(STANDARD_WECOM_CHANNEL_ENTRY_TYPES);
export type StandardWecomChannelEntryType = z.infer<typeof StandardWecomChannelEntryTypeSchema>;

export const WECOM_CHANNEL_ENTRY_TYPES = ['CONTACT_WAY', 'KF_LINK', 'GROUP_JOIN_WAY'] as const;
export const WecomChannelEntryTypeSchema = z.enum(WECOM_CHANNEL_ENTRY_TYPES);
export type WecomChannelEntryType = z.infer<typeof WecomChannelEntryTypeSchema>;

export const WECOM_GROUP_HEALTH_STATUSES = ['HEALTHY', 'NEAR_FULL', 'URGENT_ROTATE', 'DORMANT'] as const;
export const WecomGroupHealthStatusSchema = z.enum(WECOM_GROUP_HEALTH_STATUSES);
export type WecomGroupHealthStatus = z.infer<typeof WecomGroupHealthStatusSchema>;

export const WECOM_GROUP_WELCOME_SCOPES = ['NONE', 'TEMPLATE_1', 'AI_UNLIMITED'] as const;
export const WecomGroupWelcomeScopeSchema = z.enum(WECOM_GROUP_WELCOME_SCOPES);
export type WecomGroupWelcomeScope = z.infer<typeof WecomGroupWelcomeScopeSchema>;

export const WECOM_SESSION_KINDS = ['KF_CHAT', 'CONTACT_WELCOME'] as const;
export const WecomSessionKindSchema = z.enum(WECOM_SESSION_KINDS);
export type WecomSessionKind = z.infer<typeof WecomSessionKindSchema>;

export const WECOM_SESSION_HOST_STATES = [
  'AI_HOSTED',
  'PENDING_HUMAN',
  'HUMAN_ACTIVE',
  'WINDOW_LIMITED',
  'CLOSED',
] as const;
export const WecomSessionHostStateSchema = z.enum(WECOM_SESSION_HOST_STATES);
export type WecomSessionHostState = z.infer<typeof WecomSessionHostStateSchema>;

export const WECOM_TAG_TRIGGERS = ['A', 'B', 'C', 'HANDOFF'] as const;
export const WecomTagTriggerSchema = z.enum(WECOM_TAG_TRIGGERS);
export type WecomTagTrigger = z.infer<typeof WecomTagTriggerSchema>;

export const WECOM_ACTION_JOB_KINDS = [
  'WELCOME',
  'INGEST',
  'TAG',
  'ENRICH',
  'CONFIG_RECEIPT',
  'FOLLOWUP_REMINDER',
] as const;
export const WecomActionJobKindSchema = z.enum(WECOM_ACTION_JOB_KINDS);
export type WecomActionJobKind = z.infer<typeof WecomActionJobKindSchema>;

export const WECOM_ACTION_JOB_STATUSES = [
  'PENDING',
  'WAIT_SETTLE',
  'READY',
  'SENDING',
  'INVOKING',
  'WAIT_FRIEND',
  'DONE',
  'SKIPPED',
  'UNKNOWN',
  'EXPIRED',
  'FAILED',
] as const;
export const WecomActionJobStatusSchema = z.enum(WECOM_ACTION_JOB_STATUSES);
export type WecomActionJobStatus = z.infer<typeof WecomActionJobStatusSchema>;

/** 企微四档套餐权益规格（SSOT，由 @lingshu/billing re-export） */
export const WecomPlanEntitlementsSchema = z
  .object({
    /** 是否允许真实企微绑定与真机外发（TRIAL 为 false，仅限沙箱） */
    allowRealBinding: z.boolean(),
    /** 最大可启用微信客服账号数 */
    maxKfAccounts: z.number().int().nonnegative(),
    /** 最大活跃渠道活码 / 微信客服入口数 */
    maxChannelCodes: z.number().int().nonnegative(),
    /** 是否允许按门店拆分多店路由与门店级标签覆盖 */
    allowMultiStoreRouting: z.boolean(),
    /** 最大自定义转人工关键词数量 */
    maxCustomHandoffKeywords: z.number().int().nonnegative(),
    /** 是否开启私域应急透支（仅付费档开启） */
    allowEmergencyOverdraft: z.boolean(),
    /** 私域应急透支上限点数（付费档固定 50 点） */
    emergencyOverdraftLimitPoints: z.number().int().nonnegative(),
    /** 是否允许存量外部联系人合规同步 */
    allowExternalContactSync: z.boolean(),
    /** 月度沉默唤醒批次上限 */
    monthlyWakeupCampaignLimit: z.number().int().nonnegative(),
    /** 是否允许 946 自动沉默巡检 */
    allowAutoWakeupRoutine: z.boolean(),
    /** 月度朋友圈任务条数上限 */
    monthlyMomentsTaskLimit: z.number().int().nonnegative(),
    /** 是否允许 AI 自动周排期朋友圈 */
    allowAutoMomentsSchedule: z.boolean(),
    /** 是否允许员工超时轻催与逐人明细查看 */
    allowStaffNudge: z.boolean(),
    /** 是否允许多店差异化排期与跨门店执行排行 */
    allowCrossStoreRanking: z.boolean(),
    /** 是否允许 AI 动态记忆欢迎语预生成 */
    allowDynamicMemoryWelcome: z.boolean(),
    /** 私域盲区与流失抗拒点复盘权限范围 */
    feedbackInsightScope: WecomFeedbackInsightScopeSchema,
    /** 是否允许真实企微聊天侧边栏使用（TRIAL 为 false，仅限沙箱 340px 预览） */
    allowSidebarRealUse: z.boolean(),
    /** 侧边栏 AI 帮回/改写/帮记月度共享次数上限（TRIAL=0, LITE=20, PRO/ENT=null 不限） */
    monthlySidebarAiAssistLimit: z.number().int().nonnegative().nullable(),
    /** 是否允许在侧边栏向反哺池提交好问答候选（PRO/ENT） */
    allowSidebarKbCandidate: z.boolean(),
    /** 最大活跃客户群活码数量（独立于普通活码配额） */
    maxGroupChannelCodes: z.number().int().nonnegative(),
    /** 入群欢迎语素材库权限范围 */
    groupWelcomeScope: WecomGroupWelcomeScopeSchema,
    /** 月度客户群精准合规群发批次上限 */
    monthlyGroupBroadcastLimit: z.number().int().nonnegative(),
    /** 是否允许 946 社群健康与满员每日巡检 */
    allowGroupHealthRoutine: z.boolean(),
    /** 是否允许跨门店侧边栏采用率与助攻排行（仅 ENTERPRISE） */
    allowCrossStoreSidebarRanking: z.boolean(),
  })
  .strict();
export type WecomPlanEntitlements = z.infer<typeof WecomPlanEntitlementsSchema>;

/** 企业标签授权与门店显式空覆盖策略（持久化于 wecom_connections.tag_policy_json） */
export const WecomTagPolicyOverrideSchema = z
  .object({
    storeId: StoreIdSchema,
    trigger: WecomTagTriggerSchema,
  })
  .strict();
export type WecomTagPolicyOverride = z.infer<typeof WecomTagPolicyOverrideSchema>;

export const WecomTagPolicySchema = z
  .object({
    groupIds: z.array(z.string().min(1).max(128)).max(200).default([]),
    exclusiveGroupId: z.string().min(1).max(128).nullable().default(null),
    overrides: z.array(WecomTagPolicyOverrideSchema).max(500).default([]),
  })
  .strict();
export type WecomTagPolicy = z.infer<typeof WecomTagPolicySchema>;

export const DEFAULT_WECOM_TAG_POLICY: WecomTagPolicy = {
  groupIds: [],
  exclusiveGroupId: null,
  overrides: [],
};

/** 企微分项连通性探测结果结构 */
export const WecomProbeItemStatusSchema = z.enum(['PASS', 'FAIL', 'WARN', 'SKIPPED']);
export type WecomProbeItemStatus = z.infer<typeof WecomProbeItemStatusSchema>;

export const WecomProbeItemSchema = z
  .object({
    key: z.enum(['contacts', 'external_contact', 'kf_api', 'kf_mutex']),
    label: z.string().min(1).max(60),
    status: WecomProbeItemStatusSchema,
    message: z.string().min(1).max(300),
    guide: z.string().max(400).optional(),
  })
  .strict();
export type WecomProbeItem = z.infer<typeof WecomProbeItemSchema>;

export const WecomProbeResultSchema = z
  .object({
    ok: z.boolean(),
    probedAt: z.string().datetime(),
    items: z.array(WecomProbeItemSchema).min(1).max(10),
  })
  .strict();
export type WecomProbeResult = z.infer<typeof WecomProbeResultSchema>;

/** 总管家 sys_wecom 3 张 A2UI 业务卡 Props Schema（P0-8 方案 A：写确认卡走 HITL_DECISION） */

export const WecomDailyBriefCardPropsSchema = z
  .object({
    dateLabel: z.string().min(1).max(32),
    aiHostedCount: z.number().int().nonnegative(),
    pendingHumanCount: z.number().int().nonnegative(),
    todayLeadsCount: z.number().int().nonnegative(),
    topHandoffReason: z.string().max(80).nullable(),
    deepLinkPath: z.string().refine(isAllowedMerchantPath, '必须为合法商家端站内路径'),
  })
  .strict();
export type WecomDailyBriefCardProps = z.infer<typeof WecomDailyBriefCardPropsSchema>;

export const WecomCodeConfirmCardPropsSchema = z
  .object({
    approvalId: z.string().startsWith('hitl_'),
    canDecide: z.boolean(),
    cannotDecideReason: z.string().max(200).optional(),
    resolvedState: HitlApprovalResolvedStateSchema.optional(),
    name: z.string().min(1).max(60),
    entryType: StandardWecomChannelEntryTypeSchema,
    storeId: StoreIdSchema,
    storeName: z.string().min(1).max(80),
    sourceChannel: z.string().min(1).max(40),
    kfAccountId: WecomKfAccountIdSchema.nullable(),
    servicerWecomUserIds: z.array(z.string().min(1).max(64)).max(20),
    targetServicerName: z.string().min(1).max(60),
    promisedOffer: z.string().max(120).nullable(),
    createdQrUrl: z.string().url().optional(),
    createdEntryUrl: z.string().url().optional(),
  })
  .strict();
export type WecomCodeConfirmCardProps = z.infer<typeof WecomCodeConfirmCardPropsSchema>;

export const WecomOpsConfirmCardPropsSchema = z
  .object({
    approvalId: z.string().startsWith('hitl_'),
    canDecide: z.boolean(),
    cannotDecideReason: z.string().max(200).optional(),
    resolvedState: HitlApprovalResolvedStateSchema.optional(),
    opKind: z.enum(['ADD_HANDOFF_KEYWORD', 'HANDBACK_SESSION']),
    targetLabel: z.string().min(1).max(80),
    keyword: z.string().min(1).max(32).optional(),
    sessionId: WecomSessionIdSchema.optional(),
    storeId: StoreIdSchema.optional(),
    reasonSummary: z.string().min(1).max(120),
  })
  .strict();
export type WecomOpsConfirmCardProps = z.infer<typeof WecomOpsConfirmCardPropsSchema>;
