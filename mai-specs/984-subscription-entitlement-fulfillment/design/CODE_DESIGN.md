# 984 订阅生命周期、商业履约与权益中心 — 供评审的代码设计附录

> 所属方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 有效需求来源：[spec/PRD.md](../spec/PRD.md) | 评审记录：[design_review.md](../review/design_review.md) | 代码基线：`main@d402a6c`
>
> **声明**：本文档中的所有类型、接口与代码片段均为**供评审的设计示意（for review check）**，尚未写入生产源码，不代表已实现或测试通过。本版已全部吸收评审报告 P0-1 ~ P0-5、P1-1 ~ P1-6 与 P2-1 ~ P2-4 修订要求。

---

## 1. 枚举、状态机与权益快照契约

### 1.1 拟变更文件与符号
- `packages/shared/src/enums.ts`：`PLAN_CODES`、`PLAN_CODE_RANKS`、`SUBSCRIPTION_STATUSES`、`TENANT_STATUSES`
- `packages/shared/src/subscription.ts`（新增）：`SUBSCRIPTION_BIZ_DOMAIN`、`SUBSCRIPTION_ORDER_BIZ_TYPES`、`SUBSCRIPTION_REFUND_MODES`、`SUBSCRIPTION_ADDON_STATUSES`、`MANUAL_SUBSCRIPTION_ACTIONS`
- `packages/billing/src/domain/plans.ts`：`PlanSpec` 补充 `maxStorageGb`（如 `TRIAL: 5, STARTER: 20, GROWTH: 100, FLAGSHIP: 500`）
- `packages/billing/src/domain/state-machine.ts`：`ALLOWED_TRANSITIONS`、`assertValidSubscriptionTransition`、`canExecuteActiveAiTasks`、`mapSubscriptionToTenantStatus`
- `packages/billing/src/domain/quota.ts`：`ResolvedTenantQuota`、`buildTenantEntitlementsSnapshot`、`resolveTenantQuota`

### 1.2 核心状态机与快照构建（设计示意）

```ts
// packages/billing/src/domain/state-machine.ts（拟变更）
import { AppError, type SubscriptionStatus, type TenantStatus } from '@lingshu/shared';

const ALLOWED_TRANSITIONS: Record<SubscriptionStatus, readonly SubscriptionStatus[]> = {
  // FR-CHG-02：放开 INACTIVE -> ACTIVE，允许新注册商家跳过 9.9 元直购正式套餐或线下首开
  INACTIVE: ['TRIAL', 'ACTIVE'],
  TRIAL: ['ACTIVE', 'FROZEN_READONLY'],
  // ACTIVE/PENDING_DOWNGRADE -> FROZEN_READONLY 仅限退款回滚路径调用
  ACTIVE: ['ACTIVE', 'PENDING_DOWNGRADE', 'GRACE_PERIOD', 'FROZEN_READONLY'],
  PENDING_DOWNGRADE: ['ACTIVE', 'PENDING_DOWNGRADE', 'GRACE_PERIOD', 'FROZEN_READONLY'],
  GRACE_PERIOD: ['ACTIVE', 'FROZEN_READONLY'],
  FROZEN_READONLY: ['ACTIVE', 'ARCHIVED'],
  ARCHIVED: [],
};

export function assertValidSubscriptionTransition(from: SubscriptionStatus, to: SubscriptionStatus): void {
  if (!ALLOWED_TRANSITIONS[from].includes(to)) {
    throw AppError.of({
      code: 'BILLING_INVALID_TRANSITION',
      httpStatus: 409,
      message: `不允许的订阅状态流转：${from} -> ${to}`,
    });
  }
}

export function canExecuteActiveAiTasks(status: SubscriptionStatus): boolean {
  return status === 'TRIAL' || status === 'ACTIVE' || status === 'PENDING_DOWNGRADE' || status === 'GRACE_PERIOD';
}

export function mapSubscriptionToTenantStatus(status: SubscriptionStatus): TenantStatus {
  return status === 'PENDING_DOWNGRADE' ? 'ACTIVE' : status;
}
```

