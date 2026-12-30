import type {
  AssetId,
  HoldId,
  StorageProviderCode,
  StoreId,
  TenantContext,
  TenantId,
  WecomConnectionId,
  WecomProbeResult,
} from '@lingshu/shared';
import type {
  WecomGatewayNurturePort,
  WecomModelNurturePort,
  WecomResolvedDispatchAsset,
} from './nurture-ports.js';

export * from './nurture-ports.js';

/** 企微解密后的连接凭证 */
export interface WecomDecryptedCredentials {
  readonly corpId: string;
  readonly agentId: number;
  readonly corpSecret: string;
  readonly kfSecret?: string;
  readonly callbackToken: string;
  readonly encodingAesKey: string;
}

export interface WecomKfSyncedMessage {
  readonly msgId: string;
  readonly openKfId: string;
  readonly externalUserId: string;
  readonly sendTime: number;
  /** 3=客户消息, 4=系统事件(enter_session), 5=接待人员原生回复 */
  readonly origin: 3 | 4 | 5;
  readonly servicerUserId?: string;
  readonly msgType: string;
  readonly textContent?: string;
  readonly mediaId?: string;
  readonly eventType?: string;
  readonly scene?: string;
  readonly sceneParam?: string;
  readonly welcomeCode?: string;
}

export interface WecomSyncKfMessagesResult {
  readonly nextCursor: string;
  readonly hasMore: 0 | 1;
  readonly msgList: readonly WecomKfSyncedMessage[];
}

export interface WecomKfCustomerInfo {
  readonly externalUserId: string;
  readonly nickname: string;
  readonly avatar?: string;
  readonly unionid?: string;
}

export interface WecomCorpTagGroupDto {
  readonly groupId: string;
  readonly groupName: string;
  readonly tags: ReadonlyArray<{ readonly id: string; readonly name: string; readonly deleted?: boolean }>;
}

export interface WecomExternalContactFollowUser {
  readonly wecomUserId: string;
  readonly tagIds: readonly string[];
}

/** 企微官方 OpenAPI 网关端口（prod / mock 严格隔离，严禁在领域层直调 HTTP） */
export interface WecomGatewayPort extends Partial<WecomGatewayNurturePort> {
  probePermissions(creds: WecomDecryptedCredentials): Promise<WecomProbeResult>;

  invalidateAccessToken(tenantId: TenantId, connectionId: WecomConnectionId): Promise<void>;

  listKfAccounts(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
  ): Promise<ReadonlyArray<{ readonly openKfId: string; readonly name: string; readonly avatar?: string }>>;

  listMembers(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
  ): Promise<ReadonlyArray<{ readonly wecomUserId: string; readonly name: string; readonly departmentIds: number[] }>>;

  listCorpTags(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
  ): Promise<readonly WecomCorpTagGroupDto[]>;

  syncKfMessages(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: { readonly openKfId: string; readonly cursor?: string; readonly token?: string; readonly limit?: number },
  ): Promise<WecomSyncKfMessagesResult>;

  sendKfMessage(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: {
      readonly openKfId: string;
      readonly toExternalUserId: string;
      readonly msgType: 'text' | 'image';
      readonly content?: string;
      readonly mediaId?: string;
      readonly msgId?: string;
    },
  ): Promise<{ readonly msgId: string }>;

  transKfServiceState(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: {
      readonly openKfId: string;
      readonly externalUserId: string;
      /** 1=由智能助手接待, 2=待接入池排队, 3=由人工接待 */
      readonly targetState: 1 | 2 | 3;
      readonly servicerUserId?: string;
      readonly timeoutMs?: number;
    },
  ): Promise<{ readonly officialState: 0 | 1 | 2 | 3 | 4 }>;

  batchGetKfCustomers(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    externalUserIds: readonly string[],
  ): Promise<readonly WecomKfCustomerInfo[]>;

  createContactWay(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: { readonly state: string; readonly userIds: readonly string[]; readonly remark?: string },
  ): Promise<{ readonly configId: string; readonly qrCodeUrl: string }>;

  createKfContactWay(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: { readonly openKfId: string; readonly scene: string },
  ): Promise<{ readonly url: string }>;

  sendWelcomeMsg(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: { readonly welcomeCode: string; readonly text: string },
  ): Promise<void>;

  getExternalContactDetail(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    externalUserId: string,
    opts?: { readonly signal?: AbortSignal },
  ): Promise<{
    readonly externalUserId: string;
    readonly nickname: string;
    readonly avatar?: string;
    readonly unionid?: string;
    readonly followUsers: readonly WecomExternalContactFollowUser[];
  }>;

