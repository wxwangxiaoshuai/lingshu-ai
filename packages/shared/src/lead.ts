import { z } from 'zod';
import {
  HandoffIdSchema,
  LeadActivityIdSchema,
  LeadAttributionRuleIdSchema,
  LeadIdSchema,
  LeadRoutingConfigIdSchema,
  LeadTouchpointIdSchema,
  StoreIdSchema,
  UserIdSchema,
  type HandoffId,
  type LeadActivityId,
  type LeadAttributionRuleId,
  type LeadId,
  type LeadRoutingConfigId,
  type LeadTouchpointId,
  type StoreId,
  type UserId,
} from './ids.js';

/**
 * 统一线索模块与跨 Agent 线索交接总线共享契约（SSOT）
 */

/** 6 态轻量生命周期（严格固定） */
export const LEAD_STATUSES = ['NEW', 'CONTACTING', 'QUALIFIED', 'WON', 'LOST', 'INVALID'] as const;
export const LeadStatusSchema = z.enum(LEAD_STATUSES);
export type LeadStatus = z.infer<typeof LeadStatusSchema>;

export const LEAD_STATUS_LABELS: Readonly<Record<LeadStatus, string>> = {
  NEW: '新线索',
  CONTACTING: '跟进中',
  QUALIFIED: '高意向',
  WON: '已成交',
  LOST: '已流失',
  INVALID: '无效流量',
};

export const LEAD_INTENT_LEVELS = ['A', 'B', 'C'] as const;
export const LeadIntentLevelSchema = z.enum(LEAD_INTENT_LEVELS);
export type LeadIntentLevel = z.infer<typeof LeadIntentLevelSchema>;

export const LEAD_INTENT_LEVEL_LABELS: Readonly<Record<LeadIntentLevel, string>> = {
  A: '高意向（A）',
  B: '中意向（B）',
  C: '低意向（C）',
};

export const LEAD_ATTRIBUTION_MODES = ['STRONG', 'SOFT', 'DIRECT'] as const;
export const LeadAttributionModeSchema = z.enum(LEAD_ATTRIBUTION_MODES);
export type LeadAttributionMode = z.infer<typeof LeadAttributionModeSchema>;

export const LEAD_ATTRIBUTION_MODE_LABELS: Readonly<Record<LeadAttributionMode, string>> = {
  STRONG: '强归因（页面参数）',
  SOFT: '软归因（活码/暗号）',
  DIRECT: '直接录入',
};

export const LEAD_ATTRIBUTION_RULE_TYPES = ['PAGE_PARAM', 'QRCODE', 'SECRET_CODE'] as const;
export const LeadAttributionRuleTypeSchema = z.enum(LEAD_ATTRIBUTION_RULE_TYPES);
export type LeadAttributionRuleType = z.infer<typeof LeadAttributionRuleTypeSchema>;

export const LEAD_ATTRIBUTION_RULE_TYPE_LABELS: Readonly<Record<LeadAttributionRuleType, string>> = {
  PAGE_PARAM: '页面参数',
  QRCODE: '独立活码',
  SECRET_CODE: '专属暗号',
};

export const LEAD_HANDOFF_STATES = ['NONE', 'DISPATCHED', 'ACCEPTED', 'COMPLETED', 'DEGRADED'] as const;
export const LeadHandoffStateSchema = z.enum(LEAD_HANDOFF_STATES);
export type LeadHandoffState = z.infer<typeof LeadHandoffStateSchema>;

export const LEAD_HANDOFF_STATE_LABELS: Readonly<Record<LeadHandoffState, string>> = {
  NONE: '未交接',
  DISPATCHED: '已派发',
  ACCEPTED: '已受理',
  COMPLETED: '已完成',
  DEGRADED: '待重派',
};

export const LEAD_HANDOFF_DEGRADED_CODES = [
  'INSUFFICIENT_CREDITS',
  'AGENT_UNAVAILABLE',
  'NO_ROUTE',
  'HANDOFF_FAILED',
] as const;
export const LeadHandoffDegradedCodeSchema = z.enum(LEAD_HANDOFF_DEGRADED_CODES);
export type LeadHandoffDegradedCode = z.infer<typeof LeadHandoffDegradedCodeSchema>;