```ts
// packages/billing/src/domain/quota.ts（拟扩展）
export interface AddonQuotaDelta {
  readonly deltaStores?: number;
  readonly deltaSubAccounts?: number;
  readonly deltaDesktopNodes?: number;
  readonly deltaSocialAccounts?: number;
  readonly deltaStorageGb?: number;
}

export interface TenantEntitlementsSnapshot {
  readonly planCode: PlanCode;
  readonly subscriptionStatus: SubscriptionStatus;
  readonly maxStores: number;
  readonly maxSubAccounts: number;
  readonly maxDesktopNodes: number;
  readonly maxSocialAccounts: number;
  readonly maxStorageGb: number;
  readonly enabledAgents: readonly string[];
  readonly canExecuteActiveAiTasks: boolean;
  readonly updatedAt: string;
}

export function buildTenantEntitlementsSnapshot(input: {
  readonly planCode: PlanCode;
  readonly subscriptionStatus: SubscriptionStatus;
  readonly planQuotaOverride?: Partial<{
    maxStores: number;
    maxSubAccounts: number;
    maxDesktopNodes: number;
    maxSocialAccounts: number;
    maxStorageGb: number;
    enabledAgents: readonly string[];
  }>;
  readonly activeAddons: readonly { readonly quantity: number; readonly quotaSnapshot: AddonQuotaDelta }[];
  readonly now: Date;
}): TenantEntitlementsSnapshot {
  const base = PLAN_CATALOG[input.planCode];
  const applyAddons =
    input.subscriptionStatus === 'ACTIVE' ||
    input.subscriptionStatus === 'PENDING_DOWNGRADE' ||
    input.subscriptionStatus === 'GRACE_PERIOD';

  let maxStores = input.planQuotaOverride?.maxStores ?? base.maxStores;
  let maxSubAccounts = input.planQuotaOverride?.maxSubAccounts ?? base.maxSubAccounts;
  let maxDesktopNodes = input.planQuotaOverride?.maxDesktopNodes ?? base.maxDesktopNodes;
  let maxSocialAccounts = input.planQuotaOverride?.maxSocialAccounts ?? base.maxSocialAccounts;
  let maxStorageGb = input.planQuotaOverride?.maxStorageGb ?? base.maxStorageGb;

  if (applyAddons) {
    for (const addon of input.activeAddons) {
      const q = Math.max(0, Math.trunc(addon.quantity));
      maxStores += (addon.quotaSnapshot.deltaStores ?? 0) * q;
      maxSubAccounts += (addon.quotaSnapshot.deltaSubAccounts ?? 0) * q;
      maxDesktopNodes += (addon.quotaSnapshot.deltaDesktopNodes ?? 0) * q;
      maxSocialAccounts += (addon.quotaSnapshot.deltaSocialAccounts ?? 0) * q;
      maxStorageGb += (addon.quotaSnapshot.deltaStorageGb ?? 0) * q;
    }
  }

  return {
    planCode: input.planCode,
    subscriptionStatus: input.subscriptionStatus,
    maxStores,
    maxSubAccounts,
    maxDesktopNodes,
    maxSocialAccounts,
    maxStorageGb,
    enabledAgents: [...(input.planQuotaOverride?.enabledAgents ?? base.enabledAgents)],
    canExecuteActiveAiTasks: canExecuteActiveAiTasks(input.subscriptionStatus),
    updatedAt: input.now.toISOString(),
  };
}
```

---

## 2. 同周期/短升长升级与年付赠分差额纯函数

### 2.1 拟新增文件与符号
- `packages/billing/src/domain/subscription-pricing.ts`（新增）：`calculateSubscriptionUpgradeQuote`、`calculateRenewalPeriod`

### 2.2 核心算价逻辑（设计示意，全 `BigInt` 整数运算）

