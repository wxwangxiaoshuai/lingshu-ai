import { z } from 'zod';
import {
  ProactiveBroadcastItemIdSchema,
  ProactiveRoutineIdSchema,
  ProactiveRoutineRunIdSchema,
  StoreIdSchema,
  UserIdSchema,
  type ProactiveBroadcastItemId,
  type ProactiveRoutineId,
  type ProactiveRoutineRunId,
  type StoreId,
  type TenantId,
  type UserId,
} from './ids.js';
import { HitlApprovalResolvedStateSchema } from './hitl-handoff.js';
import { isAllowedMerchantPath } from './a2ui-actions.js';

/**
 * AI 总管家主动托管与定时事件驱动例行任务（Feature 946）SSOT 共享契约
 */

export const ROUTINE_KINDS = ['SCHEDULED', 'THRESHOLD'] as const;
export const RoutineKindSchema = z.enum(ROUTINE_KINDS);
export type RoutineKind = z.infer<typeof RoutineKindSchema>;

export const ROUTINE_TYPES = [
  'BUSINESS_BRIEF',
  'CUSTOM_ROUTINE',
  'GEO_PERIODIC_PROBE',
  'VIRAL_BENCHMARK_SWEEP',
  'CREDIT_LOW_ALERT',
  'APPROVAL_EXPIRY_ALERT',
  'DESKTOP_OFFLINE_ALERT',
  'WECOM_WAKEUP_SCAN',
  'WECOM_MOMENTS_SCHEDULE',
  'WECOM_FEEDBACK_CLUSTER',
  'WECOM_GROUP_HEALTH_PATROL',
  'PUBLIC_COMMENT_PATROL',
  'MAP_DISTRICT_PATROL',
] as const;
export const RoutineTypeSchema = z.enum(ROUTINE_TYPES);
export type RoutineType = z.infer<typeof RoutineTypeSchema>;

export const ROUTINE_SCOPES = ['TENANT', 'STORE', 'USER'] as const;
export const RoutineScopeSchema = z.enum(ROUTINE_SCOPES);
export type RoutineScope = z.infer<typeof RoutineScopeSchema>;

export const ROUTINE_RECIPIENT_POLICIES = ['CREATOR_ONLY', 'SCOPE_MANAGERS'] as const;
export const RoutineRecipientPolicySchema = z.enum(ROUTINE_RECIPIENT_POLICIES);
export type RoutineRecipientPolicy = z.infer<typeof RoutineRecipientPolicySchema>;

export const ROUTINE_STATUSES = [
  'ACTIVE',
  'PAUSED_MANUAL',
  'PAUSED_INSUFFICIENT_CREDITS',
  'PAUSED_ERROR',
  'PAUSED_PERMISSION_REVOKED',
] as const;
export const RoutineStatusSchema = z.enum(ROUTINE_STATUSES);
export type RoutineStatus = z.infer<typeof RoutineStatusSchema>;

export const ROUTINE_RUN_TRIGGER_MODES = ['SCHEDULED', 'PROBE', 'MANUAL_TEST'] as const;
export const RoutineRunTriggerModeSchema = z.enum(ROUTINE_RUN_TRIGGER_MODES);
export type RoutineRunTriggerMode = z.infer<typeof RoutineRunTriggerModeSchema>;

export const ROUTINE_RUN_STATUSES = [
  'RUNNING',
  'SUCCEEDED',
  'SKIPPED_CREDIT',
  'SKIPPED_QUIET',
  'SKIPPED_COOLDOWN',
  'SKIPPED_NORMAL',
  'FAILED',
] as const;
export const RoutineRunStatusSchema = z.enum(ROUTINE_RUN_STATUSES);
export type RoutineRunStatus = z.infer<typeof RoutineRunStatusSchema>;

export const PROACTIVE_BROADCAST_KINDS = [
  'BRIEF',
  'THRESHOLD_ALERT',
  'MORNING_DIGEST',
  'CREDIT_SKIP',
  'AUTO_PAUSED',
  'PERMISSION_PAUSED',
] as const;
export const ProactiveBroadcastKindSchema = z.enum(PROACTIVE_BROADCAST_KINDS);
export type ProactiveBroadcastKind = z.infer<typeof ProactiveBroadcastKindSchema>;

