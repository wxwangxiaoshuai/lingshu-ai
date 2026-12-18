# 统一线索模块与跨 Agent 线索交接总线 — 供评审的代码设计（CODE_DESIGN）

> 关联主技术方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 状态：设计示意（尚未写入生产源码，待评审确认）

本文档提供 Feature 944 核心架构、关键类型/表结构、纯领域状态机与三大标准端口的代表性代码骨架，供研发与架构评审确认设计质量与边界处理。外围路由参数校验、前端样式布局等样板代码已省略。

---

## 1. 共享契约与开放式来源渠道（`packages/shared/src/lead.ts`）

**审查重点**：
- `sourceChannel` 采用开放式规范编码（`/^[A-Z][A-Z0-9_]{1,47}$/`），首批内置 8 个标准编码与中文显示名，新飞轮可在启动期注册无需改表；
- `LOST` 与 `INVALID` 原因码严格分域为两套独立枚举；
- 金额统一为整数分（`dealAmountCents: number | null`），未填金额严禁落为 `0`。

```ts
// [设计示意] packages/shared/src/lead.ts
import { z } from 'zod';
import { brandedIdSchema, type Brand } from './ids.js';

// 新增 Branded ID（同步登记至 packages/shared/src/ids.ts 与 IdFactory）
export type LeadId = Brand<string, 'LeadId'>;
export type LeadTouchpointId = Brand<string, 'LeadTouchpointId'>;
export type LeadActivityId = Brand<string, 'LeadActivityId'>;
export type LeadAttributionRuleId = Brand<string, 'LeadAttributionRuleId'>;
export type LeadRoutingConfigId = Brand<string, 'LeadRoutingConfigId'>;

export const LeadIdSchema = brandedIdSchema<LeadId>('ld', '线索 ID');

/** 6 态轻量生命周期（严格固定） */
export const LEAD_STATUSES = ['NEW', 'CONTACTING', 'QUALIFIED', 'WON', 'LOST', 'INVALID'] as const;
export const LeadStatusSchema = z.enum(LEAD_STATUSES);
export type LeadStatus = z.infer<typeof LeadStatusSchema>;

export const LEAD_INTENT_LEVELS = ['A', 'B', 'C'] as const;
export const LeadIntentLevelSchema = z.enum(LEAD_INTENT_LEVELS);
export type LeadIntentLevel = z.infer<typeof LeadIntentLevelSchema>;

export const LEAD_ATTRIBUTION_MODES = ['STRONG', 'SOFT', 'DIRECT'] as const;
export const LeadAttributionModeSchema = z.enum(LEAD_ATTRIBUTION_MODES);
export type LeadAttributionMode = z.infer<typeof LeadAttributionModeSchema>;

export const LEAD_ATTRIBUTION_RULE_TYPES = ['PAGE_PARAM', 'QRCODE', 'SECRET_CODE'] as const;
export const LeadAttributionRuleTypeSchema = z.enum(LEAD_ATTRIBUTION_RULE_TYPES);
export type LeadAttributionRuleType = z.infer<typeof LeadAttributionRuleTypeSchema>;

export const LEAD_HANDOFF_STATES = ['NONE', 'DISPATCHED', 'ACCEPTED', 'COMPLETED', 'DEGRADED'] as const;
export const LeadHandoffStateSchema = z.enum(LEAD_HANDOFF_STATES);
export type LeadHandoffState = z.infer<typeof LeadHandoffStateSchema>;

export const LEAD_HANDOFF_DEGRADED_CODES = [
  'INSUFFICIENT_CREDITS',
  'AGENT_UNAVAILABLE',
  'NO_ROUTE',
  'HANDOFF_FAILED',
] as const;
export type LeadHandoffDegradedCode = (typeof LEAD_HANDOFF_DEGRADED_CODES)[number];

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

/** 无效流量原因（仅 INVALID 允许，反哺前端词库与渠道过滤） */
export const LEAD_INVALID_REASONS = [
  'OUT_OF_REGION_OR_TARGET',
  'COMPETITOR_OR_AD',
  'INVALID_CONTACT',
  'DUPLICATE_OR_MISTAKE',
] as const;
export const LeadInvalidReasonSchema = z.enum(LEAD_INVALID_REASONS);
export type LeadInvalidReason = z.infer<typeof LeadInvalidReasonSchema>;

/** 开放式来源渠道编码：支持内置 8 项与未来任意新飞轮注册，零 DDL 变更 */
export const LeadSourceChannelCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Z][A-Z0-9_]{1,47}$/, '来源渠道编码须为 2-48 位大写字母/数字/下划线');

export const BUILTIN_LEAD_SOURCE_CHANNELS: Readonly<Record<string, string>> = {
  GEO_PAGE: 'AI 品牌名片页',
  GEO_CONTENT: 'AI 推荐内容',
  VIRAL_CONTENT: '爆款内容获客',
  WECOM_PRIVATE: '企微私域',
  SOCIAL_COMMENT: '社媒评论截流',
  DIRECT_MANUAL: '手动录入',
  CSV_IMPORT: '表格导入',
  EXTERNAL_WEBHOOK: '外部接入',
};

/** 线索无外发连接器期（Phase 1）目标员工产出的结构化《首响破冰建议》 */
export const LeadIcebreakerAdvisorySchema = z.object({
  mode: z.literal('ICEBREAKER_ADVISORY'),
  openingScript: z.string().trim().min(1).max(1200),
  sellingPoints: z.array(z.string().trim().min(1).max(200)).max(5),
  suggestedFollowUpMinutes: z.number().int().min(5).max(10_080).optional(),
  cautionNote: z.string().trim().max(300).optional(),
});
export type LeadIcebreakerAdvisory = z.infer<typeof LeadIcebreakerAdvisorySchema>;
```

