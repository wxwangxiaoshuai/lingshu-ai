import type {
  HandoffId,
  LeadAttributionRuleId,
  LeadAttributionSummaryDto,
  LeadHandoffDegradedCode,
  LeadHandoffState,
  LeadId,
  LeadImportConfirmRow,
  LeadIntentLevel,
  LeadInvalidReason,
  LeadLostReason,
  LeadSourceChannelCode,
  LeadStatus,
  StoreId,
  TenantContext,
  TenantId,
  TraceId,
  UserId,
} from '@lingshu/shared';
import type { TenantTx } from '@lingshu/db';

export type LeadHandoffTriggerSource = 'AUTO_CAPTURE' | 'MANUAL_UI' | 'AGENT_TOOL';

export interface LeadSourceChannelSpec {
  readonly code: string;
  readonly label: string;
}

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
  /** 可选：新建线索初始状态（默认 NEW；同行评论复制/回复顺手入池时传 CONTACTING） */
  readonly initialStatus?: 'NEW' | 'CONTACTING';
  readonly triggerSource?: LeadHandoffTriggerSource;
  /** 可选：事件原发生时间（供迟到回流事件按原触达时间入库重算末次归因） */
  readonly touchedAt?: Date;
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

export interface ImportLeadsCsvInput {
  readonly storeId?: StoreId | null;
  readonly csvContent: string;
  readonly idempotencyPrefix: string;
}

export interface ImportLeadsStructuredInput {
  readonly storeId?: StoreId | null;
  readonly rows: readonly LeadImportConfirmRow[];
  readonly idempotencyPrefix: string;
}

export interface ImportLeadsCsvResult {
  readonly totalRows: number;
  readonly createdCount: number;
  readonly mergedCount: number;
  readonly failedRows: ReadonlyArray<{ readonly rowNumber: number; readonly reason: string }>;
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
  /** 可选：调用方补充的交接备注，注入目标数字员工任务上下文 */
  readonly note?: string;
}

export interface DispatchLeadHandoffResult {
  readonly handoffState: LeadHandoffState;
  readonly handoffId: HandoffId | null;
  readonly toAgentCode: string | null;
  readonly toAgentName: string | null;
  readonly degradedCode: LeadHandoffDegradedCode | null;
  readonly degradedReasonZh: string | null;
}

export interface LeadHandoffSettledInput {
  readonly handoffId: HandoffId;
  readonly leadId: LeadId;
  readonly toAgentCode: string;
  readonly toAgentName?: string | null;
  readonly sourceSessionId?: string | null;
  readonly sourceThreadId?: string | null;
  readonly sourceTurnId?: string | null;
  readonly outcome: 'COMPLETED' | 'FAILED' | 'EXPIRED';
  readonly finalText: string;
  readonly errorCode?: string | null;
}

export interface LeadHandoffSettledResult {
  readonly handoffState: LeadHandoffState;
  readonly icebreakerAdvisory?: unknown;
  readonly cardStateSeq?: number | null;
}

/** 923 批量加密防撞单窄端口：在 944 域内用租户加盐 HMAC phoneHash 与店名批量查重，不扫全表不解密 */
export interface LeadDedupeMatchResult {
  readonly matchedNormalizedPhones: ReadonlySet<string>;
  readonly matchedNormalizedNames: ReadonlySet<string>;
}

export interface LeadDedupePort {
  findExistingMatches(
    ctx: TenantContext,
    input: {
      readonly phones: readonly string[];
      readonly normalizedCustomerNames: readonly string[];
    },
  ): Promise<LeadDedupeMatchResult>;
}

/**
 * 依赖反转端口：声明在 @lingshu/core-domains，由 apps/api 与 apps/agent-worker 注入
 * AgentHandoffService 实现，严守单向包依赖（core-domains 绝不反向依赖 agent-runtime）
 */
