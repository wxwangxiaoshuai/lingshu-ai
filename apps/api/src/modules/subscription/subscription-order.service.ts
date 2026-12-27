import {
  addCalendarMonths,
  billingCycleToMonths,
  buildTenantEntitlementsSnapshot,
  calculateCreditPackQuote,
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
  type SubscriptionDowngradeBody,
  type SubscriptionOrderBizType,
  type SubscriptionStatus,
  type TenantContext,
} from '@lingshu/shared';
import type { CatalogService } from '../catalog-pricing/catalog.service.js';
import type { OrderQueryPort } from '@lingshu/core-domains/order';
import type { OrderService } from '@lingshu/core-domains/order';
import type { TenantEntitlementPort } from '../tenant/tenant-query.port.js';
import {
  addDays,
  extractPlanQuotaOverride,
  type SubscriptionEntity,
  type SubscriptionOrderBizSnapshot,
  type SubscriptionOrderLineItem,
} from '@lingshu/core-domains/subscription';
import type { EntitlementSyncService } from './entitlement-sync.service.js';
import type { SubscriptionStore } from '@lingshu/core-domains/subscription';
import { subscriptionSegmentRepository as segRepo } from '@lingshu/db';

export interface SubscriptionOrderServiceDeps {
  readonly subStore: SubscriptionStore;
  readonly catalogService: CatalogService;
  readonly orderService: OrderService;
  readonly orderQueryPort: OrderQueryPort;
  readonly tenantEntitlementPort: TenantEntitlementPort;
  readonly entitlementSync: EntitlementSyncService;
}

export type SubscriptionOrderService = ReturnType<typeof createSubscriptionOrderService>;

function capturePurchasePrices(sku: CatalogSkuEntity) {
  const pricing = toPricingSkuView(sku);
  return {
    standardMonthlyMicros: calculateSkuCycleQuote(pricing, 'MONTHLY').payAmountMicros,
    standardQuarterlyMicros: calculateSkuCycleQuote(pricing, 'QUARTERLY').payAmountMicros,
  };
}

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

function assertSelfServeSku(sku: CatalogSkuEntity): void {
  if (sku.purchaseChannel === 'CONTACT_SALES') {
    throw AppError.of({
      code: 'CATALOG_CONTACT_SALES_ONLY',
      httpStatus: 403,
      message: '企业定制版仅支持联系销售线下签约，暂不支持商家端自助下单',
    });
  }
}

function assertNotEnterpriseContract(planCode: PlanCode): void {
  if (planCode === 'ENTERPRISE') {
    throw AppError.of({
      code: 'CATALOG_CONTACT_SALES_ONLY',
      httpStatus: 403,
      message: '企业定制版合约变更（升档/续约/降级）请联系专属客户经理在管理端处理',
    });
  }
}