---

## 2. 数据库 Schema 与 `agent_handoffs` 扩展（`packages/db`）

**审查重点**：
- 零物理外键（严禁 `.references()`）；
- `leads` 三个部分唯一索引保障租户内身份去重最终一致性；
- `agent_handoffs` 增量加通用业务关联列 `biz_entity_type` / `biz_entity_id` 并放宽 `source_*` 可空，通吃 944 与后续 Wave 4 后台无源会话交接。

```sql
-- [设计示意] packages/db/migrations/0044_lead_pool_and_handoff_bus.sql（核心约束片段）

-- 1. 存量表 agent_handoffs 增量扩展（100% 兼容 960 既有会话交接，Wave 4 零 DDL 扩展）
ALTER TABLE agent_handoffs ADD COLUMN IF NOT EXISTS biz_entity_type TEXT;
ALTER TABLE agent_handoffs ADD COLUMN IF NOT EXISTS biz_entity_id TEXT;
ALTER TABLE agent_handoffs ALTER COLUMN source_session_id DROP NOT NULL;
ALTER TABLE agent_handoffs ALTER COLUMN source_thread_id DROP NOT NULL;
ALTER TABLE agent_handoffs ALTER COLUMN source_turn_id DROP NOT NULL;
ALTER TABLE agent_handoffs ALTER COLUMN root_session_id DROP NOT NULL;
COMMENT ON COLUMN agent_handoffs.biz_entity_type IS '关联业务实体类型（如 LEAD，供无源会话交接防环与终态分发）';
COMMENT ON COLUMN agent_handoffs.biz_entity_id IS '关联业务实体主键（逻辑外键，如 leads.id）';

CREATE INDEX IF NOT EXISTS idx_agent_handoffs_tenant_biz_entity
  ON agent_handoffs (tenant_id, biz_entity_type, biz_entity_id, created_at DESC)
  WHERE biz_entity_id IS NOT NULL;

-- 2. leads 表身份去重部分唯一索引与防漏单巡检部分索引
CREATE UNIQUE INDEX IF NOT EXISTS uq_leads_tenant_phone_hash
  ON leads (tenant_id, phone_hash)
  WHERE deleted_at IS NULL AND phone_hash IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_leads_tenant_wecom_uid
  ON leads (tenant_id, wecom_external_user_id)
  WHERE deleted_at IS NULL AND wecom_external_user_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_leads_tenant_ext_account
  ON leads (tenant_id, external_platform, external_account_id)
  WHERE deleted_at IS NULL AND external_platform IS NOT NULL AND external_account_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_leads_sla_scan
  ON leads (status, intent_level, last_followed_at, first_touch_at)
  WHERE deleted_at IS NULL AND last_followed_at IS NULL AND status = 'NEW';

-- 3. 归因规则防冲突部分唯一索引（同租户同类型同匹配值不允许重复启用）
CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_attr_rules_active_match
  ON lead_attribution_rules (tenant_id, rule_type, lower(btrim(match_value)))
  WHERE deleted_at IS NULL AND is_enabled = TRUE;

-- 4. 全部 5 张新表统一启用 FORCE RLS（沿用项目 app.current_tenant_id 策略模板）
ALTER TABLE leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE leads FORCE ROW LEVEL SECURITY;
-- (lead_touchpoints / lead_activities / lead_attribution_rules / lead_routing_configs 同理)
```