/** 真实流失原因（仅 LOST 允许，反哺知识库 FAQ 与话术） */
export const LEAD_LOST_REASONS = [
  'PRICE_BUDGET',
  'DISTANCE_LOCATION',
  'CHOSE_COMPETITOR',
  'TRUST_CONCERN',
  'TIMING_NOT_READY',
  'NO_RESPONSE',
] as const;
export const LeadLostReasonSchema = z.enum(LEAD_LOST_REASONS);
export type LeadLostReason = z.infer<typeof LeadLostReasonSchema>;

export const LEAD_LOST_REASON_LABELS: Readonly<Record<LeadLostReason, string>> = {
  PRICE_BUDGET: '价格/预算不符',
  DISTANCE_LOCATION: '距离/门店不便',
  CHOSE_COMPETITOR: '选了竞品',
  TRUST_CONCERN: '信任/效果顾虑',
  TIMING_NOT_READY: '暂无需求/太早',
  NO_RESPONSE: '失联/未回复',
};

/** 无效流量原因（仅 INVALID 允许，反哺前端词库与渠道过滤） */
export const LEAD_INVALID_REASONS = [
  'OUT_OF_REGION_OR_TARGET',
  'COMPETITOR_OR_AD',
  'INVALID_CONTACT',
  'DUPLICATE_OR_MISTAKE',
] as const;
export const LeadInvalidReasonSchema = z.enum(LEAD_INVALID_REASONS);
export type LeadInvalidReason = z.infer<typeof LeadInvalidReasonSchema>;

export const LEAD_INVALID_REASON_LABELS: Readonly<Record<LeadInvalidReason, string>> = {
  OUT_OF_REGION_OR_TARGET: '非目标地域/人群',
  COMPETITOR_OR_AD: '同行/广告推销',
  INVALID_CONTACT: '联系方式无效',
  DUPLICATE_OR_MISTAKE: '重复/误触',
};

export const LEAD_ACTIVITY_TYPES = [
  'NOTE',
  'STATUS_CHANGE',
  'DEAL_RECORDED',
  'ATTRIBUTION_CORRECTED',
  'HANDOFF_DISPATCHED',
  'HANDOFF_COMPLETED',
  'HANDOFF_DEGRADED',
  'REPEAT_INQUIRY_WON',
  'WECOM_WAKEUP_SENT',
  'WECOM_WAKEUP_REPLIED',
  'SIDEBAR_ACTION_UNDONE',
] as const;
export const LeadActivityTypeSchema = z.enum(LEAD_ACTIVITY_TYPES);
export type LeadActivityType = z.infer<typeof LeadActivityTypeSchema>;

export const LEAD_ACTIVITY_ACTOR_TYPES = ['USER', 'AGENT', 'SYSTEM', 'WECOM_MEMBER'] as const;
export const LeadActivityActorTypeSchema = z.enum(LEAD_ACTIVITY_ACTOR_TYPES);
export type LeadActivityActorType = z.infer<typeof LeadActivityActorTypeSchema>;

/** 开放式来源渠道编码：支持内置 8 项与未来任意新飞轮注册，零 DDL 变更 */
export const LEAD_SOURCE_CHANNEL_CODE_RE = /^[A-Z][A-Z0-9_]{1,47}$/;
export const LeadSourceChannelCodeSchema = z
  .string()
  .trim()
  .regex(LEAD_SOURCE_CHANNEL_CODE_RE, '来源渠道编码须为 2-48 位大写字母/数字/下划线');
export type LeadSourceChannelCode = z.infer<typeof LeadSourceChannelCodeSchema>;