function assertFormalSubscriptionForCreditPack(
  status: SubscriptionStatus,
  allowed: readonly SubscriptionStatus[],
): void {
  if (!allowed.includes(status)) {
    throw AppError.of({
      code: 'SUBSCRIPTION_NOT_ACTIVE',
      httpStatus: 403,
      action: 'UPGRADE_PLAN',
      message: '请先开通正式订阅套餐后再购买能量点加油包',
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
 * 984 商业报价、建单与预约降级服务（商业模式 v2：零月付 Add-on、首月特惠防刷、加油包档位折扣、大客户通道隔离）
 */
export function createSubscriptionOrderService(deps: SubscriptionOrderServiceDeps) {
  async function loadCurrentSub(tenantId: TenantContext['tenantId']): Promise<{
    sub: SubscriptionEntity | null;
    status: SubscriptionStatus;
  }> {
    return deps.subStore.runInTenantTx(tenantId, async (tx) => {
      const sub = await deps.subStore.findByTenant(tx, tenantId);
      return { sub, status: sub?.status ?? 'INACTIVE' };
    });
  }

  /**
   * 退款受理期间（服务段已 PAUSED）拒绝升级与续费（BR-20 / AC-39）。
   * 受理后订阅本身仍是 ACTIVE，必须额外读服务段；独立加油包与新购不走此校验。
   */
  async function assertNoPausedSegments(tenantId: TenantContext['tenantId']): Promise<void> {
    const paused = await deps.subStore.runInTenantTx(tenantId, async (tx) => {
      const rows = await segRepo.listSegmentsByTenant(tx, tenantId);
      return rows.some((seg) => seg.state === 'PAUSED');
    });
    if (!paused) return;
    throw AppError.of({
      code: 'SUBSCRIPTION_REFUND_BLOCKED',
      httpStatus: 409,
      message: '退款处理中，暂不能升级或续费，请待退款完成后再操作',
    });
  }

  /** 内部复用：计算新购主套餐 / 9.9 元体验包 / 加油包报价与不可变快照 */
  async function buildPurchaseQuote(
    ctx: TenantContext,
    input: { readonly skuCode: string; readonly billingCycle?: BillingCycle; readonly quantity?: number },
    now: Date = new Date(),
  ) {
    const sku = await deps.catalogService.getActiveSkuByCode(input.skuCode);
    assertSelfServeSku(sku);
    const { sub, status } = await loadCurrentSub(ctx.tenantId);
    const qty = Math.max(1, Math.trunc(input.quantity ?? 1));

    let bizType: SubscriptionOrderBizType;
    let cycle: BillingCycle = input.billingCycle ?? 'MONTHLY';
    let servicePeriodStart: string | null = null;
    let servicePeriodEnd: string | null = null;
    let exclusiveGroup: string | undefined;
    let bizRefId: string | undefined;
    let isFirstMonthPromo = false;
    let creditPackDiscountBps: number | undefined;

    let listAmountMicros: number;
    let payAmountMicros: number;
    let effectiveQty = 1;
    let grantPoints = 0;
    let bonusGrantPoints = 0;
    let monthlyGrantPoints = 0;
    let effectiveUnitValueMicros: number | null = null;

    if (sku.skuType === 'TRIAL_PACK') {
      if (status !== 'INACTIVE') {
        throw AppError.of({
          code: 'SUBSCRIPTION_ELIGIBILITY_DENIED',
          httpStatus: 403,
          message: '仅未订阅的新注册商家可购买面试体验包',
        });
      }
      const [tenantFacts, hasEverPaid, prevTrialOrders] = await Promise.all([
        deps.tenantEntitlementPort.getTenantRegisteredAt(ctx.tenantId),
        deps.orderQueryPort.hasPaidOrder(ctx.tenantId),
        deps.orderQueryPort.listOrdersByBizRef(ctx.tenantId, SUBSCRIPTION_BIZ_DOMAIN, sku.skuCode, {
          paymentStatuses: ['PAID', 'PARTIAL_REFUNDED'],
        }),
      ]);
      // BR-11：9.9 元体验包与 KYB 实名认证 100% 正交解耦，显式剥离 requireKybApproved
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
      const quote = calculateSkuCycleQuote(toPricingSkuView(sku), 'MONTHLY');
      bizType = 'TRIAL_PACK_PURCHASE';
      cycle = 'MONTHLY';
      exclusiveGroup = 'subscription_change';
      bizRefId = sku.skuCode;
      servicePeriodStart = now.toISOString();
      servicePeriodEnd = addDays(now, sku.payload.validDays ?? 30).toISOString();
      listAmountMicros = quote.listAmountMicros;
      payAmountMicros = quote.payAmountMicros;
      grantPoints = quote.grantPoints;
      monthlyGrantPoints = quote.grantPoints;
    } else if (sku.skuType === 'PLAN') {
      if (status !== 'INACTIVE' && status !== 'TRIAL' && status !== 'FROZEN_READONLY') {
        throw AppError.of({
          code: 'BILLING_INVALID_TRANSITION',
          httpStatus: 409,
          message: '当前已有生效中的正式订阅，请使用升级或续费入口',
        });
      }
      const quote = calculateSkuCycleQuote(toPricingSkuView(sku), cycle);
      bizType = 'PLAN_PURCHASE';
      exclusiveGroup = 'subscription_change';
      bizRefId = sku.skuCode;
      servicePeriodStart = now.toISOString();
      servicePeriodEnd = addCalendarMonths(now, billingCycleToMonths(cycle)).toISOString();
      listAmountMicros = quote.listAmountMicros;
      payAmountMicros = quote.payAmountMicros;
      grantPoints = quote.grantPoints;
      bonusGrantPoints = quote.bonusGrantPoints;
      monthlyGrantPoints = Math.max(0, Math.trunc(sku.payload.monthlyGrantPoints ?? 0));

      // FR-02 / BR-03 / DR-04：声明式首月转正特惠（如 PLAN_LITE 月付 ¥99，每租户终身 1 次）
      if (
        cycle === 'MONTHLY' &&
        sku.cycleDiscounts.firstMonthPromoPriceMicros !== undefined &&
        sub?.hasEverSubscribedFormal !== true
      ) {
        const hasPaidFormal = await deps.orderQueryPort.hasPaidOrder(ctx.tenantId, {
          bizDomain: SUBSCRIPTION_BIZ_DOMAIN,
          bizTypes: ['PLAN_PURCHASE', 'PLAN_UPGRADE', 'PLAN_RENEWAL'],
          paymentStatuses: ['PAID', 'PARTIAL_REFUNDED', 'REFUNDED'],
          fulfillmentStatuses: [],
        });
        if (!hasPaidFormal) {
          isFirstMonthPromo = true;
          listAmountMicros = sku.basePriceMicros;
          payAmountMicros = sku.cycleDiscounts.firstMonthPromoPriceMicros;
        }
      }
    } else {
      // FR-03 / BR-06：CREDIT_PACK 仅正式订阅生效中/预约降级/宽限期可购（含 ENTERPRISE 大客户）
      assertFormalSubscriptionForCreditPack(status, ['ACTIVE', 'PENDING_DOWNGRADE', 'GRACE_PERIOD']);
      const snap = buildTenantEntitlementsSnapshot({
        planCode: sub!.planCode,
        subscriptionStatus: status,
        planQuotaOverride: extractPlanQuotaOverride(sub?.planSnapshot),
        now,
      });
      const packQuote = calculateCreditPackQuote({
        sku: toPricingSkuView(sku),
        quantity: qty,
        creditPackDiscountBps: snap.creditPackDiscountBps,
      });
      bizType = 'CREDIT_PACK_PURCHASE';
      cycle = 'MONTHLY';
      bizRefId = sku.skuCode;
      effectiveQty = packQuote.quantity;
      creditPackDiscountBps = packQuote.discountBps;
      listAmountMicros = packQuote.listAmountMicros;
      payAmountMicros = packQuote.payAmountMicros;
      grantPoints = packQuote.grantPoints;
      monthlyGrantPoints = Math.max(0, Math.trunc(sku.payload.grantPoints ?? 0));
      effectiveUnitValueMicros = packQuote.effectiveUnitValueMicros;
    }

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
      monthlyGrantPoints,
      bonusGrantPoints,
      validDays: sku.payload.validDays ?? null,
      effectiveUnitValueMicros,
      quotaSnapshot: { ...sku.payload },
      ...(sku.skuType === 'PLAN' ? { purchasePrices: capturePurchasePrices(sku) } : {}),
    };

    const bizSnapshot: SubscriptionOrderBizSnapshot = {
      schemaVersion: 1,
      bizType,
      servicePeriodStart,
      servicePeriodEnd,
      ...(isFirstMonthPromo ? { isFirstMonthPromo: true } : {}),
      ...(creditPackDiscountBps !== undefined ? { creditPackDiscountBps } : {}),
      lineItems: [lineItem],
    };

    return {
      bizType,
      sku,
      cycle,
      exclusiveGroup,
      bizRefId,
      isFirstMonthPromo,
      creditPackDiscountBps,
      listAmountMicros,
      discountAmountMicros: Math.max(0, listAmountMicros - payAmountMicros),
      payableAmountMicros: payAmountMicros,
      grantPoints,
      bonusGrantPoints,
      bizSnapshot,
    };
  }

  /** 内部复用：计算途中升级报价（自动识别同周期补差 / 短升长周期，按当期实付残值防套利） */
  async function buildUpgradeQuote(
    ctx: TenantContext,
    input: { readonly targetSkuCode: string; readonly targetBillingCycle?: BillingCycle },
    now: Date = new Date(),
  ) {
    const { sub, status } = await loadCurrentSub(ctx.tenantId);
    if (!sub || (status !== 'ACTIVE' && status !== 'PENDING_DOWNGRADE')) {
      throw AppError.of({
        code: 'SUBSCRIPTION_NOT_ACTIVE',
        httpStatus: 403,
        action: 'UPGRADE_PLAN',
        message: '仅正式订阅生效中支持途中升级套餐',
      });
    }
    assertNotEnterpriseContract(sub.planCode);
    await assertNoPausedSegments(ctx.tenantId);

    const [fromSku, toSku] = await Promise.all([
      sub.skuCode
        ? deps.catalogService.getActiveSkuByCode(sub.skuCode).catch(() => deps.catalogService.getActiveSkuByPlanCode(sub.planCode))
        : deps.catalogService.getActiveSkuByPlanCode(sub.planCode),
      deps.catalogService.getActiveSkuByCode(input.targetSkuCode),
    ]);

    assertSelfServeSku(toSku);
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
      actualCurrentPeriodPaidMicros: sub.currentPeriodPaidMicros,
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
      purchasePrices: capturePurchasePrices(toSku),
    };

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
      lineItems: [planLine],
      upgradeContext: {
        upgradeMode: upgradeQuote.upgradeMode,
        oldResidualMicros: upgradeQuote.oldResidualMicros,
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
          previousPeriodPaidMicros: sub.currentPeriodPaidMicros,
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

  /** 内部复用：计算主套餐续费报价（零 Add-on、零超额冻结预警、禁止大客户自助续费） */
  async function buildRenewalQuote(
    ctx: TenantContext,
    input: {
      readonly billingCycle?: BillingCycle;
      readonly targetPlanCode?: PlanCode;
    },
    now: Date = new Date(),
  ) {
    const { sub, status } = await loadCurrentSub(ctx.tenantId);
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
    assertNotEnterpriseContract(sub.planCode);
    await assertNoPausedSegments(ctx.tenantId);

    const targetPlanCode = input.targetPlanCode ?? sub.pendingPlanCode ?? sub.planCode;
    if (targetPlanCode === 'TRIAL') {
      throw AppError.of({
        code: 'SUBSCRIPTION_DOWNGRADE_NOT_ALLOWED',
        httpStatus: 409,
        message: '不允许续费或降级至面试体验版',
      });
    }

    const targetCycle = input.billingCycle ?? sub.billingCycle;
    const planSku = await deps.catalogService.getActiveSkuByPlanCode(targetPlanCode);
    assertSelfServeSku(planSku);

    const planQuote = calculateSkuCycleQuote(toPricingSkuView(planSku), targetCycle);
    const renewalPeriod = calculateRenewalPeriod({
      status,
      currentPeriodEnd: sub.currentPeriodEnd,
      targetCycle,
      now,
    });
    if (renewalPeriod.isAdvanceRenewal && PLAN_CODE_RANKS[targetPlanCode] > PLAN_CODE_RANKS[sub.planCode]) {
      throw AppError.of({
        code: 'SUBSCRIPTION_UPGRADE_NOT_ALLOWED',
        httpStatus: 409,
        message: '提前续费不支持直接切换至更高档位套餐，请使用途中升级入口补差升档',
      });
    }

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
      purchasePrices: capturePurchasePrices(planSku),
    };

    const bizSnapshot: SubscriptionOrderBizSnapshot = {
      schemaVersion: 1,
      bizType: 'PLAN_RENEWAL',
      servicePeriodStart: renewalPeriod.newPeriodStart.toISOString(),
      servicePeriodEnd: renewalPeriod.newPeriodEnd.toISOString(),
      lineItems: [planLine],
      renewalContext: {
        targetPlanCode,
        targetBillingCycle: targetCycle,
        previousPeriodEnd: sub.currentPeriodEnd.toISOString(),
        previousStatus: sub.status,
        previousPlanCode: sub.planCode,
        previousBillingCycle: sub.billingCycle,
        previousPlanSnapshot: sub.planSnapshot,
        previousPeriodPaidMicros: sub.currentPeriodPaidMicros,
      },
    };

    return {
      targetPlanCode,
      targetBillingCycle: targetCycle,
      isAdvanceRenewal: renewalPeriod.isAdvanceRenewal,
      newPeriodStart: renewalPeriod.newPeriodStart.toISOString(),
      newPeriodEnd: renewalPeriod.newPeriodEnd.toISOString(),
      lineItems: [planLine],
      totalListMicros: planLine.listAmountMicros,
      totalPayMicros: planLine.payAmountMicros,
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
        isFirstMonthPromo: q.isFirstMonthPromo,
        ...(q.creditPackDiscountBps !== undefined ? { creditPackDiscountBps: q.creditPackDiscountBps } : {}),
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

      // D-03 / BR-03：首月特惠并发待支付单防刷，在调用 994 createOrder 前显式拦截
      if (q.isFirstMonthPromo) {
        const unpaidPromoOrders = await deps.orderQueryPort.listOrdersByBizRef(
          ctx.tenantId,
          SUBSCRIPTION_BIZ_DOMAIN,
          q.sku.skuCode,
          { bizTypes: ['PLAN_PURCHASE'], paymentStatuses: ['UNPAID'] },
        );
        const conflictOrder = unpaidPromoOrders.find(
          (o) =>
            o.idempotencyKey !== input.idempotencyKey &&
            (o.bizSnapshot as SubscriptionOrderBizSnapshot | null)?.isFirstMonthPromo === true,
        );
        if (conflictOrder) {
          throw AppError.of({
            code: 'SUBSCRIPTION_PROMO_ORDER_EXISTS',
            httpStatus: 409,
            message: '您已有一笔待支付的首月特惠订单，请完成原单支付或关闭原单后再试',
            meta: { existingOrderId: conflictOrder.id },
          });
        }
      }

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
          name: `套餐升级（${targetName}）`,
          quantity: l.quantity,
          unitPriceMicros: Math.trunc(l.payAmountMicros / Math.max(1, l.quantity)),
          subtotalMicros: l.payAmountMicros,
        })),
        bizPayload: { targetSkuCode: input.targetSkuCode, targetBillingCycle: q.targetCycle },
        bizSnapshot: q.bizSnapshot as unknown as Record<string, unknown>,
        idempotencyKey: input.idempotencyKey,
      });
    },

    async previewRenewal(
      ctx: TenantContext,
      input: {
        readonly billingCycle?: BillingCycle;
        readonly targetPlanCode?: PlanCode;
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
      };
    },

    async createRenewalOrder(
      ctx: TenantContext,
      input: {
        readonly billingCycle?: BillingCycle;
        readonly targetPlanCode?: PlanCode;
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
          name: `主套餐续费（${targetName}）`,
          quantity: l.quantity,
          unitPriceMicros: Math.trunc(l.payAmountMicros / Math.max(1, l.quantity)),
          subtotalMicros: l.payAmountMicros,
        })),
        bizPayload: {
          targetPlanCode: q.targetPlanCode,
          billingCycle: q.targetBillingCycle,
        },
        bizSnapshot: q.bizSnapshot as unknown as Record<string, unknown>,
        idempotencyKey: input.idempotencyKey,
      });
    },

    /** 提交预约下周期降级（降级无损：不冻结门店与子账号，禁止大客户自助预约降级） */
    async scheduleDowngrade(ctx: TenantContext, input: SubscriptionDowngradeBody) {
      const now = new Date();
      return deps.subStore.runInTenantTx(ctx.tenantId, async (tx) => {
        const sub = await deps.subStore.ensureAndLockSubscription(tx, ctx.tenantId, now);
        assertNotEnterpriseContract(sub.planCode);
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
          input.targetPlanCode === 'ENTERPRISE' ||
          PLAN_CODE_RANKS[input.targetPlanCode] >= PLAN_CODE_RANKS[sub.planCode]
        ) {
          throw AppError.of({
            code: 'SUBSCRIPTION_DOWNGRADE_NOT_ALLOWED',
            httpStatus: 409,
            message: `目标套餐 ${input.targetPlanCode} 必须低于当前套餐 ${sub.planCode} 且不可降级至体验版`,
          });
        }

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
          clientIp: ctx.clientIp ?? null,
          beforeSnapshot: { status: sub.status, planCode: sub.planCode, pendingPlanCode: sub.pendingPlanCode },
          afterSnapshot: { status: updated.status, pendingPlanCode: updated.pendingPlanCode },
        });

        return {
          status: updated.status,
          currentPlanCode: updated.planCode,
          pendingPlanCode: updated.pendingPlanCode,
          currentPeriodEnd: updated.currentPeriodEnd.toISOString(),
        };
      });
    },

    /** 取消尚未提前续费承接的预约降级，恢复 ACTIVE */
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
          clientIp: ctx.clientIp ?? null,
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