---

## 3. 纯领域逻辑（`packages/core-domains/src/lead/domain/`）

**审查重点**：
- 零 I/O 依赖，100% 单元测试可覆盖；
- 覆盖强/软归因确定性裁决（BR-03）、合拢分状态策略（BR-02）、6 态流转与 `LOST`/`INVALID` 严格分域（BR-04）、手机号标准化与加密脱敏（BR-06）。

```ts
// [设计示意] packages/core-domains/src/lead/domain/lead-attribution.domain.ts
import type { LeadAttributionMode, LeadAttributionRuleId, LeadAttributionRuleType, LeadIntentLevel, StoreId } from '@lingshu/shared';

export interface AttributionRuleCandidate {
  readonly id: LeadAttributionRuleId;
  readonly ruleType: LeadAttributionRuleType;
  readonly matchValue: string;
  readonly targetChannel: string;
  readonly storeId: StoreId | null;
  readonly sourceObjectType: string | null;
  readonly sourceObjectId: string | null;
  readonly sourceObjectName: string | null;
  readonly sourceEngine: string | null;
  readonly defaultIntentTag: string | null;
  readonly defaultIntentLevel: LeadIntentLevel | null;
  readonly defaultPromisedOffer: string | null;
  readonly defaultAgentCode: string | null;
}

export interface AttributionSignals {
  readonly pageParam?: string | null;
  readonly qrcodeValue?: string | null;
  readonly secretCode?: string | null;
  readonly explicitChannel?: string | null;
}

export interface ResolvedAttribution {
  readonly sourceChannel: string;
  readonly attributionMode: LeadAttributionMode;
  readonly matchedRule: AttributionRuleCandidate | null;
  readonly rawCodeOrParam: string | null;
}

const RULE_PRIORITY: ReadonlyArray<{
  readonly type: LeadAttributionRuleType;
  readonly mode: LeadAttributionMode;
  readonly pick: (s: AttributionSignals) => string | null | undefined;
}> = [
  { type: 'PAGE_PARAM', mode: 'STRONG', pick: (s) => s.pageParam },
  { type: 'QRCODE', mode: 'SOFT', pick: (s) => s.qrcodeValue },
  { type: 'SECRET_CODE', mode: 'SOFT', pick: (s) => s.secretCode },
];

/**
 * 强/软归因确定性裁决纯函数（BR-03）
 * 优先级：PAGE_PARAM（强归因）> QRCODE（独立活码）> SECRET_CODE（精准暗号）> 上游显式渠道 > DIRECT_MANUAL
 */
export function resolveLeadAttribution(
  signals: AttributionSignals,
  enabledRules: readonly AttributionRuleCandidate[],
): ResolvedAttribution {
  const index = new Map<string, AttributionRuleCandidate>();
  for (const r of enabledRules) {
    index.set(`${r.ruleType}::${r.matchValue.trim().toLowerCase()}`, r);
  }

  for (const step of RULE_PRIORITY) {
    const raw = step.pick(signals)?.trim();
    if (!raw) continue;
    const matched = index.get(`${step.type}::${raw.toLowerCase()}`);
    if (matched) {
      return {
        sourceChannel: matched.targetChannel,
        attributionMode: step.mode,
        matchedRule: matched,
        rawCodeOrParam: raw,
      };
    }
  }

  const explicit = signals.explicitChannel?.trim();
  return {
    sourceChannel: explicit || 'DIRECT_MANUAL',
    attributionMode: 'DIRECT',
    matchedRule: null,
    rawCodeOrParam: signals.pageParam?.trim() || signals.qrcodeValue?.trim() || signals.secretCode?.trim() || null,
  };
}
```