export const BUILTIN_LEAD_SOURCE_CHANNELS: Readonly<Record<string, string>> = {
  GEO_PAGE: 'AI 品牌名片页',
  GEO_CONTENT: 'AI 推荐内容',
  VIRAL_CONTENT: '爆款内容获客',
  WECOM_PRIVATE: '企微私域',
  WECOM_DIRECT: '企微好友直聊',
  SOCIAL_COMMENT: '社媒评论截流',
  MAP_PROSPECT: '地图拓客',
  DIRECT_MANUAL: '手动录入',
  CSV_IMPORT: '表格导入',
  EXTERNAL_WEBHOOK: '外部接入',
};

/** 开放渠道运行期显示名注册表（允许新飞轮在启动期注册中文展示名） */
const dynamicSourceChannelLabels = new Map<string, string>();

export function registerLeadSourceChannelLabel(code: string, label: string): void {
  const parsed = LeadSourceChannelCodeSchema.parse(code);
  const trimmedLabel = label.trim();
  if (!trimmedLabel) return;
  dynamicSourceChannelLabels.set(parsed, trimmedLabel);
}

export function getLeadSourceChannelLabel(code: string): string {
  return dynamicSourceChannelLabels.get(code) ?? BUILTIN_LEAD_SOURCE_CHANNELS[code] ?? code;
}

export function listRegisteredLeadSourceChannels(): ReadonlyArray<{ readonly code: string; readonly label: string }> {
  const merged = new Map<string, string>(Object.entries(BUILTIN_LEAD_SOURCE_CHANNELS));
  for (const [k, v] of dynamicSourceChannelLabels.entries()) {
    merged.set(k, v);
  }
  return Array.from(merged.entries()).map(([code, label]) => ({ code, label }));
}

const CHANNEL_LABEL_ALIASES: Readonly<Record<string, string>> = {
  ai搜店名片: 'GEO_PAGE',
  ai品牌名片: 'GEO_PAGE',
  品牌名片: 'GEO_PAGE',
  手工录入: 'DIRECT_MANUAL',
  手动新建: 'DIRECT_MANUAL',
  excel导入: 'CSV_IMPORT',
  csv导入: 'CSV_IMPORT',
  评论区截流: 'SOCIAL_COMMENT',
  公域评论: 'SOCIAL_COMMENT',
  企业微信: 'WECOM_PRIVATE',
};

/** 支持中文展示名、常见别名或内置渠道编码双向解析，未命中回退为 DIRECT_MANUAL 并标记 matched=false */
export function resolveLeadSourceChannelCode(raw: string | undefined | null): {
  readonly code: string;
  readonly matched: boolean;
} {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return { code: 'CSV_IMPORT', matched: true };
  const upper = trimmed.toUpperCase();
  if (LEAD_SOURCE_CHANNEL_CODE_RE.test(upper)) {
    const all = listRegisteredLeadSourceChannels();
    if (all.some((item) => item.code === upper)) {
      return { code: upper, matched: true };
    }
  }
  const normalized = trimmed.replace(/\s+/g, '').toLowerCase();
  for (const item of listRegisteredLeadSourceChannels()) {
    if (item.label.replace(/\s+/g, '').toLowerCase() === normalized) {
      return { code: item.code, matched: true };
    }
  }
  const aliasHit = CHANNEL_LABEL_ALIASES[normalized];
  if (aliasHit) return { code: aliasHit, matched: true };
  return { code: 'DIRECT_MANUAL', matched: false };
}

/** 统一计算 7d / 30d / all 的起始时间（/leads 与 /leads/summary 同源，防口径漂移） */
export function resolveLeadRangeDateFrom(
  range: '7d' | '30d' | 'all' | undefined,
  nowMs = Date.now(),
): Date | null {
  if (range === '7d') return new Date(nowMs - 7 * 86_400_000);
  if (range === '30d') return new Date(nowMs - 30 * 86_400_000);
  return null;
}