export const PROACTIVE_QUIET_BUFFER_STATUSES = ['PENDING', 'FLUSHED', 'RESOLVED_SILENTLY'] as const;
export const ProactiveQuietBufferStatusSchema = z.enum(PROACTIVE_QUIET_BUFFER_STATUSES);
export type ProactiveQuietBufferStatus = z.infer<typeof ProactiveQuietBufferStatusSchema>;

export const ROUTINE_CADENCES = ['DAILY', 'WEEKLY', 'MONTHLY'] as const;
export const RoutineCadenceSchema = z.enum(ROUTINE_CADENCES);
export type RoutineCadence = z.infer<typeof RoutineCadenceSchema>;

export const ROUTINE_THRESHOLD_UNITS = ['POINTS', 'PERCENT_OF_GRANT', 'HOURS', 'MINUTES'] as const;
export const RoutineThresholdUnitSchema = z.enum(ROUTINE_THRESHOLD_UNITS);
export type RoutineThresholdUnit = z.infer<typeof RoutineThresholdUnitSchema>;

export const PROACTIVE_ROUTINE_LIMITS = {
  /** 周期 AI 任务只读余额最低准入门槛（低于该值跳过且不扣费） */
  MIN_CREDIT_ENTRY_POINTS: 50,
  /** 连续余额不足自动暂停次数 */
  MAX_CONSECUTIVE_CREDIT_SKIPS: 3,
  /** 连续系统异常自动暂停次数 */
  MAX_CONSECUTIVE_ERRORS: 3,
  /** 系统防滥用软上限（本期不按 PlanCode 硬拦截） */
  TENANT_SOFT_MAX: 200,
  USER_SOFT_MAX: 50,
  /** 阈值探针最小冷却期（分钟） */
  MIN_COOLDOWN_MINUTES: 60,
  /** 东八区法定触达边界（分钟：08:00–21:00）与默认窗口（08:30–20:00） */
  LEGAL_REACH_START_MINUTE: 480,
  LEGAL_REACH_END_MINUTE: 1260,
  DEFAULT_REACH_START_MINUTE: 510,
  DEFAULT_REACH_END_MINUTE: 1200,
} as const;

/** 根据场景类型推导大类 */
export function getRoutineKindByType(type: RoutineType): RoutineKind {
  return type === 'BUSINESS_BRIEF'
    || type === 'CUSTOM_ROUTINE'
    || type === 'GEO_PERIODIC_PROBE'
    || type === 'VIRAL_BENCHMARK_SWEEP'
    || type === 'WECOM_WAKEUP_SCAN'
    || type === 'WECOM_MOMENTS_SCHEDULE'
    || type === 'WECOM_FEEDBACK_CLUSTER'
    || type === 'WECOM_GROUP_HEALTH_PATROL'
    || type === 'PUBLIC_COMMENT_PATROL'
    || type === 'MAP_DISTRICT_PATROL'
    ? 'SCHEDULED'
    : 'THRESHOLD';
}

/** 周期配置：严格禁止裸 Cron，仅接受东八区结构化频次 */
export const RoutineScheduleConfigSchema = z
  .object({
    cadence: RoutineCadenceSchema,
    /** 周几：1=周一 .. 7=周日（cadence='WEEKLY' 时必填） */
    dayOfWeek: z.number().int().min(1).max(7).optional(),
    /** 每月几号：1..31（cadence='MONTHLY' 时必填；小月自动顺齐至月末） */
    dayOfMonth: z.number().int().min(1).max(31).optional(),
    /** 东八区 HH:mm */
    timeHm: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式须为 HH:mm'),
    /** 仅 BUSINESS_BRIEF 使用：日报/周报/月报自然周期口径 */
    briefPeriod: RoutineCadenceSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if (val.cadence === 'WEEKLY' && val.dayOfWeek == null) {
      ctx.addIssue({ code: 'custom', path: ['dayOfWeek'], message: '按周任务必须指定周几' });
    }
    if (val.cadence === 'MONTHLY' && val.dayOfMonth == null) {
      ctx.addIssue({ code: 'custom', path: ['dayOfMonth'], message: '按月任务必须指定日期' });
    }
  });
export type RoutineScheduleConfig = z.infer<typeof RoutineScheduleConfigSchema>;

export const RoutineThresholdConfigSchema = z.object({
  thresholdValue: z.number().int().positive(),
  /** 积分预警支持 POINTS（点数）或 PERCENT_OF_GRANT（月赠额百分比）；其余探针按场景固定单位 */
  thresholdUnit: RoutineThresholdUnitSchema.optional(),
  cooldownMinutes: z.number().int().min(PROACTIVE_ROUTINE_LIMITS.MIN_COOLDOWN_MINUTES).max(10_080),
});
export type RoutineThresholdConfig = z.infer<typeof RoutineThresholdConfigSchema>;