```ts
// [设计示意] packages/core-domains/src/lead/domain/lead-lifecycle.domain.ts
import { AppError, type LeadInvalidReason, type LeadLostReason, type LeadStatus } from '@lingshu/shared';

export interface MergeOutcomeDecision {
  readonly nextStatus: LeadStatus;
  readonly shouldTriggerHandoff: boolean;
  readonly recordWonRepeatInquiry: boolean;
  readonly clearCloseFields: boolean;
}

/**
 * 同身份二次触达分状态合拢决策（BR-02）：
 * - 活跃态（NEW/CONTACTING/QUALIFIED）：仅追加触点，严禁重复派发交接（防扣费与骚扰）；
 * - 终态 LOST/INVALID：自动重激活为 NEW，并按 autoHandoff 触发新一轮交接；
 * - 终态 WON：保持 WON 不重置，追加复购咨询活动提醒。
 */
export function decideMergeBehavior(
  currentStatus: LeadStatus,
  autoHandoff: boolean,
): MergeOutcomeDecision {
  if (currentStatus === 'LOST' || currentStatus === 'INVALID') {
    return {
      nextStatus: 'NEW',
      shouldTriggerHandoff: autoHandoff,
      recordWonRepeatInquiry: false,
      clearCloseFields: true,
    };
  }
  if (currentStatus === 'WON') {
    return {
      nextStatus: 'WON',
      shouldTriggerHandoff: false,
      recordWonRepeatInquiry: true,
      clearCloseFields: false,
    };
  }
  return {
    nextStatus: currentStatus,
    shouldTriggerHandoff: false,
    recordWonRepeatInquiry: false,
    clearCloseFields: false,
  };
}

/**
 * 校验状态推进、成交额追加与 LOST/INVALID 严格分域（BR-04）
 */
export function validateProgressMutation(input: {
  readonly currentStatus: LeadStatus;
  readonly targetStatus?: LeadStatus;
  readonly dealAmountDeltaCents?: number | null;
  readonly lostReason?: LeadLostReason | null;
  readonly invalidReason?: LeadInvalidReason | null;
}): void {
  const effectiveStatus = input.targetStatus ?? input.currentStatus;

  if (input.dealAmountDeltaCents != null) {
    if (!Number.isSafeInteger(input.dealAmountDeltaCents) || input.dealAmountDeltaCents <= 0) {
      throw AppError.badRequest('成交金额必须为大于 0 的整数分');
    }
    if (effectiveStatus !== 'WON') {
      throw AppError.badRequest('仅已成交（WON）状态允许录入或追加成交金额');
    }
  }
  if (input.lostReason && effectiveStatus !== 'LOST') {
    throw AppError.badRequest('流失原因仅适用于已流失（LOST）状态');
  }
  if (input.invalidReason && effectiveStatus !== 'INVALID') {
    throw AppError.badRequest('无效原因仅适用于无效流量（INVALID）状态');
  }
  if (input.lostReason && input.invalidReason) {
    throw AppError.badRequest('流失原因与无效流量原因不可同时填写');
  }
}
```

---

## 4. 三大领域端口与核心编排（`packages/core-domains/src/lead/`）

**审查重点**：
- `LeadIngestPort` 事务落盘与 `HandoffBusPort` 彻底解耦，交接异常绝不回滚线索；
- `LeadAgentHandoffExecutorPort` 在 `core-domains` 内声明实现依赖反转，避免与 `@lingshu/agent-runtime` 循环依赖；
- `HandoffBusPort` 路由优先级严格为 **`显式入参 > 归因规则默认员工 > 门店路由配置 > 租户默认路由配置`**，逾额预检最前置，后台无用户上下文通过 `resolveBackgroundTenantContext` 解析，重派成功同步落盘 `card/state_updated`。

