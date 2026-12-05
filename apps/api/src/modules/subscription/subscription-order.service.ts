import {
  addCalendarMonths,
  billingCycleToMonths,
  buildTenantEntitlementsSnapshot,
  calculateDynamicAddonQuote,
  calculateRenewalPeriod,
  calculateSkuCycleQuote,
  calculateSubscriptionUpgradeQuote,
  diffDaysCeil,
  diffTotalDays,
  evaluateSkuEligibility,
  PLAN_CATALOG,
  type PricingCatalogSkuView,
} from '@lingshu/billing';
import {
  AppError,
  PLAN_CODE_RANKS,
  SUBSCRIPTION_BIZ_DOMAIN,
  type BillingCycle,
  type CatalogSkuEntity,
  type PlanCode,
  type SubscriptionAddonId,
  type SubscriptionDowngradeBody,
  type SubscriptionOrderBizType,
  type SubscriptionStatus,
  type TenantContext,
} from '@lingshu/shared';
import type { CatalogService } from '../catalog-pricing/catalog.service.js';
import type { OrderQueryPort } from '../order/order-query.port.js';
import type { OrderService } from '../order/order.service.js';
import type { StoreSubscriptionPort } from '../store/store-query.port.js';
import type { TeamSubscriptionPort } from '../team/team-query.port.js';
import type { TenantEntitlementPort } from '../tenant/tenant-query.port.js';
import {
  addDays,
  type QuotaExcessWarning,
  type SubscriptionAddonEntity,
  type SubscriptionEntity,
  type SubscriptionOrderBizSnapshot,
  type SubscriptionOrderLineItem,
} from './domain/subscription.types.js';
import type { EntitlementSyncService } from './entitlement-sync.service.js';
import type { SubscriptionStore } from './subscription.store.js';

export interface SubscriptionOrderServiceDeps {
  readonly subStore: SubscriptionStore;
  readonly catalogService: CatalogService;
  readonly orderService: OrderService;
  readonly orderQueryPort: OrderQueryPort;
  readonly tenantEntitlementPort: TenantEntitlementPort;
  readonly storeSubscriptionPort: StoreSubscriptionPort;
  readonly teamSubscriptionPort: TeamSubscriptionPort;
  readonly entitlementSync: EntitlementSyncService;
}

export type SubscriptionOrderService = ReturnType<typeof createSubscriptionOrderService>;

function toPricingSkuView(sku: CatalogSkuEntity): PricingCatalogSkuView {
  return {
    skuCode: sku.skuCode,
    skuType: sku.skuType,
    planCode: sku.planCode,
    version: sku.version,
    basePriceMicros: sku.basePriceMicros,
    cycleDiscounts: sku.cycleDiscounts,
    payload: sku.payload,
  };
}

function assertFormalSubscriptionForUpsell(status: SubscriptionStatus, allowed: readonly SubscriptionStatus[]): void {
  if (!allowed.includes(status)) {
    throw AppError.of({
      code: 'SUBSCRIPTION_NOT_ACTIVE',
      httpStatus: 403,
      action: 'UPGRADE_PLAN',
      message: '请先开通正式订阅套餐后再购买算力加油包或增购席位',
    });
  }
}

/** 计算当前账单月的剩余天数与总天数（用于同周期升级补发当月积分差额） */
function computeCurrentBillMonthDays(
  periodStart: Date,
  periodEnd: Date,
  now: Date,
): { readonly remainMonthDays: number; readonly totalMonthDays: number } {
  let cursor = new Date(periodStart.getTime());
  for (let i = 0; i < 120; i++) {
    const next = addCalendarMonths(cursor, 1);
    const boundedNext = next.getTime() > periodEnd.getTime() ? periodEnd : next;
    if (now.getTime() < boundedNext.getTime() || boundedNext.getTime() >= periodEnd.getTime()) {
      return {
        remainMonthDays: diffDaysCeil(now, boundedNext),
        totalMonthDays: diffTotalDays(cursor, boundedNext),
      };
    }
    cursor = boundedNext;
  }
  return { remainMonthDays: diffDaysCeil(now, periodEnd), totalMonthDays: diffTotalDays(periodStart, periodEnd) };
}

/**
 * 984 商业报价、建单与预约降级服务（FR-01 ~ FR-08）：
 * 仅编排 985 商品目录、994 订单中心、996 租户/门店/团队窄端口与 @lingshu/billing 纯函数。
 */
