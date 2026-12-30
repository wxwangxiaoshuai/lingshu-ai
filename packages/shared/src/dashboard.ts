import { z } from 'zod';
import {
  DashboardPinIdSchema,
  StoreIdSchema,
  type DashboardPinId,
  type StoreId,
} from './ids.js';

export { DashboardPinIdSchema, type DashboardPinId };

/** 驾驶舱统计时间窗枚举 */
export const DASHBOARD_RANGES = ['TODAY', '7D', '30D'] as const;
export type DashboardRange = (typeof DASHBOARD_RANGES)[number];
export const DashboardRangeSchema = z.enum(DASHBOARD_RANGES);

/** 驾驶舱首屏经营态枚举：冷启动 / 红灯救火态 / 日常经营态 */
export const DASHBOARD_VIEW_MODES = ['COLD_START', 'FIREFIGHT', 'NORMAL'] as const;
export type DashboardViewMode = (typeof DASHBOARD_VIEW_MODES)[number];

/** 受控只读经营查询工具白名单（严禁自由 SQL） */
export const DASHBOARD_METRIC_TOOLS = [
  'query_lead_funnel',
  'query_channel_trend',
  'query_channel_ranking',
  'query_store_comparison',
  'query_ai_roi_breakdown',
  'query_exception_summary',
] as const;
export type DashboardMetricToolId = (typeof DASHBOARD_METRIC_TOOLS)[number];

/** 驾驶舱液态视图形态枚举 */
export const DASHBOARD_CHART_TYPES = ['TREND', 'DISTRIBUTION', 'DONUT', 'TABLE', 'KPI'] as const;
export type DashboardChartType = (typeof DASHBOARD_CHART_TYPES)[number];

/** 数值单位枚举（前端按单位统一等宽格式化） */
export const DASHBOARD_METRIC_UNITS = ['COUNT', 'CNY_CENTS', 'HOURS', 'POINTS', 'PERCENT'] as const;
export type DashboardMetricUnit = (typeof DASHBOARD_METRIC_UNITS)[number];

/** 8 类实时异常预警编码（含 903 新增 2 类法务异常探针） */
export const DASHBOARD_ALERT_CODES = [
  'CREDIT_LOW',
  'DESKTOP_OFFLINE',
  'WECOM_ERROR',
  'LEAD_OVERDUE',
  'APPROVAL_BACKLOG',
  'PUBLISH_OR_COMPLIANCE_FAILED',
  'LEGAL_CONTRACT_EXPIRING',
  'LEGAL_COMPLAINT_ESCALATED',
] as const;
export type DashboardAlertCode = (typeof DASHBOARD_ALERT_CODES)[number];

/** 5 大数字员工能力域归口 */
export const DASHBOARD_AGENT_DOMAINS = [
  'wecom',
  'viral',
  'geo',
  'public_lead',
  'workbench',
] as const;
export type DashboardAgentDomain = (typeof DASHBOARD_AGENT_DOMAINS)[number];

/** AI 省人 ROI 保守工时换算基准（分钟，BR-01 唯一真源） */
export const AI_ROI_MINUTES_PER_ACTION = {
  wecomAutoReply: 2,
  contentGenerated: 25,
  matrixPublished: 8,
  publicLeadMined: 5,
  nurtureTriggered: 3,
} as const;

/** 单用户 Pin 固定液态视角硬上限 */
export const DASHBOARD_PIN_MAX_COUNT = 3;

/** 受控只读查询配方（持久化于 dashboard_pinned_views.query_spec_json，严禁自由 SQL） */
export const DashboardQuerySpecSchema = z.object({
  specVersion: z.literal(1).default(1),
  toolId: z.enum(DASHBOARD_METRIC_TOOLS),
  range: DashboardRangeSchema.default('7D'),
  chartType: z.enum(DASHBOARD_CHART_TYPES),
  /** 可选受控维度过滤（仅允许已知渠道短码，绝不接受任意表达式） */
  channelFilter: z.string().trim().min(1).max(32).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});
export type DashboardQuerySpec = z.infer<typeof DashboardQuerySpecSchema>;

/** 明细表格列定义（供 Pin 放大弹窗与 TABLE 载荷复用） */
export const DashboardDetailColumnSchema = z.object({
  key: z.string(),
  label: z.string(),
  align: z.enum(['left', 'right']).default('left'),
});
export type DashboardDetailColumn = z.infer<typeof DashboardDetailColumnSchema>;

/** 明细表格行数据 */
export const DashboardDetailRowSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.null()]),
);
export type DashboardDetailRow = z.infer<typeof DashboardDetailRowSchema>;