/** 线索无外发连接器期（Phase 1）目标员工产出的结构化《首响破冰建议》 */
export const LeadIcebreakerAdvisorySchema = z.object({
  mode: z.literal('ICEBREAKER_ADVISORY'),
  openingScript: z.string().trim().min(1).max(1200),
  sellingPoints: z.array(z.string().trim().min(1).max(200)).max(5),
  suggestedFollowUpMinutes: z.number().int().min(5).max(10_080).optional(),
  cautionNote: z.string().trim().max(300).optional(),
});
export type LeadIcebreakerAdvisory = z.infer<typeof LeadIcebreakerAdvisorySchema>;

/** lead_handoff 卡片类型化增量补丁（card/state_updated 同步与历史回放） */
export const LeadHandoffCardPatchSchema = z
  .object({
    status: z.enum(['DISPATCHED', 'ACCEPTED', 'COMPLETED', 'DEGRADED']),
    handoffId: HandoffIdSchema.nullable().optional(),
    toAgentCode: z.string().trim().min(1).max(64).optional(),
    toAgentName: z.string().trim().min(1).max(80).optional(),
    summary: z.string().trim().max(1200).optional(),
    degradedReasonZh: z.string().trim().max(400).nullable().optional(),
    degradedCode: LeadHandoffDegradedCodeSchema.nullable().optional(),
    canRetry: z.boolean().optional(),
  })
  .strict();
export type LeadHandoffCardPatch = z.infer<typeof LeadHandoffCardPatchSchema>;

/** 商家端 API 入参校验 Schema */
export const CreateLeadBodySchema = z.object({
  storeId: StoreIdSchema.optional(),
  customerName: z.string().trim().max(80).optional(),
  phone: z.string().trim().max(32).optional(),
  wecomExternalUserId: z.string().trim().max(128).optional(),
  externalPlatform: z.string().trim().max(48).optional(),
  externalAccountId: z.string().trim().max(128).optional(),
  contactNote: z.string().trim().max(300).optional(),
  sourceChannel: LeadSourceChannelCodeSchema.optional(),
  pageParam: z.string().trim().max(128).optional(),
  qrcodeValue: z.string().trim().max(128).optional(),
  secretCode: z.string().trim().max(128).optional(),
  sourceObjectType: z.string().trim().max(64).optional(),
  sourceObjectId: z.string().trim().max(128).optional(),
  sourceObjectName: z.string().trim().max(160).optional(),
  sourceEngine: z.string().trim().max(64).optional(),
  intentTag: z.string().trim().max(120).optional(),
  intentLevel: LeadIntentLevelSchema.optional(),
  promisedOffer: z.string().trim().max(240).optional(),
  assigneeUserId: UserIdSchema.nullable().optional(),
  autoHandoff: z.boolean().optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});
export type CreateLeadBody = z.infer<typeof CreateLeadBodySchema>;

export const ImportLeadsCsvBodySchema = z.object({
  storeId: StoreIdSchema.optional(),
  csvContent: z.string().min(1).max(512 * 1024),
  idempotencyPrefix: z.string().trim().min(4).max(64).optional(),
});
export type ImportLeadsCsvBody = z.infer<typeof ImportLeadsCsvBodySchema>;

export const UpdateLeadProgressBodySchema = z.object({
  targetStatus: LeadStatusSchema.optional(),
  intentLevel: LeadIntentLevelSchema.optional(),
  note: z.string().trim().max(1000).optional(),
  assigneeUserId: UserIdSchema.nullable().optional(),
  nextFollowUpAt: z.string().datetime().nullable().optional(),
  dealAmountDeltaCents: z.number().int().positive().max(999_999_999_00).nullable().optional(),
  dealNote: z.string().trim().max(300).optional(),
  lostReason: LeadLostReasonSchema.nullable().optional(),
  invalidReason: LeadInvalidReasonSchema.nullable().optional(),
  closeNote: z.string().trim().max(400).optional(),
});
export type UpdateLeadProgressBody = z.infer<typeof UpdateLeadProgressBodySchema>;

export const CorrectLeadAttributionBodySchema = z.object({
  firstTouchChannel: LeadSourceChannelCodeSchema.optional(),
  storeId: StoreIdSchema.optional(),
  reason: z.string().trim().min(1).max(300),
});
export type CorrectLeadAttributionBody = z.infer<typeof CorrectLeadAttributionBodySchema>;

