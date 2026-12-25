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
    input: { readonly type: 'image'; readonly buffer: Buffer; readonly filename: string; readonly tokenScope?: 'kf' | 'app' },
  ): Promise<{ readonly mediaId: string }>;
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
}

/** 窄 Port 3：932 素材库后台无人值守只读检索与 928 实时合规复核（避免交互态 verifyActor 403） */
export interface WecomAssetSearchPort {
  searchStorePhotos(
    ctx: TenantContext,
    input: { readonly storeId: StoreId; readonly query: string; readonly limit?: number },
  ): Promise<ReadonlyArray<{ readonly assetId: AssetId; readonly title: string; readonly storageKey: string }>>;

  resolveAssetsForWecomDispatch?(
    ctx: TenantContext,
    tenantId: TenantId,
    storeId: StoreId | null,
    assetIds: readonly AssetId[],
  ): Promise<readonly WecomResolvedDispatchAsset[]>;

  downloadAssetBuffer(
    storageKey: string,
    providerCode?: StorageProviderCode,
  ): Promise<{ readonly buffer: Buffer; readonly filename: string }>;
}