/** 问数与 Pin 强类型指标载荷契约（判别联合，前端用 LiquidSurfaceFrame 包裹 @lingshu/ui 图表渲染） */
export const DashboardToolPayloadSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('TREND'),
    unit: z.enum(DASHBOARD_METRIC_UNITS),
    xAxis: z.array(z.string()),
    series: z.array(z.object({ name: z.string(), data: z.array(z.number()) })),
    detailColumns: z.array(DashboardDetailColumnSchema).optional(),
    detailRows: z.array(DashboardDetailRowSchema).optional(),
  }),
  z.object({
    kind: z.literal('DISTRIBUTION'),
    unit: z.enum(DASHBOARD_METRIC_UNITS),
    items: z.array(
      z.object({
        label: z.string(),
        value: z.number(),
        sharePct: z.number().optional(),
        secondaryText: z.string().optional(),
      }),
    ),
    detailColumns: z.array(DashboardDetailColumnSchema).optional(),
    detailRows: z.array(DashboardDetailRowSchema).optional(),
  }),
  z.object({
    kind: z.literal('DONUT'),
    unit: z.enum(DASHBOARD_METRIC_UNITS),
    items: z.array(z.object({ label: z.string(), value: z.number(), sharePct: z.number() })),
    detailColumns: z.array(DashboardDetailColumnSchema).optional(),
    detailRows: z.array(DashboardDetailRowSchema).optional(),
  }),
  z.object({
    kind: z.literal('TABLE'),
    columns: z.array(DashboardDetailColumnSchema),
    rows: z.array(DashboardDetailRowSchema),
  }),
  z.object({
    kind: z.literal('KPI'),
    metrics: z.array(
      z.object({
        key: z.string(),
        label: z.string(),
        value: z.number(),
        unit: z.enum(DASHBOARD_METRIC_UNITS),
        deltaPct: z.number().nullable().optional(),
      }),
    ),
    detailColumns: z.array(DashboardDetailColumnSchema).optional(),
    detailRows: z.array(DashboardDetailRowSchema).optional(),
  }),
]);
export type DashboardToolPayloadDto = z.infer<typeof DashboardToolPayloadSchema>;

/** 请求入参 Schema */
export const DashboardSnapshotQuerySchema = z.object({
  range: DashboardRangeSchema.default('7D'),
  storeId: z
    .union([z.literal('ALL'), StoreIdSchema])
    .optional(),
  forceRefresh: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((v) => v === true || v === 'true')
    .optional(),
});
export type DashboardSnapshotQuery = z.infer<typeof DashboardSnapshotQuerySchema>;

export const DashboardAskBodySchema = z.object({
  question: z.string().trim().min(2, '请输入至少 2 个字的分析问题').max(200, '问题长度不能超过 200 字'),
  range: DashboardRangeSchema.default('7D'),
  storeId: z.union([z.literal('ALL'), StoreIdSchema]).optional(),
});
export type DashboardAskBody = z.infer<typeof DashboardAskBodySchema>;

export const CreateDashboardPinBodySchema = z.object({
  title: z.string().trim().min(1, '标题不能为空').max(40, '标题最多 40 个字'),
  querySpec: DashboardQuerySpecSchema,
});
export type CreateDashboardPinBody = z.infer<typeof CreateDashboardPinBodySchema>;

export const UpdateDashboardPinBodySchema = z.object({
  title: z.string().trim().min(1, '标题不能为空').max(40, '标题最多 40 个字').optional(),
  defaultRange: DashboardRangeSchema.optional(),
  sortOrder: z.number().int().min(0).max(DASHBOARD_PIN_MAX_COUNT - 1).optional(),
});
export type UpdateDashboardPinBody = z.infer<typeof UpdateDashboardPinBodySchema>;

export const DashboardPinDataQuerySchema = z.object({
  range: DashboardRangeSchema.optional(),
  storeId: z.union([z.literal('ALL'), StoreIdSchema]).optional(),
});
export type DashboardPinDataQuery = z.infer<typeof DashboardPinDataQuerySchema>;

/** 驾驶舱快照 DTO 定义 */
export interface DashboardStoreOptionDto {
  readonly id: StoreId;
  readonly name: string;
}

export interface DashboardScopeDto {
  readonly range: DashboardRange;
  readonly selectedStoreId: StoreId | 'ALL';
  readonly stores: readonly DashboardStoreOptionDto[];
  readonly isMultiStore: boolean;
  readonly canSwitchStore: boolean;
  readonly canCompareStores: boolean;
  readonly canViewFinancial: boolean;
  readonly canManageRoutines: boolean;
}

export interface DashboardOnboardingStepDto {
  readonly key: 'CONNECT_CHANNEL' | 'FIRST_LEAD_OR_CONTENT' | 'ENABLE_BRIEF';
  readonly title: string;
  readonly description: string;
  readonly completed: boolean;
  readonly actionType: 'INSPECT_NAV' | 'AGENT_CONTINUE';
  readonly targetPath?: string;
  readonly prefillPrompt?: string;
  readonly ctaLabel: string;
}