```ts
// packages/billing/src/domain/subscription-pricing.ts（拟新增）
const CYCLE_RANKS: Readonly<Record<BillingCycle, number>> = {
  MONTHLY: 1,
  QUARTERLY: 2,
  YEARLY: 3,
};

export interface ActiveAddonForUpgrade {
  readonly addonId: string;
  readonly skuCode: string;
  readonly skuVersion: number;
  readonly quantity: number;
  readonly monthlyUnitPriceMicros: number;
}

export interface SubscriptionUpgradeQuoteResult {
  readonly upgradeMode: 'SAME_CYCLE' | 'SHORT_TO_LONG';
  readonly targetCycle: BillingCycle;
  readonly oldResidualMicros: number;
  readonly newPlanCyclePriceMicros: number;
  readonly planPayDeltaMicros: number;
  readonly addonAlignLines: readonly {
    readonly addonId: string;
    readonly skuCode: string;
    readonly quantity: number;
    readonly alignDeltaMicros: number;
  }[];
  readonly totalPayDeltaMicros: number;
  readonly immediateMonthlyGrantPoints: number;
  readonly immediateYearlyBonusPoints: number;
}

export function calculateSubscriptionUpgradeQuote(params: {
  readonly fromSku: PricingCatalogSkuView;
  readonly toSku: PricingCatalogSkuView;
  readonly currentCycle: BillingCycle;
  readonly targetCycle: BillingCycle;
  readonly remainingPeriodDays: number;
  readonly totalPeriodDays: number;
  readonly remainingBillMonthDays: number;
  readonly totalBillMonthDays: number;
  readonly activeAddons: readonly ActiveAddonForUpgrade[];
}): SubscriptionUpgradeQuoteResult {
  if (!params.fromSku.planCode || !params.toSku.planCode) {
    throw AppError.validation({ targetSkuCode: ['仅绑定套餐编码的 PLAN 支持升级'] });
  }
  const fromRank = PLAN_CODE_RANKS[params.fromSku.planCode];
  const toRank = PLAN_CODE_RANKS[params.toSku.planCode];
  const fromCycleRank = CYCLE_RANKS[params.currentCycle];
  const toCycleRank = CYCLE_RANKS[params.targetCycle];

  if (toCycleRank < fromCycleRank) {
    throw AppError.of({
      code: 'SUBSCRIPTION_UPGRADE_NOT_ALLOWED',
      httpStatus: 409,
      message: '禁止从长计费周期反向切换为短计费周期',
    });
  }
  if (toCycleRank === fromCycleRank && toRank <= fromRank) {
    throw AppError.of({
      code: 'SUBSCRIPTION_UPGRADE_NOT_ALLOWED',
      httpStatus: 409,
      message: '同周期升级时目标套餐档位必须高于当前套餐',
    });
  }
  if (toCycleRank > fromCycleRank && toRank < fromRank) {
    throw AppError.of({
      code: 'SUBSCRIPTION_UPGRADE_NOT_ALLOWED',
      httpStatus: 409,
      message: '跨周期升级不允许降低套餐档位',
    });
  }

  const safeTotal = BigInt(Math.max(1, Math.trunc(params.totalPeriodDays)));
  const safeRemain = BigInt(Math.max(0, Math.min(Math.trunc(params.remainingPeriodDays), Number(safeTotal))));
  const oldQuote = calculateSkuCycleQuote(params.fromSku, params.currentCycle);
  const newQuote = calculateSkuCycleQuote(params.toSku, params.targetCycle);
  const oldResidual = (BigInt(oldQuote.payAmountMicros) * safeRemain) / safeTotal;

  if (toCycleRank === fromCycleRank) {
    const newProrated = (BigInt(newQuote.payAmountMicros) * safeRemain) / safeTotal;
    const planDelta = newProrated > oldResidual ? newProrated - oldResidual : 0n;

    const fromMonthly = Math.max(0, Math.trunc(params.fromSku.payload.monthlyGrantPoints ?? 0));
    const toMonthly = Math.max(0, Math.trunc(params.toSku.payload.monthlyGrantPoints ?? 0));
    const mTotal = BigInt(Math.max(1, Math.trunc(params.totalBillMonthDays)));
    const mRemain = BigInt(Math.max(0, Math.min(Math.trunc(params.remainingBillMonthDays), Number(mTotal))));
    const immediateMonthlyGrantPoints = Number((BigInt(Math.max(0, toMonthly - fromMonthly)) * mRemain) / mTotal);

    const yearlyBonusDiff = Math.max(0, newQuote.bonusGrantPoints - oldQuote.bonusGrantPoints);
    const immediateYearlyBonusPoints =
      params.currentCycle === 'YEARLY' ? Number((BigInt(yearlyBonusDiff) * safeRemain) / safeTotal) : 0;

    return {
      upgradeMode: 'SAME_CYCLE',
      targetCycle: params.targetCycle,
      oldResidualMicros: Number(oldResidual),
      newPlanCyclePriceMicros: newQuote.payAmountMicros,
      planPayDeltaMicros: Number(planDelta),
      addonAlignLines: [],
      totalPayDeltaMicros: Number(planDelta),
      immediateMonthlyGrantPoints,
      immediateYearlyBonusPoints,
    };
  }

  const newCycleMonths = params.targetCycle === 'QUARTERLY' ? 3n : 12n;
  const planDelta = BigInt(newQuote.payAmountMicros) > oldResidual
    ? BigInt(newQuote.payAmountMicros) - oldResidual
    : 0n;

  const addonAlignLines: { addonId: string; skuCode: string; quantity: number; alignDeltaMicros: number }[] = [];
  let addonDeltaSum = 0n;
  for (const addon of params.activeAddons) {
    const newAddonTotal = BigInt(addon.monthlyUnitPriceMicros) * BigInt(addon.quantity) * newCycleMonths;
    const oldAddonResidual = (BigInt(addon.monthlyUnitPriceMicros) * BigInt(addon.quantity) * safeRemain) / 30n;
    const alignDelta = newAddonTotal > oldAddonResidual ? newAddonTotal - oldAddonResidual : 0n;
    addonDeltaSum += alignDelta;
    addonAlignLines.push({
      addonId: addon.addonId,
      skuCode: addon.skuCode,
      quantity: addon.quantity,
      alignDeltaMicros: Number(alignDelta),
    });
  }

  return {
    upgradeMode: 'SHORT_TO_LONG',
    targetCycle: params.targetCycle,
    oldResidualMicros: Number(oldResidual),
    newPlanCyclePriceMicros: newQuote.payAmountMicros,
    planPayDeltaMicros: Number(planDelta),
    addonAlignLines,
    totalPayDeltaMicros: Number(planDelta + addonDeltaSum),
    immediateMonthlyGrantPoints: Math.max(0, Math.trunc(params.toSku.payload.monthlyGrantPoints ?? 0)),
    immediateYearlyBonusPoints: newQuote.bonusGrantPoints,
  };
}
```

