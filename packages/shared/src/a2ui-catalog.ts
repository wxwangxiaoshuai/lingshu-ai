import { AssetPickerCardSchema,AssetUnderstandCardSchema } from './assets.js';
import { z } from 'zod';
import { AgentLedgerEntryIdSchema, AgentTurnIdSchema, FileIdSchema } from './ids.js';
import {
  HitlApprovalResolvedStateSchema,
  HitlEditableFieldSchema,
  HitlProgressiveTrustSignalSchema,
} from './hitl-handoff.js';
import { HitlOverrideMatchSourceSchema } from './hitl-override.js';
import { isAllowedMerchantPath } from './a2ui-actions.js';
import { BusinessProfileKeySchema } from './agent.js';
import { PlanBoardStatusSchema, PlanBoardStepSchema } from './system-capability-pack.js';
import {
  ProactiveBriefPropsSchema,
  RoutineConfigConfirmPropsSchema,
} from './proactive-routine.js';
import {
  isSafeExternalHttpUrl,
  MediaGenerationCardPropsSchema,
  WebSourcesCardPropsSchema,
} from './open-execution.js';
import { LeadHandoffDegradedCodeSchema } from './lead.js';
import {
  GeoAnchorSyncCardPropsSchema,
  GeoDiagnosisCardPropsSchema,
  GeoMultiSyndicateCardPropsSchema,
  GeoPublishApprovalCardPropsSchema,
} from './geo.js';
import {
  ViralDeconstructCardPropsSchema,
  ViralDraftCardPropsSchema,
  ViralPublishCardPropsSchema,
} from './viral.js';
import {
  WecomCodeConfirmCardPropsSchema,
  WecomDailyBriefCardPropsSchema,
  WecomOpsConfirmCardPropsSchema,
} from './wecom.js';
import {
  WecomFeedbackDigestCardPropsSchema,
  WecomMomentsConfirmCardPropsSchema,
  WecomWakeupConfirmCardPropsSchema,
} from './wecom-nurture.js';
import {
  WecomGroupBroadcastConfirmCardPropsSchema,
  WecomGroupCodeConfirmCardPropsSchema,
} from './wecom-sidebar.js';
import { CommentLeadRadarCardPropsSchema } from './comment-mining.js';
import {
  MapLeadRadarCardPropsSchema,
  MapPoiCompetitorRadarCardPropsSchema,
} from './map-radar.js';
import { DesktopAssetSyncCardPropsSchema } from './desktop.js';
import {
  LegalCompanyRiskCardPropsSchema,
  LegalContractReviewCardPropsSchema,
  LegalDisputePlaybookCardPropsSchema,
} from './legal.js';
import { ComplianceChannelSchema } from './compliance.js';
import { TenantIndustrySchema } from './enums.js';
import {
  A2UIBindableBooleanSchema,
  A2UIBindableNumberSchema,
  A2UIBindableStringSchema,
  A2UISemanticToneSchema,
  A2UIV1MessageSchema,
  type A2UICatalogId,
  type A2UIComponentNode,
  type A2UIV1Message,
} from './a2ui.js';

/**
 * A2UI v1.0 组件目录注册表与统一安全黑名单护栏（SSOT）
 */

export const A2UI_BASIC_COMPONENTS = [
  'Column',
  'Row',
  'Card',
  'Divider',
  'Tabs',
  'Text',
  'Heading',
  'Badge',
  'Metric',
  'Table',
  'List',
  'Callout',
  'Button',
  'TextField',
  'Select',
  'Checkbox',
] as const;
export type A2UIBasicComponentName = (typeof A2UI_BASIC_COMPONENTS)[number];

export const A2UI_BUSINESS_COMPONENTS = [
  'step_rail',
  'hitl_approval',
  'compliance_rewrite',
  'credit_insufficient',
  'temp_hire_confirm',
  'lead_handoff',
  'content_preview',
  'connector_auth',
  'manual_reconcile',
  'delegation_task_graph',
  'handoff_receipt',
  'plan_board',
  'kb_ingest_summary',
  'kb_chunk_edit_confirm',
  'kb_citations',
  'deep_link_nav',
  'system_op_confirm',
  'business_profile_update',
  'personal_memory_notice',
  'routine_config_confirm',
  'proactive_brief',
  'web_sources',
  'media_generation',
  'asset_picker_card',
  'asset_understand_card',
  'desktop_execution',
  'public_content_intel_card',
  'content_inspect_card',
  'geo_realtime_probe_card',
  'geo_diagnosis_card',
  'geo_anchor_sync_card',
  'geo_publish_approval_card',
  'geo_multi_syndicate',
  'viral_deconstruct_card',
  'viral_draft_card',
  'viral_publish_card',
  'wecom_daily_brief',
  'wecom_code_confirm',
  'wecom_ops_confirm',
  'wecom_wakeup_confirm',
  'wecom_moments_confirm',
  'wecom_feedback_digest',
  'wecom_group_code_confirm',
  'wecom_group_broadcast_confirm',
  'comment_lead_radar',
  'map_lead_radar',
  'map_poi_competitor_radar',
  'desktop_asset_sync_card',
  'legal_contract_review_card',
  'legal_company_risk_card',
  'legal_dispute_playbook_card',
] as const;
export type A2UIBusinessComponentName = (typeof A2UI_BUSINESS_COMPONENTS)[number];

/** 全部 17 张需随 hitl_approvals 同步终态与 canDecide 的业务审批卡（SSE reducer 与快照回放唯一真源） */
export const HITL_CONVERGEABLE_CARD_COMPONENTS: ReadonlySet<string> = new Set<A2UIBusinessComponentName>([
  'hitl_approval',
  'temp_hire_confirm',
  'kb_chunk_edit_confirm',
  'system_op_confirm',
  'business_profile_update',
  'routine_config_confirm',
  'desktop_execution',
  'geo_anchor_sync_card',
  'geo_publish_approval_card',
  'geo_multi_syndicate',
  'viral_draft_card',
  'wecom_code_confirm',
  'wecom_ops_confirm',
  'wecom_wakeup_confirm',
  'wecom_moments_confirm',
  'wecom_group_code_confirm',
  'wecom_group_broadcast_confirm',
]);

/** 异构 resolvedState 卡片集合：此 2 张卡使用字符串枚举而非对象型 HitlApprovalResolvedState */
export const HITL_STRING_RESOLVED_STATE_CARDS: ReadonlySet<string> = new Set<A2UIBusinessComponentName>([
  'geo_anchor_sync_card',
  'geo_publish_approval_card',
]);