export const DispatchLeadHandoffBodySchema = z.object({
  targetAgentCode: z.string().trim().min(1).max(64).optional(),
  sourceSessionId: z.string().trim().min(1).max(64).optional(),
  cardRefId: z.string().trim().min(1).max(160).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});
export type DispatchLeadHandoffBody = z.infer<typeof DispatchLeadHandoffBodySchema>;

const BoolQuerySchema = z.preprocess((v) => {
  if (v === 'true' || v === true) return true;
  if (v === 'false' || v === false) return false;
  return undefined;
}, z.boolean().optional());

const LeadStatusesQuerySchema = z.preprocess((v) => {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    return v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return undefined;
}, z.array(LeadStatusSchema).max(6).optional());

export const ListLeadsQuerySchema = z.object({
  status: LeadStatusSchema.optional(),
  statuses: LeadStatusesQuerySchema,
  intentLevel: LeadIntentLevelSchema.optional(),
  sourceChannel: LeadSourceChannelCodeSchema.optional(),
  viewFilter: z.enum(['ALL', 'WITH_CONTACT', 'SOCIAL_COMMENT', 'MAP_PROSPECT']).optional(),
  handoffState: LeadHandoffStateSchema.optional(),
  assigneeUserId: UserIdSchema.optional(),
  assigneeScope: z.enum(['ALL', 'ME']).optional(),
  storeId: StoreIdSchema.optional(),
  range: z.enum(['7d', '30d', 'all']).optional(),
  overdueOnly: BoolQuerySchema,
  needsAttentionOnly: BoolQuerySchema,
  keyword: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListLeadsQuery = z.infer<typeof ListLeadsQuerySchema>;

export const BatchUpdateLeadsBodySchema = z
  .object({
    leadIds: z.array(LeadIdSchema).min(1).max(50),
    targetStatus: LeadStatusSchema.optional(),
    intentLevel: LeadIntentLevelSchema.optional(),
    assigneeUserId: UserIdSchema.nullable().optional(),
    lostReason: LeadLostReasonSchema.nullable().optional(),
    invalidReason: LeadInvalidReasonSchema.nullable().optional(),
    closeNote: z.string().trim().max(400).optional(),
  })
  .refine(
    (d) =>
      d.targetStatus !== undefined ||
      d.intentLevel !== undefined ||
      d.assigneeUserId !== undefined,
    { message: '请至少选择一项要批量修改的内容' },
  );
export type BatchUpdateLeadsBody = z.infer<typeof BatchUpdateLeadsBodySchema>;

export const BatchHandoffLeadsBodySchema = z.object({
  leadIds: z.array(LeadIdSchema).min(1).max(50),
  targetAgentCode: z.string().trim().min(1).max(64).optional(),
  idempotencyPrefix: z.string().trim().min(4).max(64).optional(),
});
export type BatchHandoffLeadsBody = z.infer<typeof BatchHandoffLeadsBodySchema>;

export const ImportLeadsPreviewBodySchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  fileBase64: z.string().min(1).max(8 * 1024 * 1024),
});
export type ImportLeadsPreviewBody = z.infer<typeof ImportLeadsPreviewBodySchema>;

export const LeadImportConfirmRowSchema = z
  .object({
    rowNumber: z.number().int().min(1).max(5000),
    customerName: z.string().trim().max(80).optional(),
    phone: z.string().trim().max(32).optional(),
    contactNote: z.string().trim().max(300).optional(),
    intentTag: z.string().trim().max(120).optional(),
    intentLevel: LeadIntentLevelSchema.optional(),
    sourceChannel: LeadSourceChannelCodeSchema.optional(),
  })
  .refine((r) => Boolean(r.phone?.trim() || r.contactNote?.trim()), {
    message: '手机号与补充联系方式至少填写一项',
  });
export type LeadImportConfirmRow = z.infer<typeof LeadImportConfirmRowSchema>;