  markExternalContactTag(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: {
      readonly wecomUserId: string;
      readonly externalUserId: string;
      readonly addTagIds: readonly string[];
      readonly removeTagIds?: readonly string[];
    },
  ): Promise<void>;

  sendAppMessage(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: { readonly toWecomUserId: string; readonly content: string },
  ): Promise<void>;

  downloadMedia(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: { readonly mediaId: string; readonly maxBytes: number },
  ): Promise<{ readonly buffer: Buffer; readonly contentType: string }>;

  uploadTempMedia(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: { readonly type: 'image' | 'video'; readonly buffer: Buffer; readonly filename: string; readonly tokenScope?: 'kf' | 'app' },
  ): Promise<{ readonly mediaId: string }>;

  // --- Feature 927：企微侧边栏与客户群 13 个官方合规扩展 API ---

  getOAuthUserInfo?(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    code: string,
  ): Promise<{ readonly wecomUserId: string }>;

  getJsApiTickets?(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    forceRefresh?: boolean,
  ): Promise<{ readonly corpTicket: string; readonly agentTicket: string }>;

  listDepartments?(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
  ): Promise<ReadonlyArray<{ readonly id: number; readonly name: string; readonly parentId: number }>>;

  sendAppTemplateCard?(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: {
      readonly toWecomUserId: string;
      readonly mainTitle: string;
      readonly subTitle?: string;
      readonly desc?: string;
      readonly cardActionUrl: string;
    },
  ): Promise<void>;

  createGroupJoinWay?(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: {
      readonly chatIdList: readonly string[];
      readonly autoCreateRoom: boolean;
      readonly roomBaseName?: string;
      readonly roomBaseId?: number;
      readonly state?: string;
      readonly remark?: string;
    },
  ): Promise<{ readonly configId: string; readonly qrCodeUrl: string }>;

  updateGroupJoinWay?(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: {
      readonly configId: string;
      readonly chatIdList: readonly string[];
      readonly autoCreateRoom: boolean;
      readonly roomBaseName?: string;
      readonly roomBaseId?: number;
      readonly state?: string;
    },
  ): Promise<void>;

  listGroupChats?(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input?: { readonly cursor?: string; readonly limit?: number },
  ): Promise<{
    readonly items: ReadonlyArray<{ readonly chatId: string; readonly status: number }>;
    readonly nextCursor?: string;
  }>;

  getGroupChatDetail?(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    chatId: string,
  ): Promise<{
    readonly chatId: string;
    readonly name: string;
    readonly owner: string;
    readonly status: number;
    readonly members: ReadonlyArray<{
      readonly userId: string;
      readonly type: 1 | 2;
      readonly unionid?: string;
      readonly name?: string;
      readonly joinTime: number;
      readonly joinScene?: number;
      readonly state?: string;
    }>;
  }>;

  upsertGroupWelcomeTemplate?(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: {
      readonly templateId?: string | null;
      readonly text: string;
      readonly imageMediaId?: string;
      readonly link?: { readonly title: string; readonly desc: string; readonly url: string; readonly picurl?: string };
      readonly notify: 0 | 1;
    },
  ): Promise<{ readonly templateId: string }>;

  addGroupMsgTemplate?(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: {
      readonly sender: string;
      readonly chatIdList: readonly string[];
      readonly text: string;
      readonly imageMediaIds?: readonly string[];
    },
  ): Promise<{ readonly msgId: string; readonly failList?: readonly string[] }>;

  getGroupChatStatistic?(
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    creds: WecomDecryptedCredentials,
    input: {
      readonly dayBeginTime: number;
      readonly dayEndTime: number;
      readonly ownerUserIds: readonly string[];
    },
  ): Promise<
    ReadonlyArray<{
      readonly ownerWecomUserId: string;
      readonly statDateKey: string;
      readonly chatTotal: number;
      readonly chatHasMsg: number;
      readonly newChatCnt: number;
      readonly newMemberCnt: number;
      readonly memberTotal: number;
      readonly memberHasMsg: number;
      readonly msgTotal: number;
    }>
  >;
}

/** 窄 Port 1：976 知识库检索（由装配层注入，避免 core-domains 循环依赖 @lingshu/kb） */
export interface WecomKbSearchPort {
  search(
    ctx: TenantContext,
    input: { readonly query: string; readonly storeId?: StoreId; readonly topK?: number },
  ): Promise<ReadonlyArray<{ readonly chunkId: string; readonly title: string; readonly content: string }>>;
}

export interface WecomAggregatedBillingRef {
  readonly mode: 'AGGREGATE_TO_PARENT';
  readonly parentBizKey: string;
  readonly parentHoldId: HoldId;
}