```ts
// [设计示意] packages/core-domains/src/lead/ports.ts
import type {
  HandoffId,
  LeadAttributionMode,
  LeadAttributionRuleId,
  LeadHandoffDegradedCode,
  LeadHandoffState,
  LeadId,
  LeadIntentLevel,
  StoreId,
  TenantContext,
  TenantId,
  UserId,
} from '@lingshu/shared';
import type { TenantTx } from '@lingshu/db';

export type LeadHandoffTriggerSource = 'AUTO_CAPTURE' | 'MANUAL_UI' | 'AGENT_TOOL';

export interface IngestLeadInput {
  readonly idempotencyKey: string;
  readonly storeId?: StoreId | null;
  readonly customerName?: string | null;
  readonly phone?: string | null;
  readonly wecomExternalUserId?: string | null;
  readonly externalPlatform?: string | null;
  readonly externalAccountId?: string | null;
  readonly contactNote?: string | null;
  readonly sourceChannel?: string | null;
  readonly pageParam?: string | null;
  readonly qrcodeValue?: string | null;
  readonly secretCode?: string | null;
  readonly sourceObjectType?: string | null;
  readonly sourceObjectId?: string | null;
  readonly sourceObjectName?: string | null;
  readonly sourceEngine?: string | null;
  readonly intentTag?: string | null;
  readonly intentLevel?: LeadIntentLevel;
  readonly promisedOffer?: string | null;
  readonly assigneeUserId?: UserId | null;
  /** CSV_IMPORT 强制 false；外部获客默认 true；手动录入由入参显式决定 */
  readonly autoHandoff?: boolean;
  readonly triggerSource?: LeadHandoffTriggerSource;
  readonly metadata?: Record<string, unknown>;
}

export interface IngestLeadResult {
  readonly leadId: LeadId;
  readonly isMerged: boolean;
  readonly isIdempotentReplay: boolean;
  readonly matchedRuleId: LeadAttributionRuleId | null;
  readonly handoffState: LeadHandoffState;
  readonly handoffId: HandoffId | null;
  readonly degradedCode?: LeadHandoffDegradedCode | null;
  readonly degradedReasonZh?: string | null;
}

export interface DispatchLeadHandoffInput {
  readonly leadId: LeadId;
  readonly targetAgentCode?: string | null;
  readonly triggerSource: LeadHandoffTriggerSource;
  /** 仅工作台总管家对话主动发起（AGENT_TOOL）或卡片重派时传入，用于同步 card/state_updated */
  readonly sourceSessionId?: string | null;
  readonly sourceThreadId?: string | null;
  readonly sourceTurnId?: string | null;
  readonly cardRefId?: string | null;
  readonly idempotencyKey?: string;
}

/** 依赖反转端口：由 apps/api 与 apps/agent-worker 注入 AgentHandoffService 实现，严守单向包依赖 */
export interface LeadAgentHandoffExecutorPort {
  initiateBackgroundOrSessionHandoff(
    ctx: TenantContext,
    input: {
      readonly origin:
        | {
            readonly kind: 'SESSION';
            readonly sourceSessionId: string;
            readonly sourceThreadId: string;
            readonly sourceTurnId: string;
            readonly rootSessionId: string;
          }
        | {
            readonly kind: 'BACKGROUND';
            readonly bizEntityType: 'LEAD';
            readonly bizEntityId: LeadId;
          };
      readonly bizEntityType: 'LEAD';
      readonly bizEntityId: LeadId;
      readonly fromAgentCode: string;
      readonly toAgentCode: string;
      readonly goal: string;
      readonly factsSummary: string;
      readonly expectedDeliverable: string;
      readonly constraints: readonly string[];
      readonly refs: Record<string, unknown>;
      readonly gatePolicy: { readonly runJevGate: false; readonly hitlMode: 'AUTO' };
      readonly sourceCardPolicy: 'NONE';
      readonly idempotencyKey: string;
    },
  ): Promise<{ readonly handoffId: HandoffId }>;
}

export interface DispatchLeadHandoffResult {
  readonly handoffState: LeadHandoffState;
  readonly handoffId: HandoffId | null;
  readonly toAgentCode: string | null;
  readonly toAgentName: string | null;
  readonly degradedCode: LeadHandoffDegradedCode | null;
  readonly degradedReasonZh: string | null;
}

export interface LeadIngestPort {
  ingestLead(ctx: TenantContext, input: IngestLeadInput): Promise<IngestLeadResult>;
  importLeadsCsv(ctx: TenantContext, input: {
    readonly storeId?: StoreId | null;
    readonly csvContent: string;
    readonly idempotencyPrefix: string;
  }): Promise<{
    readonly totalRows: number;
    readonly createdCount: number;
    readonly mergedCount: number;
    readonly failedRows: ReadonlyArray<{ readonly rowNumber: number; readonly reason: string }>;
  }>;
}

export interface HandoffBusPort {
  dispatchLeadHandoff(ctx: TenantContext, input: DispatchLeadHandoffInput): Promise<DispatchLeadHandoffResult>;
  onHandoffSettledInTx(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly handoffId: HandoffId;
      readonly leadId: LeadId;
      readonly toAgentCode: string;
      readonly sourceSessionId?: string | null;
      readonly sourceThreadId?: string | null;
      readonly sourceTurnId?: string | null;
      readonly outcome: 'COMPLETED' | 'FAILED' | 'EXPIRED';
      readonly finalText: string;
      readonly errorCode?: string | null;
    },
  ): Promise<{ readonly icebreakerAdvisory?: unknown }>;
}

export interface LeadAttributionQueryPort {
  queryAttributionSummary(
    ctx: TenantContext,
    query: {
      readonly storeId?: StoreId | null;
      readonly dateFromIso?: string | null;
      readonly dateToIso?: string | null;
      readonly attributionModel: 'FIRST_TOUCH' | 'LAST_TOUCH';
      readonly groupBy: 'sourceChannel' | 'sourceObject' | 'sourceEngine' | 'intentTag' | 'storeId';
    },
  ): Promise<{
    readonly totals: {
      readonly totalCount: number;
      readonly validCount: number;
      readonly qualifiedCount: number;
      readonly wonCount: number;
      readonly pricedWonCount: number;
      readonly totalDealAmountCents: number;
      readonly degradedCount: number;
      readonly validConversionRate: number;
    };
    readonly groups: ReadonlyArray<{
      readonly groupKey: string;
      readonly groupLabel: string;
      readonly totalCount: number;
      readonly validCount: number;
      readonly qualifiedCount: number;
      readonly wonCount: number;
      readonly pricedWonCount: number;
      readonly totalDealAmountCents: number;
      readonly validConversionRate: number;
    }>;
    readonly lostReasons: ReadonlyArray<{ readonly reason: string; readonly label: string; readonly count: number }>;
    readonly invalidReasons: ReadonlyArray<{ readonly reason: string; readonly label: string; readonly count: number }>;
  }>;
}
```