export const ImportLeadsConfirmBodySchema = z.object({
  storeId: StoreIdSchema.optional(),
  rows: z.array(LeadImportConfirmRowSchema).min(1).max(500),
  idempotencyPrefix: z.string().trim().min(4).max(64).optional(),
});
export type ImportLeadsConfirmBody = z.infer<typeof ImportLeadsConfirmBodySchema>;

export const LeadSummaryQuerySchema = z.object({
  storeId: StoreIdSchema.optional(),
  range: z.enum(['7d', '30d', 'all']).default('30d'),
  attributionModel: z.enum(['FIRST_TOUCH', 'LAST_TOUCH']).default('FIRST_TOUCH'),
  groupBy: z.enum(['sourceChannel', 'sourceObject', 'sourceEngine', 'intentTag', 'storeId']).default('sourceChannel'),
});
export type LeadSummaryQuery = z.infer<typeof LeadSummaryQuerySchema>;

export const CreateAttributionRuleBodySchema = z.object({
  storeId: StoreIdSchema.nullable().optional(),
  name: z.string().trim().min(1).max(100),
  ruleType: LeadAttributionRuleTypeSchema,
  matchValue: z.string().trim().min(1).max(128),
  targetChannel: LeadSourceChannelCodeSchema,
  sourceObjectType: z.string().trim().max(64).nullable().optional(),
  sourceObjectId: z.string().trim().max(128).nullable().optional(),
  sourceObjectName: z.string().trim().max(160).nullable().optional(),
  sourceEngine: z.string().trim().max(64).nullable().optional(),
  defaultIntentTag: z.string().trim().max(120).nullable().optional(),
  defaultIntentLevel: LeadIntentLevelSchema.nullable().optional(),
  defaultPromisedOffer: z.string().trim().max(240).nullable().optional(),
  defaultAgentCode: z.string().trim().max(64).nullable().optional(),
  isEnabled: z.boolean().default(true),
});
export type CreateAttributionRuleBody = z.infer<typeof CreateAttributionRuleBodySchema>;

export const UpdateAttributionRuleBodySchema = CreateAttributionRuleBodySchema.partial();
export type UpdateAttributionRuleBody = z.infer<typeof UpdateAttributionRuleBodySchema>;

export const UpsertLeadRoutingConfigBodySchema = z.object({
  storeId: StoreIdSchema.nullable().optional(),
  autoHandoffEnabled: z.boolean(),
  defaultAgentCode: z.string().trim().max(64).nullable().optional(),
  highIntentSlaMinutes: z.number().int().min(5).max(1440).default(15),
  normalSlaMinutes: z.number().int().min(10).max(10_080).default(120),
});
export type UpsertLeadRoutingConfigBody = z.infer<typeof UpsertLeadRoutingConfigBodySchema>;

/** 923 地图拓客线索受控元数据白名单（严禁裸透出 metadataJson） */
export const LeadMapProspectMetadataSchema = z.object({
  districtLabel: z.string().trim().min(1).max(120),
  distanceMeters: z.number().int().nonnegative().nullable().optional(),
  lat: z.number().nullable().optional(),
  lng: z.number().nullable().optional(),
  noPublicPhone: z.boolean().optional(),
  callScript: z.string().trim().max(600).nullable().optional(),
  visitScript: z.string().trim().max(600).nullable().optional(),
});
export type LeadMapProspectMetadata = z.infer<typeof LeadMapProspectMetadataSchema>;

export interface LeadMapProspectSummaryDto {
  readonly districtLabel: string;
  readonly distanceMeters: number | null;
  readonly lat: number | null;
  readonly lng: number | null;
  readonly noPublicPhone: boolean;
}

export interface LeadMapProspectDetailDto extends LeadMapProspectSummaryDto {
  readonly callScript: string | null;
  readonly visitScript: string | null;
}