/** 按卡片 Schema 契约格式化收敛终态，保证回放与 SSE 写入后全部 12 卡二次通过严格校验 */
export function formatConvergedResolvedState(
  component: string,
  resolved: import('./hitl-handoff.js').HitlApprovalResolvedState,
): import('./hitl-handoff.js').HitlApprovalResolvedState | import('./hitl-handoff.js').HitlApprovalResolvedState['status'] {
  return HITL_STRING_RESOLVED_STATE_CARDS.has(component) ? resolved.status : resolved;
}

/** 轨道 B 禁止直执的高危写域前缀黑名单（覆盖点号/下划线/冒号/斜杠/连字符或裸域） */
export const A2UI_FORBIDDEN_ACTION_DOMAINS = [
  'billing',
  'order',
  'credit',
  'publish',
  'outbound',
  'kyb',
  'team',
  'tenant',
] as const;

const A2UI_FORBIDDEN_ACTION_DOMAIN_SET = new Set<string>(A2UI_FORBIDDEN_ACTION_DOMAINS);

/** 拦截以高危写域起头（含驼峰边界 publishNow / billingCharge）或经通用执行动词前缀（do_publish / exec_billing / auto.credit）伪装的动作，同时放行合法业务域续聊（如 viral.request_publish） */
const GENERIC_ACTION_VERB_PREFIXES = new Set(['do', 'exec', 'run', 'auto', 'trigger', 'force', 'direct']);

function matchForbiddenActionDomain(rawActionName: string): string | null {
  const tokens = rawActionName
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[.:/_-\s]+/)
    .filter(Boolean);
  if (tokens.length === 0) return null;
  if (A2UI_FORBIDDEN_ACTION_DOMAIN_SET.has(tokens[0]!)) {
    return tokens[0]!;
  }
  if (tokens.length >= 2 && GENERIC_ACTION_VERB_PREFIXES.has(tokens[0]!) && A2UI_FORBIDDEN_ACTION_DOMAIN_SET.has(tokens[1]!)) {
    return tokens[1]!;
  }
  return null;
}

const A2UI_INJECTION_ACTION_RE = /^(?:javascript:|https?:\/\/|fetch:|eval:|exec:|data:text\/html)/i;

const FORBIDDEN_PRIVILEGE_KEYS = new Set([
  'approved',
  'amount',
  'amountmicros',
  'credits',
  'creditpoints',
  'role',
  'hitllevel',
  'compliancepassed',
  'candecide',
  'resolvedstate',
]);

const PURPLE_VALUE_RE = /\b(?:purple|violet|indigo|fuchsia|pink)\b/i;
const HTML_JS_INJECTION_RE = /<\s*script\b|javascript\s*:|on(?:error|load|click|mouseover)\s*=/i;

export const A2UI_LIMITS = {
  MAX_COMPONENTS_PER_SURFACE: 60,
  MAX_TREE_DEPTH: 6,
  MAX_DATA_MODEL_BYTES: 64 * 1024,
  SUPPORTED_MAJOR_VERSION: 1,
} as const;

const OptionItemSchema = z.object({ label: z.string().min(1), value: z.string().min(1) });

/** lingshu.basic 16 个受控液态原语 Props Schema */
export const A2UI_BASIC_COMPONENT_SCHEMAS: Readonly<Record<A2UIBasicComponentName, z.ZodTypeAny>> = {
  Column: z.object({ gap: z.enum(['xs', 'sm', 'md', 'lg']).optional() }).strict(),
  Row: z.object({ gap: z.enum(['xs', 'sm', 'md', 'lg']).optional(), wrap: z.boolean().optional() }).strict(),
  Card: z.object({ title: A2UIBindableStringSchema.optional(), tone: A2UISemanticToneSchema.optional() }).strict(),
  Divider: z.object({ label: z.string().max(40).optional() }).strict(),
  Tabs: z.object({ activeTab: A2UIBindableStringSchema.optional(), items: z.array(OptionItemSchema).min(1).max(8) }).strict(),
  Text: z.object({ text: A2UIBindableStringSchema, tone: A2UISemanticToneSchema.optional(), muted: z.boolean().optional() }).strict(),
  Heading: z.object({ text: A2UIBindableStringSchema, level: z.enum(['h2', 'h3', 'h4']).default('h3') }).strict(),
  Badge: z.object({ label: A2UIBindableStringSchema, tone: A2UISemanticToneSchema.default('neutral') }).strict(),
  Metric: z.object({ label: A2UIBindableStringSchema, value: A2UIBindableStringSchema, delta: A2UIBindableStringSchema.optional(), tone: A2UISemanticToneSchema.optional() }).strict(),
  Table: z.object({ columns: z.array(z.object({ key: z.string().min(1), label: z.string().min(1) })).min(1).max(12), rows: z.union([z.array(z.record(z.string(), z.unknown())).max(100), z.object({ path: z.string().startsWith('/') })]) }).strict(),
  List: z.object({ items: z.union([z.array(z.string()).max(100), z.object({ path: z.string().startsWith('/') })]), ordered: z.boolean().optional() }).strict(),
  Callout: z.object({ title: A2UIBindableStringSchema.optional(), message: A2UIBindableStringSchema, tone: A2UISemanticToneSchema.default('neutral') }).strict(),
  Button: z.object({ label: A2UIBindableStringSchema, actionName: z.string().trim().min(1).max(128), tone: A2UISemanticToneSchema.optional(), disabled: A2UIBindableBooleanSchema.optional() }).strict(),
  TextField: z.object({ name: z.string().min(1).max(64), label: z.string().min(1).max(64), value: A2UIBindableStringSchema.optional(), placeholder: z.string().max(120).optional() }).strict(),
  Select: z.object({ name: z.string().min(1).max(64), label: z.string().min(1).max(64), value: A2UIBindableStringSchema.optional(), options: z.array(OptionItemSchema).min(1).max(50) }).strict(),
  Checkbox: z.object({ name: z.string().min(1).max(64), label: z.string().min(1).max(120), checked: A2UIBindableBooleanSchema.optional() }).strict(),
};