---

## 3. 不可变 `bizSnapshot` 与统一幂等履约引擎

### 3.1 不可变快照契约（吸收 P0-5：固化订单服务期与 `previousAddonExpires`）

```ts
// apps/api/src/modules/subscription/domain/subscription.types.ts（拟新增）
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
  /** 续费合单或短升长对齐时关联既有 subscription_addons.id */
  readonly existingAddonId?: string;
}

export interface SubscriptionOrderBizSnapshot {
  readonly schemaVersion: 1;
  readonly bizType: SubscriptionOrderBizType;
  /** P0-5：固化本单自身覆盖的服务期（退款试算严禁依赖已被后续续费改写的 subscriptions 表周期） */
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
      /** P0-5：短升长前各生效中 Add-on 的原到期日，支撑升级退款精准还原 */
      readonly previousAddonExpires: readonly { readonly addonId: string; readonly expiresAt: string }[];
    };
  };
  readonly renewalContext?: {
    readonly targetPlanCode: PlanCode;
    readonly targetBillingCycle: BillingCycle;
    readonly retainedAddonIds: readonly string[];
    readonly removedAddonIds: readonly string[];
    /** 续费前原周期结束日，用于退款回退与提前续费低配切换锚点 */
    readonly previousPeriodEnd: string;
  };
}
```

### 3.2 统一幂等履约核心（吸收 P1-2 / P1-4 / P1-6）