/** 商家端列表与详情 DTO（SSOT，脱敏优先 + 可读名称优先） */
export interface LeadListItemDto {
  readonly id: LeadId;
  readonly storeId: StoreId;
  readonly storeName: string;
  readonly customerName: string;
  readonly phoneMasked: string | null;
  readonly hasPhone: boolean;
  readonly contactNote: string | null;
  readonly status: LeadStatus;
  readonly statusLabel: string;
  readonly intentLevel: LeadIntentLevel;
  readonly intentLevelLabel: string;
  readonly assigneeUserId: UserId | null;
  readonly assigneeName: string | null;
  readonly firstTouchChannel: string;
  readonly firstTouchChannelLabel: string;
  readonly firstTouchAttributionMode: LeadAttributionMode;
  readonly firstTouchObjectName: string | null;
  readonly firstTouchIntentTag: string | null;
  readonly lastTouchChannel: string;
  readonly lastTouchChannelLabel: string;
  readonly lastTouchIntentTag: string | null;
  readonly touchpointCount: number;
  readonly handoffState: LeadHandoffState;
  readonly handoffStateLabel: string;
  readonly latestHandoffId: HandoffId | null;
  readonly handoffTargetAgentCode: string | null;
  readonly handoffTargetAgentName: string | null;
  readonly handoffDegradedReason: string | null;
  readonly handoffDegradedCode: LeadHandoffDegradedCode | null;
  readonly dealAmountCents: number | null;
  readonly dealCount: number;
  readonly lostReason: LeadLostReason | null;
  readonly invalidReason: LeadInvalidReason | null;
  readonly lastFollowedAt: string | null;
  readonly nextFollowUpAt: string | null;
  readonly firstTouchAt: string;
  readonly lastTouchAt: string;
  /** 仅 MAP_PROSPECT 线索受控透出的商圈/距离/无电话白名单摘要 */
  readonly mapProspectMeta?: LeadMapProspectSummaryDto | null;
}

export interface LeadTouchpointDto {
  readonly id: LeadTouchpointId;
  readonly storeId: StoreId;
  readonly sourceChannel: string;
  readonly sourceChannelLabel: string;
  readonly attributionMode: LeadAttributionMode;
  readonly attributionModeLabel: string;
  readonly matchedRuleId: LeadAttributionRuleId | null;
  readonly rawCodeOrParam: string | null;
  readonly sourceObjectType: string | null;
  readonly sourceObjectId: string | null;
  readonly sourceObjectName: string | null;
  readonly sourceEngine: string | null;
  readonly intentTag: string | null;
  readonly promisedOffer: string | null;
  readonly touchedAt: string;
}

export interface LeadActivityDto {
  readonly id: LeadActivityId;
  readonly activityType: LeadActivityType;
  readonly actorType: LeadActivityActorType;
  readonly actorId: string;
  readonly actorName: string;
  readonly fromStatus: LeadStatus | null;
  readonly toStatus: LeadStatus | null;
  readonly amountCents: number | null;
  readonly handoffId: HandoffId | null;
  readonly summary: string;
  readonly payloadJson: Record<string, unknown>;
  readonly createdAt: string;
}

export interface LeadDetailDto extends LeadListItemDto {
  readonly wecomExternalUserId: string | null;
  readonly externalPlatform: string | null;
  readonly externalAccountId: string | null;
  readonly firstTouchObjectType: string | null;
  readonly firstTouchObjectId: string | null;
  readonly firstTouchEngine: string | null;
  readonly firstTouchRuleId: LeadAttributionRuleId | null;
  readonly lastTouchAttributionMode: LeadAttributionMode;
  readonly lastTouchObjectType: string | null;
  readonly lastTouchObjectId: string | null;
  readonly lastTouchObjectName: string | null;
  readonly lastTouchEngine: string | null;
  readonly promisedOffer: string | null;
  readonly wonAt: string | null;
  readonly closeNote: string | null;
  readonly touchpoints: readonly LeadTouchpointDto[];
  readonly activities: readonly LeadActivityDto[];
  /** 当前租户最近已成交记录去重前 3 个快捷客单价（整数分，无则空数组） */
  readonly recentDealAmountsCents: readonly number[];
  readonly latestIcebreakerAdvisory: LeadIcebreakerAdvisory | null;
  /** 仅 MAP_PROSPECT 线索受控透出的商圈/坐标/双破冰话术白名单详情 */
  readonly mapProspectMeta?: LeadMapProspectDetailDto | null;
}