/** L4 异常核实卡片 Props Schema（严禁暴露英文 toolName，支持刷新回放 resolvedState 原地收敛） */
export const ManualReconcileCardPropsSchema = z
  .object({
    entryId: AgentLedgerEntryIdSchema,
    turnId: AgentTurnIdSchema,
    toolDisplayName: z.string().min(1).max(80),
    summary: z.string().min(1).max(500),
    heldCreditPoints: z.number().int().nonnegative().optional(),
    deadlineAt: z.string().datetime(),
    personalOnly: z.boolean(),
    /** 由后端按当前请求用户与 turn.triggeredBy 精确计算后注入，前端严禁用全局审批 canDecide 替代 */
    canDecide: z.boolean().optional(),
    resolvedState: z
      .object({
        decision: z.enum(['CONFIRMED_DONE', 'RETRY', 'ABORT', 'EXPIRED']),
        decidedByName: z.string().max(64).optional(),
        decidedAt: z.string().datetime(),
        note: z.string().max(500).optional(),
      })
      .optional(),
  })
  .strict();
export type ManualReconcileCardProps = z.infer<typeof ManualReconcileCardPropsSchema>;

/** L5 多员工协同任务卡片步骤 Props Schema */
export const DelegationTaskGraphCardStepSchema = z
  .object({
    delegationId: z.string().min(1),
    agentCode: z.string().min(1).optional(),
    agentName: z.string().min(1).max(80),
    goal: z.string().min(1).max(400),
    mode: z.enum(['SYNC_WAIT', 'ASYNC_DELEGATE']),
    status: z.enum(['QUEUED', 'RUNNING', 'WAITING_APPROVAL', 'COMPLETED', 'FAILED', 'CANCELLED']),
    durationMs: z.number().int().nonnegative().nullable().optional(),
    consumedCredits: z.number().int().nonnegative().optional(),
    resultSummary: z.string().max(2000).nullable().optional(),
    failureReasonZh: z.string().max(400).nullable().optional(),
    nestedSummary: z.string().max(240).nullable().optional(),
    pendingApprovalId: z.string().nullable().optional(),
    canRetry: z.boolean().optional(),
    canCancel: z.boolean().optional(),
  })
  .strict();
export type DelegationTaskGraphCardStep = z.infer<typeof DelegationTaskGraphCardStepSchema>;

/** L5 多员工协同任务卡片 Props Schema */
export const DelegationTaskGraphCardPropsSchema = z
  .object({
    turnId: AgentTurnIdSchema,
    mode: z.enum(['SYNC_WAIT', 'ASYNC_DELEGATE']),
    totalCount: z.number().int().min(1).max(20),
    completedCount: z.number().int().min(0).max(20),
    steps: z.array(DelegationTaskGraphCardStepSchema).min(1).max(20),
    updatedAt: z.string().datetime().optional(),
  })
  .strict();
export type DelegationTaskGraphCardProps = z.infer<typeof DelegationTaskGraphCardPropsSchema>;

/** L5 跨会话交接回执卡片 Props Schema */
export const HandoffReceiptCardPropsSchema = z
  .object({
    handoffId: z.string().startsWith('hnd_'),
    fromAgentCode: z.string().min(1),
    fromAgentName: z.string().min(1).max(80),
    toAgentCode: z.string().min(1),
    toAgentName: z.string().min(1).max(80),
    handoffType: z.enum(['DELEGATION', 'LEAD_TRANSFER', 'ESCALATION', 'RESULT_RETURN']),
    status: z.enum([
      'CREATED',
      'PENDING_GATE',
      'DISPATCHED',
      'ACCEPTED',
      'COMPLETED',
      'REJECTED',
      'FAILED',
      'EXPIRED',
      'CANCELLED',
    ]),
    hopCount: z.number().int().min(1).max(10),
    maxHops: z.number().int().min(1).max(10).default(5),
    goalSummary: z.string().min(1).max(400),
    targetSessionId: z.string().startsWith('ses_').nullable().optional(),
    canOpenTarget: z.boolean().optional(),
    approvalId: z.string().startsWith('hitl_').nullable().optional(),
    degradedToManual: z.boolean().optional(),
    failureReasonZh: z.string().max(400).nullable().optional(),
    createdAt: z.string().datetime().optional(),
  })
  .strict();
export type HandoffReceiptCardProps = z.infer<typeof HandoffReceiptCardPropsSchema>;

/** AI 总管家多步任务规划白板卡片 Props Schema（UI-01） */
export const PlanBoardCardPropsSchema = z
  .object({
    planId: z.string().min(1).max(64),
    goal: z.string().min(1).max(200),
    status: PlanBoardStatusSchema.optional(),
    steps: z.array(PlanBoardStepSchema).min(1).max(12),
    collapsedByDefault: z.boolean().optional(),
    cancelReason: z.string().max(200).optional(),
    /** FR-18：当前用户是否有权执行单步重试/跳过或结束计划 */
    canOperate: z.boolean().optional(),
    /** FR-18：无权或只读态说明 */
    readonlyReason: z.string().max(160).optional(),
  })
  .strict();
export type PlanBoardCardProps = z.infer<typeof PlanBoardCardPropsSchema>;

/** 知识库入库结果摘要卡片 Props Schema（UI-02，L1 自动写回执） */
export const KbIngestSummaryCardPropsSchema = z
  .object({
    status: z.enum(['INGESTED', 'PROCESSING']),
    kbId: z.string().min(1).max(64),
    kbName: z.string().min(1).max(120),
    sourceKind: z.enum(['QA', 'DOCUMENT']),
    itemCount: z.number().int().min(1),
    previewItems: z
      .array(
        z
          .object({
            title: z.string().max(120),
            subtitle: z.string().max(240).optional(),
          })
          .strict(),
      )
      .max(3),
    targetRoutePath: z.string().refine(isAllowedMerchantPath, '必须是商家端白名单站内路由'),
  })
  .strict();
export type KbIngestSummaryCardProps = z.infer<typeof KbIngestSummaryCardPropsSchema>;

/** 知识库切片原位微调 L2 确认卡片 Props Schema（UI-03，复用 HitlApprovalResolvedStateSchema） */
export const KbChunkEditConfirmCardPropsSchema = z
  .object({
    approvalId: z.string().startsWith('hitl_'),
    kbId: z.string().min(1).max(64),
    kbName: z.string().min(1).max(120),
    docTitle: z.string().min(1).max(200),
    chunkId: z.string().min(1).max(64),
    chunkLocation: z.string().max(120).optional(),
    beforeContent: z.string().min(1).max(8000),
    afterContent: z.string().min(1).max(8000),
    hitlLevel: z.literal('L2_INLINE_CONFIRM'),
    estimatedCredits: z.number().int().min(0).optional(),
    canDecide: z.boolean().optional(),
    cannotDecideReason: z.string().max(200).optional(),
    resolvedState: HitlApprovalResolvedStateSchema.optional(),
  })
  .strict();
