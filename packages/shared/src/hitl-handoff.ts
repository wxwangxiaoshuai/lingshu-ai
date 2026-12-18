import { z } from 'zod';
import { AppError } from './errors.js';
import {
  HandoffIdSchema,
  HitlApprovalIdSchema,
  SessionIdSchema,
  TenantIdSchema,
  TraceIdSchema,
  UserIdSchema,
  type SessionId,
} from './ids.js';
import { PERMISSION_CODES } from './permissions.js';
import { OFFICIAL_AI_AGENT_CATALOG } from './subscription-views.js';

/**
 * 分级人工确认（HITL）与生产级跨 Agent 交接（Handoff）契约（SSOT）
 */

/** 分级 HITL 确认等级 */
export const HITL_LEVELS = ['L1_AUTO', 'L2_INLINE_CONFIRM', 'L3_STRONG_APPROVAL'] as const;
export const HitlLevelSchema = z.enum(HITL_LEVELS);
export type HitlLevel = z.infer<typeof HitlLevelSchema>;

/** 审批单默认有效期（24 小时） */
export const HITL_DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

/** 触发渐进授权升级建议的连续原样批准次数阈值 */
export const HITL_PROGRESSIVE_TRUST_THRESHOLD = 5;

/** HITL 审批单生命周期状态 */
export const HITL_APPROVAL_STATUSES = [
  'PENDING',
  'APPROVED',
  'APPROVED_WITH_EDITS',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
] as const;
export const HitlApprovalStatusSchema = z.enum(HITL_APPROVAL_STATUSES);
export type HitlApprovalStatus = z.infer<typeof HitlApprovalStatusSchema>;

/** HITL 审批卡片行内可编辑字段定义（供前端原位改稿） */
export const HitlEditableFieldSchema = z.object({
  key: z.string().min(1).max(64),
  label: z.string().min(1).max(64),
  value: z.string().max(10_000),
  multiline: z.boolean().optional(),
  maxLength: z.number().int().positive().max(10_000).optional(),
});
export type HitlEditableField = z.infer<typeof HitlEditableFieldSchema>;

/** HITL 审批单改稿差异记录（与后端落库 { changes: [...] } 严格对齐） */
export const HitlEditDiffChangeSchema = z.object({
  field: z.string().min(1),
  before: z.unknown(),
  after: z.unknown(),
});
export type HitlEditDiffChange = z.infer<typeof HitlEditDiffChangeSchema>;

export const HitlEditDiffSchema = z.object({
  changes: z.array(HitlEditDiffChangeSchema),
});
export type HitlEditDiff = z.infer<typeof HitlEditDiffSchema>;

/** 历史会话回放态审批卡终态覆盖结构 */
export const HitlApprovalResolvedStateSchema = z.object({
  status: HitlApprovalStatusSchema,
  decidedByName: z.string().nullable().optional(),
  decidedAt: z.string().nullable().optional(),
  decisionReason: z.string().nullable().optional(),
  editDiff: HitlEditDiffSchema.nullable().optional(),
});
export type HitlApprovalResolvedState = z.infer<typeof HitlApprovalResolvedStateSchema>;

/** 审批中心与详情可读投影 DTO（SSOT） */
export interface HitlApprovalViewDto {
  readonly id: string;
  readonly tenantId: string;
  readonly storeId: string | null;
  readonly sessionId: string;
  /** 可回跳的总管家主会话 ID（原会话或溯源父/根总管家会话，无权访问或不存在时为 null） */
  readonly workbenchSessionId: SessionId | null;
  readonly runId: string;
  readonly agentCode: string;
  readonly traceId: string;
  readonly level: HitlLevel;
  readonly actionType: string;
  readonly title: string;
  readonly summary: string;
  readonly payloadJson: Record<string, unknown>;
  readonly requiredPermission: (typeof PERMISSION_CODES)[number];
  readonly status: HitlApprovalStatus;
  readonly requestedBy: string;
  readonly decidedBy: string | null;
  readonly decisionReason: string | null;
  readonly editedPayloadJson: Record<string, unknown> | null;
  readonly editDiff: HitlEditDiff | null;
  readonly expiresAt: string;
  readonly decidedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** 可读名称与权限投影（批量查询补齐，前端严禁裸 ID 替代业务名） */
  readonly requestedByName: string;
  readonly decidedByName: string | null;
  readonly storeName: string | null;
  readonly agentName: string;
  readonly actionLabel: string;
  readonly authScope: 'TENANT' | 'USER_PERSONAL';
  readonly estimatedCreditPoints: number | null;
  readonly editableFields: readonly HitlEditableField[];
  readonly canDecide: boolean;
  readonly cannotDecideReason?: string;
}