export function createSubscriptionOrderService(deps: SubscriptionOrderServiceDeps) {
  async function loadCurrentSubAndAddons(tenantId: TenantContext['tenantId'], now: Date): Promise<{
    sub: SubscriptionEntity | null;
    status: SubscriptionStatus;
    activeAddons: SubscriptionAddonEntity[];
  }> {
    return deps.subStore.runInTenantTx(tenantId, async (tx) => {
      const sub = await deps.subStore.findByTenant(tx, tenantId);
      const activeAddons = await deps.subStore.listActiveAddons(tx, tenantId, now);
      return { sub, status: sub?.status ?? 'INACTIVE', activeAddons };
    });
  }

  async function computeExcessWarning(
    tenantId: TenantContext['tenantId'],
    targetPlanCode: PlanCode,
    retainedAddons: readonly SubscriptionAddonEntity[],
    now: Date,
  ): Promise<QuotaExcessWarning> {
    const [activeStores, activeSubAccounts] = await Promise.all([
      deps.storeSubscriptionPort.countActiveStores(tenantId),
      deps.teamSubscriptionPort.countActiveSubAccounts(tenantId),
    ]);
    const targetSnap = buildTenantEntitlementsSnapshot({
      planCode: targetPlanCode,
      subscriptionStatus: 'ACTIVE',
      activeAddons: retainedAddons.map((a) => ({ quantity: a.quantity, quotaSnapshot: a.quotaSnapshot })),
      now,
    });
    return {
      excessStores: Math.max(0, activeStores - targetSnap.maxStores),
      excessSubAccounts: Math.max(0, activeSubAccounts - targetSnap.maxSubAccounts),
      currentActiveStores: activeStores,
      currentActiveSubAccounts: activeSubAccounts,
      targetMaxStores: targetSnap.maxStores,
      targetMaxSubAccounts: targetSnap.maxSubAccounts,
    };
  }

  /** 内部复用：计算新购主套餐 / 9.9 元体验包 / 加油包报价与不可变快照 */
  async function buildPurchaseQuote(
    ctx: TenantContext,
    input: { readonly skuCode: string; readonly billingCycle?: BillingCycle; readonly quantity?: number },
    now: Date = new Date(),
  ) {
    const sku = await deps.catalogService.getActiveSkuByCode(input.skuCode);
    const { status } = await loadCurrentSubAndAddons(ctx.tenantId, now);
    const qty = Math.max(1, Math.trunc(input.quantity ?? 1));

    if (sku.skuType === 'ADDON') {
      throw AppError.validation({ skuCode: ['增购项请通过 Add-on 专属接口下单'] });
    }

    let bizType: SubscriptionOrderBizType;
    let cycle: BillingCycle = input.billingCycle ?? 'MONTHLY';
    let servicePeriodStart: string | null = null;
    let servicePeriodEnd: string | null = null;
    let exclusiveGroup: string | undefined;
    let bizRefId: string | undefined;

    if (sku.skuType === 'TRIAL_PACK') {
      if (status !== 'INACTIVE') {
        throw AppError.of({
          code: 'SUBSCRIPTION_ELIGIBILITY_DENIED',
          httpStatus: 403,
          message: '仅未订阅的新注册商家可购买新手体验包',
        });
      }
      const [tenantFacts, hasEverPaid, prevTrialOrders] = await Promise.all([
        deps.tenantEntitlementPort.getTenantRegisteredAt(ctx.tenantId),
        deps.orderQueryPort.hasPaidOrder(ctx.tenantId),
        deps.orderQueryPort.listOrdersByBizRef(ctx.tenantId, SUBSCRIPTION_BIZ_DOMAIN, sku.skuCode, {
          paymentStatuses: ['PAID', 'PARTIAL_REFUNDED'],
        }),
      ]);
      // BR-02：9.9 元体验包与 KYB 实名认证 100% 正交解耦，显式剥离 requireKybApproved
      const ruleWithoutKyb = sku.eligibilityRule
        ? { ...sku.eligibilityRule, requireKybApproved: false }
        : null;
      const eligibility = evaluateSkuEligibility(
        ruleWithoutKyb,
        {
          registeredAt: tenantFacts.registeredAt,
          purchasedCount: prevTrialOrders.length,
          hasEverPaid,
          kybApproved: tenantFacts.kybApproved,
        },
        now,
      );
      if (!eligibility.eligible) {
        throw AppError.of({
          code: 'SUBSCRIPTION_ELIGIBILITY_DENIED',
          httpStatus: 403,
          message: `不满足体验包购买资格（${eligibility.reasonCode}）`,
          meta: { reasonCode: eligibility.reasonCode },
        });
      }
      bizType = 'TRIAL_PACK_PURCHASE';
      cycle = 'MONTHLY';
      exclusiveGroup = 'subscription_change';
      bizRefId = sku.skuCode;
      servicePeriodStart = now.toISOString();
      servicePeriodEnd = addDays(now, sku.payload.validDays ?? 30).toISOString();
    } else if (sku.skuType === 'PLAN') {
      if (status !== 'INACTIVE' && status !== 'TRIAL' && status !== 'FROZEN_READONLY') {
        throw AppError.of({
          code: 'BILLING_INVALID_TRANSITION',
          httpStatus: 409,
          message: '当前已有生效中的正式订阅，请使用升级或续费入口',
        });
      }
      bizType = 'PLAN_PURCHASE';
      exclusiveGroup = 'subscription_change';
      bizRefId = sku.skuCode;
      servicePeriodStart = now.toISOString();
      servicePeriodEnd = addCalendarMonths(now, billingCycleToMonths(cycle)).toISOString();
    } else {
      // CREDIT_PACK：BR-17 仅正式订阅生效中/预约降级/宽限期允许购买
      assertFormalSubscriptionForUpsell(status, ['ACTIVE', 'PENDING_DOWNGRADE', 'GRACE_PERIOD']);
      bizType = 'CREDIT_PACK_PURCHASE';
      cycle = 'MONTHLY';
      bizRefId = sku.skuCode;
    }

    const quote = calculateSkuCycleQuote(toPricingSkuView(sku), cycle);
    const effectiveQty = sku.skuType === 'CREDIT_PACK' ? qty : 1;
    const listAmountMicros = quote.listAmountMicros * effectiveQty;
    const payAmountMicros = quote.payAmountMicros * effectiveQty;

    const lineItem: SubscriptionOrderLineItem = {
      lineItemId: `li_${sku.skuCode}_1`,
      skuCode: sku.skuCode,
      skuVersion: sku.version,
      skuType: sku.skuType,
      planCode: sku.planCode,
      billingCycle: sku.skuType === 'PLAN' ? cycle : null,
      quantity: effectiveQty,
      listAmountMicros,
      payAmountMicros,
      monthlyGrantPoints:
        sku.skuType === 'PLAN'
          ? Math.max(0, Math.trunc(sku.payload.monthlyGrantPoints ?? 0))
          : quote.grantPoints,
      bonusGrantPoints: quote.bonusGrantPoints,
      validDays: sku.payload.validDays ?? null,
      effectiveUnitValueMicros: quote.effectiveUnitValueMicros,
      quotaSnapshot: { ...sku.payload },
    };

    const bizSnapshot: SubscriptionOrderBizSnapshot = {
      schemaVersion: 1,
      bizType,
      servicePeriodStart,
      servicePeriodEnd,
      lineItems: [lineItem],
    };

    return {
      bizType,
      sku,
      cycle,
      exclusiveGroup,
      bizRefId,
      listAmountMicros,
      discountAmountMicros: Math.max(0, listAmountMicros - payAmountMicros),
      payableAmountMicros: payAmountMicros,
      grantPoints: quote.grantPoints * effectiveQty,
      bonusGrantPoints: quote.bonusGrantPoints * effectiveQty,
      bizSnapshot,
    };
  }

  /** 内部复用：计算途中升级报价（自动识别同周期补差 / 短升长周期） */
  async function buildUpgradeQuote(
    ctx: TenantContext,
    input: { readonly targetSkuCode: string; readonly targetBillingCycle?: BillingCycle },
    now: Date = new Date(),
  ) {
    const { sub, status, activeAddons } = await loadCurrentSubAndAddons(ctx.tenantId, now);
    if (!sub || (status !== 'ACTIVE' && status !== 'PENDING_DOWNGRADE')) {
      throw AppError.of({
        code: 'SUBSCRIPTION_NOT_ACTIVE',
        httpStatus: 403,
        action: 'UPGRADE_PLAN',
        message: '仅正式订阅生效中支持途中升级套餐',
      });
    }

    const [fromSku, toSku] = await Promise.all([
      sub.skuCode
        ? deps.catalogService.getActiveSkuByCode(sub.skuCode).catch(() => deps.catalogService.getActiveSkuByPlanCode(sub.planCode))
        : deps.catalogService.getActiveSkuByPlanCode(sub.planCode),
      deps.catalogService.getActiveSkuByCode(input.targetSkuCode),
    ]);

    if (toSku.skuType !== 'PLAN' || !toSku.planCode) {
      throw AppError.validation({ targetSkuCode: ['升级目标必须为在售正式主套餐'] });
    }

    const targetCycle = input.targetBillingCycle ?? sub.billingCycle;
    const totalPeriodDays = diffTotalDays(sub.currentPeriodStart, sub.currentPeriodEnd);
    const remainingPeriodDays = diffDaysCeil(now, sub.currentPeriodEnd);
    const { remainMonthDays, totalMonthDays } = computeCurrentBillMonthDays(
      sub.currentPeriodStart,
      sub.currentPeriodEnd,
      now,
    );

    const upgradeQuote = calculateSubscriptionUpgradeQuote({
      fromSku: toPricingSkuView(fromSku),
      toSku: toPricingSkuView(toSku),
      currentCycle: sub.billingCycle,
      targetCycle,
      remainingPeriodDays,
      totalPeriodDays,
      remainingBillMonthDays: remainMonthDays,
      totalBillMonthDays: totalMonthDays,
      activeAddons: activeAddons.map((a) => ({
        addonId: a.id,
        skuCode: a.skuCode,
        skuVersion: a.skuVersion,
        quantity: a.quantity,
        monthlyUnitPriceMicros: a.unitPriceMicros,
      })),
    });

    const planLine: SubscriptionOrderLineItem = {
      lineItemId: `li_upgrade_${toSku.skuCode}`,
      skuCode: toSku.skuCode,
      skuVersion: toSku.version,
      skuType: 'PLAN',
      planCode: toSku.planCode,
      billingCycle: targetCycle,
      quantity: 1,
      listAmountMicros: upgradeQuote.planPayDeltaMicros,
      payAmountMicros: upgradeQuote.planPayDeltaMicros,
      monthlyGrantPoints: Math.max(0, Math.trunc(toSku.payload.monthlyGrantPoints ?? 0)),
      bonusGrantPoints: upgradeQuote.immediateYearlyBonusPoints,
      validDays: null,
      effectiveUnitValueMicros: null,
      quotaSnapshot: { ...toSku.payload },
    };

    const addonLines: SubscriptionOrderLineItem[] = upgradeQuote.addonAlignLines.map((line, idx) => {
      const origin = activeAddons.find((a) => a.id === line.addonId)!;
      return {
        lineItemId: `li_addon_align_${idx + 1}`,
        skuCode: origin.skuCode,
        skuVersion: origin.skuVersion,
        skuType: 'ADDON',
        planCode: null,
        billingCycle: null,
        quantity: origin.quantity,
        listAmountMicros: line.alignDeltaMicros,
        payAmountMicros: line.alignDeltaMicros,
        monthlyGrantPoints: 0,
        bonusGrantPoints: 0,
        validDays: null,
        effectiveUnitValueMicros: null,
        quotaSnapshot: { ...origin.quotaSnapshot },
        existingAddonId: origin.id,
      };
    });

    const servicePeriodStart = now.toISOString();
    const servicePeriodEnd =
      upgradeQuote.upgradeMode === 'SAME_CYCLE'
        ? sub.currentPeriodEnd.toISOString()
        : addCalendarMonths(now, billingCycleToMonths(targetCycle)).toISOString();

    const bizSnapshot: SubscriptionOrderBizSnapshot = {
      schemaVersion: 1,
      bizType: 'PLAN_UPGRADE',
      servicePeriodStart,
      servicePeriodEnd,
      lineItems: [planLine, ...addonLines],
      upgradeContext: {
        upgradeMode: upgradeQuote.upgradeMode,
        immediateMonthlyGrantPoints: upgradeQuote.immediateMonthlyGrantPoints,
        immediateYearlyBonusPoints: upgradeQuote.immediateYearlyBonusPoints,
        previousSnapshot: {
          planCode: sub.planCode,
          billingCycle: sub.billingCycle,
          skuCode: sub.skuCode,
          skuVersion: sub.skuVersion,
          currentPeriodStart: sub.currentPeriodStart.toISOString(),
          currentPeriodEnd: sub.currentPeriodEnd.toISOString(),
          status: sub.status,
          pendingPlanCode: sub.pendingPlanCode,
          planSnapshot: sub.planSnapshot,
          monthlyGrantPoints: Math.max(0, Math.trunc(fromSku.payload.monthlyGrantPoints ?? 0)),
          previousAddonExpires: activeAddons.map((a) => ({
            addonId: a.id,
            expiresAt: a.expiresAt.toISOString(),
          })),
        },
      },
    };

    return {
      fromPlanCode: sub.planCode,
      toPlanCode: toSku.planCode,
      currentCycle: sub.billingCycle,
      ...upgradeQuote,
      servicePeriodStart,
      servicePeriodEnd,
      bizSnapshot,
    };
  }

  /** 内部复用：计算增购 Add-on 同日到期对齐报价 */
  async function buildAddonQuote(
    ctx: TenantContext,
    input: { readonly addonSkuCode: string; readonly quantity: number },
    now: Date = new Date(),
  ) {
    const { sub, status } = await loadCurrentSubAndAddons(ctx.tenantId, now);
    assertFormalSubscriptionForUpsell(status, ['ACTIVE', 'PENDING_DOWNGRADE']);
    const sku = await deps.catalogService.getActiveSkuByCode(input.addonSkuCode);
    if (sku.skuType !== 'ADDON') {
      throw AppError.validation({ addonSkuCode: ['目标商品不是增购项（ADDON）'] });
    }

    const remainingDays = Math.max(1, diffDaysCeil(now, sub!.currentPeriodEnd));
    const quote = calculateDynamicAddonQuote({
      addonSku: toPricingSkuView(sku),
      quantity: input.quantity,
      remainingDays,
      cycleDays: 30,
    });

    const lineItem: SubscriptionOrderLineItem = {
      lineItemId: `li_addon_${sku.skuCode}_1`,
      skuCode: sku.skuCode,
      skuVersion: sku.version,
      skuType: 'ADDON',
      planCode: null,
      billingCycle: null,
      quantity: quote.quantity,
      listAmountMicros: quote.payAmountMicros,
      payAmountMicros: quote.payAmountMicros,
      monthlyUnitPriceMicros: quote.monthlyUnitPriceMicros,
      monthlyGrantPoints: 0,
      bonusGrantPoints: 0,
      validDays: null,
      effectiveUnitValueMicros: null,
      quotaSnapshot: { ...sku.payload },
    };

    const bizSnapshot: SubscriptionOrderBizSnapshot = {
      schemaVersion: 1,
      bizType: 'ADDON_PURCHASE',
      servicePeriodStart: now.toISOString(),
      servicePeriodEnd: sub!.currentPeriodEnd.toISOString(),
      lineItems: [lineItem],
    };

    return {
      ...quote,
      coterminateExpiresAt: sub!.currentPeriodEnd.toISOString(),
      bizSnapshot,
    };
  }

  /** 内部复用：计算主套餐 + 保留 Add-on 合并续费报价（含移除 Add-on 超额预警） */
  async function buildRenewalQuote(
    ctx: TenantContext,
    input: {
      readonly billingCycle?: BillingCycle;
      readonly targetPlanCode?: PlanCode;
      readonly retainedAddonIds?: readonly SubscriptionAddonId[];
    },
    now: Date = new Date(),
  ) {
    const { sub, status, activeAddons } = await loadCurrentSubAndAddons(ctx.tenantId, now);
    if (
      !sub ||
      (status !== 'ACTIVE' &&
        status !== 'PENDING_DOWNGRADE' &&
        status !== 'GRACE_PERIOD' &&
        status !== 'FROZEN_READONLY')
    ) {
      throw AppError.of({
        code: 'BILLING_INVALID_TRANSITION',
        httpStatus: 409,
        message: '当前订阅状态不支持续费，请先新购正式套餐',
      });
    }

    const targetPlanCode = input.targetPlanCode ?? sub.pendingPlanCode ?? sub.planCode;
    if (targetPlanCode === 'TRIAL') {
      throw AppError.of({
        code: 'SUBSCRIPTION_DOWNGRADE_NOT_ALLOWED',
        httpStatus: 409,
        message: '不允许续费或降级至新手体验版',
      });
    }

    const targetCycle = input.billingCycle ?? sub.billingCycle;
    const planSku = await deps.catalogService.getActiveSkuByPlanCode(targetPlanCode);
    const planQuote = calculateSkuCycleQuote(toPricingSkuView(planSku), targetCycle);
    const renewalPeriod = calculateRenewalPeriod({
      status,
      currentPeriodEnd: sub.currentPeriodEnd,
      targetCycle,
      now,
    });
    // P1-2：提前续费禁止直接指定更高档位（避免不补差白嫖当期剩余天数高配权益），升档请走途中升级入口
    if (renewalPeriod.isAdvanceRenewal && PLAN_CODE_RANKS[targetPlanCode] > PLAN_CODE_RANKS[sub.planCode]) {
      throw AppError.of({
        code: 'SUBSCRIPTION_UPGRADE_NOT_ALLOWED',
        httpStatus: 409,
        message: '提前续费不支持直接切换至更高档位套餐，请使用途中升级入口补差升档',
      });
    }

    const retainedSet = input.retainedAddonIds
      ? new Set<string>(input.retainedAddonIds)
      : new Set<string>(activeAddons.map((a) => a.id));
    const retainedAddons = activeAddons.filter((a) => retainedSet.has(a.id));
    const removedAddons = activeAddons.filter((a) => !retainedSet.has(a.id));

    const warning = await computeExcessWarning(ctx.tenantId, targetPlanCode, retainedAddons, now);
    const cycleMonths = BigInt(billingCycleToMonths(targetCycle));

    const planLine: SubscriptionOrderLineItem = {
      lineItemId: `li_renew_plan_${planSku.skuCode}`,
      skuCode: planSku.skuCode,
      skuVersion: planSku.version,
      skuType: 'PLAN',
      planCode: targetPlanCode,
      billingCycle: targetCycle,
      quantity: 1,
      listAmountMicros: planQuote.listAmountMicros,
      payAmountMicros: planQuote.payAmountMicros,
      monthlyGrantPoints: Math.max(0, Math.trunc(planSku.payload.monthlyGrantPoints ?? 0)),
      bonusGrantPoints: planQuote.bonusGrantPoints,
      validDays: null,
      effectiveUnitValueMicros: null,
      quotaSnapshot: { ...planSku.payload },
    };

    const addonLines: SubscriptionOrderLineItem[] = retainedAddons.map((addon, idx) => {
      const addonPay = Number(BigInt(addon.unitPriceMicros) * BigInt(addon.quantity) * cycleMonths);
      return {
        lineItemId: `li_renew_addon_${idx + 1}`,
        skuCode: addon.skuCode,
        skuVersion: addon.skuVersion,
        skuType: 'ADDON',
        planCode: null,
        billingCycle: null,
        quantity: addon.quantity,
        listAmountMicros: addonPay,
        payAmountMicros: addonPay,
        monthlyGrantPoints: 0,
        bonusGrantPoints: 0,
        validDays: null,
        effectiveUnitValueMicros: null,
        quotaSnapshot: { ...addon.quotaSnapshot },
        existingAddonId: addon.id,
      };
    });

    const allLines = [planLine, ...addonLines];
    const totalListMicros = allLines.reduce((s, l) => s + l.listAmountMicros, 0);
    const totalPayMicros = allLines.reduce((s, l) => s + l.payAmountMicros, 0);

    const bizSnapshot: SubscriptionOrderBizSnapshot = {
      schemaVersion: 1,
      bizType: 'PLAN_RENEWAL',
      servicePeriodStart: renewalPeriod.newPeriodStart.toISOString(),
      servicePeriodEnd: renewalPeriod.newPeriodEnd.toISOString(),
      lineItems: allLines,
      renewalContext: {
        targetPlanCode,
        targetBillingCycle: targetCycle,
        retainedAddonIds: retainedAddons.map((a) => a.id),
        removedAddonIds: removedAddons.map((a) => a.id),
        previousPeriodEnd: sub.currentPeriodEnd.toISOString(),
        previousStatus: sub.status,
        previousPlanCode: sub.planCode,
        previousBillingCycle: sub.billingCycle,
        previousPlanSnapshot: sub.planSnapshot,
        previousAddonExpires: retainedAddons.map((a) => ({
          addonId: a.id,
          expiresAt: a.expiresAt.toISOString(),
        })),
      },
    };

    return {
      targetPlanCode,
      targetBillingCycle: targetCycle,
      isAdvanceRenewal: renewalPeriod.isAdvanceRenewal,
      newPeriodStart: renewalPeriod.newPeriodStart.toISOString(),
      newPeriodEnd: renewalPeriod.newPeriodEnd.toISOString(),
      lineItems: allLines,
      totalListMicros,
      totalPayMicros,
      warning,
      bizSnapshot,
    };
  }

  return {
    async previewPurchase(
      ctx: TenantContext,
      input: { readonly skuCode: string; readonly billingCycle?: BillingCycle; readonly quantity?: number },
    ) {
      const q = await buildPurchaseQuote(ctx, input);
      return {
        bizType: q.bizType,
        skuCode: q.sku.skuCode,
        skuVersion: q.sku.version,
        displayName: q.sku.displayName,
        billingCycle: q.cycle,
        listAmountMicros: q.listAmountMicros,
        discountAmountMicros: q.discountAmountMicros,
        payableAmountMicros: q.payableAmountMicros,
        grantPoints: q.grantPoints,
        bonusGrantPoints: q.bonusGrantPoints,
        servicePeriodStart: q.bizSnapshot.servicePeriodStart,
        servicePeriodEnd: q.bizSnapshot.servicePeriodEnd,
      };
    },

    async createPurchaseOrder(
      ctx: TenantContext,
      input: {
        readonly skuCode: string;
        readonly billingCycle?: BillingCycle;
        readonly quantity?: number;
        readonly idempotencyKey: string;
      },
    ) {
      const q = await buildPurchaseQuote(ctx, input);
      return deps.orderService.createOrder(ctx, {
        bizDomain: SUBSCRIPTION_BIZ_DOMAIN,
        bizType: q.bizType,
        bizRefId: q.bizRefId,
        exclusiveGroup: q.exclusiveGroup,
        subject: q.sku.displayName,
        originalAmountMicros: q.listAmountMicros,
        discountAmountMicros: q.discountAmountMicros,
        payableAmountMicros: q.payableAmountMicros,
        itemsSnapshot: q.bizSnapshot.lineItems.map((l) => ({
          skuCode: l.skuCode,
          name: q.sku.displayName,
          quantity: l.quantity,
          unitPriceMicros: Math.trunc(l.payAmountMicros / Math.max(1, l.quantity)),
          subtotalMicros: l.payAmountMicros,
        })),
        bizPayload: { skuCode: q.sku.skuCode, billingCycle: q.cycle, quantity: input.quantity ?? 1 },
        bizSnapshot: q.bizSnapshot as unknown as Record<string, unknown>,
        idempotencyKey: input.idempotencyKey,
      });
    },

    async previewUpgrade(
      ctx: TenantContext,
      input: { readonly targetSkuCode: string; readonly targetBillingCycle?: BillingCycle },
    ) {
      const q = await buildUpgradeQuote(ctx, input);
      return {
        upgradeMode: q.upgradeMode,
        fromPlanCode: q.fromPlanCode,
        toPlanCode: q.toPlanCode,
        currentCycle: q.currentCycle,
        targetCycle: q.targetCycle,
        oldResidualMicros: q.oldResidualMicros,
        newPlanCyclePriceMicros: q.newPlanCyclePriceMicros,
        planPayDeltaMicros: q.planPayDeltaMicros,
        addonAlignLines: q.addonAlignLines,
        totalPayDeltaMicros: q.totalPayDeltaMicros,
        immediateMonthlyGrantPoints: q.immediateMonthlyGrantPoints,
        immediateYearlyBonusPoints: q.immediateYearlyBonusPoints,
        servicePeriodStart: q.servicePeriodStart,
        servicePeriodEnd: q.servicePeriodEnd,
      };
    },

    async createUpgradeOrder(
      ctx: TenantContext,
      input: {
        readonly targetSkuCode: string;
        readonly targetBillingCycle?: BillingCycle;
        readonly idempotencyKey: string;
      },
    ) {
      const q = await buildUpgradeQuote(ctx, input);
      const targetName = PLAN_CATALOG[q.toPlanCode].name;
      return deps.orderService.createOrder(ctx, {
        bizDomain: SUBSCRIPTION_BIZ_DOMAIN,
        bizType: 'PLAN_UPGRADE',
        bizRefId: input.targetSkuCode,
        exclusiveGroup: 'subscription_change',
        subject: `升级至${targetName}`,
        originalAmountMicros: q.totalPayDeltaMicros,
        discountAmountMicros: 0,
        payableAmountMicros: q.totalPayDeltaMicros,
        itemsSnapshot: q.bizSnapshot.lineItems.map((l) => ({
          skuCode: l.skuCode,
          name: l.skuType === 'PLAN' ? `套餐升级（${targetName}）` : `增购项对齐（${l.skuCode}）`,
          quantity: l.quantity,
          unitPriceMicros: Math.trunc(l.payAmountMicros / Math.max(1, l.quantity)),
          subtotalMicros: l.payAmountMicros,
        })),
        bizPayload: { targetSkuCode: input.targetSkuCode, targetBillingCycle: q.targetCycle },
        bizSnapshot: q.bizSnapshot as unknown as Record<string, unknown>,
        idempotencyKey: input.idempotencyKey,
      });
    },

    async previewAddon(ctx: TenantContext, input: { readonly addonSkuCode: string; readonly quantity: number }) {
      const q = await buildAddonQuote(ctx, input);
      return {
        addonSkuCode: q.addonSkuCode,
        addonSkuVersion: q.addonSkuVersion,
        quantity: q.quantity,
        remainingDays: q.remainingDays,
        cycleDays: q.cycleDays,
        monthlyUnitPriceMicros: q.monthlyUnitPriceMicros,
        payAmountMicros: q.payAmountMicros,
        coterminateExpiresAt: q.coterminateExpiresAt,
      };
    },

    async createAddonOrder(
      ctx: TenantContext,
      input: { readonly addonSkuCode: string; readonly quantity: number; readonly idempotencyKey: string },
    ) {
      const q = await buildAddonQuote(ctx, input);
      return deps.orderService.createOrder(ctx, {
        bizDomain: SUBSCRIPTION_BIZ_DOMAIN,
        bizType: 'ADDON_PURCHASE',
        bizRefId: q.addonSkuCode,
        subject: `增购席位（${q.addonSkuCode} x${q.quantity}）`,
        originalAmountMicros: q.payAmountMicros,
        discountAmountMicros: 0,
        payableAmountMicros: q.payAmountMicros,
        itemsSnapshot: q.bizSnapshot.lineItems.map((l) => ({
          skuCode: l.skuCode,
          name: `增购项（${l.skuCode}）`,
          quantity: l.quantity,
          unitPriceMicros: Math.trunc(l.payAmountMicros / Math.max(1, l.quantity)),
          subtotalMicros: l.payAmountMicros,
        })),
        bizPayload: { addonSkuCode: q.addonSkuCode, quantity: q.quantity },
        bizSnapshot: q.bizSnapshot as unknown as Record<string, unknown>,
        idempotencyKey: input.idempotencyKey,
      });
    },

    async previewRenewal(
      ctx: TenantContext,
      input: {
        readonly billingCycle?: BillingCycle;
        readonly targetPlanCode?: PlanCode;
        readonly retainedAddonIds?: readonly SubscriptionAddonId[];
      },
    ) {
      const q = await buildRenewalQuote(ctx, input);
      return {
        targetPlanCode: q.targetPlanCode,
        targetBillingCycle: q.targetBillingCycle,
        isAdvanceRenewal: q.isAdvanceRenewal,
        newPeriodStart: q.newPeriodStart,
        newPeriodEnd: q.newPeriodEnd,
        lineItems: q.lineItems,
        totalListMicros: q.totalListMicros,
        totalPayMicros: q.totalPayMicros,
        warning: q.warning,
      };
    },

    async createRenewalOrder(
      ctx: TenantContext,
      input: {
        readonly billingCycle?: BillingCycle;
        readonly targetPlanCode?: PlanCode;
        readonly retainedAddonIds?: readonly SubscriptionAddonId[];
        readonly idempotencyKey: string;
      },
    ) {
      const q = await buildRenewalQuote(ctx, input);
      const targetName = PLAN_CATALOG[q.targetPlanCode].name;
      return deps.orderService.createOrder(ctx, {
        bizDomain: SUBSCRIPTION_BIZ_DOMAIN,
        bizType: 'PLAN_RENEWAL',
        bizRefId: q.targetPlanCode,
        exclusiveGroup: 'subscription_change',
        subject: `续费${targetName}`,
        originalAmountMicros: q.totalListMicros,
        discountAmountMicros: Math.max(0, q.totalListMicros - q.totalPayMicros),
        payableAmountMicros: q.totalPayMicros,
        itemsSnapshot: q.lineItems.map((l) => ({
          skuCode: l.skuCode,
          name: l.skuType === 'PLAN' ? `主套餐续费（${targetName}）` : `增购项续费（${l.skuCode}）`,
          quantity: l.quantity,
          unitPriceMicros: Math.trunc(l.payAmountMicros / Math.max(1, l.quantity)),
          subtotalMicros: l.payAmountMicros,
        })),
        bizPayload: {
          targetPlanCode: q.targetPlanCode,
          billingCycle: q.targetBillingCycle,
          retainedAddonIds: q.bizSnapshot.renewalContext?.retainedAddonIds ?? [],
        },
        bizSnapshot: q.bizSnapshot as unknown as Record<string, unknown>,
        idempotencyKey: input.idempotencyKey,
      });
    },

    /** FR-07：提交预约下周期降级（仅标记目标并返回超额预警，不立即剥夺当期高配权益） */
    async scheduleDowngrade(ctx: TenantContext, input: SubscriptionDowngradeBody) {
      const now = new Date();
      return deps.subStore.runInTenantTx(ctx.tenantId, async (tx) => {
        const sub = await deps.subStore.ensureAndLockSubscription(tx, ctx.tenantId, now);
        if (sub.status !== 'ACTIVE' && sub.status !== 'PENDING_DOWNGRADE') {
          throw AppError.of({
            code: 'SUBSCRIPTION_DOWNGRADE_NOT_ALLOWED',
            httpStatus: 409,
            message: '仅生效中的正式订阅可预约下周期降级',
          });
        }
        if (sub.pendingEffectiveAt !== null) {
          throw AppError.of({
            code: 'SUBSCRIPTION_DOWNGRADE_NOT_ALLOWED',
            httpStatus: 409,
            message: '当前已提前续费锁定下周期降级计划，如需调整请联系平台客服',
          });
        }
        if (
          input.targetPlanCode === 'TRIAL' ||
          PLAN_CODE_RANKS[input.targetPlanCode] >= PLAN_CODE_RANKS[sub.planCode]
        ) {
          throw AppError.of({
            code: 'SUBSCRIPTION_DOWNGRADE_NOT_ALLOWED',
            httpStatus: 409,
            message: `目标套餐 ${input.targetPlanCode} 必须低于当前套餐 ${sub.planCode} 且不可降级至体验版`,
          });
        }

        const activeAddons = await deps.subStore.listActiveAddons(tx, ctx.tenantId, now);
        const warning = await computeExcessWarning(ctx.tenantId, input.targetPlanCode, activeAddons, now);

        const updated = await deps.subStore.updateSubscription(tx, ctx.tenantId, {
          status: 'PENDING_DOWNGRADE',
          pendingPlanCode: input.targetPlanCode,
          pendingEffectiveAt: null,
          pendingBillingCycle: null,
          pendingPlanSnapshot: null,
          pendingOrderId: null,
        });
        await deps.entitlementSync.syncInTx(tx, ctx.tenantId, now);
        await deps.subStore.appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'subscription.downgrade.scheduled',
          targetType: 'subscription',
          targetId: updated.id,
          traceId: ctx.traceId,
          beforeSnapshot: { status: sub.status, planCode: sub.planCode, pendingPlanCode: sub.pendingPlanCode },
          afterSnapshot: { status: updated.status, pendingPlanCode: updated.pendingPlanCode, warning },
        });

        return {
          status: updated.status,
          currentPlanCode: updated.planCode,
          pendingPlanCode: updated.pendingPlanCode,
          currentPeriodEnd: updated.currentPeriodEnd.toISOString(),
          warning,
        };
      });
    },

    /** FR-08：取消尚未提前续费承接的预约降级，恢复 ACTIVE */
    async cancelDowngrade(ctx: TenantContext) {
      const now = new Date();
      return deps.subStore.runInTenantTx(ctx.tenantId, async (tx) => {
        const sub = await deps.subStore.ensureAndLockSubscription(tx, ctx.tenantId, now);
        if (sub.status !== 'PENDING_DOWNGRADE') {
          throw AppError.of({
            code: 'BILLING_INVALID_TRANSITION',
            httpStatus: 409,
            message: '当前未处于预约降级状态',
          });
        }
        if (sub.pendingEffectiveAt !== null) {
          throw AppError.of({
            code: 'SUBSCRIPTION_DOWNGRADE_NOT_ALLOWED',
            httpStatus: 409,
            message: '已支付提前续费锁定降级计划，无法直接取消预约',
          });
        }

        const updated = await deps.subStore.updateSubscription(tx, ctx.tenantId, {
          status: 'ACTIVE',
          pendingPlanCode: null,
          pendingEffectiveAt: null,
          pendingBillingCycle: null,
          pendingPlanSnapshot: null,
          pendingOrderId: null,
        });
        await deps.entitlementSync.syncInTx(tx, ctx.tenantId, now);
        await deps.subStore.appendAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'subscription.downgrade.cancelled',
          targetType: 'subscription',
          targetId: updated.id,
          traceId: ctx.traceId,
          beforeSnapshot: { status: sub.status, pendingPlanCode: sub.pendingPlanCode },
          afterSnapshot: { status: updated.status, pendingPlanCode: null },
        });

        return {
          status: updated.status,
          planCode: updated.planCode,
          currentPeriodEnd: updated.currentPeriodEnd.toISOString(),
        };
      });
    },
  };
}
