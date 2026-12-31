import type {
  AssetId,
  AssetReference,
  AssetUse,
  DesktopSlotId,
  PermissionCode,
  PlanCode,
  StoreId,
  TenantContext,
  TenantId,
  UserId,
  ViralPlanEntitlements,
  ViralPlatform,
  ViralPublishItemId,
} from '@lingshu/shared';
import type { LingShuDb, TenantTx } from '@lingshu/db';
import type { LeadAttributionQueryPort, LeadAttributionRuleSyncPort } from '../lead/ports.js';

/** 978 最前置只读余额预检端口 */
export interface ViralCreditGatePort {
  getSpendablePoints(ctx: TenantContext): Promise<number>;
}

/** 980 合规闸门文本检测端口 */
export interface ViralCompliancePort {
  checkFields(
    ctx: TenantContext,
    fields: Record<string, string>,
  ): Promise<{
    readonly status: 'PASS' | 'WARNING' | 'BLOCKED';
    readonly hits: ReadonlyArray<{ readonly field: string; readonly matchedText: string; readonly severity: 'BLOCK' | 'WARN' }>;
  }>;
}

/** 932 素材分发与同事务绝对贡献回流端口 */
export interface ViralAssetPort {
  syncAssetReferencesInTx(
    tx: TenantTx,
    tenantId: TenantId,
    ctx: TenantContext,
    items: readonly AssetReference[],
    options?: { readonly targetStoreId?: StoreId | null },
  ): Promise<{ readonly count: number }>;
  syncAssetReferencesSystemInTx(
    tx: TenantTx,
    tenantId: TenantId,
    items: readonly AssetReference[],
  ): Promise<{ readonly count: number }>;
  recordAssetUsageSystemInTx(tx: TenantTx, tenantId: TenantId, item: AssetUse): Promise<unknown>;
  syncWorkAttributionContributionInTx(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly assetIds: readonly AssetId[];
      readonly sourceType: 'VIRAL_CONTENT';
      readonly sourceObjectId: string;
      readonly impressions: number;
      readonly leads: number;
    },
  ): Promise<void>;
  /** 932 选材端口（可选，生产装配接入门店实拍素材库自动配图/配镜头） */
  pickCandidateAssets?(
    tx: TenantTx,
    tenantId: TenantId,
    input: { readonly storeId: StoreId; readonly limit: number; readonly kind?: 'IMAGE' | 'VIDEO' | 'ANY' },
  ): Promise<ReadonlyArray<{ readonly id: AssetId; readonly title: string }>>;
}

/** 931 爆款抓链拆解与差异化成稿 AI 端口（可选，生产装配接入模型网关/网页抓取，未注时确定性降级） */
export interface ViralContentAiPort {
  deconstructReference?(
    ctx: TenantContext,
    input: {
      readonly inputType: 'MANUAL_LINK' | 'MANUAL_IMAGE' | 'MANUAL_TEXT';
      readonly referenceLink?: string;
      readonly referenceText?: string;
      readonly imageFileIds?: readonly string[];
    },
  ): Promise<{
    readonly title: string;
    readonly hookType: string;
    readonly recommendedFormat: 'IMAGE_NOTE' | 'LIGHT_VIDEO' | 'SPOKEN_SCRIPT';
    readonly rhythmSegments: readonly string[];
    readonly fetchedPreview?: string;
  }>;
  generatePlatformDraft?(
    ctx: TenantContext,
    input: {
      readonly taskTitle: string;
      readonly deconstructJson: Record<string, unknown>;
      readonly platform: ViralPlatform;
      readonly contentFormat: 'IMAGE_NOTE' | 'LIGHT_VIDEO' | 'SPOKEN_SCRIPT';
      readonly candidateAssetIds: readonly AssetId[];
    },
  ): Promise<{
    readonly title: string;
    readonly sections: { readonly opening: string; readonly body: string; readonly cta: string };
    readonly hashtags: readonly string[];
  }>;
}