export interface LeadAttributionRuleDto {
  readonly id: LeadAttributionRuleId;
  readonly storeId: StoreId | null;
  readonly storeName: string | null;
  readonly name: string;
  readonly ruleType: LeadAttributionRuleType;
  readonly ruleTypeLabel: string;
  readonly matchValue: string;
  readonly targetChannel: string;
  readonly targetChannelLabel: string;
  readonly sourceObjectType: string | null;
  readonly sourceObjectId: string | null;
  readonly sourceObjectName: string | null;
  readonly sourceEngine: string | null;
  readonly defaultIntentTag: string | null;
  readonly defaultIntentLevel: LeadIntentLevel | null;
  readonly defaultPromisedOffer: string | null;
  readonly defaultAgentCode: string | null;
  readonly isEnabled: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface LeadRoutingConfigDto {
  readonly id: LeadRoutingConfigId | null;
  readonly storeId: StoreId | null;
  readonly autoHandoffEnabled: boolean;
  readonly defaultAgentCode: string | null;
  readonly highIntentSlaMinutes: number;
  readonly normalSlaMinutes: number;
  readonly updatedAt: string | null;
}

export interface LeadAttributionSummaryTotalsDto {
  readonly totalCount: number;
  readonly validCount: number;
  readonly qualifiedCount: number;
  readonly wonCount: number;
  readonly pricedWonCount: number;
  readonly totalDealAmountCents: number;
  readonly degradedCount: number;
  /** 活跃线索中预约下次跟进已逾期数量 */
  readonly overdueCount: number;
  /** 需处理总量：交接降级 OR 活跃线索已逾期（SQL 去重计数） */
  readonly needsAttentionCount: number;
  readonly validConversionRate: number;
}

export interface BatchLeadActionFailedItemDto {
  readonly leadId: LeadId;
  readonly reason: string;
}

export interface BatchLeadActionResponseDto {
  readonly totalCount: number;
  readonly succeededCount: number;
  readonly failedItems: readonly BatchLeadActionFailedItemDto[];
}

export interface LeadImportPreviewRowDto {
  readonly rowNumber: number;
  readonly customerName: string;
  readonly phone: string | null;
  readonly contactNote: string | null;
  readonly intentTag: string | null;
  readonly intentLevel: LeadIntentLevel;
  readonly sourceChannel: string;
  readonly sourceChannelLabel: string;
  readonly valid: boolean;
  readonly warning: string | null;
  readonly error: string | null;
}

export interface LeadImportPreviewResponseDto {
  readonly fileName: string;
  readonly totalRows: number;
  readonly validCount: number;
  readonly invalidCount: number;
  readonly previewRows: readonly LeadImportPreviewRowDto[];
  readonly validRows: readonly LeadImportConfirmRow[];
}

export interface LeadAttributionGroupRowDto {
  readonly groupKey: string;
  readonly groupLabel: string;
  readonly totalCount: number;
  readonly validCount: number;
  readonly qualifiedCount: number;
  readonly wonCount: number;
  readonly pricedWonCount: number;
  readonly totalDealAmountCents: number;
  readonly validConversionRate: number;
}

export interface LeadReasonCountDto {
  readonly reason: string;
  readonly label: string;
  readonly count: number;
}

export interface LeadAttributionSummaryDto {
  readonly totals: LeadAttributionSummaryTotalsDto;
  readonly groups: readonly LeadAttributionGroupRowDto[];
  readonly lostReasons: readonly LeadReasonCountDto[];
  readonly invalidReasons: readonly LeadReasonCountDto[];
}

export {
  LeadIdSchema,
  LeadTouchpointIdSchema,
  LeadActivityIdSchema,
  LeadAttributionRuleIdSchema,
  LeadRoutingConfigIdSchema,
};
