import type { AddonQuotaDelta, ResolvedTenantQuota } from '@lingshu/billing';
import type {
  BillingCycle,
  CatalogSkuType,
  OrderId,
  PlanCode,
  RefundOrderId,
  SubscriptionAddonId,
  SubscriptionAddonStatus,
  SubscriptionCreditGrantType,
  SubscriptionCreditScheduleId,
  SubscriptionCreditScheduleStatus,
  SubscriptionId,
  SubscriptionOrderBizType,
  SubscriptionRefundMode,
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
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** 生效中/历史 Add-on 实体 */
export interface SubscriptionAddonEntity {
  readonly id: SubscriptionAddonId;
  readonly tenantId: TenantId;
  readonly subscriptionId: SubscriptionId;
  readonly addonCode: string;
  readonly skuCode: string;
  readonly skuVersion: number;
  readonly quantity: number;
  readonly unitPriceMicros: number;
  readonly status: SubscriptionAddonStatus;
  readonly sourceOrderId: string | null;
  readonly quotaSnapshot: AddonQuotaDelta;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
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
  /** P1-1：Add-on 商品月标价（微元），避免落库首期 Co-termination 折算价导致续费/短升长低价资损 */
  readonly monthlyUnitPriceMicros?: number;
  readonly monthlyGrantPoints: number;
  readonly bonusGrantPoints: number;
  readonly validDays: number | null;
  readonly effectiveUnitValueMicros: number | null;
  readonly quotaSnapshot: Record<string, unknown>;
  /** 续费合单或短升长对齐时关联既有 subscription_addons.id */
  readonly existingAddonId?: SubscriptionAddonId;
}

/** 商业订单不可变业务快照（固化在 orders.biz_snapshot） */
export interface SubscriptionOrderBizSnapshot {
  readonly schemaVersion: 1;
  readonly bizType: SubscriptionOrderBizType;
  /** 本单自身覆盖的服务期（用于退款按时间折算，不受后续续费改写影响） */
  readonly servicePeriodStart: string | null;
  readonly servicePeriodEnd: string | null;
  readonly lineItems: readonly SubscriptionOrderLineItem[];
  readonly upgradeContext?: {
    readonly upgradeMode: 'SAME_CYCLE' | 'SHORT_TO_LONG';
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
      /** P2-2：升级前原套餐月赠积分基数，支撑同周期升级退款还原未发月度计划 */
      readonly monthlyGrantPoints?: number;
      /** 短升长前各生效中 Add-on 的原到期日，支撑升级退款精准还原 */
      readonly previousAddonExpires: readonly {
        readonly addonId: SubscriptionAddonId;
        readonly expiresAt: string;
      }[];
    };
  };
  readonly renewalContext?: {
    readonly targetPlanCode: PlanCode;
    readonly targetBillingCycle: BillingCycle;
    readonly retainedAddonIds: readonly SubscriptionAddonId[];
    readonly removedAddonIds: readonly SubscriptionAddonId[];
    /** 续费前原周期结束日，用于退款回退与提前续费低配切换锚点 */
    readonly previousPeriodEnd: string;
    readonly previousStatus: SubscriptionStatus;
    readonly previousPlanCode: PlanCode;
    readonly previousBillingCycle: BillingCycle;
    readonly previousPlanSnapshot: Record<string, unknown>;
    readonly previousAddonExpires: readonly {
      readonly addonId: SubscriptionAddonId;
      readonly expiresAt: string;
    }[];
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
  };
  readonly activeAddons: readonly {
    readonly id: SubscriptionAddonId;
    readonly addonCode: string;
    readonly skuCode: string;
    readonly skuVersion: number;
    readonly quantity: number;
    readonly unitPriceMicros: number;
    readonly quotaSnapshot: AddonQuotaDelta;
    readonly expiresAt: string;
  }[];
  readonly quota: ResolvedTenantQuota;
  readonly usage: {
    readonly activeStores: number;
    readonly activeSubAccounts: number;
  };
  readonly nextCreditGrantAt: string | null;
  readonly pendingCreditScheduleCount: number;
}

/** 降级或续费移除 Add-on 时的超额资源预警 */
export interface QuotaExcessWarning {
  readonly excessStores: number;
  readonly excessSubAccounts: number;
  readonly currentActiveStores: number;
  readonly currentActiveSubAccounts: number;
  readonly targetMaxStores: number;
  readonly targetMaxSubAccounts: number;
}

/** 从 plan_snapshot 提取传给 buildTenantEntitlementsSnapshot 的配额覆写字段 */
export function extractPlanQuotaOverride(planSnapshot: Record<string, unknown> | null | undefined) {
  if (!planSnapshot || typeof planSnapshot !== 'object') return undefined;
  const readNum = (k: string): number | undefined =>
    typeof planSnapshot[k] === 'number' && Number.isInteger(planSnapshot[k]) ? (planSnapshot[k] as number) : undefined;
  const enabledAgents = Array.isArray(planSnapshot.features)
    ? planSnapshot.features.filter((x): x is string => typeof x === 'string')
    : Array.isArray(planSnapshot.enabledAgents)
      ? planSnapshot.enabledAgents.filter((x): x is string => typeof x === 'string')
      : undefined;
  return {
    maxStores: readNum('maxStores'),
    maxSubAccounts: readNum('maxSubAccounts'),
    maxDesktopNodes: readNum('maxDesktopNodes'),
    maxSocialAccounts: readNum('maxSocialAccounts'),
    maxStorageGb: readNum('maxStorageGb'),
    ...(enabledAgents && enabledAgents.length > 0 ? { enabledAgents } : {}),
  };
}

/** 依次容错执行事务后置副作用列表 */
export async function runAllAfterCommits(fns: readonly (() => Promise<void>)[]): Promise<void> {
  for (const fn of fns) {
    await fn();
  }
}