```ts
// [设计示意] HandoffBusPort 核心预检与降级分流伪代码（lead-handoff-bus.service.ts）
async function dispatchLeadHandoff(ctx: TenantContext, input: DispatchLeadHandoffInput): Promise<DispatchLeadHandoffResult> {
  // 1. 读取线索 + 解析路由目标员工（严格优先：显式入参 > 归因规则默认员工 > 门店路由配置 > 租户默认路由配置）
  const { lead, targetAgentCode, targetAgentName } = await resolveLeadAndRoute(ctx, input);
  if (!targetAgentCode) {
    return markDegradedAndNotify(ctx, lead, input.triggerSource, {
      code: 'NO_ROUTE',
      reasonZh: '尚未配置默认承接数字员工，请在「归因与交接设置」中指定。',
    });
  }

  // 2. 后台无用户上下文时，经 resolveBackgroundTenantContext 统一补齐在职操作人（assigneeUserId 优先，回落 tenant_owner）与 entitlements_snapshot
  const execCtx = input.triggerSource === 'AUTO_CAPTURE'
    ? await deps.resolveBackgroundTenantContext(ctx.tenantId, {
        storeId: lead.storeId,
        preferredActorUserId: lead.assigneeUserId,
        traceId: ctx.traceId,
      })
    : ctx;

  // 3. 最前置只读预检：目标员工就绪与套餐准入（零扣费）
  const access = await checkAgentReadyAndCommercialAccess(execCtx, targetAgentCode);
  if (!access.allowed) {
    return markDegradedAndNotify(execCtx, lead, input.triggerSource, {
      code: 'AGENT_UNAVAILABLE',
      reasonZh: `线索已安全入池，目标数字员工${targetAgentName}当前未就绪。`,
      toAgentCode: targetAgentCode,
      toAgentName: targetAgentName,
    });
  }

  // 4. 最前置只读预检：积分余额（严禁未检余额直接建会话/扣费）
  const bal = await deps.creditQueryPort.getAccountSummary(execCtx);
  if (bal.availablePoints < AGENT_DELEGATION_INVARIANTS.MIN_CHILD_ESTIMATE_CREDITS) {
    return markDegradedAndNotify(execCtx, lead, input.triggerSource, {
      code: 'INSUFFICIENT_CREDITS',
      reasonZh: `线索已安全入池，因当前积分不足暂未唤醒${targetAgentName}。`,
      toAgentCode: targetAgentCode,
      toAgentName: targetAgentName,
    });
  }

  // 5. 打包《线索交接单》（严禁明文手机号）并经反转端口调用 960 通用交接底座（跳过 JEV / 跳过 HITL / 不发 handoff_receipt 防双卡）
  const packet = buildLeadHandoffPacket({ lead, hasOutboundConnector: await hasActiveWecomConnector(execCtx) });
  const origin =
    input.sourceSessionId && input.sourceThreadId && input.sourceTurnId
      ? {
          kind: 'SESSION' as const,
          sourceSessionId: input.sourceSessionId,
          sourceThreadId: input.sourceThreadId,
          sourceTurnId: input.sourceTurnId,
          rootSessionId: input.sourceSessionId,
        }
      : { kind: 'BACKGROUND' as const, bizEntityType: 'LEAD' as const, bizEntityId: lead.id };

  try {
    const res = await deps.handoffExecutor.initiateBackgroundOrSessionHandoff(execCtx, {
      origin,
      bizEntityType: 'LEAD',
      bizEntityId: lead.id,
      fromAgentCode: input.triggerSource === 'AGENT_TOOL' ? 'orchestrator' : 'lead_capture_bus',
      toAgentCode: targetAgentCode,
      ...packet,
      gatePolicy: { runJevGate: false, hitlMode: 'AUTO' },
      sourceCardPolicy: 'NONE',
      idempotencyKey: input.idempotencyKey ?? `ld_hnd:${lead.id}:${Date.now()}`,
    });
    // 落盘 leads.handoff_state = 'DISPATCHED' + lead_activities + 清除降级播报去重键；
    // 若来自工作台卡片重派（带 sourceSessionId + cardRefId），同事务写 card/state_updated 并发 SSE
    await recordHandoffDispatchedAndSyncCard(execCtx, {
      leadId: lead.id,
      handoffId: res.handoffId,
      toAgentCode: targetAgentCode,
      toAgentName: targetAgentName,
      sourceSessionId: input.sourceSessionId,
      cardRefId: input.cardRefId,
    });
    return { handoffState: 'DISPATCHED', handoffId: res.handoffId, toAgentCode: targetAgentCode, toAgentName: targetAgentName, degradedCode: null, degradedReasonZh: null };
  } catch {
    // 任何下游异常兜底降级，绝不向上抛错回滚线索；AUTO_CAPTURE 降级播报走 Redis 24h 去重键 ls:{tenantId}:lead:degraded_alert:{leadId}:{code}
    return markDegradedAndNotify(execCtx, lead, input.triggerSource, {
      code: 'HANDOFF_FAILED',
      reasonZh: `线索已安全入池，唤醒${targetAgentName}时发生临时异常，请稍后一键重试。`,
      toAgentCode: targetAgentCode,
      toAgentName: targetAgentName,
    });
  }
}
```