/** 935 桌面端账号校验、派发与取消指令端口 */
export interface ViralHandsPort {
  assertSlotAuthorizedForPublish(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly slotId: DesktopSlotId;
      readonly storeId: StoreId;
      readonly platform: ViralPlatform;
      readonly actorUserId: UserId;
    },
  ): Promise<{ readonly accountDisplayName: string }>;
  /** 派发 931 桌面端发布任务（可选，生产装配接入 desktopHandsService） */
  dispatchPublishExecution?(
    tenantId: TenantId,
    input: {
      readonly publishItemId: ViralPublishItemId;
      readonly storeId: StoreId;
      readonly platform: ViralPlatform;
      readonly contentFormat: 'IMAGE_NOTE' | 'LIGHT_VIDEO' | 'SPOKEN_SCRIPT';
      readonly accountSlotId: DesktopSlotId;
      readonly authorizerUserId: UserId;
      readonly title: string;
      readonly bodyText: string;
      readonly hashtags: readonly string[];
      readonly videoFileId: string | null;
      readonly coverFileId: string | null;
    },
  ): Promise<{ readonly desktopExecutionId: string; readonly dispatched: boolean }>;
  cancelExecutionBestEffort(tenantId: TenantId, desktopExecutionId: string, reason: string): Promise<void>;
}

/** 套餐追爆权益解析端口（含当前订阅周期起止时间与企业覆写） */
export interface ViralEntitlementResolverPort {
  resolve(
    tx: TenantTx,
    tenantId: TenantId,
  ): Promise<{
    readonly planCode: PlanCode;
    readonly viral: ViralPlanEntitlements;
    readonly currentPeriodStart: Date;
    readonly currentPeriodEnd: Date;
  }>;
}

/** DB 级实时操作者与租户活跃态复核（R2-P1-4：覆盖空素材、REJECT 与 pre-submit-check 路径） */
export interface ViralActorVerifierPort {
  assertActorAndTenantActiveInTx(
    tx: TenantTx,
    ctx: TenantContext,
    storeId: StoreId,
    requiredPermissions: readonly PermissionCode[],
  ): Promise<void>;
  /** 用于 pre-submit-check 无用户 Session 场景按 authorizerUserId 复核授权人/租户/权限仍有效 */
  assertAuthorizerActiveInTx?(
    tx: TenantTx,
    tenantId: TenantId,
    authorizerUserId: UserId,
    storeId: StoreId,
    requiredPermissions: readonly PermissionCode[],
  ): Promise<void>;
}

/** 978/985 积分预冻结/结算/释放可选端口（生产环境接入 createViralMeteringSettlementAdapter，单测可省略） */
export interface ViralCreditSettlementPort {
  estimatePoints?(
    ctx: TenantContext,
    input: { readonly meterKey: string; readonly quantity?: number },
  ): Promise<number>;
  reserveHold(
    ctx: TenantContext,
    input: {
      readonly meterKey: string;
      readonly estimatedPoints: number;
      readonly quantity?: number;
      readonly idempotencyKey: string;
    },
  ): Promise<{ readonly holdId: string | null }>;
  settleHold(
    ctx: TenantContext,
    input: {
      readonly holdId: string;
      readonly actualPoints: number;
      readonly quantity?: number;
      readonly idempotencyKey: string;
    },
  ): Promise<void>;
  releaseHold(
    ctx: TenantContext,
    input: { readonly holdId: string; readonly reason: string },
  ): Promise<void>;
}

export interface ViralCoreDeps {
  readonly db: LingShuDb;
  readonly creditGate: ViralCreditGatePort;
  readonly compliance: ViralCompliancePort;
  readonly assets: ViralAssetPort;
  readonly hands: ViralHandsPort;
  readonly entitlements: ViralEntitlementResolverPort;
  readonly actorVerifier: ViralActorVerifierPort;
  readonly leadRuleSync: LeadAttributionRuleSyncPort;
  readonly leadQuery: LeadAttributionQueryPort;
  readonly contentAi?: ViralContentAiPort;
  readonly clock?: { now(): Date };
  readonly creditSettlement?: ViralCreditSettlementPort;
  readonly onCancelInflightExecution?: (tenantId: TenantId, itemId: ViralPublishItemId, execId: string) => Promise<void>;
}