export type KbChunkEditConfirmCardProps = z.infer<typeof KbChunkEditConfirmCardPropsSchema>;

/** 权限感知站内深链直达卡片 Props Schema（UI-05） */
export const DeepLinkNavCardPropsSchema = z
  .object({
    pageKey: z.string().min(1).max(64),
    pageTitle: z.string().min(1).max(80),
    contextBadge: z.string().max(80).optional(),
    reason: z.string().min(1).max(240),
    ctaLabel: z.string().min(1).max(32),
    routePath: z.string().refine(isAllowedMerchantPath, '必须是商家端白名单站内路由'),
  })
  .strict();
export type DeepLinkNavCardProps = z.infer<typeof DeepLinkNavCardPropsSchema>;

/** 系统写操作分级确认与回执卡对比行 Schema（UI-01） */
export const SystemOpConfirmDiffRowSchema = z
  .object({
    label: z.string().min(1).max(64),
    before: z.string().max(500).optional(),
    after: z.string().min(1).max(500),
    highlight: z.boolean().optional(),
  })
  .strict();
export type SystemOpConfirmDiffRow = z.infer<typeof SystemOpConfirmDiffRowSchema>;

/** 系统写操作分级确认 / 执行回执卡片 Props Schema（UI-01） */
export const SystemOpConfirmCardPropsSchema = z
  .object({
    /** CONFIRM=挂起确认卡，RECEIPT=执行完成轻量回执（复制邀请链接 / 短信失败暖橙降级） */
    mode: z.enum(['CONFIRM', 'RECEIPT']).default('CONFIRM'),
    approvalId: z.string().startsWith('hitl_').optional(),
    level: z.enum(['L2_INLINE_CONFIRM', 'L3_STRONG_APPROVAL']).optional(),
    operationTitle: z.string().min(1).max(120),
    targetDisplayName: z.string().min(1).max(120).optional(),
    diffRows: z.array(SystemOpConfirmDiffRowSchema).max(20).optional(),
    riskNotice: z.string().max(400).optional(),
    affectedNames: z.array(z.string().min(1).max(80)).max(30).optional(),
    confirmLabel: z.string().min(1).max(40).optional(),
    confirmTone: z.enum(['primary', 'danger']).optional(),
    allowProgressiveTrust: z.boolean().optional(),
    canDecide: z.boolean().optional(),
    cannotDecideReason: z.string().max(200).optional(),
    resolvedState: HitlApprovalResolvedStateSchema.optional(),
    /** RECEIPT 模式字段：执行完成摘要、可复制链接（历史兼容）/邀请 ID（DIRECT_API 复制）与短信降级提示 */
    receiptSummary: z.string().max(400).optional(),
    inviteId: z.string().startsWith('inv_').optional(),
    copyableLink: z.string().max(500).optional(),
    copyableLinkLabel: z.string().max(40).optional(),
    degradedNotice: z.string().max(300).optional(),
    fallbackRoutePath: z.string().refine(isAllowedMerchantPath, '必须是商家端白名单站内路由').optional(),
    fallbackRouteLabel: z.string().max(40).optional(),
  })
  .strict();
export type SystemOpConfirmCardProps = z.infer<typeof SystemOpConfirmCardPropsSchema>;

/** 经营画像更新单维 Diff 项 Schema（UI-02） */
export const BusinessProfileUpdateItemSchema = z
  .object({
    key: BusinessProfileKeySchema,
    label: z.string().min(1).max(64),
    beforeValue: z.string().max(400).nullable(),
    afterValue: z.string().min(1).max(400),
    maxLength: z.number().int().min(1).max(400),
  })
  .strict();
export type BusinessProfileUpdateItem = z.infer<typeof BusinessProfileUpdateItemSchema>;

/** 经营画像 L2 确认更新卡片 Props Schema（UI-02） */
export const BusinessProfileUpdateCardPropsSchema = z
  .object({
    approvalId: z.string().startsWith('hitl_'),
    scope: z.enum(['TENANT', 'STORE']),
    storeId: z.string().min(1).max(64).nullable().optional(),
    storeName: z.string().min(1).max(120).nullable().optional(),
    canSwitchScope: z.boolean().optional(),
    availableStores: z
      .array(
        z
          .object({
            id: z.string().min(1).max(64),
            name: z.string().min(1).max(120),
          })
          .strict(),
      )
      .max(50)
      .optional(),
    items: z.array(BusinessProfileUpdateItemSchema).min(1).max(6),
    canDecide: z.boolean().optional(),
    cannotDecideReason: z.string().max(200).optional(),
    resolvedState: HitlApprovalResolvedStateSchema.optional(),
  })
  .strict();
export type BusinessProfileUpdateCardProps = z.infer<typeof BusinessProfileUpdateCardPropsSchema>;

/** 个人偏好 L1 静默记住轻提示条 Props Schema（UI-03） */
export const PersonalMemoryNoticeBarPropsSchema = z
  .object({
    memoryId: z.string().min(1).max(64),
    summary: z.string().min(1).max(300),
    actionMode: z.enum(['CREATED', 'UPDATED']),
    resolvedState: z
      .object({
        status: z.literal('UNDONE'),
        undoneAt: z.string().datetime(),
      })
      .optional(),
  })
  .strict();
export type PersonalMemoryNoticeBarProps = z.infer<typeof PersonalMemoryNoticeBarPropsSchema>;

/** 跨 Agent 线索交接业务卡 Props Schema（向下兼容旧版极简字段） */
export const LeadHandoffCardPropsSchema = z
  .object({
    cardRefId: z.string().trim().min(1).max(160).optional(),
    handoffId: z.string().startsWith('hnd_').nullable().optional(),
    leadId: z.string().startsWith('ld_').optional(),
    customerName: z.string().trim().min(1).max(80).optional(),
    sourceChannelName: z.string().trim().max(80).optional(),
    intentTag: z.string().trim().max(120).optional(),
    fromAgentCode: z.string().min(1),
    fromAgentName: z.string().trim().min(1).max(80).optional(),
    toAgentCode: z.string().min(1),
    toAgentName: z.string().trim().min(1).max(80).optional(),
    status: z.enum(['DISPATCHED', 'ACCEPTED', 'COMPLETED', 'DEGRADED']).default('DISPATCHED'),
    summary: z.string(),
    degradedReasonZh: z.string().trim().max(400).nullable().optional(),
    degradedCode: LeadHandoffDegradedCodeSchema.nullable().optional(),
    canRetry: z.boolean().optional(),
  })
  .strict();
