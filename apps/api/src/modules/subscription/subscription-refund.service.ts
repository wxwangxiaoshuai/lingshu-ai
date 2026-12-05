import {
  addCalendarMonths,
  billingCycleToMonths,
  buildTenantEntitlementsSnapshot,
  evaluateSubscriptionRefundPolicy,
  PLAN_CATALOG,
  type SubscriptionRefundPreviewResult,
} from '@lingshu/billing';
import type { TenantTx } from '@lingshu/db';
import {
  AppError,
  SUBSCRIPTION_BIZ_DOMAIN,
  SYSTEM_PAYMENT_ACTOR_ID,
  type AdminSubscriptionRefundCreateBody,
  type AdminSubscriptionRefundPreviewBody,
  type Logger,
  type SubscriptionAddonId,
  type TenantContext,
} from '@lingshu/shared';
import type { SessionStorePort } from '../../infra/session/session.store.js';
import type { CreditQueryPort } from '../credit/credit-query.port.js';
import type { CreditService } from '../credit/credit.service.js';
import type { OrderEntity } from '../order/domain/order.types.js';
import type {
  OrderBeforeRefundCreateContext,
  OrderFulfillmentHandler,
} from '../order/order-fulfillment.registry.js';
import type { OrderService } from '../order/order.service.js';
import type { RefundService } from '../order/refund.service.js';
import type { StoreSubscriptionPort } from '../store/store-query.port.js';
import type { TeamSubscriptionPort } from '../team/team-query.port.js';
import {
  extractPlanQuotaOverride,
  runAllAfterCommits,
  type SubscriptionOrderBizSnapshot,
} from './domain/subscription.types.js';
import type { EntitlementSyncService } from './entitlement-sync.service.js';
import type { SubscriptionStore } from './subscription.store.js';

export interface SubscriptionRefundServiceDeps {
  readonly subStore: SubscriptionStore;
  readonly orderService: OrderService;
  readonly refundService: RefundService;
  readonly creditService: CreditService;
  readonly creditQueryPort: CreditQueryPort;
  readonly entitlementSync: EntitlementSyncService;
  readonly storeSubscriptionPort: StoreSubscriptionPort;
  readonly teamSubscriptionPort: TeamSubscriptionPort;
  readonly sessionStore: SessionStorePort;
  readonly logger: Logger;
}

export type SubscriptionRefundService = ReturnType<typeof createSubscriptionRefundService>;

/** 评审备忘 2：按订单类型准确推算本单服务期，严禁依赖已被后续续费改写的 subscriptions 当前周期 */
function resolveOrderServicePeriod(
  order: OrderEntity,
  snapshot: SubscriptionOrderBizSnapshot,
): { readonly start: Date; readonly end: Date } | null {
  if (
    order.bizType === 'PLAN_PURCHASE' ||
    (order.bizType === 'PLAN_UPGRADE' && snapshot.upgradeContext?.upgradeMode === 'SHORT_TO_LONG')
  ) {
    const planLine = snapshot.lineItems.find((l) => l.skuType === 'PLAN');
    if (!planLine?.billingCycle) return null;
    const start = order.paidAt ?? order.createdAt;
    const end = addCalendarMonths(start, billingCycleToMonths(planLine.billingCycle));
    return { start, end };
  }
  if (snapshot.servicePeriodStart && snapshot.servicePeriodEnd) {
    return {
      start: new Date(snapshot.servicePeriodStart),
      end: new Date(snapshot.servicePeriodEnd),
    };
  }
  return null;
}

/**
 * 984 商业退款试算、门禁校验、客诉折让旁路与逆向回滚服务（FR-11 ~ FR-13）：
 * - 调用 995 前强制覆写 targetTenantCtx.tenantId = order.tenantId（P1-3）
 * - 先落库 subscription_refund_records (PENDING) 再调 994；渠道 5xx/超时保留 PENDING（P0-2）
 * - onOrderRefunded 返回 { afterCommit } 在 PG 提交后立即刷新 995 Redis 缓存并强踢会话（P0-1）
 */
