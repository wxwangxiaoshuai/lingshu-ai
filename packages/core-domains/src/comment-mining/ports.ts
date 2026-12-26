import type {
  AgentTurnId,
  CommentLeadRadarCardProps,
  CommentPlatform,
  CommentScanBatchId,
  CommentScanMode,
  DesktopExecutionId,
  DesktopSlotId,
  LeadIntentLevel,
  PlanCode,
  TenantContext,
  TenantId,
} from '@lingshu/shared';
import type { DesktopSlotSelector } from '../agent-ops/desktop-slot-selector.types.js';
import type { LeadIngestPort } from '../lead/ports.js';
import type { ActiveStoreGeoCandidate } from './domain/local-match.js';

/** 租户实时生效套餐查询端口 */
export interface CommentMiningEntitlementPort {
  getActivePlanCode(tenantId: TenantId): Promise<PlanCode>;
}

/** 租户可用积分只读查询端口（BR-04 最前置预检） */
export interface CommentMiningCreditPort {
  getAvailablePoints(tenantId: TenantId): Promise<{ readonly availablePoints: number }>;
}

/** 桌面端只读巡检任务派发端口（0 额外工具费） */
export interface CommentMiningDesktopDispatcherPort {
  dispatchCommentScan(
    ctx: TenantContext,
    input: {
      readonly slotId: DesktopSlotId;
      readonly allowOffline: boolean;
      readonly turnId?: AgentTurnId;
      readonly executionId?: DesktopExecutionId;
      readonly args: {
        readonly batchId: CommentScanBatchId;
        readonly platform: CommentPlatform;
        readonly mode: CommentScanMode;
        readonly workUrl: string | null;
        readonly maxComments: number;
      };
    },
  ): Promise<{ readonly desktopExecutionId: DesktopExecutionId; readonly queuedOffline?: boolean }>;
}

/** 批量 AI 意向分级与话术生成端口（经 packages/model-runtime 计量，单批 ≤ 30 条） */
export interface CommentAnalysisLlmPort {
  gradeBatch(
    ctx: TenantContext,
    input: {
      readonly platform: CommentPlatform;
      readonly scanMode: CommentScanMode;
      readonly workTitle: string;
      readonly comments: ReadonlyArray<{
        readonly index: number;
        readonly authorNickname: string;
        readonly ipLocation?: string | null;
        readonly commentText: string;
      }>;
    },
  ): Promise<{
    readonly items: ReadonlyArray<{
      readonly index: number;
      readonly intentLevel: LeadIntentLevel;
      readonly intentTags: readonly string[];
    }>;
    readonly atmosphereSummary?: string;
    readonly hookSuggestion?: string;
  }>;

  generateScriptsBatch(
    ctx: TenantContext,
    input: {
      readonly platform: CommentPlatform;
      readonly scanMode: CommentScanMode;
      readonly workTitle: string;
      readonly storeProfileSummary: string;
      readonly bookingShortUrl?: string | null;
      readonly items: ReadonlyArray<{
        readonly index: number;
        readonly authorNickname: string;
        readonly commentText: string;
        readonly intentTags: readonly string[];
      }>;
    },
  ): Promise<
    ReadonlyArray<{
      readonly index: number;
      readonly publicReplyFriendly: string;
      readonly publicReplyProfessional: string;
      readonly privateReplyScript: string;
    }>
  >;
}

/** 980 合规检查与改写端口 */
export interface CommentMiningCompliancePort {
  checkAndRewritePublicReply(
    ctx: TenantContext,
    text: string,
  ): Promise<{
    readonly passed: boolean;
    readonly finalText: string;
    readonly blockedReasons?: readonly string[];
  }>;
}

/** 947 经营画像、934 预约名片短链、931 自家作品与多店属地只读上下文端口 */
export interface CommentMiningBusinessContextPort {
  getBusinessContext(ctx: TenantContext): Promise<{
    readonly isLocalPhysicalBusiness: boolean;
    readonly storeCity?: string | null;
    readonly storeProvince?: string | null;
    readonly industryLabel?: string | null;
    readonly storeProfileSummary: string;
    readonly bookingShortUrl?: string | null;
    readonly hasRecentOwnWorks: boolean;
    readonly activeStores: readonly ActiveStoreGeoCandidate[];
  }>;
}

/** 925 D-03 结算后服务端确定性写入 a2ui/surface(comment_lead_radar) 并唤醒 Turn 端口 */
export interface CommentMiningSurfaceEmitterPort {
  emitRadarSurfaceAndWakeTurn(input: {
    readonly tenantId: TenantId;
    readonly desktopExecutionId: DesktopExecutionId;
    readonly cardProps: CommentLeadRadarCardProps;
    readonly summaryText: string;
  }): Promise<void>;
}

/** 946 同轮多账号终态齐备汇总回调端口 */
export interface CommentPatrolRunFinalizerPort {
  onBatchSettledForRoutineRun(input: {
    readonly tenantId: TenantId;
    readonly routineId: string;
    readonly routineRunId: string;
  }): Promise<void>;
}

export interface CommentMiningServiceDeps {
  readonly db: import('@lingshu/db').LingShuDb;
  readonly lock: Pick<import('@lingshu/redis').DistributedLockPort, 'withLock'>;
  readonly slotSelector: DesktopSlotSelector;
  readonly entitlementPort: CommentMiningEntitlementPort;
  readonly creditPort: CommentMiningCreditPort;
  readonly desktopDispatcher: CommentMiningDesktopDispatcherPort;
  readonly leadIngestPort: LeadIngestPort;
  readonly llmPort?: CommentAnalysisLlmPort;
  readonly compliancePort?: CommentMiningCompliancePort;
  readonly businessContextPort?: CommentMiningBusinessContextPort;
  readonly surfaceEmitter?: CommentMiningSurfaceEmitterPort;
  readonly patrolFinalizer?: CommentPatrolRunFinalizerPort;
}