```ts
// apps/api/src/modules/subscription/subscription-fulfillment.service.ts（拟新增核心骨架）
export async function applyFulfillmentInTx(
  deps: FulfillmentDeps,
  params: {
    readonly tx: TenantTx; // P1-4：在 994 回调入口收窄为 TenantTx，同时兼容 995 CreditTxHandle
    readonly tenantId: TenantId;
    readonly sourceRefId: string; // 994 order.id 或 manual:{idempotencyKey}
    readonly bizType: SubscriptionOrderBizType;
    readonly snapshot: SubscriptionOrderBizSnapshot;
    readonly actorUserId: UserId;
    readonly traceId: TraceId;
    /** P1-4：严格锚定 order.paidAt ?? order.createdAt，严禁重放路径以 new Date() 漂移触发 995 reqFp 冲突 */
    readonly anchorTime: Date;
  },
): Promise<{ readonly afterCommit: () => Promise<void> }> {
  const afterCommits: Array<() => Promise<void>> = [];
  const ctx: TenantContext = {
    traceId: params.traceId,
    tenantId: params.tenantId,
    userId: params.actorUserId,
    role: 'platform_admin',
  };

  if (params.bizType === 'CREDIT_PACK_PURCHASE') {
    const line = params.snapshot.lineItems[0]!;
    const grantRes = await deps.creditService.grantCredits(ctx, {
      tx: params.tx,
      idempotencyKey: `sub:grant:${params.sourceRefId}:credit_pack`,
      points: line.monthlyGrantPoints * line.quantity,
      bucketCategory: 'TOPUP',
      priority: 3,
      expiresAt: addDays(params.anchorTime, line.validDays ?? 365),
      refundable: true,
      unitValueMicros: line.effectiveUnitValueMicros ?? 0,
      sourceDomain: 'subscription',
      sourceType: 'CREDIT_PACK_PURCHASE',
      sourceRefId: params.sourceRefId,
      meta: { skuCode: line.skuCode, skuVersion: line.skuVersion, quantity: line.quantity },
    });
    if (grantRes.afterCommit) afterCommits.push(grantRes.afterCommit);
    return { afterCommit: () => runAllAfterCommits(afterCommits) };
  }

  // P1-6：统一事务锁序 subscriptions (FOR UPDATE) -> subscription_credit_schedules -> credit_accounts
  const sub = await deps.subStore.ensureAndLockSubscription(params.tx, params.tenantId, params.anchorTime);

  // 幂等短路
  if (params.bizType !== 'ADDON_PURCHASE' && sub.lastOrderId === params.sourceRefId) {
    return { afterCommit: async () => undefined };
  }

  // P1-2：快照前提一致性校验（防止 exclusiveGroup 旧单补单后新单覆盖破坏状态）
  assertFulfillmentPreconditionOrThrowConflict(params.bizType, sub, params.snapshot);

  // 执行 6 类状态跃迁、995 积分入账与发分计划表（含 P0-4 提前续费低配写 pending_effective_at）
  await executeBizTypeMutation(deps, params, sub, ctx, afterCommits);

  // 同事务原子刷新 tenants.status 与 tenants.entitlements_snapshot
  await deps.entitlementSync.syncInTx(params.tx, params.tenantId, params.anchorTime);

  return { afterCommit: () => runAllAfterCommits(afterCommits) };
}
```

---

## 4. 退款策略注册表与安全时序

### 4.1 994 最小通用钩子对齐（吸收 P0-1 & P1-1，严格业务无关）

```ts
// apps/api/src/modules/order/order-fulfillment.registry.ts（拟小幅扩展，100% 向后兼容）
export interface OrderFulfillmentHandler {
  onOrderPaid(ctx: OrderFulfillmentContext): Promise<OrderPaidFulfillmentResult | void>;
  /** P1-1：常规退款创建前可选业务校验钩子（防绕过策略门禁；双付独立退款不触发） */
  beforeRefundCreate?(ctx: {
    readonly tx: OrderTxHandle;
    readonly order: OrderEntity;
    readonly amountMicros: number;
    readonly idempotencyKey: string;
    readonly traceId: TraceId;
  }): Promise<void>;
  /** P0-1：对齐 onOrderPaid 支持可选返回 { afterCommit }，在 PG 提交后执行 Redis 刷新与会话强踢 */
  onOrderRefunded?(
    ctx: OrderFulfillmentContext & { readonly refund: RefundOrderEntity },
  ): Promise<OrderPaidFulfillmentResult | void>;
}
```