/** 创建托管任务输入 Schema */
export const CreateProactiveRoutineInputSchema = z.object({
  routineType: RoutineTypeSchema,
  name: z.string().trim().min(1, '请填写任务名称').max(80, '任务名称最多 80 字'),
  scope: RoutineScopeSchema.default('TENANT'),
  storeId: StoreIdSchema.nullable().optional(),
  recipientPolicy: RoutineRecipientPolicySchema.default('CREATOR_ONLY'),
  scheduleConfig: RoutineScheduleConfigSchema.nullable().optional(),
  thresholdConfig: RoutineThresholdConfigSchema.nullable().optional(),
  instructionText: z.string().trim().max(500, '自定义指令最多 500 字').nullable().optional(),
  /** 同类巡检去重时允许指定覆盖已有任务 ID */
  overwriteRoutineId: ProactiveRoutineIdSchema.optional(),
});
export type CreateProactiveRoutineInput = z.infer<typeof CreateProactiveRoutineInputSchema>;

/** 更新托管任务输入 Schema */
export const UpdateProactiveRoutineInputSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  scope: RoutineScopeSchema.optional(),
  storeId: StoreIdSchema.nullable().optional(),
  recipientPolicy: RoutineRecipientPolicySchema.optional(),
  scheduleConfig: RoutineScheduleConfigSchema.nullable().optional(),
  thresholdConfig: RoutineThresholdConfigSchema.nullable().optional(),
  instructionText: z.string().trim().max(500).nullable().optional(),
});
export type UpdateProactiveRoutineInput = z.infer<typeof UpdateProactiveRoutineInputSchema>;

/** 托管任务列表查询参数 */
export const ListProactiveRoutinesQuerySchema = z.object({
  scopeFilter: z.enum(['ALL', 'TEAM', 'MINE']).default('ALL'),
});
export type ListProactiveRoutinesQuery = z.infer<typeof ListProactiveRoutinesQuerySchema>;

/** A2UI 托管配置 L2 确认卡 Props Schema */
export const RoutineConfigConfirmPropsSchema = z
  .object({
    mode: z.enum(['CREATE', 'UPDATE', 'DELETE']),
    approvalId: z.string().startsWith('hitl_'),
    routineId: ProactiveRoutineIdSchema.optional(),
    routineType: RoutineTypeSchema,
    routineName: z.string().min(1).max(120),
    ruleSummaryZh: z.string().min(1).max(200),
    nextRunAtLabel: z.string().max(40).optional(),
    scopeLabel: z.string().max(80).optional(),
    recipientLabel: z.string().max(80).optional(),
    costAndSafetyHint: z.string().min(1).max(200),
    quietAdjustedHint: z.string().max(240).optional(),
    duplicateNotice: z.string().max(240).optional(),
    canDecide: z.boolean().optional(),
    cannotDecideReason: z.string().max(200).optional(),
    /** 审批通过后由服务端回传落库后的真实下次执行时间，供卡片收敛为 COPY-04 */
    confirmedNextRunAtLabel: z.string().max(40).optional(),
    resolvedState: HitlApprovalResolvedStateSchema.optional(),
  })
  .strict();
export type RoutineConfigConfirmProps = z.infer<typeof RoutineConfigConfirmPropsSchema>;

/** 播报卡指标项 */
export const ProactiveBriefMetricSchema = z
  .object({
    label: z.string().min(1).max(40),
    value: z.string().min(1).max(60),
    delta: z.string().max(40).optional(),
    tone: z.enum(['neutral', 'brand', 'success', 'warning', 'danger']).optional(),
  })
  .strict();
export type ProactiveBriefMetric = z.infer<typeof ProactiveBriefMetricSchema>;

/** 播报卡预警或晨间合并明细项 */
export const ProactiveBriefItemRowSchema = z
  .object({
    title: z.string().min(1).max(120),
    detail: z.string().min(1).max(240),
    firstTriggeredAtLabel: z.string().max(40).optional(),
    routePath: z.string().refine(isAllowedMerchantPath, '必须是商家端白名单站内路由').optional(),
    ctaLabel: z.string().max(32).optional(),
  })
  .strict();
