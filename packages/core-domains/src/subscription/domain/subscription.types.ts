import type { ResolvedTenantQuota } from '@lingshu/billing';
import {
  ViralPlanEntitlementsSchema,
  type BillingCycle,
  type CatalogSkuType,
  OrderId,
  PlanCode,
  RefundOrderId,
  SubscriptionCreditGrantType,
  SubscriptionCreditScheduleDto,
  SubscriptionCreditScheduleId,
  SubscriptionCreditScheduleStatus,
  SubscriptionId,
  SubscriptionOrderBizType,
  SubscriptionRefundMode,
  SubscriptionRefundRecordDto,
  SubscriptionRefundRecordId,
  SubscriptionRefundRollbackStatus,
  SubscriptionStatus,
  TenantId,
  UserId,
} from '@lingshu/shared';

export const DAY_MS = 86_400_000;

export function addDays(base: Date, days: number): Date {
  return new Date(base.getTime() + days * DAY_MS);
}

/** 订阅主实体 */
export interface SubscriptionEntity {
  readonly id: SubscriptionId;
  readonly tenantId: TenantId;
  readonly planCode: PlanCode;
  readonly billingCycle: BillingCycle;
  readonly status: SubscriptionStatus;
  readonly skuCode: string | null;
  readonly skuVersion: number | null;
  readonly planSnapshot: Record<string, unknown>;
  readonly pendingPlanCode: PlanCode | null;
  readonly pendingEffectiveAt: Date | null;
  readonly pendingBillingCycle: BillingCycle | null;
  readonly pendingPlanSnapshot: Record<string, unknown> | null;
  readonly pendingOrderId: string | null;
  readonly currentPeriodStart: Date;
  readonly currentPeriodEnd: Date;
  readonly gracePeriodEnd: Date | null;
  readonly frozenAt: Date | null;
  readonly lastOrderId: string | null;
  /** 是否曾开通或支付过正式主套餐（LITE/PRO/ENTERPRISE），永不回退，用于首月特惠防套利 */
  readonly hasEverSubscribedFormal: boolean;
  /** 当前计费周期生效订单实付金额（微元），用于途中升档残值按实付折算 */
  readonly currentPeriodPaidMicros: number | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 按月发分与提前续费发分计划实体 */
export interface SubscriptionCreditScheduleEntity {
  readonly id: SubscriptionCreditScheduleId;
  readonly tenantId: TenantId;
  readonly subscriptionId: SubscriptionId;
  readonly sourceOrderId: string;
  readonly periodIndex: number;
  readonly grantType: SubscriptionCreditGrantType;
  readonly grantPoints: number;
  readonly scheduledAt: Date;
  readonly bucketExpiresAt: Date;
  readonly status: SubscriptionCreditScheduleStatus;
  readonly idempotencyKey: string;
  readonly cancelledByOrderId: string | null;
  readonly creditLedgerId: string | null;
  readonly grantedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 商业退款试算与审计记录实体 */
export interface SubscriptionRefundRecordEntity {
  readonly id: SubscriptionRefundRecordId;
  readonly tenantId: TenantId;
  readonly orderId: OrderId;
  readonly refundOrderId: RefundOrderId | null;
  readonly idempotencyKey: string;
  readonly refundMode: SubscriptionRefundMode;
  readonly targetLineItemIds: readonly string[];
  readonly amountMicros: number;
  readonly reason: string;
  readonly calcSnapshot: Record<string, unknown>;
  readonly rollbackStatus: SubscriptionRefundRollbackStatus;
  readonly operatorUserId: UserId;
  readonly settledAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 商业订单明细行不可变快照（固化在 orders.biz_snapshot.lineItems） */
export interface SubscriptionOrderLineItem {
  readonly lineItemId: string;
  readonly skuCode: string;
  readonly skuVersion: number;
  readonly skuType: CatalogSkuType;
  readonly planCode: PlanCode | null;
  readonly billingCycle: BillingCycle | null;
  readonly quantity: number;
  readonly listAmountMicros: number;
  readonly payAmountMicros: number;
  readonly monthlyGrantPoints: number;
  readonly bonusGrantPoints: number;
  readonly validDays: number | null;
  readonly effectiveUnitValueMicros: number | null;
  readonly quotaSnapshot: Record<string, unknown>;
  /** 下单时的目录价快照，供退款核算证据使用。历史订单可缺失。 */
  readonly purchasePrices?: {
    readonly standardMonthlyMicros: number;
    readonly standardQuarterlyMicros: number;
  };
}

/** 商业订单不可变业务快照（固化在 orders.biz_snapshot） */
export interface SubscriptionOrderBizSnapshot {
  readonly schemaVersion: 1;
  readonly bizType: SubscriptionOrderBizType;
  /** 本单自身覆盖的服务期（用于退款按时间折算，不受后续续费改写影响） */
  readonly servicePeriodStart: string | null;
  readonly servicePeriodEnd: string | null;
  /** FR-02：是否命中首月转正特惠（如 PLAN_LITE 首月 ¥99） */
  readonly isFirstMonthPromo?: boolean;
  /** FR-03：加油包下单时刻应用的档位/定制折扣基点（如 8500 表示 85 折） */
  readonly creditPackDiscountBps?: number;
  readonly lineItems: readonly SubscriptionOrderLineItem[];
  readonly upgradeContext?: {
    readonly upgradeMode: 'SAME_CYCLE' | 'SHORT_TO_LONG';
    readonly oldResidualMicros: number;
    readonly immediateMonthlyGrantPoints: number;
    readonly immediateYearlyBonusPoints: number;
    readonly previousSnapshot: {
      readonly planCode: PlanCode;
      readonly billingCycle: BillingCycle;
      readonly skuCode: string | null;
      readonly skuVersion: number | null;
      readonly currentPeriodStart: string;
      readonly currentPeriodEnd: string;
      readonly status: SubscriptionStatus;
      readonly pendingPlanCode: PlanCode | null;
      readonly planSnapshot: Record<string, unknown>;
      /** 升级前原套餐月赠积分基数，支撑同周期升级退款还原未发月度计划 */
      readonly monthlyGrantPoints?: number;
      /** DR-02：升级前当期实付金额快照，支撑退款精准还原 */
      readonly previousPeriodPaidMicros?: number | null;
    };
  };
  readonly renewalContext?: {
    readonly targetPlanCode: PlanCode;
    readonly targetBillingCycle: BillingCycle;
    /** 续费前原周期结束日，用于退款回退与提前续费低配切换锚点 */
    readonly previousPeriodEnd: string;
    readonly previousStatus: SubscriptionStatus;
    readonly previousPlanCode: PlanCode;
    readonly previousBillingCycle: BillingCycle;
    readonly previousPlanSnapshot: Record<string, unknown>;
    /** DR-02：续费前当期实付金额快照，支撑退款精准还原 */
    readonly previousPeriodPaidMicros?: number | null;
  };
}

/** 租户当前订阅与权益聚合视图（供商家端 GET /current 与管理端 GET /:tenantId 复用） */
export interface CurrentSubscriptionView {
  readonly subscription: {
    readonly id: SubscriptionId | null;
    readonly status: SubscriptionStatus;
    readonly planCode: PlanCode;
    readonly billingCycle: BillingCycle;
    readonly skuCode: string | null;
    readonly skuVersion: number | null;
    readonly currentPeriodStart: string | null;
    readonly currentPeriodEnd: string | null;
    readonly gracePeriodEnd: string | null;
    readonly frozenAt: string | null;
    readonly pendingPlanCode: PlanCode | null;
    readonly pendingEffectiveAt: string | null;
    readonly pendingBillingCycle: BillingCycle | null;
    readonly hasEverSubscribedFormal: boolean;
  };
  readonly quota: ResolvedTenantQuota;
  readonly enabledAgents: readonly string[];
  readonly monthlyGrantPoints: number;
  readonly usage: {
    readonly activeStores: number;
    readonly activeSubAccounts: number;
  };
  readonly nextCreditGrantAt: string | null;
  readonly pendingCreditScheduleCount: number;
}

/** 管理端租户订阅详情扩展视图（仅 GET /api/v1/admin/subscriptions/:tenantId 返回） */
export interface AdminSubscriptionDetailView extends CurrentSubscriptionView {
  readonly isCustomOverride: boolean;
  readonly currentPeriodPaidMicros: number | null;
  readonly creditSchedules: readonly SubscriptionCreditScheduleDto[];
  readonly refundRecords: readonly SubscriptionRefundRecordDto[];
}

/** 从 plan_snapshot 提取传给 buildTenantEntitlementsSnapshot 的配额与权益覆写字段 */
export function extractPlanQuotaOverride(planSnapshot: Record<string, unknown> | null | undefined) {
  if (!planSnapshot || typeof planSnapshot !== 'object') return undefined;
  const readNum = (k: string): number | undefined =>
    typeof planSnapshot[k] === 'number' && Number.isInteger(planSnapshot[k]) ? (planSnapshot[k] as number) : undefined;
  const readBool = (k: string): boolean | undefined =>
    typeof planSnapshot[k] === 'boolean' ? (planSnapshot[k] as boolean) : undefined;
  const enabledAgents = Array.isArray(planSnapshot.enabledAgents)
    ? planSnapshot.enabledAgents.filter((x): x is string => typeof x === 'string')
    : Array.isArray(planSnapshot.features)
      ? planSnapshot.features.filter((x): x is string => typeof x === 'string')
      : undefined;
  const viralParsed =
    planSnapshot.viral && typeof planSnapshot.viral === 'object'
      ? ViralPlanEntitlementsSchema.partial().safeParse(planSnapshot.viral)
      : null;
  const viral =
    viralParsed?.success && Object.keys(viralParsed.data).length > 0 ? viralParsed.data : undefined;
  return {
    maxDesktopNodes: readNum('maxDesktopNodes'),
    maxSocialAccounts: readNum('maxSocialAccounts'),
    freeStorageGb: readNum('freeStorageGb'),
    cloudConcurrencyLimit: readNum('cloudConcurrencyLimit'),
    kbLimitPerTenant: readNum('kbLimitPerTenant'),
    kbIngestConcurrency: readNum('kbIngestConcurrency'),
    mediaAsyncConcurrency: readNum('mediaAsyncConcurrency'),
    creditPackDiscountBps: readNum('creditPackDiscountBps'),
    carryoverRateBps: readNum('carryoverRateBps'),
    allowTempHire: readBool('allowTempHire'),
    customEnabledAgentsOverride: readBool('_customEnabledAgentsOverride'),
    ...(enabledAgents && enabledAgents.length > 0 ? { enabledAgents } : {}),
    ...(viral ? { viral } : {}),
  };
}

/** 依次容错执行事务后置副作用列表 */
export async function runAllAfterCommits(fns: readonly (() => Promise<void>)[]): Promise<void> {
  for (const fn of fns) {
    await fn();
  }
}
