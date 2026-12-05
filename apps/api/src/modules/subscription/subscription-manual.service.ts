import { calculateSkuCycleQuote } from '@lingshu/billing';
import {
  AppError,
  type AdminManualActivateBody,
  type AdminManualExtendBody,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import type { CatalogService } from '../catalog-pricing/catalog.service.js';
import {
  addDays,
  type SubscriptionOrderBizSnapshot,
  type SubscriptionOrderLineItem,
} from './domain/subscription.types.js';
import type { EntitlementSyncService } from './entitlement-sync.service.js';
import {
  applyFulfillmentInTx,
  type SubscriptionFulfillmentDeps,
} from './subscription-fulfillment.service.js';

export interface SubscriptionManualServiceDeps extends SubscriptionFulfillmentDeps {
  readonly catalogService: CatalogService;
  readonly entitlementSync: EntitlementSyncService;
}

export type SubscriptionManualService = ReturnType<typeof createSubscriptionManualService>;

/**
 * 984 管理端 B2B 线下对公/人工开通与人工延期服务（FR-17）：
 * 复用统一幂等履约引擎与权益快照原子刷新，强制幂等键与审计日志。
 */
export function createSubscriptionManualService(deps: SubscriptionManualServiceDeps) {
  return {
    async manualActivate(
      adminCtx: TenantContext,
      tenantId: TenantId,
      input: AdminManualActivateBody,
    ) {
      const planSku = await deps.catalogService.getActiveSkuByCode(input.skuCode);
      if (planSku.skuType !== 'PLAN' || !planSku.planCode) {
        throw AppError.validation({ skuCode: ['线下开通必须选择在售正式主套餐（PLAN）'] });
      }

      const planQuote = calculateSkuCycleQuote(
        {
          skuCode: planSku.skuCode,
          skuType: planSku.skuType,
          planCode: planSku.planCode,
          version: planSku.version,
          basePriceMicros: planSku.basePriceMicros,
          cycleDiscounts: planSku.cycleDiscounts,
          payload: planSku.payload,
        },
        input.billingCycle,
      );

      const lineItems: SubscriptionOrderLineItem[] = [
        {
          lineItemId: `li_manual_plan_${planSku.skuCode}`,
          skuCode: planSku.skuCode,
          skuVersion: planSku.version,
          skuType: 'PLAN',
          planCode: planSku.planCode,
          billingCycle: input.billingCycle,
          quantity: 1,
          listAmountMicros: planQuote.listAmountMicros,
          payAmountMicros: planQuote.payAmountMicros,
          monthlyGrantPoints: Math.max(0, Math.trunc(planSku.payload.monthlyGrantPoints ?? 0)),
          bonusGrantPoints: planQuote.bonusGrantPoints,
          validDays: null,
          effectiveUnitValueMicros: null,
          quotaSnapshot: { ...planSku.payload },
        },
      ];

      if (input.addons && input.addons.length > 0) {
        for (let i = 0; i < input.addons.length; i++) {
          const item = input.addons[i]!;
          const addonSku = await deps.catalogService.getActiveSkuByCode(item.skuCode);
          if (addonSku.skuType !== 'ADDON') {
            throw AppError.validation({ addons: [`${item.skuCode} 不是有效的 ADDON 商品`] });
          }
          lineItems.push({
            lineItemId: `li_manual_addon_${i + 1}`,
            skuCode: addonSku.skuCode,
            skuVersion: addonSku.version,
            skuType: 'ADDON',
            planCode: null,
            billingCycle: null,
            quantity: item.quantity,
            listAmountMicros: addonSku.basePriceMicros * item.quantity,
            payAmountMicros: addonSku.basePriceMicros * item.quantity,
            monthlyUnitPriceMicros: addonSku.basePriceMicros,
            monthlyGrantPoints: 0,
            bonusGrantPoints: 0,
            validDays: null,
            effectiveUnitValueMicros: null,
            quotaSnapshot: { ...addonSku.payload },
          });
        }
      }

      const sourceRefId = `manual:${input.idempotencyKey}`;
      const now = new Date();
      const snapshot: SubscriptionOrderBizSnapshot = {
        schemaVersion: 1,
        bizType: 'PLAN_PURCHASE',
        servicePeriodStart: now.toISOString(),
        servicePeriodEnd: null,
        lineItems,
      };

      let afterCommit: (() => Promise<void>) | undefined;
      const result = await deps.subStore.runInTenantTx(tenantId, async (tx) => {
        const existing = await deps.subStore.ensureAndLockSubscription(tx, tenantId, now);
        if (existing.lastOrderId === sourceRefId) {
          return { idempotentHit: true, subscription: existing };
        }

        const fulfillRes = await applyFulfillmentInTx(deps, {
          tx,
          tenantId,
          sourceRefId,
          bizType: 'PLAN_PURCHASE',
          snapshot,
          actorUserId: adminCtx.userId,
          traceId: adminCtx.traceId,
          anchorTime: now,
        });
        afterCommit = fulfillRes.afterCommit;

        const updated = (await deps.subStore.findByTenant(tx, tenantId))!;
        await deps.subStore.appendAudit(tx, {
          tenantId,
          actorUserId: adminCtx.userId,
          action: 'subscription.manual.activate',
          targetType: 'subscription',
          targetId: updated.id,
          traceId: adminCtx.traceId,
          afterSnapshot: {
            sourceRefId,
            skuCode: input.skuCode,
            billingCycle: input.billingCycle,
            offlinePaymentRef: input.offlinePaymentRef ?? null,
            reason: input.reason,
          },
        });
        return { idempotentHit: false, subscription: updated };
      });

      if (afterCommit) {
        await afterCommit();
      }
      return result;
    },

    async manualExtend(
      adminCtx: TenantContext,
      tenantId: TenantId,
      input: AdminManualExtendBody,
    ) {
      const now = new Date();
      const extendRefId = `manual_extend:${input.idempotencyKey}`;

      return deps.subStore.runInTenantTx(tenantId, async (tx) => {
        const sub = await deps.subStore.ensureAndLockSubscription(tx, tenantId, now);
        if (sub.lastOrderId === extendRefId) {
          return { idempotentHit: true, subscription: sub };
        }
        if (sub.status === 'INACTIVE' || sub.status === 'ARCHIVED') {
          throw AppError.of({
            code: 'BILLING_INVALID_TRANSITION',
            httpStatus: 409,
            message: `当前订阅状态 ${sub.status} 不支持人工延期，请先使用人工开通`,
          });
        }

        const baseEnd =
          sub.currentPeriodEnd.getTime() > now.getTime() ? sub.currentPeriodEnd : now;
        const nextPeriodEnd = addDays(baseEnd, input.extendDays);
        const nextStatus =
          sub.status === 'GRACE_PERIOD' || sub.status === 'FROZEN_READONLY' ? 'ACTIVE' : sub.status;

        const updated = await deps.subStore.updateSubscription(tx, tenantId, {
          status: nextStatus,
          currentPeriodEnd: nextPeriodEnd,
          gracePeriodEnd: null,
          frozenAt: null,
          lastOrderId: extendRefId,
        });

        // 同步顺延所有生效中 Add-on 到期日（守住 Co-termination）
        const activeAddons = await deps.subStore.listActiveAddons(tx, tenantId, now);
        await deps.subStore.updateAddonsExpiresAt(
          tx,
          tenantId,
          activeAddons.map((a) => a.id),
          nextPeriodEnd,
        );

        await deps.entitlementSync.syncInTx(tx, tenantId, now);
        await deps.subStore.appendAudit(tx, {
          tenantId,
          actorUserId: adminCtx.userId,
          action: 'subscription.manual.extend',
          targetType: 'subscription',
          targetId: updated.id,
          traceId: adminCtx.traceId,
          beforeSnapshot: {
            status: sub.status,
            currentPeriodEnd: sub.currentPeriodEnd.toISOString(),
          },
          afterSnapshot: {
            extendDays: input.extendDays,
            status: updated.status,
            currentPeriodEnd: updated.currentPeriodEnd.toISOString(),
            offlinePaymentRef: input.offlinePaymentRef ?? null,
            reason: input.reason,
            extendedAddonCount: activeAddons.length,
          },
        });

        return { idempotentHit: false, subscription: updated };
      });
    },
  };
}