export type LeadHandoffCardProps = z.infer<typeof LeadHandoffCardPropsSchema>;

/** 桌面端执行与知乎发布确认单卡 Props Schema（935） */
export const DesktopExecutionCardPropsSchema = z
  .object({
    executionId: z.string().min(1).optional(),
    approvalId: z.string().min(1).optional(),
    lifecycle: z.enum([
      'AWAITING_CONFIRM',
      'QUEUED_OFFLINE',
      'RUNNING',
      'NEED_HUMAN',
      'COMPLETED',
      'FAILED',
      'CANCELLED',
    ]),
    actionCode: z.enum([
      'web.probe',
      'zhihu.article',
      'geo.probe.doubao',
      'geo.probe.deepseek',
      'geo.probe.yuanbao',
      'baijiahao.article',
      'wechat_mp.article',
      'toutiao.article',
      'xiaohongshu.note',
      'sohu.article',
      'douyin.imagetext',
      'xiaohongshu.backfill_url',
      'douyin.backfill_url',
      'douyin.video',
      'wechat_channels.video',
      'viral.benchmark_sweep',
      'viral.metrics_collect',
      'content.search',
      'content.inspect',
      'geo.probe.batch',
      'comments.scan',
      'comments.prefill_reply',
    ]),
    publishMode: z.enum(['DRAFT', 'PUBLISH']).optional(),
    taskTitle: z.string().min(1).max(160),
    deviceName: z.string().min(1).max(80),
    slotLabel: z.string().min(1).max(80),
    storeName: z.string().min(1).max(80).optional(),
    compliancePassed: z.boolean().optional(),
    stepLabel: z.string().max(120).optional(),
    summary: z.string().max(1000).optional(),
    evidenceFileId: FileIdSchema.optional(),
    externalUrl: z
      .string()
      .refine((v) => isSafeExternalHttpUrl(v), { message: '仅允许安全的 http/https 外链' })
      .optional(),
    offlineBlocked: z.boolean().optional(),
    canDecide: z.boolean().optional(),
    cannotDecideReason: z.string().max(160).optional(),
    resolvedState: HitlApprovalResolvedStateSchema.optional(),
    errorMessage: z.string().max(300).optional(),
    collapsedWhenCompleted: z.boolean().optional(),
    safetyHint: z.string().max(120).optional(),
  })
  .strict();
export type DesktopExecutionCardProps = z.infer<typeof DesktopExecutionCardPropsSchema>;

const SafeHttpUrlSchema = z.string().refine(isSafeExternalHttpUrl, '仅允许安全的 http/https 链接');

/** 925 公域爆款情报卡单条作品 Schema（UI-01） */
export const PublicContentIntelItemSchema = z
  .object({
    workId: z.string().min(1).max(128),
    title: z.string().min(1).max(200),
    url: SafeHttpUrlSchema,
    authorName: z.string().min(1).max(80),
    authorProfileUrl: SafeHttpUrlSchema.optional(),
    publishedAtLabel: z.string().max(40).optional(),
    likes: z.number().int().nonnegative().nullable(),
    collects: z.number().int().nonnegative().nullable(),
    comments: z.number().int().nonnegative().nullable(),
    plays: z.number().int().nonnegative().nullable().optional(),
    tagLabel: z.string().max(24).optional(),
  })
  .strict();
export type PublicContentIntelItem = z.infer<typeof PublicContentIntelItemSchema>;

/** 925 公域爆款情报卡 Props Schema（UI-01） */
export const PublicContentIntelCardPropsSchema = z
  .object({
    mode: z.enum(['DESKTOP_VERIFIED', 'DEGRADED_OPEN_WEB', 'UNAVAILABLE']),
    keyword: z.string().min(1).max(120),
    platform: z.enum(['douyin', 'xiaohongshu', 'zhihu']).optional(),
    platformLabel: z.string().max(32).optional(),
    accountLabel: z.string().max(80).optional(),
    items: z.array(PublicContentIntelItemSchema).max(12),
    otherOnlinePlatforms: z.array(z.enum(['douyin', 'xiaohongshu', 'zhihu'])).max(3).optional(),
    degradedNotice: z.string().max(300).optional(),
    showBindDesktopCta: z.boolean().optional(),
  })
  .strict();
export type PublicContentIntelCardProps = z.infer<typeof PublicContentIntelCardPropsSchema>;

/** 925 单条爆款深挖卡 Props Schema（UI-02） */
export const ContentInspectCardPropsSchema = z
  .object({
    status: z.enum(['READY', 'UNAVAILABLE']),
    platform: z.enum(['douyin', 'xiaohongshu', 'zhihu']),
    platformLabel: z.string().max(32),
    title: z.string().min(1).max(200),
    url: SafeHttpUrlSchema,
    authorName: z.string().min(1).max(80),
    authorProfileUrl: SafeHttpUrlSchema.optional(),
    publishedAtLabel: z.string().max(40).optional(),
    metrics: z
      .object({
        plays: z.number().int().nonnegative().nullable(),
        likes: z.number().int().nonnegative().nullable(),
        collects: z.number().int().nonnegative().nullable(),
        comments: z.number().int().nonnegative().nullable(),
      })
      .strict(),
    hookSummary: z.string().max(400).optional(),
    structureSummary: z.string().max(800).optional(),
    commentPainPoints: z.array(z.string().max(80)).max(8).optional(),
    bodyText: z.string().max(4000).optional(),
    unavailableReason: z.string().max(200).optional(),
  })
  .strict();
export type ContentInspectCardProps = z.infer<typeof ContentInspectCardPropsSchema>;

/** 925 AI 搜店实测卡单引擎结果 Schema（UI-03） */
export const GeoRealtimeEngineResultSchema = z
  .object({
    engine: z.enum(['DOUBAO', 'DEEPSEEK', 'YUANBAO']),
    engineLabel: z.string().max(32),
    status: z.enum(['MENTIONED', 'NOT_MENTIONED', 'FAILED']),
    rankPosition: z.number().int().positive().nullable().optional(),
    answerSummary: z.string().max(2000),
    competitorNames: z.array(z.string().max(80)).max(12),
    citedDomains: z.array(z.string().max(120)).max(12),
    evidenceFileId: FileIdSchema.optional(),
    errorMessage: z.string().max(200).optional(),
  })
  .strict();
