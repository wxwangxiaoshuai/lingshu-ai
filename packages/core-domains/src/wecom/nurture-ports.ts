import type {
  AgentTurnId,
  AssetId,
  HitlApprovalId,
  SessionId,
  StorageProviderCode,
  StoreId,
  TenantContext,
  TenantId,
  WecomConnectionId,
  WecomFeedbackKind,
  WecomFeedbackTarget,
  WecomMomentsRhythm,
  WecomWakeupGroupSummary,
} from '@lingshu/shared';
import type { TenantTx } from '@lingshu/db';
import type {
  WecomAggregatedBillingRef,
  WecomDecryptedCredentials,
  WecomModelUsageResult,
} from './ports.js';

/** 企微官方图文附件 */
export interface WecomImageAttachment {
  readonly msgtype: 'image';
  readonly image: { readonly media_id: string };
}

/** 存量外部联系人单条拉取结果 */
export interface WecomBatchExternalContactItem {
  readonly externalUserId: string;
  readonly unionid: string | null;
  readonly nickname: string;
  readonly avatarUrl: string | null;
  readonly followWecomUserId: string;
  readonly corpTagIds: readonly string[];
  readonly createTimeSec?: number;
}

/** 企微官方企业群发员工确认状态 */
export interface WecomGroupmsgTaskItem {
  readonly wecomUserId: string;
  /** 0=未发送, 2=已发送 */
  readonly status: 0 | 2;
  readonly sendTime?: number;
}

/** 企微官方企业群发逐客送达回执 */
export interface WecomGroupmsgSendResultItem {
  readonly externalUserId: string;
  /** 0=未发送, 1=已发送, 2=非好友失败, 3=客户已达月/日接收上限 */
  readonly status: 0 | 1 | 2 | 3;
  readonly sendTime?: number;
}

/** 企微官方朋友圈异步任务查询结果 */
export interface WecomMomentTaskResult {
  /** 1=开始创建, 2=创建中, 3=创建完成 */
  readonly status: 1 | 2 | 3;
  readonly momentId?: string;
}

/** 企微官方朋友圈发表回执 */
export interface WecomMomentSendResultItem {
  readonly wecomUserId: string;
  /** 0=未发表, 1=已发表 */
  readonly publishStatus: 0 | 1;
  readonly visibleCustomerCount?: number;
}

/** 928 新增 7 个企微官方合规 API（由 WecomGatewayPort 继承） */
export interface WecomGatewayNurturePort {
  batchGetExternalContactsByUser(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: { readonly userIds: readonly string[]; readonly cursor?: string; readonly limit?: number },
  ): Promise<{ readonly items: readonly WecomBatchExternalContactItem[]; readonly nextCursor?: string }>;

  addMsgTemplate(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: {
      readonly senderWecomUserId: string;
      readonly externalUserIds: readonly string[];
      readonly text: string;
      readonly attachments?: readonly WecomImageAttachment[];
    },
  ): Promise<{ readonly msgId: string; readonly failList?: readonly string[] }>;

  getGroupmsgTask(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: { readonly msgid: string; readonly cursor?: string; readonly limit?: number },
  ): Promise<{ readonly taskList: readonly WecomGroupmsgTaskItem[]; readonly nextCursor?: string }>;

  getGroupmsgSendResult(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: { readonly msgid: string; readonly userId: string; readonly cursor?: string; readonly limit?: number },
  ): Promise<{ readonly sendList: readonly WecomGroupmsgSendResultItem[]; readonly nextCursor?: string }>;

  addMomentTask(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: {
      readonly text: string;
      readonly attachments?: readonly WecomImageAttachment[];
      readonly visibleRange: { readonly senderUserIds: readonly string[]; readonly externalTagIds?: readonly string[] };
    },
  ): Promise<{ readonly jobId: string }>;

  getMomentTaskResult(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: { readonly jobId: string },
  ): Promise<WecomMomentTaskResult>;

  getMomentSendResult(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: { readonly momentId: string; readonly userId?: string; readonly cursor?: string; readonly limit?: number },
  ): Promise<{ readonly sendList: readonly WecomMomentSendResultItem[]; readonly nextCursor?: string }>;
}

/** 928 窄 Port：976 知识库一键反哺（避免 core-domains 反向依赖 @lingshu/kb，P0-06 / P1-R8） */
export interface WecomKbFeedbackPort {
  submitQaBatch(
    ctx: TenantContext,
    input: {
      readonly storeId?: StoreId;
      readonly items: ReadonlyArray<{ readonly question: string; readonly answer: string }>;
      readonly sourceChannel: 'wecom_feedback';
    },
  ): Promise<{ readonly id: string }>;
}

/** 928 窄 Port：932 下发前实时合规复核解析结果（P0-05 / P1-4J / P2-5A） */
export interface WecomResolvedDispatchAsset {
  readonly assetId: AssetId;
  readonly providerCode: StorageProviderCode;
  readonly storageKey: string;
  readonly mimeType: string;
  readonly fileSize: number;
}

/** 928 窄 Port：/scrm 与 /workbench HITL 审批双向同步（P0-5A，零倒依赖） */
export interface WecomHitlSyncAfterCommit {
  readonly sessionId: SessionId;
  readonly committedSeq: number | null;
  readonly wakeTurnId: AgentTurnId | null;
}

export type WecomHitlSyncTxResult =
  | { readonly outcome: 'TRANSITIONED'; readonly afterCommit: WecomHitlSyncAfterCommit }
  | { readonly outcome: 'IDEMPOTENT_REPLAY'; readonly afterCommit: null }
  | { readonly outcome: 'CONFLICT_TERMINAL'; readonly latestStatus: string };