export interface DashboardLatestBriefDto {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly broadcastKind: string;
  readonly createdAt: string;
  readonly isToday: boolean;
  readonly unreadCount: number;
}

export interface DashboardAlertItemDto {
  readonly code: DashboardAlertCode;
  readonly severity: 'CRITICAL' | 'WARNING';
  readonly title: string;
  readonly detail: string;
  readonly count: number;
  readonly actionType: 'INSPECT_NAV' | 'AGENT_CONTINUE';
  readonly actionLabel: string;
  readonly targetPath?: string;
  readonly prefillPrompt?: string;
}

export interface DashboardKpiItemDto {
  readonly key: 'NEW_LEADS' | 'DEAL_AMOUNT' | 'FOLLOWED_LEADS' | 'SCRM_ACCEPTED' | 'AI_SAVED_HOURS';
  readonly label: string;
  readonly value: number;
  readonly unit: DashboardMetricUnit;
  readonly deltaPct: number | null;
}

export interface DashboardAiRoiActionsDto {
  readonly wecomAutoReply: number;
  readonly contentGenerated: number;
  readonly matrixPublished: number;
  readonly publicLeadMined: number;
  readonly nurtureTriggered: number;
}

export interface DashboardAiRoiDto {
  readonly savedHours: number;
  readonly totalMinutes: number;
  readonly actions: DashboardAiRoiActionsDto;
  /** 仅拥有 billing.view 的角色返回，运营专员服务端物理裁剪 */
  readonly creditConsumedPoints?: number;
  readonly creditAvailablePoints?: number;
  readonly isPartialStoreCost?: boolean;
}

export interface DashboardPublicVoiceDto {
  readonly viralImpressions: { readonly value: number; readonly available: boolean };
  readonly geoMentionRatePct: { readonly value: number; readonly sampleCount: number; readonly available: boolean };
  readonly publishedContents: { readonly value: number; readonly available: boolean };
}

export interface DashboardFunnelStageDto {
  readonly key: 'NEW' | 'CONTACTED' | 'HIGH_INTENT' | 'WON';
  readonly label: string;
  readonly count: number;
  readonly conversionPct: number | null;
}

export interface DashboardChannelRankItemDto {
  readonly channel: string;
  readonly label: string;
  readonly leadsCount: number;
  readonly highIntentCount: number;
  readonly wonCount: number;
  readonly sharePct: number;
  readonly dealAmountCents?: number;
}

export interface DashboardAgentRankItemDto {
  readonly domain: DashboardAgentDomain;
  readonly label: string;
  readonly completedActions: number;
  readonly savedHours: number;
  readonly consumedPoints?: number;
}

export interface DashboardStoreRankItemDto {
  readonly storeId: StoreId;
  readonly storeName: string;
  readonly leadsCount: number;
  readonly wonCount: number;
  readonly conversionPct: number;
  readonly dealAmountCents?: number;
}

export interface DashboardPinDto {
  readonly id: DashboardPinId;
  readonly title: string;
  readonly toolId: DashboardMetricToolId;
  readonly chartType: DashboardChartType;
  readonly defaultRange: DashboardRange;
  readonly specVersion: number;
  readonly querySpec: DashboardQuerySpec;
  readonly sortOrder: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DashboardPinWithDataDto extends DashboardPinDto {
  readonly status: 'OK' | 'DEGRADED';
  readonly effectiveRange: DashboardRange;
  readonly summary?: string;
  readonly payload?: DashboardToolPayloadDto;
  readonly degradedReason?: string;
}

export interface DashboardSnapshotDto {
  readonly viewMode: DashboardViewMode;
  readonly updatedAt: string;
  readonly scope: DashboardScopeDto;
  readonly onboardingSteps: readonly DashboardOnboardingStepDto[];
  readonly latestBrief: DashboardLatestBriefDto | null;
  readonly alerts: readonly DashboardAlertItemDto[];
  readonly kpis: readonly DashboardKpiItemDto[];
  readonly aiRoi: DashboardAiRoiDto;
  readonly publicVoice: DashboardPublicVoiceDto;
  readonly funnel: readonly DashboardFunnelStageDto[];
  readonly rankings: {
    readonly channels: readonly DashboardChannelRankItemDto[];
    readonly agents: readonly DashboardAgentRankItemDto[];
    readonly stores: readonly DashboardStoreRankItemDto[];
  };
  readonly pins: readonly DashboardPinWithDataDto[];
}

export interface DashboardAskResultDto {
  readonly status: 'OK' | 'OUT_OF_SCOPE' | 'FORBIDDEN_SCOPE';
  readonly title?: string;
  readonly summary: string;
  readonly querySpec?: DashboardQuerySpec;
  readonly payload?: DashboardToolPayloadDto;
  readonly consumedPoints: number;
  readonly canPin?: boolean;
  readonly suggestions?: readonly string[];
}