export type GeoRealtimeEngineResult = z.infer<typeof GeoRealtimeEngineResultSchema>;

/** 925 AI 搜店实测卡 Props Schema（UI-03） */
export const GeoRealtimeProbeCardPropsSchema = z
  .object({
    mode: z.enum(['VERIFIED', 'DESKTOP_OFFLINE', 'QUOTA_EXCEEDED', 'UNAVAILABLE']),
    keyword: z.string().min(1).max(120),
    results: z.array(GeoRealtimeEngineResultSchema).max(3),
    noticeMessage: z.string().max(300).optional(),
    showBindDesktopCta: z.boolean().optional(),
    showCloudQuickCheckCta: z.boolean().optional(),
  })
  .strict();
export type GeoRealtimeProbeCardProps = z.infer<typeof GeoRealtimeProbeCardPropsSchema>;

/** 企业知识引用卡 5 态枚举（FR-10 / AC-10：未检索 / 零命中 / 命中未采用 / 确实引用 / 检索故障） */
export const KB_CITATION_STATUSES = [
  'NOT_SEARCHED',
  'ZERO_HIT',
  'HIT_UNUSED',
  'CITED',
  'SEARCH_ERROR',
] as const;
export const KbCitationStatusSchema = z.enum(KB_CITATION_STATUSES);
export type KbCitationStatus = z.infer<typeof KbCitationStatusSchema>;

/** 单条企业知识引用项（严禁包含 documentId / chunkId 等内部编号） */
export const KbCitationItemSchema = z
  .object({
    citationKey: z.string().min(1).max(64),
    /** FR-20：本轮全局递增引用序号（1..20），与正文 [kb:N] 句内泡泡严格对齐 */
    refIndex: z.number().int().min(1).max(20).optional(),
    documentTitle: z.string().min(1).max(200),
    pageNo: z.number().int().positive().optional(),
    sectionPath: z.array(z.string().max(120)).max(6).optional(),
    snippet: z.string().max(1200).optional(),
    excerptUnavailableReason: z.string().max(200).optional(),
  })
  .strict();
export type KbCitationItem = z.infer<typeof KbCitationItemSchema>;

/** 企业知识引用业务卡 Props Schema（kb_citations · lingshu.business） */
export const KbCitationsCardPropsSchema = z
  .object({
    status: KbCitationStatusSchema,
    querySummary: z.string().max(200).optional(),
    statusMessage: z.string().max(240).optional(),
    items: z.array(KbCitationItemSchema).max(12),
    defaultExpanded: z.boolean().optional(),
  })
  .strict();
export type KbCitationsCardProps = z.infer<typeof KbCitationsCardPropsSchema>;

/** lingshu.business 15 张 server_only 强事务业务卡 Props Schema */
export const A2UI_BUSINESS_COMPONENT_SCHEMAS: Readonly<Record<A2UIBusinessComponentName, z.ZodTypeAny>> = {
  step_rail: z.object({ steps: z.array(z.object({ key: z.string(), label: z.string(), status: z.enum(['pending', 'running', 'done', 'error']) })).min(1) }).strict(),
  hitl_approval: z
    .object({
      approvalId: z.string().startsWith('hitl_'),
      level: z.enum(['L1_AUTO', 'L2_INLINE_CONFIRM', 'L3_STRONG_APPROVAL']),
      title: z.string(),
      summary: z.string(),
      estimatedCreditPoints: A2UIBindableNumberSchema.optional(),
      editableFields: z.array(HitlEditableFieldSchema).max(20).optional(),
      progressiveTrust: HitlProgressiveTrustSignalSchema.optional(),
      allowAutoApproveOverride: z.boolean().optional(),
      desktopOffline: z.boolean().optional(),
      delegationId: z.string().min(1).optional(),
      subagentName: z.string().min(1).max(80).optional(),
      canDecide: z.boolean().optional(),
      cannotDecideReason: z.string().max(200).optional(),
      resolvedState: HitlApprovalResolvedStateSchema.optional(),
      hitlMatchSource: HitlOverrideMatchSourceSchema.optional(),
      hitlMatchedKey: z.string().max(128).nullable().optional(),
    })
    .strict(),
  compliance_rewrite: z.object({
    decision: z.enum(['PASS', 'WARN', 'BLOCK']),
    blockCount: z.number().int().min(0),
    warnCount: z.number().int().min(0),
    affectedFields: z.array(z.string()),
    dataPath: z.string().startsWith('/').default('/compliance'),
    channel: ComplianceChannelSchema.optional(),
    industry: TenantIndustrySchema.optional(),
  }).strict(),
  credit_insufficient: z.object({ requiredPoints: z.number().int().min(0), availablePoints: z.number().int().min(0), suggestedSkuCode: z.string().optional() }).strict(),
  temp_hire_confirm: z
    .object({
      approvalId: z.string().startsWith('hitl_'),
      handoffId: z.string().startsWith('hnd_').optional(),
      agentCode: z.string().min(1),
      agentName: z.string().min(1),
      estimatedCreditPoints: z.number().int().min(0),
      sessionScoped: z.boolean().optional(),
      canDecide: z.boolean().optional(),
      cannotDecideReason: z.string().max(200).optional(),
      resolvedState: HitlApprovalResolvedStateSchema.optional(),
    })
    .strict(),
  lead_handoff: LeadHandoffCardPropsSchema,
  content_preview: z.object({ channel: z.string().min(1), title: A2UIBindableStringSchema.optional(), body: A2UIBindableStringSchema, complianceDecision: z.enum(['PASS', 'WARN', 'BLOCK']).optional() }).strict(),
  connector_auth: z
    .object({
      authRequestId: z.string().startsWith('cauth_'),
      connectorId: z.string().startsWith('conn_'),
      connectorName: z.string().min(1),
      connectorIcon: z.string().optional(),
      authMode: z.enum(['OAUTH_2_1', 'STEP_UP_SCOPE', 'API_KEY_REQUIRED']),
      authScope: z.enum(['TENANT_SHARED', 'USER_PERSONAL']).optional(),
      canConfigureInPlace: z.boolean(),
      requestedScopes: z.array(z.string()).max(30),
      status: z.enum(['PENDING', 'AUTHORIZED', 'EXPIRED', 'DENIED']),
      expiresAt: z.string().datetime(),
      summary: z.string().min(1),
      creditInsufficient: z.boolean().optional(),
      requiredPoints: z.number().int().min(0).optional(),
      availablePoints: z.number().int().min(0).optional(),
    })
    .strict(),
  manual_reconcile: ManualReconcileCardPropsSchema,
  delegation_task_graph: DelegationTaskGraphCardPropsSchema,
  handoff_receipt: HandoffReceiptCardPropsSchema,
  plan_board: PlanBoardCardPropsSchema,
  kb_ingest_summary: KbIngestSummaryCardPropsSchema,
  kb_chunk_edit_confirm: KbChunkEditConfirmCardPropsSchema,
  kb_citations: KbCitationsCardPropsSchema,
  deep_link_nav: DeepLinkNavCardPropsSchema,
  system_op_confirm: SystemOpConfirmCardPropsSchema,
  business_profile_update: BusinessProfileUpdateCardPropsSchema,
  personal_memory_notice: PersonalMemoryNoticeBarPropsSchema,
  routine_config_confirm: RoutineConfigConfirmPropsSchema,
  proactive_brief: ProactiveBriefPropsSchema,
  web_sources: WebSourcesCardPropsSchema,
  media_generation: MediaGenerationCardPropsSchema,
  asset_picker_card: AssetPickerCardSchema,
  asset_understand_card: AssetUnderstandCardSchema,
  desktop_execution: DesktopExecutionCardPropsSchema,
  public_content_intel_card: PublicContentIntelCardPropsSchema,
  content_inspect_card: ContentInspectCardPropsSchema,
  geo_realtime_probe_card: GeoRealtimeProbeCardPropsSchema,
  geo_diagnosis_card: GeoDiagnosisCardPropsSchema,
  geo_anchor_sync_card: GeoAnchorSyncCardPropsSchema,
  geo_publish_approval_card: GeoPublishApprovalCardPropsSchema,
  geo_multi_syndicate: GeoMultiSyndicateCardPropsSchema,
  viral_deconstruct_card: ViralDeconstructCardPropsSchema,
  viral_draft_card: ViralDraftCardPropsSchema,
  viral_publish_card: ViralPublishCardPropsSchema,
  wecom_daily_brief: WecomDailyBriefCardPropsSchema,
  wecom_code_confirm: WecomCodeConfirmCardPropsSchema,
  wecom_ops_confirm: WecomOpsConfirmCardPropsSchema,
  wecom_wakeup_confirm: WecomWakeupConfirmCardPropsSchema,
  wecom_moments_confirm: WecomMomentsConfirmCardPropsSchema,
  wecom_feedback_digest: WecomFeedbackDigestCardPropsSchema,
  wecom_group_code_confirm: WecomGroupCodeConfirmCardPropsSchema,
  wecom_group_broadcast_confirm: WecomGroupBroadcastConfirmCardPropsSchema,
  comment_lead_radar: CommentLeadRadarCardPropsSchema,
  map_lead_radar: MapLeadRadarCardPropsSchema,
  map_poi_competitor_radar: MapPoiCompetitorRadarCardPropsSchema,
  desktop_asset_sync_card: DesktopAssetSyncCardPropsSchema,
  legal_contract_review_card: LegalContractReviewCardPropsSchema,
  legal_company_risk_card: LegalCompanyRiskCardPropsSchema,
  legal_dispute_playbook_card: LegalDisputePlaybookCardPropsSchema,
};

