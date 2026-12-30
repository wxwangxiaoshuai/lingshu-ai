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
} from '@lingshu/core-domains/subscription';
import type { EntitlementSyncService } from './entitlement-sync.service.js';
import {
  applyFulfillmentInTx,
  type SubscriptionFulfillmentDeps,
} from '@lingshu/core-domains/subscription';

export interface SubscriptionManualServiceDeps extends SubscriptionFulfillmentDeps {
  readonly catalogService: CatalogService;
  readonly entitlementSync: EntitlementSyncService;
}

export type SubscriptionManualService = ReturnType<typeof createSubscriptionManualService>;

/**
 * 984 管理端 B2B 线下对公/人工开通与人工延期服务（FR-CHG-04 / BR-02）：
 * 支持 ENTERPRISE 大客户及任意正式 PLAN 的合同实收金额与按租户定制权益覆写，绝不污染全局 catalog_skus。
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

      const override = input.customEntitlementsOverride;
      const effectiveMonthlyGrantPoints =
        override?.monthlyGrantPoints ?? Math.max(0, Math.trunc(planSku.payload.monthlyGrantPoints ?? 0));
      const yearlyBonusMonths =
        input.billingCycle === 'YEARLY'
          ? Math.max(0, Math.trunc(planSku.cycleDiscounts.yearlyBonusMonths ?? 0))
          : 0;
      const effectiveBonusGrantPoints = effectiveMonthlyGrantPoints * yearlyBonusMonths;
      const effectivePayAmountMicros = input.customContractAmountMicros ?? planQuote.payAmountMicros;

      // BR-02：定制覆写仅合并到当前租户本次订阅的 quotaSnapshot，绝不修改全局 catalog_skus
      const hasCustomOverride =
        (override !== undefined && Object.keys(override).length > 0) ||
        input.customContractAmountMicros !== undefined;
      const mergedQuotaSnapshot: Record<string, unknown> = {
        ...planSku.payload,
        ...(hasCustomOverride ? { _isCustomOverride: true } : {}),
        ...(override
          ? {
              ...(override.monthlyGrantPoints !== undefined
                ? { monthlyGrantPoints: override.monthlyGrantPoints }
                : {}),
              ...(override.freeStorageGb !== undefined ? { freeStorageGb: override.freeStorageGb } : {}),
              ...(override.cloudConcurrencyLimit !== undefined
                ? { cloudConcurrencyLimit: override.cloudConcurrencyLimit }
                : {}),
              ...(override.creditPackDiscountBps !== undefined
                ? { creditPackDiscountBps: override.creditPackDiscountBps }
                : {}),
              ...(override.carryoverRateBps !== undefined
                ? { carryoverRateBps: override.carryoverRateBps }
                : {}),
              ...(override.enabledAgents !== undefined
                ? { enabledAgents: [...override.enabledAgents], _customEnabledAgentsOverride: true }
                : {}),
              ...(override.maxDesktopNodes !== undefined ? { maxDesktopNodes: override.maxDesktopNodes } : {}),
              ...(override.maxSocialAccounts !== undefined
                ? { maxSocialAccounts: override.maxSocialAccounts }
                : {}),
              ...(override.kbLimitPerTenant !== undefined
                ? { kbLimitPerTenant: override.kbLimitPerTenant }
                : {}),
              ...(override.kbIngestConcurrency !== undefined
                ? { kbIngestConcurrency: override.kbIngestConcurrency }
                : {}),
              ...(override.mediaAsyncConcurrency !== undefined
                ? { mediaAsyncConcurrency: override.mediaAsyncConcurrency }
                : {}),
              ...(override.viral && Object.keys(override.viral).length > 0
                ? { viral: { ...override.viral } }
                : {}),
            }
          : {}),
      };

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
          payAmountMicros: effectivePayAmountMicros,
          monthlyGrantPoints: effectiveMonthlyGrantPoints,
          bonusGrantPoints: effectiveBonusGrantPoints,
          validDays: null,
          effectiveUnitValueMicros: null,
          quotaSnapshot: mergedQuotaSnapshot,
        },
      ];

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
          // 允许管理端对 ACTIVE / PENDING_DOWNGRADE / GRACE_PERIOD 租户执行线下升档或续签覆写
          allowActiveOverride: true,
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
          clientIp: adminCtx.clientIp ?? null,
          afterSnapshot: {
            sourceRefId,
            skuCode: input.skuCode,
            billingCycle: input.billingCycle,
            customContractAmountMicros: input.customContractAmountMicros ?? null,
            customEntitlementsOverride: input.customEntitlementsOverride ?? null,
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

        await deps.entitlementSync.syncInTx(tx, tenantId, now);
        await deps.subStore.appendAudit(tx, {
          tenantId,
          actorUserId: adminCtx.userId,
          action: 'subscription.manual.extend',
          targetType: 'subscription',
          targetId: updated.id,
          traceId: adminCtx.traceId,
          clientIp: adminCtx.clientIp ?? null,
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
          },
        });

        return { idempotentHit: false, subscription: updated };
      });
    },
  };
}