export type ProactiveBriefItemRow = z.infer<typeof ProactiveBriefItemRowSchema>;

/** A2UI 主动播报简报与预警卡 Props Schema */
export const ProactiveBriefPropsSchema = z
  .object({
    broadcastId: ProactiveBroadcastItemIdSchema.optional(),
    broadcastKind: ProactiveBroadcastKindSchema,
    routineId: ProactiveRoutineIdSchema.nullable().optional(),
    routineType: RoutineTypeSchema.optional(),
    routineName: z.string().max(120).optional(),
    title: z.string().min(1).max(160),
    timestampLabel: z.string().min(1).max(40),
    metaHint: z.string().max(120).optional(),
    tone: z.enum(['brand', 'neutral', 'warning', 'danger']).default('brand'),
    summaryText: z.string().max(1000).optional(),
    metrics: z.array(ProactiveBriefMetricSchema).max(4).optional(),
    bullets: z.array(z.string().min(1).max(300)).max(8).optional(),
    alertRows: z.array(ProactiveBriefItemRowSchema).max(10).optional(),
    primaryNavPath: z.string().refine(isAllowedMerchantPath, '必须是商家端白名单站内路由').optional(),
    primaryNavLabel: z.string().max(32).optional(),
    allowDraftChat: z.boolean().optional(),
    /** 922 机会播报自定义主 CTA 文案（默认「围绕简报深聊」） */
    draftChatLabel: z.string().trim().min(1).max(32).optional(),
    /** 922 机会播报带入总管家新会话的预填提示词 */
    draftPrompt: z.string().trim().min(1).max(1000).optional(),
    allowPauseRoutine: z.boolean().optional(),
    allowResumeRoutine: z.boolean().optional(),
  })
  .strict();
export type ProactiveBriefProps = z.infer<typeof ProactiveBriefPropsSchema>;

/** 托管任务对外 DTO */
export interface ProactiveRoutineDto {
  readonly id: ProactiveRoutineId;
  readonly tenantId: TenantId;
  readonly scope: RoutineScope;
  readonly storeId: StoreId | null;
  readonly storeName?: string | null;
  readonly ownerUserId: UserId;
  readonly ownerName?: string | null;
  readonly recipientPolicy: RoutineRecipientPolicy;
  readonly kind: RoutineKind;
  readonly routineType: RoutineType;
  readonly name: string;
  readonly scheduleConfig: RoutineScheduleConfig | null;
  readonly thresholdConfig: RoutineThresholdConfig | null;
  readonly instructionText: string | null;
  readonly status: RoutineStatus;
  readonly statusReason: string | null;
  readonly consecutiveCreditSkips: number;
  readonly consecutiveErrors: number;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
  readonly lastRunStatus: RoutineRunStatus | null;
  readonly lastTriggeredAt: string | null;
  readonly ruleSummaryZh: string;
  readonly canManage: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 托管任务执行记录 DTO */
export interface ProactiveRoutineRunDto {
  readonly id: ProactiveRoutineRunId;
  readonly routineId: ProactiveRoutineId;
  readonly triggerMode: RoutineRunTriggerMode;
  readonly status: RoutineRunStatus;
  readonly consumedPoints: number;
  readonly summaryText: string | null;
  readonly errorMessage: string | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly createdAt: string;
}

/** 管家播报条目 DTO */
export interface ProactiveBroadcastItemDto {
  readonly id: ProactiveBroadcastItemId;
  readonly routineId: ProactiveRoutineId | null;
  readonly runId: ProactiveRoutineRunId | null;
  readonly broadcastKind: ProactiveBroadcastKind;
  readonly title: string;
  readonly cardPayload: ProactiveBriefProps;
  readonly readAt: string | null;
  readonly createdAt: string;
}

/** 管家播报顶栏摘要 DTO */
export interface ProactiveBroadcastSummaryDto {
  readonly unreadCount: number;
  readonly activeRoutineCount: number;
  readonly pausedAttentionCount: number;
  readonly reachWindow: {
    readonly startHm: string;
    readonly endHm: string;
  };
}

/** 人工试跑接口响应 DTO */
export interface TestRunProactiveRoutineResponseDto {
  readonly mode: 'SYNC' | 'ASYNC_DISPATCHED';
  readonly run: ProactiveRoutineRunDto | null;
  readonly triggered: boolean;
  readonly summaryText: string;
  readonly broadcastId?: ProactiveBroadcastItemId;
}