/** 导出供 LLM Prompt 注入的精简 lingshu.basic 目录清单 */
export function exportBasicCatalogManifest(): {
  readonly catalogId: 'lingshu.basic';
  readonly catalogVersion: '1.0';
  readonly components: readonly A2UIBasicComponentName[];
  readonly forbiddenActionDomains: readonly string[];
  readonly allowedSemanticTones: readonly string[];
} {
  return {
    catalogId: 'lingshu.basic',
    catalogVersion: '1.0',
    components: A2UI_BASIC_COMPONENTS,
    forbiddenActionDomains: A2UI_FORBIDDEN_ACTION_DOMAINS,
    allowedSemanticTones: ['brand', 'neutral', 'success', 'warning', 'danger'],
  };
}

/** 递归检查 payload（含 formValues 及嵌套对象/数组，超深度 Fail-Closed 拦截防深层绕过） */
function findForbiddenPrivilegeKey(value: unknown, depth = 0): string | null {
  if (!value || typeof value !== 'object') return null;
  if (depth > 8) return '__max_depth_exceeded__';
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findForbiddenPrivilegeKey(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.toLowerCase().replace(/[_-]/g, '');
    if (FORBIDDEN_PRIVILEGE_KEYS.has(normalizedKey)) return key;
    const hit = findForbiddenPrivilegeKey(nested, depth + 1);
    if (hit) return hit;
  }
  return null;
}

export type A2UIActionGuardResult =
  | { readonly decision: 'ALLOW_LOCAL_OR_AGENT' }
  | { readonly decision: 'BLOCK_INJECTION'; readonly reason: string }
  | { readonly decision: 'ESCALATE_TO_TRACK_A'; readonly domain: string; readonly reason: string };

/** 统一动作安全护栏（服务端流式下发前 & 客户端回传后双端校验） */
export function evaluateA2UIActionGuard(actionName: string, payload?: unknown): A2UIActionGuardResult {
  const trimmed = actionName.trim();
  const normalized = trimmed.toLowerCase();
  if (!normalized || A2UI_INJECTION_ACTION_RE.test(normalized)) {
    return { decision: 'BLOCK_INJECTION', reason: '禁止声明脚本、外链跳转或原始 HTTP 请求' };
  }
  const matchedDomain = matchForbiddenActionDomain(trimmed);
  if (matchedDomain) {
    return {
      decision: 'ESCALATE_TO_TRACK_A',
      domain: matchedDomain,
      reason: '高危写操作禁止在液态 UI 直接执行，必须升轨至服务端强事务卡并走 HITL 审批',
    };
  }
  const forbiddenKey = findForbiddenPrivilegeKey(payload);
  if (forbiddenKey) {
    return { decision: 'BLOCK_INJECTION', reason: `客户端禁止透传特权裁决字段：${forbiddenKey}` };
  }
  return { decision: 'ALLOW_LOCAL_OR_AGENT' };
}