### 4.2 三类策略纯函数（吸收 P0-5：过滤已退行 + 按订单自身服务期折算）

```ts
// packages/billing/src/domain/refund-policy.ts（拟新增核心逻辑）
export function evaluateSubscriptionRefundPolicy(input: {
  readonly refundMode: SubscriptionRefundMode;
  readonly orderPayableMicros: number;
  readonly orderRefundedMicros: number;
  readonly bizSnapshot: SubscriptionOrderBizSnapshot;
  readonly alreadyRefundedLineItemIds: readonly string[];
  readonly targetLineItemIds?: readonly string[];
  readonly creditBatchUsage: { readonly grantedPoints: number; readonly remainingPoints: number };
  /** P0-5：严格取自订单自身 servicePeriodStart/End（而非 subscriptions 当前已被后续续费改写的周期） */
  readonly orderServicePeriod: { readonly start: Date; readonly end: Date } | null;
  readonly currentQuota: { readonly maxStores: number; readonly maxSubAccounts: number };
  /** P0-3：activeSubAccounts 严格对齐 996 口径（仅 store_manager/store_operator，不含 tenant_owner） */
  readonly activeUsage: { readonly activeStores: number; readonly activeSubAccounts: number };
  readonly now: Date;
}): SubscriptionRefundPreviewResult {
  const remainingOrderRefundable = Math.max(0, input.orderPayableMicros - input.orderRefundedMicros);

  if (input.refundMode === 'GOODWILL_ALLOWANCE') {
    return {
      allowed: remainingOrderRefundable > 0,
      blocked: false,
      blockReasons: [],
      maxRefundableMicros: remainingOrderRefundable,
      willRevokeEntitlements: false,
      willRevokeCredits: false,
      effectiveLineItemIds: [],
    };
  }

  // 1. 过滤历史已 ROLLED_BACK 的明细行；若选中主套餐行则强制连带同单未退 Add-on 行（守住 Co-termination）
  const excluded = new Set(input.alreadyRefundedLineItemIds);
  const availableLines = input.bizSnapshot.lineItems.filter((l) => !excluded.has(l.lineItemId));
  let targetLines = input.targetLineItemIds?.length
    ? availableLines.filter((l) => input.targetLineItemIds!.includes(l.lineItemId))
    : availableLines;
  if (targetLines.some((l) => l.skuType === 'PLAN')) {
    targetLines = availableLines; // 退主套餐强制连带同单全部剩余 Add-on
  }

  const blockReasons: RefundBlockReason[] = [];
  let sumCapMicros = 0n;
  let deltaStoresToRemove = 0;
  let deltaSubAccountsToRemove = 0;
  let willRevokeCredits = false;

  for (const line of targetLines) {
    if (line.skuType === 'TRIAL_PACK' || line.skuType === 'CREDIT_PACK') {
      willRevokeCredits = true;
      const granted = BigInt(Math.max(0, input.creditBatchUsage.grantedPoints));
      const remain = BigInt(Math.max(0, Math.min(input.creditBatchUsage.remainingPoints, Number(granted))));
      sumCapMicros += granted > 0n ? (BigInt(line.payAmountMicros) * remain) / granted : 0n;
    } else if (line.skuType === 'PLAN') {
      willRevokeCredits = true;
      const { remainDays, totalDays } = computeRemainingAndTotalDays(input.orderServicePeriod, input.now);
      const timeCap = (BigInt(line.payAmountMicros) * BigInt(remainDays)) / BigInt(totalDays);
      const issued = BigInt(Math.max(0, input.creditBatchUsage.grantedPoints));
      const remainPts = BigInt(Math.max(0, Math.min(input.creditBatchUsage.remainingPoints, Number(issued))));
      const creditCap = issued > 0n ? (BigInt(line.payAmountMicros) * remainPts) / issued : timeCap;
      sumCapMicros += timeCap < creditCap ? timeCap : creditCap;
    } else if (line.skuType === 'ADDON') {
      const q = Math.max(1, line.quantity);
      deltaStoresToRemove += Number(line.quotaSnapshot.deltaStores ?? 0) * q;
      deltaSubAccountsToRemove += Number(line.quotaSnapshot.deltaSubAccounts ?? 0) * q;
      const { remainDays, totalDays } = computeRemainingAndTotalDays(input.orderServicePeriod, input.now);
      sumCapMicros += (BigInt(line.payAmountMicros) * BigInt(remainDays)) / BigInt(totalDays);
    }
  }

  if (deltaStoresToRemove > 0) {
    const nextMaxStores = Math.max(1, input.currentQuota.maxStores - deltaStoresToRemove);
    if (input.activeUsage.activeStores > nextMaxStores) {
      blockReasons.push({
        resource: 'stores',
        currentActive: input.activeUsage.activeStores,
        limitAfterRevoke: nextMaxStores,
        excessCount: input.activeUsage.activeStores - nextMaxStores,
      });
    }
  }
  if (deltaSubAccountsToRemove > 0) {
    const nextMaxSub = Math.max(0, input.currentQuota.maxSubAccounts - deltaSubAccountsToRemove);
    if (input.activeUsage.activeSubAccounts > nextMaxSub) {
      blockReasons.push({
        resource: 'sub_accounts',
        currentActive: input.activeUsage.activeSubAccounts,
        limitAfterRevoke: nextMaxSub,
        excessCount: input.activeUsage.activeSubAccounts - nextMaxSub,
      });
    }
  }

  const maxRefundableMicros = Math.min(remainingOrderRefundable, Number(sumCapMicros));
  const blocked = blockReasons.length > 0;
  return {
    allowed: !blocked && maxRefundableMicros > 0,
    blocked,
    blockReasons,
    maxRefundableMicros: blocked ? 0 : maxRefundableMicros,
    willRevokeEntitlements: true,
    willRevokeCredits, // P0-5：仅单退 Add-on 时为 false，回调严禁调 995 revokeBySource
    effectiveLineItemIds: targetLines.map((l) => l.lineItemId),
  };
}
```