export interface WecomModelUsageResult {
  readonly invocationId: string;
  readonly modelKey: string;
  readonly capabilityFamily: string;
  readonly points: number;
  readonly costCnyMicros: number;
}

/** 窄 Port 2：956 模型运行时（聊天、视觉理解、语音转写、意向抽取与 928 养熟起草） */
export interface WecomModelPort extends WecomModelNurturePort {
  transcribeSpeech(
    ctx: TenantContext,
    input: { readonly wavBuffer: Buffer; readonly billingContext: WecomAggregatedBillingRef },
  ): Promise<{ readonly text: string; readonly usage: WecomModelUsageResult }>;

  describeImage(
    ctx: TenantContext,
    input: {
      readonly imageBuffer: Buffer;
      readonly mimeType: string;
      readonly billingContext: WecomAggregatedBillingRef;
    },
  ): Promise<{ readonly text: string; readonly usage: WecomModelUsageResult }>;

  generateKfReply(
    ctx: TenantContext,
    input: {
      readonly systemPrompt: string;
      readonly history: ReadonlyArray<{ readonly role: 'user' | 'assistant'; readonly content: string }>;
      readonly customerMessage: string;
      readonly billingContext: WecomAggregatedBillingRef;
    },
  ): Promise<{
    readonly replyText: string;
    readonly needsHandoff: boolean;
    readonly handoffReason?: string;
    readonly suggestedReplyForHuman?: string;
    readonly usage: WecomModelUsageResult;
  }>;

  extractLeadEnrichment(
    ctx: TenantContext,
    input: {
      readonly conversationSummary: string;
      readonly candidateTags: ReadonlyArray<{ readonly tagId: string; readonly tagName: string; readonly groupName: string }>;
      readonly billingContext: WecomAggregatedBillingRef;
    },
  ): Promise<{
    readonly intentLevel?: 'A' | 'B' | 'C';
    readonly intentTag?: string | null;
    readonly summaryNote?: string;
    readonly matchedTagIds: readonly string[];
    readonly usage: WecomModelUsageResult;
  }>;

  // --- Feature 927：侧边栏副驾驶与客户群 AI 起草 ---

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

  /** Feature 903：927 企微侧边栏单聊客诉急救（支持 8s AbortSignal 透传防孤儿成本） */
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

/** 根据真实 MIME 类型推导合规文件名后缀（R4-P1-6 三端共享纯函数） */
export function resolveAssetFilenameByMime(storageKey: string, mimeType?: string): string {
  const base = storageKey.split('/').pop()?.replace(/\.[^.]+$/, '') || 'asset';
  const normalized = (mimeType ?? '').toLowerCase().trim();
  const extMap: Readonly<Record<string, string>> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'video/mp4': 'mp4',
    'video/quicktime': 'mov',
  };
  const ext = extMap[normalized] ?? storageKey.split('.').pop()?.toLowerCase() ?? 'jpg';
  return `${base}.${ext}`;
}

/** 窄 Port 3：932 素材库后台无人值守只读检索与 928/927 实时合规复核（避免交互态 verifyActor 403） */
export interface WecomAssetSearchPort {
  searchStorePhotos(
    ctx: TenantContext,
    input: { readonly storeId: StoreId; readonly query: string; readonly limit?: number },
  ): Promise<ReadonlyArray<{ readonly assetId: AssetId; readonly title: string; readonly storageKey: string }>>;

  /** R4-P1-6：设为可选（仅 apps/api 侧边栏路由强校验），避免破坏双 Worker 装配 */
  searchSidebarAssets?(
    tenantId: TenantId,
    range: StoreId | null | undefined,
    query?: { readonly q?: string; readonly limit?: number },
  ): Promise<
    ReadonlyArray<{
      readonly assetId: string;
      readonly storeId: string | null;
      readonly title: string;
      readonly mediaType: 'IMAGE' | 'VIDEO';
      readonly mimeType: string;
      readonly fileSize: number;
      readonly providerCode: StorageProviderCode;
      readonly storageKey: string;
      readonly coverFileId: string | null;
    }>
  >;

  resolveAssetsForWecomDispatch?(
    ctx: TenantContext,
    tenantId: TenantId,
    storeId: StoreId | null,
    assetIds: readonly AssetId[],
  ): Promise<readonly WecomResolvedDispatchAsset[]>;

  downloadAssetBuffer(
    storageKey: string,
    providerCode?: StorageProviderCode,
    mimeType?: string,
  ): Promise<{ readonly buffer: Buffer; readonly filename: string }>;
}