/** 递归扫描字符串值，阻断 HTML/JS 注入与紫粉色值（超深度 Fail-Closed 拦截） */
function scanUnsafeProps(value: unknown, depth = 0): string | null {
  if (value === null || value === undefined) return null;
  if (depth > 8) return '检测到超深层嵌套属性，超出安全扫描深度上限';
  if (typeof value === 'string') {
    if (HTML_JS_INJECTION_RE.test(value)) return '检测到禁用 HTML/JS 注入载荷';
    if (PURPLE_VALUE_RE.test(value)) return '检测到禁用紫粉系色值，违反零紫色视觉红线';
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = scanUnsafeProps(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof value === 'object') {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      const hit = scanUnsafeProps(nested, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

/** 计算组件邻接表的最大嵌套深度（同时检测环路） */
function computeMaxDepth(nodes: readonly A2UIComponentNode[]): { depth: number; hasCycle: boolean } {
  const byId = new Map<string, A2UIComponentNode>(nodes.map((n) => [n.id, n]));
  const memo = new Map<string, number>();
  const visiting = new Set<string>();

  function dfs(id: string): number {
    if (visiting.has(id)) return -1;
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    const node = byId.get(id);
    if (!node || !node.children || node.children.length === 0) {
      memo.set(id, 1);
      return 1;
    }
    visiting.add(id);
    let maxChild = 0;
    for (const cid of node.children) {
      const d = dfs(cid);
      if (d < 0) return -1;
      if (d > maxChild) maxChild = d;
    }
    visiting.delete(id);
    const total = maxChild + 1;
    memo.set(id, total);
    return total;
  }

  let maxDepth = 0;
  for (const node of nodes) {
    const d = dfs(node.id);
    if (d < 0) return { depth: Infinity, hasCycle: true };
    if (d > maxDepth) maxDepth = d;
  }
  return { depth: maxDepth, hasCycle: false };
}

export interface ValidateA2UIMessageOptions {
  readonly allowServerBusinessCatalog?: boolean;
  readonly existingComponentCount?: number;
  readonly catalogId?: A2UICatalogId;
}

export type ValidateA2UIMessageResult =
  | { readonly ok: true; readonly message: A2UIV1Message }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly fallbackText: string;
      readonly escalateDomain?: string;
    };

function fail(reason: string, escalateDomain?: string): ValidateA2UIMessageResult {
  return {
    ok: false,
    reason,
    fallbackText: `已自动降级为纯文本摘要（${reason}）`,
    escalateDomain,
  };
}

function validateComponentNodes(
  components: readonly A2UIComponentNode[],
  opts: ValidateA2UIMessageOptions,
): ValidateA2UIMessageResult | null {
  const totalCount = (opts.existingComponentCount ?? 0) + components.length;
  if (totalCount > A2UI_LIMITS.MAX_COMPONENTS_PER_SURFACE) {
    return fail(`单画布组件数超限（最大 ${A2UI_LIMITS.MAX_COMPONENTS_PER_SURFACE}）`);
  }
  const tree = computeMaxDepth(components);
  if (tree.hasCycle || tree.depth > A2UI_LIMITS.MAX_TREE_DEPTH) {
    return fail(`组件嵌套深度超限或存在环路（最大深度 ${A2UI_LIMITS.MAX_TREE_DEPTH}）`);
  }
  for (const node of components) {
    const isBasic = Object.prototype.hasOwnProperty.call(A2UI_BASIC_COMPONENT_SCHEMAS, node.component);
    const isBusiness = Object.prototype.hasOwnProperty.call(A2UI_BUSINESS_COMPONENT_SCHEMAS, node.component);
    if (isBusiness && !opts.allowServerBusinessCatalog) {
      return fail(`禁止自主生成服务端强事务业务卡：${node.component}`);
    }
    if (!isBasic && !isBusiness) {
      return fail(`未注册的组件类型：${node.component}`);
    }
    const unsafeReason = scanUnsafeProps(node.props);
    if (unsafeReason) return fail(unsafeReason);
    const schema = isBasic
      ? A2UI_BASIC_COMPONENT_SCHEMAS[node.component as A2UIBasicComponentName]
      : A2UI_BUSINESS_COMPONENT_SCHEMAS[node.component as A2UIBusinessComponentName];
    const parsedProps = schema.safeParse(node.props);
    if (!parsedProps.success) {
      return fail(`组件 ${node.component} 属性不符合 Catalog 契约`);
    }
    if (typeof node.props.actionName === 'string') {
      const actionGuard = evaluateA2UIActionGuard(node.props.actionName, node.props);
      if (actionGuard.decision === 'BLOCK_INJECTION') return fail(actionGuard.reason);
      if (actionGuard.decision === 'ESCALATE_TO_TRACK_A' && !opts.allowServerBusinessCatalog) {
        return fail(actionGuard.reason, actionGuard.domain);
      }
    }
  }
  return null;
}

/** 校验单条 A2UI v1.0 增量消息，不合规时返回结构化降级或升轨信号 */
export function validateA2UIMessage(
  raw: unknown,
  opts: ValidateA2UIMessageOptions = {},
): ValidateA2UIMessageResult {
  const parsed = A2UIV1MessageSchema.safeParse(raw);
  if (!parsed.success) {
    return fail('A2UI v1.0 消息协议校验失败');
  }
  const msg = parsed.data;
  if ('createSurface' in msg) {
    if (msg.createSurface.catalogId === 'lingshu.business' && !opts.allowServerBusinessCatalog) {
      return fail('禁止在开放液态通道声明 lingshu.business 目录');
    }
    const major = Number(msg.createSurface.catalogVersion.split('.')[0]);
    if (major !== A2UI_LIMITS.SUPPORTED_MAJOR_VERSION) {
      return fail(`不支持的 catalogVersion 主版本：${msg.createSurface.catalogVersion}`);
    }
    return { ok: true, message: msg };
  }
  if ('updateComponents' in msg) {
    const err = validateComponentNodes(msg.updateComponents.components, opts);
    if (err) return err;
    return { ok: true, message: msg };
  }
  if ('updateDataModel' in msg) {
    const bytes = new TextEncoder().encode(JSON.stringify(msg.updateDataModel.value ?? null)).byteLength;
    if (bytes > A2UI_LIMITS.MAX_DATA_MODEL_BYTES) {
      return fail(`DataModel 体积超限（最大 ${A2UI_LIMITS.MAX_DATA_MODEL_BYTES} 字节）`);
    }
    const unsafeReason = scanUnsafeProps(msg.updateDataModel.value);
    if (unsafeReason) return fail(unsafeReason);
    return { ok: true, message: msg };
  }
  return { ok: true, message: msg };
}