/** 渐进授权信号：连续稳定通过后可提示主理人降级为 L1 自动或放宽额度 */
export const HitlProgressiveTrustSignalSchema = z.object({
  consecutiveApprovedCount: z.number().int().min(0),
  eligibleForUpgradeToAuto: z.boolean(),
  suggestedScope: z.string().trim().max(120).optional(),
});
export type HitlProgressiveTrustSignal = z.infer<typeof HitlProgressiveTrustSignalSchema>;

/** HITL 审批请求契约 */
export const HitlApprovalRequestSchema = z.object({
  approvalId: HitlApprovalIdSchema,
  tenantId: TenantIdSchema,
  sessionId: SessionIdSchema,
  traceId: TraceIdSchema,
  level: HitlLevelSchema,
  actionType: z.string().trim().min(1).max(100),
  summary: z.string().trim().min(1).max(500),
  requiredPermission: z.enum(PERMISSION_CODES),
  estimatedCreditPoints: z.number().int().min(0).optional(),
  idempotencyKey: z.string().trim().min(8).max(128),
  expiresAt: z.string().datetime(),
  progressiveTrust: HitlProgressiveTrustSignalSchema.optional(),
});
export type HitlApprovalRequest = z.infer<typeof HitlApprovalRequestSchema>;

/** HITL 审批裁决回执 */
export const HitlApprovalDecisionSchema = z.object({
  approvalId: HitlApprovalIdSchema,
  decision: z.enum(['APPROVED', 'APPROVED_WITH_EDITS', 'REJECTED']),
  decidedBy: UserIdSchema,
  decidedAt: z.string().datetime(),
  reason: z.string().trim().max(300).optional(),
  idempotencyKey: z.string().trim().min(8).max(128),
});
export type HitlApprovalDecision = z.infer<typeof HitlApprovalDecisionSchema>;

/** 跨 Agent 交接类型（4 类） */
export const HANDOFF_TYPES = [
  'DELEGATION',
  'LEAD_TRANSFER',
  'ESCALATION',
  'RESULT_RETURN',
] as const;
export const HandoffTypeSchema = z.enum(HANDOFF_TYPES);
export type HandoffType = z.infer<typeof HandoffTypeSchema>;

/** 跨 Agent 交接 9 态状态机（4 非终态 + 5 终态） */
export const HANDOFF_STATUSES = [
  'CREATED',
  'PENDING_GATE',
  'DISPATCHED',
  'ACCEPTED',
  'COMPLETED',
  'REJECTED',
  'FAILED',
  'EXPIRED',
  'CANCELLED',
] as const;
export const HandoffStatusSchema = z.enum(HANDOFF_STATUSES);
export type HandoffStatus = z.infer<typeof HandoffStatusSchema>;

/** 最大交接跳数（1-based：允许 1..5，超过 5 自动拦截防死循环） */
export const HANDOFF_MAX_HOPS = 5 as const;

/** 9 态合法跃迁矩阵 */
export const HANDOFF_ALLOWED_TRANSITIONS: Readonly<
  Record<HandoffStatus, readonly HandoffStatus[]>
> = {
  CREATED: ['PENDING_GATE', 'DISPATCHED', 'CANCELLED', 'EXPIRED'],
  PENDING_GATE: ['DISPATCHED', 'REJECTED', 'CANCELLED', 'EXPIRED'],
  DISPATCHED: ['ACCEPTED', 'REJECTED', 'FAILED', 'EXPIRED', 'CANCELLED'],
  ACCEPTED: ['COMPLETED', 'FAILED', 'EXPIRED', 'CANCELLED'],
  COMPLETED: [],
  REJECTED: [],
  FAILED: [],
  EXPIRED: [],
  CANCELLED: [],
};

/** 校验 Handoff 状态跃迁是否合法，非法跃迁抛 422 AppError */
export function assertValidHandoffTransition(from: HandoffStatus, to: HandoffStatus): void {
  const allowed = HANDOFF_ALLOWED_TRANSITIONS[from];
  if (!allowed.includes(to)) {
    throw AppError.of({
      code: 'HANDOFF_INVALID_TRANSITION',
      httpStatus: 422,
      message: `非法的跨 Agent 交接状态跃迁：${from} -> ${to}`,
    });
  }
}