export interface WecomHitlSyncPort {
  syncScrmDecisionInTx(
    tx: TenantTx,
    ctx: TenantContext,
    input: {
      readonly approvalId: HitlApprovalId;
      readonly cardKind: 'wecom_wakeup_confirm' | 'wecom_moments_confirm' | 'wecom_group_broadcast_confirm';
      readonly decision: 'APPROVED' | 'REJECTED';
      readonly reason: string | null;
      readonly decisionIdempotencyKey: string;
      readonly decidedAt: Date;
    },
  ): Promise<WecomHitlSyncTxResult>;

  publishAfterCommit(ctx: TenantContext, afterCommit: WecomHitlSyncAfterCommit): Promise<void>;
}

/** 928 新增 4 类 LLM 生成方法（统一使用 WecomAggregatedBillingRef 与 maxOutputTokens，P1-R7 / P1-4H） */
export interface WecomModelNurturePort {
  draftWakeupGroups?(
    ctx: TenantContext,
    input: {
      readonly storeName: string;
      readonly buckets: ReadonlyArray<{ readonly groupKey: string; readonly label: string; readonly reasonBasis: string; readonly customerCount: number }>;
      readonly maxOutputTokens: number;
      readonly billingContext: WecomAggregatedBillingRef;
    },
  ): Promise<{ readonly groups: readonly Pick<WecomWakeupGroupSummary, 'groupKey' | 'label' | 'reasonBasis' | 'text'>[]; readonly usage: WecomModelUsageResult }>;

  draftMomentsPosts?(
    ctx: TenantContext,
    input: {
      readonly storeName: string;
      readonly items: ReadonlyArray<{ readonly scheduledDate: string; readonly rhythm: WecomMomentsRhythm }>;
      readonly hooks: readonly string[];
      readonly maxOutputTokens: number;
      readonly billingContext: WecomAggregatedBillingRef;
    },
  ): Promise<{ readonly posts: readonly { readonly scheduledDate: string; readonly rhythm: WecomMomentsRhythm; readonly contentText: string }[]; readonly usage: WecomModelUsageResult }>;

  clusterFeedbackInsights?(
    ctx: TenantContext,
    input: {
      readonly samples: ReadonlyArray<{ readonly kind: WecomFeedbackKind; readonly text: string; readonly storeId: StoreId | null }>;
      readonly maxOutputTokens: number;
      readonly billingContext: WecomAggregatedBillingRef;
    },
  ): Promise<{
    readonly clusters: ReadonlyArray<{
      readonly kind: WecomFeedbackKind;
      readonly title: string;
      readonly hitCount: number;
      readonly sampleQuotes: readonly string[];
      readonly suggestedTarget: WecomFeedbackTarget;
      readonly suggestedTitle: string;
      readonly suggestedContent: string;
    }>;
    readonly usage: WecomModelUsageResult;
  }>;

  draftWelcomeMemory?(
    ctx: TenantContext,
    input: {
      readonly customerNickname: string;
      readonly intentSummary: string;
      readonly recentMessages: readonly string[];
      readonly maxOutputTokens: number;
      readonly billingContext: WecomAggregatedBillingRef;
    },
  ): Promise<{ readonly text: string; readonly usage: WecomModelUsageResult }>;

  generateSidebarReply?(
    ctx: TenantContext,
    input: {
      readonly mode: 'SINGLE' | 'GROUP';
      readonly customerContext: string;
      readonly customerMessage: string;
      readonly capsuleHint?: string;
      readonly kbSnippets: readonly string[];
      readonly billingContext: WecomAggregatedBillingRef;
    },
  ): Promise<{
    readonly candidates: ReadonlyArray<{ readonly styleLabel: string; readonly text: string }>;
    readonly usage: WecomModelUsageResult;
  }>;

  polishSidebarDraft?(
    ctx: TenantContext,
    input: {
      readonly draftText: string;
      readonly customerContext: string;
      readonly billingContext: WecomAggregatedBillingRef;
    },
  ): Promise<{
    readonly candidates: ReadonlyArray<{ readonly styleLabel: string; readonly text: string }>;
    readonly usage: WecomModelUsageResult;
  }>;

  extractSidebarNote?(
    ctx: TenantContext,
    input: {
      readonly rawText: string;
      readonly candidateTags: ReadonlyArray<{ readonly tagId: string; readonly tagName: string }>;
      readonly billingContext: WecomAggregatedBillingRef;
    },
  ): Promise<{
    readonly cleanedSummary: string;
    readonly suggestedIntentLevel?: 'A' | 'B' | 'C';
    readonly suggestedFollowUpHours?: number | null;
    readonly suggestedTagIds: readonly string[];
    readonly usage: WecomModelUsageResult;
  }>;

  draftGroupWelcomeAndBroadcast?(
    ctx: TenantContext,
    input: {
      readonly kind: 'WELCOME' | 'BROADCAST';
      readonly storeName: string;
      readonly topicHint: string;
      readonly billingContext: WecomAggregatedBillingRef;
    },
  ): Promise<{
    readonly title: string;
    readonly contentText: string;
    readonly usage: WecomModelUsageResult;
  }>;

  generateComplaintFirstAid?(
    ctx: TenantContext,
    input: {
      readonly scene: 'REFUND_DEMAND' | 'THREAT_12315' | 'QUALITY_DOUBT' | 'SUSPECTED_FRAUD';
      readonly customerMessage: string;
      readonly customerContext: string;
      readonly policySnippets: readonly string[];
      readonly billingContext: WecomAggregatedBillingRef;
      readonly signal?: AbortSignal;
    },
  ): Promise<{
    readonly forbiddenPhrases: readonly string[];
    readonly safeScripts: ReadonlyArray<{ readonly styleLabel: string; readonly text: string }>;
    readonly evidenceTips: readonly string[];
    readonly usage: WecomModelUsageResult;
  }>;
}