### 4.3 先落库 + 5xx 保留 `PENDING` + `afterCommit`（吸收 P0-1 / P0-2 / P1-3）

```ts
// apps/api/src/modules/subscription/subscription-refund.service.ts（拟新增核心骨架）
async function createSubscriptionRefund(adminCtx: TenantContext, input: CreateSubscriptionRefundInput) {
  const { order } = await deps.orderService.getAdminOrderDetail(input.orderId); // P2-2：直接复用 994
  const targetTenantCtx: TenantContext = { ...adminCtx, tenantId: order.tenantId }; // P1-3：覆写租户上下文

  const preview = await previewRefundWithOrder(targetTenantCtx, order, input);
  if (preview.blocked) {
    throw AppError.of({
      code: 'SUBSCRIPTION_REFUND_BLOCKED',
      httpStatus: 409,
      message: '撤销该增购项将导致当前活跃门店或子账号超出配额，请先释放超额资源后再退款',
      meta: { blockReasons: preview.blockReasons },
    });
  }
  if (input.amountMicros > preview.maxRefundableMicros) {
    throw AppError.of({
      code: 'REFUND_AMOUNT_EXCEEDED',
      httpStatus: 422,
      message: `退款金额超出策略允许上限（最大可退 ${preview.maxRefundableMicros} 微元）`,
      meta: { maxRefundableMicros: preview.maxRefundableMicros },
    });
  }

  // 1. 调用 994 前预落库（同时被 beforeRefundCreate 校验与 onOrderRefunded 反查）
  const record = await deps.subStore.upsertRefundRecordInitiated(order.tenantId, {
    orderId: order.id,
    idempotencyKey: input.idempotencyKey,
    refundMode: input.refundMode,
    targetLineItemIds: preview.effectiveLineItemIds,
    amountMicros: input.amountMicros,
    reason: input.reason,
    calcSnapshot: preview,
    operatorUserId: adminCtx.userId,
  });

  // 2. 透传 994（P0-2：仅明确非重试 4xx 标 FAILED；5xx/超时保持 PENDING 待异步回调/syncStatus）
  try {
    const res = await deps.refundService.createRefund(adminCtx, {
      orderId: order.id,
      amountMicros: input.amountMicros,
      reason: input.reason,
      idempotencyKey: input.idempotencyKey,
    });
    await deps.subStore.bindRefundOrderId(order.tenantId, record.id, res.refund.id);
    return { refund: res.refund, order: res.order, refundRecordId: record.id };
  } catch (err) {
    const isExplicit4xx =
      err instanceof AppError && !err.retryable && err.httpStatus >= 400 && err.httpStatus < 500;
    if (isExplicit4xx) {
      await deps.subStore.markRefundRecordFailedIfPending(order.tenantId, record.id);
    }
    throw err;
  }
}
```