/** 11 位官方初始数字员工编码（Seed 与静态字典强类型引用） */
export const OFFICIAL_AI_AGENT_CODES = Object.keys(OFFICIAL_AI_AGENT_CATALOG) as [
  keyof typeof OFFICIAL_AI_AGENT_CATALOG,
  ...(keyof typeof OFFICIAL_AI_AGENT_CATALOG)[],
];
export type OfficialAiAgentCode = keyof typeof OFFICIAL_AI_AGENT_CATALOG;

/** 兼容旧引用的官方员工编码列表别名 */
export const AI_AGENT_CODES: readonly OfficialAiAgentCode[] = OFFICIAL_AI_AGENT_CODES;

/** 去硬编码：支持管理端新建自定义 slug 员工，同时保留 OfficialAiAgentCode 供 Seed/字典强类型引用 */
export const AI_AGENT_CODE_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
export const AiAgentCodeSchema = z
  .string()
  .trim()
  .regex(AI_AGENT_CODE_PATTERN, '数字员工编码须为 2~64 位小写字母、数字或下划线且以字母开头');
export type AiAgentCode = string;

/** 权益与门禁决策（对接 checkAgentAccess：允许直通 / 需临时雇佣 / 需审批 / 拒绝） */
export const HANDOFF_ACCESS_DECISIONS = [
  'ALLOWED',
  'TEMP_HIRE_ALLOWED',
  'HITL_REQUIRED',
  'DENIED',
] as const;
export const HandoffAccessDecisionSchema = z.enum(HANDOFF_ACCESS_DECISIONS);
export type HandoffAccessDecision = z.infer<typeof HandoffAccessDecisionSchema>;

/** 生产级 4 段式脱敏交接包（严禁塞入原始长聊天记录） */
export const HandoffPacketSchema = z.object({
  handoffId: HandoffIdSchema,
  tenantId: TenantIdSchema,
  sessionId: SessionIdSchema.nullable(),
  type: HandoffTypeSchema,
  status: HandoffStatusSchema.default('CREATED'),
  rootTraceId: TraceIdSchema,
  parentHandoffId: HandoffIdSchema.nullable().default(null),
  hopCount: z.number().int(),
  visitedAgents: z.array(AiAgentCodeSchema).min(1).max(HANDOFF_MAX_HOPS + 1),
  idempotencyKey: z.string().trim().min(8).max(128),
  expiresAt: z.string().datetime(),
  /** 第 1 段：路由信息 */
  routing: z.object({
    fromAgentCode: AiAgentCodeSchema,
    toAgentCode: AiAgentCodeSchema,
    priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).default('NORMAL'),
  }),
  /** 第 2 段：结构化脱敏简报（严禁塞入未脱敏长对话原文） */
  brief: z.object({
    goal: z.string().trim().min(1).max(400),
    factsSummary: z.string().trim().min(1).max(1500),
    constraints: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
    expectedDeliverable: z.string().trim().min(1).max(300),
  }),
  /** 第 3 段：轻量业务引用指针 */
  refs: z
    .object({
      leadIds: z.array(z.string().trim().min(1)).max(50).optional(),
      contentDraftIds: z.array(z.string().trim().min(1)).max(20).optional(),
      fileIds: z.array(z.string().trim().min(1)).max(20).optional(),
      extraRefIds: z.record(z.string(), z.string()).optional(),
    })
    .default({}),
  /** 第 4 段：治理与预算控制 */
  governance: z.object({
    agentAccessDecision: HandoffAccessDecisionSchema,
    hitlLevel: HitlLevelSchema.default('L2_INLINE_CONFIRM'),
    creditBudgetCap: z.number().int().min(0),
    approvalId: HitlApprovalIdSchema.nullable().optional(),
  }),
});
export type HandoffPacket = z.infer<typeof HandoffPacketSchema>;