---

## 5. 960 通用交接底座升级、`listVisible` 白名单与 `TurnSettlementHook` 统一解耦

**审查重点**：
- `agent-session.repo.ts` 的 `listVisible` 升级为白名单 `eq(spawnSource, 'USER_CHAT')`，一次性隔离全部后台会话（`SCHEDULED_JOB` / `HANDOFF` / `HEADLESS_API` / `SUBAGENT`）；
- `turn-poller.ts` 移除对 946 `proactiveRoutineExecutor` 与 960 `handoffRow` 的硬编码耦合，统一改为遍历 `settlementHooks`；同一套 `'LEAD'` 处理器复用到 `job-worker` 24h `EXPIRED` 扫表，彻底根治状态撕裂。

```ts
// [设计示意] packages/db/src/repositories/agent-session.repo.ts（局部 diff）
-   if (filter.includeScheduledJobs !== true) {
-     conditions.push(ne(agentSessions.spawnSource, 'SCHEDULED_JOB'));
-   }
+   // 白名单准入：工作台左侧日常会话栏默认仅展示 USER_CHAT，永久隔离定时托管/跨员工交接/无头后台会话（954/946/944）
+   if (filter.includeBackgroundSessions !== true) {
+     conditions.push(eq(agentSessions.spawnSource, 'USER_CHAT'));
+   }
```