export interface LeadAgentHandoffExecutorPort {
  initiateBackgroundOrSessionHandoff(
    ctx: TenantContext,
    input: {
      readonly origin:
        | {
            readonly kind: 'SESSION';
            readonly sourceSessionId: string;
            readonly sourceThreadId: string;
            readonly sourceTurnId: string | null;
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

export interface IngestLeadsBatchItem {
  readonly idempotencyKey: string;
  readonly storeId: StoreId;
  readonly customerName: string;
  readonly wecomExternalUserId: string;
  readonly sourceChannel: string;
  readonly intentTag?: string | null;
  readonly touchedAt?: Date;
}

export interface IngestLeadsBatchResult {
  readonly createdCount: number;
  readonly mergedCount: number;
  readonly leadIdByExternalUserId: ReadonlyMap<string, LeadId>;
}

export interface AppendTouchpointToLeadInput {
  readonly leadId: LeadId;
  readonly idempotencyKey: string;
  readonly sourceChannel: 'SOCIAL_COMMENT';
  readonly attributionMode: 'SOFT';
  readonly sourceObjectType?: string | null;
  readonly sourceObjectId?: string | null;
  readonly sourceObjectName?: string | null;
  readonly intentTag?: string | null;
  readonly touchedAt?: Date;
  readonly metadata?: Record<string, unknown>;
}

export interface LeadIngestPort {
  ingestLead(ctx: TenantContext, input: IngestLeadInput): Promise<IngestLeadResult>;
  /** 批量入池（928 存量外部联系人同步专用：单页 <=100 一次性 IN 查重+批量写，autoHandoff=false，P1-4J） */
  ingestLeadsBatch?(ctx: TenantContext, items: readonly IngestLeadsBatchItem[]): Promise<IngestLeadsBatchResult>;
  /** 924 软归因合并专用：事务内向既有线索幂等追加 SOCIAL_COMMENT 软归因触点（严禁跨域直写 lead_touchpoints） */
  appendTouchpointToLead?(
    tx: TenantTx,
    tenantId: TenantId,
    input: AppendTouchpointToLeadInput,
  ): Promise<{ readonly isIdempotentReplay: boolean; readonly touchpointId: string }>;
  importLeadsCsv(ctx: TenantContext, input: ImportLeadsCsvInput): Promise<ImportLeadsCsvResult>;
  importLeadsStructured?(
    ctx: TenantContext,
    input: ImportLeadsStructuredInput,
  ): Promise<ImportLeadsCsvResult>;
  registerSourceChannel(spec: LeadSourceChannelSpec): void;
}

export interface HandoffBusPort {
  dispatchLeadHandoff(ctx: TenantContext, input: DispatchLeadHandoffInput): Promise<DispatchLeadHandoffResult>;
  onHandoffSettledInTx(
    tx: TenantTx,
    tenantId: TenantId,
    input: LeadHandoffSettledInput,
  ): Promise<LeadHandoffSettledResult>;
}

export interface LeadAttributionQueryInput {
  readonly storeId?: StoreId | null;
  readonly dateFromIso?: string | null;
  readonly dateToIso?: string | null;
  readonly attributionModel: 'FIRST_TOUCH' | 'LAST_TOUCH';
  readonly groupBy: 'sourceChannel' | 'sourceObject' | 'sourceEngine' | 'intentTag' | 'storeId';
  /** 可选来源渠道过滤（按 attributionModel 动态匹配 firstTouchChannel / lastTouchChannel） */
  readonly sourceChannels?: readonly LeadSourceChannelCode[];
}

export interface ViralAttributionSummary {
  readonly sourceObjectId: string;
  readonly leadCount: number;
  readonly qualifiedCount: number;
  readonly intentACount: number;
  readonly wonDealCount: number;
  readonly wonAmountCents: number | null;
  readonly historyIncomplete: boolean;
}

export interface LeadAttributionQueryPort {
  queryAttributionSummary(
    ctx: TenantContext,
    query: LeadAttributionQueryInput,
  ): Promise<LeadAttributionSummaryDto>;
  queryViralAttributionMetrics(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly storeId?: StoreId | null;
      readonly sourceObjectIds: readonly string[];
      readonly publishedWindows?: ReadonlyArray<{
        readonly sourceObjectId: string;
        readonly publishedAt: Date;
      }>;
    },
  ): Promise<Map<string, ViralAttributionSummary>>;
}

export type SoftAttributionSourceChannel =
  | 'GEO_PAGE'
  | 'GEO_CONTENT'
  | 'VIRAL_CONTENT'
  | 'WECOM_PRIVATE';

/** GEO/内容/追爆/企微私域模块跨领域同步 944 归因规则端口，严禁跨域直写 lead_attribution_rules 表 */
export interface LeadAttributionRuleSyncPort {
  upsertSoftAttributionRule(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly storeId?: StoreId | null;
      readonly sourceChannel: SoftAttributionSourceChannel;
      readonly sourceObjectId: string;
      readonly sourceObjectName?: string | null;
      readonly keywordCode?: string;
      readonly wecomStateTag?: string;
      readonly pageParamToken?: string;
      readonly intentTag?: string;
      /** 仅在显式提供时覆盖 944 default_promised_offer（null 表示清空，undefined 表示保持不变） */
      readonly promisedOffer?: string | null;
      readonly actorUserId?: UserId;
    },
  ): Promise<void>;
  disableSoftAttributionRule(tx: TenantTx, tenantId: TenantId, sourceObjectId: string): Promise<void>;
}

export interface EnrichLeadFromAgentInput {
  readonly leadId: LeadId;
  readonly intentLevel?: LeadIntentLevel;
  readonly intentTag?: string | null;
  readonly nextFollowUpAt?: Date | null;
  readonly summaryNote?: string;
}

export interface EnrichLeadFromAgentResult {
  readonly updated: boolean;
  readonly skippedReason?: 'NOT_FOUND' | 'TERMINAL_STATUS' | 'NO_EFFECTIVE_CHANGE';
  readonly effectiveIntentLevel?: LeadIntentLevel;
}

/** 944 线索无感意向回写端口（严禁跨域直查/直写 leads 表） */
export interface LeadEnrichmentPort {
  enrichLeadFromAgent(
    ctx: TenantContext,
    input: EnrichLeadFromAgentInput,
  ): Promise<EnrichLeadFromAgentResult>;
}

/** 线索末次归因对象因迟到事件发生迁移时发出的领域事件（驱动 931 重算冲正旧/新作品） */
export interface LeadAttributionChangedEvent {
  readonly tenantId: TenantId;
  readonly storeId: StoreId;
  readonly leadId: LeadId;
  readonly affectedSourceObjectIds: readonly string[];
  readonly occurredAtIso: string;
}

/** 内部领域事件载荷定义（只读广播，供未来新飞轮订阅） */
export interface LeadCapturedEvent {
  readonly tenantId: TenantId;
  readonly storeId: StoreId;
  readonly leadId: LeadId;
  readonly isMerged: boolean;
  readonly isReactivated: boolean;
  readonly sourceChannel: string;
  readonly intentLevel: LeadIntentLevel;
  readonly autoHandoff: boolean;
  readonly triggerSource: LeadHandoffTriggerSource;
  readonly traceId: TraceId;
}

export interface LeadStatusChangedEvent {
  readonly tenantId: TenantId;
  readonly storeId: StoreId;
  readonly leadId: LeadId;
  readonly fromStatus: LeadStatus;
  readonly toStatus: LeadStatus;
  readonly isConverted: boolean;
  readonly dealAmountDeltaCents: number | null;
  readonly totalDealAmountCents: number | null;
  readonly lostReason: LeadLostReason | null;
  readonly invalidReason: LeadInvalidReason | null;
  readonly firstTouch: {
    readonly channel: string;
    readonly objectType: string | null;
    readonly objectId: string | null;
    readonly engine: string | null;
  };
  readonly lastTouch: {
    readonly channel: string;
    readonly objectType: string | null;
    readonly objectId: string | null;
    readonly engine: string | null;
  };
  readonly occurredAtIso: string;
}