/** 跨 Agent 交接标准回执 */
export const HandoffOutcomeSchema = z.object({
  handoffId: HandoffIdSchema,
  status: z.enum(['COMPLETED', 'REJECTED', 'FAILED', 'EXPIRED', 'CANCELLED']),
  summary: z.string().trim().min(1).max(1000),
  consumedCreditPoints: z.number().int().min(0).default(0),
  outputRefs: z.record(z.string(), z.string()).optional(),
  errorCode: z.string().trim().max(64).optional(),
  completedAt: z.string().datetime(),
});
export type HandoffOutcome = z.infer<typeof HandoffOutcomeSchema>;

/**
 * 校验跨 Agent 交接防环、跳数与 TTL 不变量：
 * - hopCount 为 1-based 当前交接跳数（1..5 放行，> 5 拦截）；
 * - 目标员工若已出现在 visitedAgents 中则判定环路拦截；
 * - 交接单 expiresAt 必须晚于当前时间。
 */
export function validateHandoffGuard(packet: HandoffPacket, now: Date = new Date()): void {
  if (packet.hopCount < 1 || packet.hopCount > HANDOFF_MAX_HOPS) {
    throw AppError.of({
      code: 'HANDOFF_LOOP_DETECTED',
      httpStatus: 422,
      message: `跨 Agent 交接跳数超出允许范围（1..${HANDOFF_MAX_HOPS}），已自动阻断防死循环`,
    });
  }
  if (packet.visitedAgents.includes(packet.routing.toAgentCode)) {
    throw AppError.of({
      code: 'HANDOFF_LOOP_DETECTED',
      httpStatus: 422,
      message: `检测到交接环路（目标员工 ${packet.routing.toAgentCode} 已在链路中），请交由总管家仲裁`,
    });
  }
  if (new Date(packet.expiresAt).getTime() <= now.getTime()) {
    throw AppError.validation({ expiresAt: ['交接单 TTL 必须晚于当前时间'] });
  }
}

/** 根据权益与门禁结果推导交接初始目标态（CREATED -> PENDING_GATE 或 DISPATCHED） */
export function resolveHandoffNextStatusFromGate(
  decision: HandoffAccessDecision,
): 'PENDING_GATE' | 'DISPATCHED' | 'REJECTED' {
  if (decision === 'DENIED') return 'REJECTED';
  if (decision === 'TEMP_HIRE_ALLOWED' || decision === 'HITL_REQUIRED') return 'PENDING_GATE';
  return 'DISPATCHED';
}

/** 跨 Agent 交接单默认有效期（24 小时） */
export const HANDOFF_DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

/** 跨 Agent 交接状态中文展示字典（严禁前端暴露英文裸枚举） */
export const HANDOFF_STATUS_LABELS: Readonly<Record<HandoffStatus, string>> = {
  CREATED: '已创建',
  PENDING_GATE: '待负责人确认',
  DISPATCHED: '已派发交接',
  ACCEPTED: '已受理跟进',
  COMPLETED: '交接已完成',
  REJECTED: '已拦截退回',
  FAILED: '交接失败',
  EXPIRED: '已超时失效',
  CANCELLED: '已取消',
};

/** 跨 Agent 交接类型中文展示字典 */
export const HANDOFF_TYPE_LABELS: Readonly<Record<HandoffType, string>> = {
  DELEGATION: '协同委派',
  LEAD_TRANSFER: '线索移交',
  ESCALATION: '异常升级',
  RESULT_RETURN: '结果回传',
};

/** 商家端交接单居中 Modal 详情 DTO（SSOT） */
export interface HandoffViewDto {
  readonly handoffId: string;
  readonly sourceSessionId: string | null;
  readonly targetSessionId: string | null;
  readonly rootSessionId: string | null;
  readonly fromAgentCode: string;
  readonly fromAgentName: string;
  readonly toAgentCode: string;
  readonly toAgentName: string;
  readonly handoffType: HandoffType;
  readonly handoffTypeLabel: string;
  readonly status: HandoffStatus;
  readonly statusLabel: string;
  readonly hopCount: number;
  readonly maxHops: number;
  readonly approvalId: string | null;
  readonly canOpenTarget: boolean;
  readonly packet: {
    readonly goal: string;
    readonly factsSummary: string;
    readonly constraints: readonly string[];
    readonly expectedDeliverable: string;
    readonly refs: Record<string, unknown>;
  };
  readonly outcome: {
    readonly summary?: string;
    readonly errorCode?: string;
    readonly completedAt?: string;
  } | null;
  readonly timeline: readonly {
    readonly label: string;
    readonly at: string;
  }[];
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}