export function createSubscriptionRefundService(deps: SubscriptionRefundServiceDeps) {
  async function previewWithOrder(
    adminCtx: TenantContext,
    order: OrderEntity,
    input: { readonly refundMode: AdminSubscriptionRefundPreviewBody['refundMode']; readonly targetLineItemIds?: readonly string[] },
    now: Date = new Date(),
  ): Promise<SubscriptionRefundPreviewResult> {
    if (order.bizDomain !== SUBSCRIPTION_BIZ_DOMAIN) {
      throw AppError.of({
        code: 'REFUND_NOT_ALLOWED',
        httpStatus: 400,
        message: '目标订单不属于订阅商业域',
      });
    }
    const snapshot = order.bizSnapshot as unknown as SubscriptionOrderBizSnapshot | null;
    if (!snapshot || snapshot.schemaVersion !== 1) {
      throw AppError.of({
        code: 'REFUND_NOT_ALLOWED',
        httpStatus: 400,
        message: '目标订阅订单缺少有效 bizSnapshot，无法执行策略试算',
      });
    }

    // P1-3：管理端上下文 tenantId 为 tn_platform，调用 995 前必须显式覆写为 order.tenantId
    const targetTenantCtx: TenantContext = { ...adminCtx, tenantId: order.tenantId };
    const [creditUsage, activeStores, activeSubAccounts, subState, prevRecords] = await Promise.all([
      deps.creditQueryPort.getSourceBatchUsage(targetTenantCtx, SUBSCRIPTION_BIZ_DOMAIN, order.id),
      deps.storeSubscriptionPort.countActiveStores(order.tenantId),
      deps.teamSubscriptionPort.countActiveSubAccounts(order.tenantId),
      deps.subStore.runInTenantTx(order.tenantId, async (tx) => {
        const sub = await deps.subStore.findByTenant(tx, order.tenantId);
        const activeAddons = await deps.subStore.listActiveAddons(tx, order.tenantId, now);
        return { sub, activeAddons };
      }),
      deps.subStore.listRefundRecordsByOrder(order.tenantId, order.id),
    ]);

    const currentSnap = buildTenantEntitlementsSnapshot({
      planCode: subState.sub?.planCode ?? 'TRIAL',
      subscriptionStatus: subState.sub?.status ?? 'INACTIVE',
      planQuotaOverride: extractPlanQuotaOverride(subState.sub?.planSnapshot),
      activeAddons: subState.activeAddons.map((a) => ({ quantity: a.quantity, quotaSnapshot: a.quotaSnapshot })),
      now,
    });

    const alreadyRefundedLineItemIds = prevRecords
      .filter((r) => r.rollbackStatus === 'ROLLED_BACK')
      .flatMap((r) => r.targetLineItemIds);

    return evaluateSubscriptionRefundPolicy({
      refundMode: input.refundMode,
      orderPayableMicros: order.payableAmountMicros,
      orderRefundedMicros: order.refundedAmountMicros,
      lineItems: snapshot.lineItems,
      alreadyRefundedLineItemIds,
      targetLineItemIds: input.targetLineItemIds,
      creditBatchUsage: {
        grantedPoints: creditUsage.grantedPoints,
        remainingPoints: creditUsage.remainingPoints,
      },
      orderServicePeriod: resolveOrderServicePeriod(order, snapshot),
      currentQuota: {
        maxStores: currentSnap.maxStores,
        maxSubAccounts: currentSnap.maxSubAccounts,
      },
      activeUsage: {
        activeStores,
        activeSubAccounts,
      },
      now,
    });
  }

  async function previewRefund(
    adminCtx: TenantContext,
    input: AdminSubscriptionRefundPreviewBody,
  ): Promise<SubscriptionRefundPreviewResult> {
    const { order } = await deps.orderService.getAdminOrderDetail(input.orderId);
    return previewWithOrder(adminCtx, order, input);
  }

  async function createRefund(adminCtx: TenantContext, input: AdminSubscriptionRefundCreateBody) {
    const { order } = await deps.orderService.getAdminOrderDetail(input.orderId);
    const preview = await previewWithOrder(adminCtx, order, input);

    if (preview.blocked) {
      throw AppError.of({
        code: 'SUBSCRIPTION_REFUND_BLOCKED',
        httpStatus: 409,
        message: '撤销该增购项将导致当前活跃门店或子账号超出配额上限，请先释放超额资源后再发起退款',
        meta: { blockReasons: preview.blockReasons },
      });
    }
    if (input.amountMicros > preview.maxRefundableMicros) {
      throw AppError.of({
        code: 'REFUND_AMOUNT_EXCEEDED',
        httpStatus: 422,
        message: `申请退款金额超出策略允许上限（最大可退 ${preview.maxRefundableMicros} 微元）`,
        meta: { maxRefundableMicros: preview.maxRefundableMicros },
      });
    }

    // 1. 调 994 前先预落库 subscription_refund_records（供 beforeRefundCreate 校验与 onOrderRefunded 反查）
    const record = await deps.subStore.upsertRefundRecordInitiated(order.tenantId, {
      orderId: order.id,
      idempotencyKey: input.idempotencyKey,
      refundMode: input.refundMode,
      targetLineItemIds: preview.effectiveLineItemIds,
      amountMicros: input.amountMicros,
      reason: input.reason,
      calcSnapshot: preview as unknown as Record<string, unknown>,
      operatorUserId: adminCtx.userId,
    });

    // 2. 透传 994 createRefund：P0-2 仅明确非重试 4xx 标 FAILED，网络超时/5xx 保留 PENDING 待异步回调补回滚
    try {
      const res = await deps.refundService.createRefund(adminCtx, {
        orderId: order.id,
        amountMicros: input.amountMicros,
        reason: input.reason,
        idempotencyKey: input.idempotencyKey,
      });
      await deps.subStore.bindRefundOrderId(order.tenantId, record.id, res.refund.id);
      return {
        refund: res.refund,
        order: res.order,
        refundRecordId: record.id,
        refundMode: input.refundMode,
      };
    } catch (err) {
      const isExplicit4xx =
        err instanceof AppError && !err.retryable && err.httpStatus >= 400 && err.httpStatus < 500;
      if (isExplicit4xx) {
        await deps.subStore.markRefundRecordFailedIfPending(order.tenantId, record.id);
      }
      throw err;
    }
  }

  /** P1-1：994 常规退款前置钩子，彻底阻断绕过 984 策略门禁直调 994 裸退款接口 */
  async function beforeRefundCreate(ctx: OrderBeforeRefundCreateContext): Promise<void> {
    const pgTx = ctx.tx as TenantTx;
    const record = await deps.subStore.findRefundRecordByIdempotencyKey(
      pgTx,
      ctx.order.tenantId,
      ctx.idempotencyKey,
    );
    if (!record || record.orderId !== ctx.order.id || record.amountMicros !== ctx.amountMicros) {
      throw AppError.of({
        code: 'REFUND_NOT_ALLOWED',
        httpStatus: 400,
        message: '订阅商业订单必须通过订阅商业退款入口（/api/v1/admin/subscriptions/refunds）经策略门禁发起退款',
      });
    }
  }

  /** P0-1 / P0-2 / P0-5：994 退款成功终态回调，支持返回 { afterCommit } 在 PG 提交后刷 Redis 与强踢会话 */
  const onOrderRefunded: NonNullable<OrderFulfillmentHandler['onOrderRefunded']> = async ({
    tx,
    order,
    refund,
    traceId,
  }) => {
    const pgTx = tx as TenantTx;
    const now = refund.refundedAt ?? new Date();
    const record = await deps.subStore.findRefundRecordByIdempotencyKey(
      pgTx,
      order.tenantId,
      refund.idempotencyKey,
    );
    if (!record) {
      deps.logger.error(
        { traceId, orderId: order.id, refundId: refund.id, idempotencyKey: refund.idempotencyKey },
        'onOrderRefunded 未找到对应的 subscription_refund_records，跳过自动回滚',
      );
      return;
    }
    if (record.rollbackStatus === 'ROLLED_BACK' || record.rollbackStatus === 'SKIPPED_GOODWILL') {
      return;
    }

    // 1. 客诉折让旁路：零权益/零积分回滚，仅写审计日志并标 SKIPPED_GOODWILL
    if (record.refundMode === 'GOODWILL_ALLOWANCE') {
      await deps.subStore.updateRefundRecordStatus(pgTx, order.tenantId, record.id, 'SKIPPED_GOODWILL', {
        refundOrderId: refund.id,
        settledAt: now,
      });
      await deps.subStore.appendAudit(pgTx, {
        tenantId: order.tenantId,
        actorUserId: record.operatorUserId,
        action: 'subscription.refund.goodwill_allowance',
        targetType: 'order',
        targetId: order.id,
        traceId,
        afterSnapshot: {
          refundId: refund.id,
          refundRecordId: record.id,
          amountMicros: refund.amountMicros,
          reason: record.reason,
        },
      });
      return;
    }

    // 2. STANDARD_REVOKE 逆向回滚
    const snapshot = order.bizSnapshot as unknown as SubscriptionOrderBizSnapshot | null;
    if (!snapshot || snapshot.schemaVersion !== 1) return;

    const afterCommits: Array<() => Promise<void>> = [];
    const targetTenantCtx: TenantContext = {
      traceId,
      tenantId: order.tenantId,
      userId: SYSTEM_PAYMENT_ACTOR_ID,
      role: 'platform_admin',
    };

    const targetIds = new Set(record.targetLineItemIds);
    const targetLines =
      targetIds.size > 0
        ? snapshot.lineItems.filter((l) => targetIds.has(l.lineItemId))
        : snapshot.lineItems;
    const includesPlanOrCreditLine = targetLines.some(
      (l) => l.skuType === 'PLAN' || l.skuType === 'TRIAL_PACK' || l.skuType === 'CREDIT_PACK',
    );

    // 统一锁序：若涉及订阅状态或 Add-on 回滚，先锁 subscriptions
    const sub =
      order.bizType !== 'CREDIT_PACK_PURCHASE'
        ? await deps.subStore.ensureAndLockSubscription(pgTx, order.tenantId, now)
        : null;

    // 仅当目标行包含主套餐/体验包/加油包时才调 995 回收积分并取消本单未发月度计划（P0-5：单退 Add-on 不调 995）
    if (includesPlanOrCreditLine) {
      await deps.subStore.cancelPendingSchedulesBySourceOrder(pgTx, order.tenantId, order.id, refund.id);
      const revokeRes = await deps.creditService.revokeBySource(targetTenantCtx, {
        tx: pgTx,
        idempotencyKey: `sub:revoke:${order.id}:${refund.id}`,
        sourceDomain: SUBSCRIPTION_BIZ_DOMAIN,
        sourceRefId: order.id,
        mode: 'REVOKE_REMAINING',
        reason: `订阅退款回收（${refund.id}）`,
      });
      if (revokeRes.afterCommit) afterCommits.push(revokeRes.afterCommit);
    }

    let needExcessResourceFreeze = false;

    if (order.bizType === 'ADDON_PURCHASE') {
      const addons = await deps.subStore.listAddonsBySourceOrder(pgTx, order.tenantId, order.id);
      await deps.subStore.updateAddonsStatus(
        pgTx,
        order.tenantId,
        addons.map((a) => a.id),
        'REVOKED',
        now,
      );
    } else if (order.bizType === 'TRIAL_PACK_PURCHASE' || order.bizType === 'PLAN_PURCHASE') {
      if (sub) {
        await deps.subStore.updateSubscription(pgTx, order.tenantId, {
          status: 'FROZEN_READONLY',
          frozenAt: now,
          gracePeriodEnd: null,
          pendingPlanCode: null,
          pendingEffectiveAt: null,
          pendingBillingCycle: null,
          pendingPlanSnapshot: null,
          pendingOrderId: null,
        });
      }
      const addons = await deps.subStore.listAddonsBySourceOrder(pgTx, order.tenantId, order.id);
      await deps.subStore.updateAddonsStatus(
        pgTx,
        order.tenantId,
        addons.map((a) => a.id),
        'REVOKED',
        now,
      );
    } else if (order.bizType === 'PLAN_UPGRADE' && snapshot.upgradeContext && sub) {
      const prev = snapshot.upgradeContext.previousSnapshot;
      if (includesPlanOrCreditLine) {
        // 还原原套餐/周期/到期日/快照 + 恢复被本次升级取消的未发月度计划 + 还原 Add-on 原到期日
        await deps.subStore.updateSubscription(pgTx, order.tenantId, {
          planCode: prev.planCode,
          billingCycle: prev.billingCycle,
          skuCode: prev.skuCode,
          skuVersion: prev.skuVersion,
          status: prev.status,
          pendingPlanCode: prev.pendingPlanCode,
          planSnapshot: prev.planSnapshot,
          currentPeriodStart: new Date(prev.currentPeriodStart),
          currentPeriodEnd: new Date(prev.currentPeriodEnd),
        });
        await deps.subStore.restoreSchedulesCancelledByOrder(pgTx, order.tenantId, order.id);
        // P2-2：同周期升级退款时，将尚未发放的 PENDING 月度计划基数还原回升级前旧套餐月赠额度
        if (snapshot.upgradeContext.upgradeMode === 'SAME_CYCLE') {
          const prevMonthlyPts = prev.monthlyGrantPoints ?? PLAN_CATALOG[prev.planCode].monthlyGrantPoints;
          await deps.subStore.updatePendingMonthlyGrantPoints(pgTx, order.tenantId, sub.id, prevMonthlyPts);
        }
        for (const item of prev.previousAddonExpires) {
          await deps.subStore.updateAddonsExpiresAt(pgTx, order.tenantId, [item.addonId], new Date(item.expiresAt));
        }
        needExcessResourceFreeze = true;
      } else {
        // 仅单退短升长对齐的 Add-on 行：仅还原对应 Add-on 原到期日
        const targetAddonIds = new Set<SubscriptionAddonId>(
          targetLines.map((l) => l.existingAddonId).filter((x): x is SubscriptionAddonId => Boolean(x)),
        );
        for (const item of prev.previousAddonExpires) {
          if (targetAddonIds.has(item.addonId)) {
            await deps.subStore.updateAddonsExpiresAt(pgTx, order.tenantId, [item.addonId], new Date(item.expiresAt));
          }
        }
      }
    } else if (order.bizType === 'PLAN_RENEWAL' && snapshot.renewalContext && sub) {
      const renew = snapshot.renewalContext;
      if (includesPlanOrCreditLine) {
        await deps.subStore.updateSubscription(pgTx, order.tenantId, {
          planCode: renew.previousPlanCode,
          billingCycle: renew.previousBillingCycle,
          status: renew.previousStatus,
          planSnapshot: renew.previousPlanSnapshot,
          currentPeriodEnd: new Date(renew.previousPeriodEnd),
          pendingEffectiveAt: null,
          pendingBillingCycle: null,
          pendingPlanSnapshot: null,
          pendingOrderId: null,
        });
        for (const item of renew.previousAddonExpires) {
          await deps.subStore.updateAddonsExpiresAt(pgTx, order.tenantId, [item.addonId], new Date(item.expiresAt));
        }
        needExcessResourceFreeze = true;
      } else {
        // 单退合并续费单中的 Add-on 行：还原对应 Add-on 原到期日（不改主订阅、不调 995）
        const targetAddonIds = new Set<SubscriptionAddonId>(
          targetLines.map((l) => l.existingAddonId).filter((x): x is SubscriptionAddonId => Boolean(x)),
        );
        for (const item of renew.previousAddonExpires) {
          if (targetAddonIds.has(item.addonId)) {
            await deps.subStore.updateAddonsExpiresAt(pgTx, order.tenantId, [item.addonId], new Date(item.expiresAt));
          }
        }
      }
    }

    if (order.bizType !== 'CREDIT_PACK_PURCHASE') {
      const refreshedSnap = await deps.entitlementSync.syncInTx(pgTx, order.tenantId, now);
      if (needExcessResourceFreeze) {
        const frozenStores = await deps.storeSubscriptionPort.freezeExcessStoresDesc(
          pgTx,
          order.tenantId,
          refreshedSnap.maxStores,
        );
        const disabledSubs = await deps.teamSubscriptionPort.disableExcessSubAccountsDesc(
          pgTx,
          order.tenantId,
          refreshedSnap.maxSubAccounts,
        );
        const kickUserIds = [...new Set([...frozenStores.affectedUserIds, ...disabledSubs.disabledUserIds])];
        if (kickUserIds.length > 0) {
          afterCommits.push(async () => {
            await deps.sessionStore.revokeUsersSessions('merchant', kickUserIds);
          });
        }
      }
    }

    await deps.subStore.updateRefundRecordStatus(pgTx, order.tenantId, record.id, 'ROLLED_BACK', {
      refundOrderId: refund.id,
      settledAt: now,
    });
    await deps.subStore.appendAudit(pgTx, {
      tenantId: order.tenantId,
      actorUserId: record.operatorUserId,
      action: 'subscription.refund.rolled_back',
      targetType: 'order',
      targetId: order.id,
      traceId,
      afterSnapshot: {
        refundId: refund.id,
        refundRecordId: record.id,
        amountMicros: refund.amountMicros,
        targetLineItemIds: record.targetLineItemIds,
        revokedCredits: includesPlanOrCreditLine,
      },
    });

    return { afterCommit: () => runAllAfterCommits(afterCommits) };
  };

  return {
    previewRefund,
    createRefund,
    beforeRefundCreate,
    onOrderRefunded,
  };
}