---

## 5. 降级超额倒序冻结与三大守护任务

### 5.1 996 对齐口径超额倒序冻结（吸收 P0-3 & P2-4）

```ts
// 996 store.store.ts 拟新增窄方法（显式 tenantId 过滤，零数据删除）
async function freezeExcessStoresDesc(
  tx: TenantTx,
  tenantId: TenantId,
  maxStores: number,
): Promise<{ readonly frozenStoreIds: StoreId[]; readonly affectedUserIds: UserId[] }> {
  const safeLimit = Math.max(1, Math.trunc(maxStores)); // 硬不变量：强制保留最早 1 家总店
  const activeStores = await tx
    .select({ id: stores.id, createdAt: stores.createdAt })
    .from(stores)
    .where(and(eq(stores.tenantId, tenantId), eq(stores.status, 'ACTIVE'), isNull(stores.deletedAt)))
    .orderBy(asc(stores.createdAt), asc(stores.id));

  if (activeStores.length <= safeLimit) return { frozenStoreIds: [], affectedUserIds: [] };

  const toFreeze = activeStores.slice(safeLimit).map((s) => s.id as StoreId);
  await tx
    .update(stores)
    .set({ status: 'FROZEN', updatedAt: new Date() })
    .where(and(eq(stores.tenantId, tenantId), inArray(stores.id, toFreeze)));

  const affectedUserIds = await storeMemberPort.listNonOwnerIdsByStores(tenantId, toFreeze, tx);
  return { frozenStoreIds: toFreeze, affectedUserIds };
}

// 996 team-member.store.ts 拟新增窄方法（P0-3：严格对齐 userRepository.countActiveSubAccounts 口径，不含 tenant_owner）
async function disableExcessSubAccountsDesc(
  tx: TenantTx,
  tenantId: TenantId,
  maxSubAccounts: number,
): Promise<{ readonly disabledUserIds: UserId[] }> {
  const safeLimit = Math.max(0, Math.trunc(maxSubAccounts));
  const activeSubAccounts = await tx
    .select({ id: users.id, createdAt: users.createdAt })
    .from(users)
    .where(
      and(
        eq(users.tenantId, tenantId),
        eq(users.status, 'ACTIVE'),
        inArray(users.role, ['store_manager', 'store_operator']),
      ),
    )
    .orderBy(asc(users.createdAt), asc(users.id));

  if (activeSubAccounts.length <= safeLimit) return { disabledUserIds: [] };

  // 保留前 safeLimit 个最早创建的非老板子账号，倒序停用其余超额子账号（tenant_owner 永不受影响）
  const toDisable = activeSubAccounts.slice(safeLimit).map((u) => u.id as UserId);
  await tx
    .update(users)
    .set({ status: 'DISABLED', updatedAt: new Date() })
    .where(and(eq(users.tenantId, tenantId), inArray(users.id, toDisable)));

  return { disabledUserIds: toDisable };
}
```