```ts
// [设计示意] apps/agent-worker/src/settlement-hooks.ts & turn-poller.ts
export interface TurnSettlementContext {
  readonly tenantId: TenantId;
  readonly sessionId: SessionId;
  readonly threadId: AgentThreadId;
  readonly turnId: AgentTurnId;
  readonly runId: AgentRunId;
  readonly targetTurnStatus: 'COMPLETED' | 'FAILED' | 'CANCELLED';
  readonly finalText: string;
  readonly consumedCredits: number;
  readonly errorCode?: string | null;
  readonly executionOptions: Record<string, unknown>;
}

export interface TurnSettlementHook {
  readonly name: string;
  onTurnSettledInTx(tx: TenantTx, ctx: TurnSettlementContext): Promise<void>;
}

// turn-poller.ts（isTerminal 分支内）：不再硬编码 946/960/944 具体业务，仅执行注册钩子
for (const hook of deps.settlementHooks ?? []) {
  await hook.onTurnSettledInTx(tx, settlementCtx);
}

// apps/agent-worker/src/worker-app.ts 装配：
// 1. createProactiveRoutineSettlementHook(proactiveRoutineExecutor)  // 946 原逻辑无损迁移
// 2. createHandoffSettlementHook({ LEAD: leadHandoffBus.onHandoffSettledInTx }) // 960 + 944 + 未来 Wave 4
//    -> 推进 agent_handoffs 终态 + 回写 leads.handoff_state/activities + 若 sourceSessionId 非空则落盘 card/state_updated
//
// apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts：
// markExpiredPlatform 成功后，若 h.bizEntityType === 'LEAD' && h.bizEntityId，复用同一 LEAD 处理器同步降级 leads.handoff_state = 'DEGRADED'
```

---

## 6. 工作台 `lead_handoff` 卡片与 `DIRECT_API` 契约

**审查重点**：
- 严格遵循 `a2ui-patterns.md §5`：白底 + `1px outline`、`LiquidSurfaceFrame` 唯一底部操作栏 `footerActions`、所有交互经 `LiquidActionButton` 收口在 `INSPECT_NAV` / `DIRECT_API` / `LOCAL_UI` 内；
- 严禁在 `packages/ui/src/ai/` 中直接 `fetch` 或渲染 `Drawer`（门禁 U7/U8）。

```tsx
// [设计示意] packages/ui/src/ai/lead-handoff-card.tsx（核心渲染、动作收口与 card/state_updated 回放）
export interface LeadHandoffCardProps {
  /** 稳定卡片锚点（如 lead_handoff:${leadId}:${surfaceId}），降级无 handoffId 时仍可被 card/state_updated 精准更新 */
  readonly cardRefId?: string;
  readonly handoffId: string | null;
  readonly leadId: string;
  readonly customerName: string;
  readonly sourceChannelName?: string;
  readonly intentTag?: string;
  readonly fromAgentName: string;
  readonly toAgentName: string;
  readonly status: 'DISPATCHED' | 'ACCEPTED' | 'COMPLETED' | 'DEGRADED';
  readonly summary: string;
  readonly degradedReasonZh?: string | null;
  readonly canRetry?: boolean;
  readonly readonlyMode?: boolean;
}

// 底部唯一操作栏（严格收口于 5 类 LiquidActionKind）：
// - 降级态且 canRetry=true：
//   1. 主动作 DIRECT_API: { kind: 'DIRECT_API', handlerKey: 'lead.retry_handoff', payload: { leadId, handoffId, cardRefId } }（「重试交接」，控制器自动附带当前 sourceSessionId，后端重派成功后落盘 card/state_updated 永久收敛，刷新不复活按钮）
//   2. 次动作 INSPECT_NAV: { kind: 'INSPECT_NAV', target: { routePath: `/crm?leadId=${leadId}` } }（「前往线索中心」）
// - 正常态（DISPATCHED / ACCEPTED / COMPLETED）：
//   1. 次动作 INSPECT_NAV: { kind: 'INSPECT_NAV', target: { modalKind: 'handoff_detail', refId: handoffId } }（「查看交接详情」，居中 Modal）
//   2. 次动作 INSPECT_NAV: { kind: 'INSPECT_NAV', target: { routePath: `/crm?leadId=${leadId}` } }（「前往线索中心」）
```
