import type {
  BillingCycle,
  CatalogSkuType,
  MerchantSubscriptionViewDto,
  OrderSummaryDto,
  PlanCode,
  PublicCatalogSkuDto,
  SubscriptionOrderBizType,
} from '@lingshu/shared';
import { merchantFetch } from '../api-client';

/** 订阅建单响应（含零元直通自动 PAID 场景） */
export interface SubscriptionCreateOrderResultDto {
  readonly order: OrderSummaryDto;
  readonly transaction?: unknown;
  readonly payParams?: unknown;
}

/** 新购（体验包 / 正式套餐 / 加油包）报价响应 */
export interface PurchaseQuoteDto {
  readonly bizType: SubscriptionOrderBizType;
  readonly skuCode: string;
  readonly skuVersion: number;
  readonly displayName: string;
  readonly billingCycle: BillingCycle;
  readonly isFirstMonthPromo: boolean;
  readonly creditPackDiscountBps?: number;
  readonly listAmountMicros: number;
  readonly discountAmountMicros: number;
  readonly payableAmountMicros: number;
  readonly grantPoints: number;
  readonly bonusGrantPoints: number;
  readonly servicePeriodStart: string | null;
  readonly servicePeriodEnd: string | null;
}

/** 途中升级报价响应 */
export interface UpgradeQuoteDto {
  readonly upgradeMode: 'SAME_CYCLE' | 'SHORT_TO_LONG';
  readonly fromPlanCode: PlanCode;
  readonly toPlanCode: PlanCode;
  readonly currentCycle: BillingCycle;
  readonly targetCycle: BillingCycle;
  readonly oldResidualMicros: number;
  readonly newPlanCyclePriceMicros: number;
  readonly planPayDeltaMicros: number;
  readonly totalPayDeltaMicros: number;
  readonly immediateMonthlyGrantPoints: number;
  readonly immediateYearlyBonusPoints: number;
  readonly servicePeriodStart: string;
  readonly servicePeriodEnd: string;
}

/** 主套餐续费报价响应 */
export interface RenewalQuoteDto {
  readonly targetPlanCode: PlanCode;
  readonly targetBillingCycle: BillingCycle;
  readonly isAdvanceRenewal: boolean;
  readonly newPeriodStart: string;
  readonly newPeriodEnd: string;
  readonly lineItems: readonly {
    readonly skuCode: string;
    readonly monthlyGrantPoints: number;
    readonly bonusGrantPoints: number;
    readonly listAmountMicros: number;
    readonly payAmountMicros: number;
  }[];
  readonly totalListMicros: number;
  readonly totalPayMicros: number;
}

/** 预约降级响应 */
export interface ScheduleDowngradeResultDto {
  readonly status: string;
  readonly currentPlanCode: PlanCode;
  readonly pendingPlanCode: PlanCode | null;
  readonly currentPeriodEnd: string;
}

export const merchantSubscriptionApi = {
  getCurrent(): Promise<MerchantSubscriptionViewDto> {
    return merchantFetch<MerchantSubscriptionViewDto>('/api/v1/merchant/subscriptions/current');
  },

  listCatalogSkus(skuType?: CatalogSkuType): Promise<readonly PublicCatalogSkuDto[]> {
    const qs = skuType ? `?skuType=${encodeURIComponent(skuType)}` : '';
    return merchantFetch<PublicCatalogSkuDto[]>(`/api/v1/merchant/catalog/skus${qs}`);
  },

  previewPurchase(body: {
    readonly skuCode: string;
    readonly billingCycle?: BillingCycle;
    readonly quantity?: number;
  }): Promise<PurchaseQuoteDto> {
    return merchantFetch<PurchaseQuoteDto>('/api/v1/merchant/subscriptions/quotes/purchase', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  createPurchaseOrder(body: {
    readonly skuCode: string;
    readonly billingCycle?: BillingCycle;
    readonly quantity?: number;
    readonly idempotencyKey: string;
  }): Promise<SubscriptionCreateOrderResultDto> {
    return merchantFetch<SubscriptionCreateOrderResultDto>('/api/v1/merchant/subscriptions/orders/purchase', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  previewUpgrade(body: {
    readonly targetSkuCode: string;
    readonly targetBillingCycle?: BillingCycle;
  }): Promise<UpgradeQuoteDto> {
    return merchantFetch<UpgradeQuoteDto>('/api/v1/merchant/subscriptions/quotes/upgrade', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  createUpgradeOrder(body: {
    readonly targetSkuCode: string;
    readonly targetBillingCycle?: BillingCycle;
    readonly idempotencyKey: string;
  }): Promise<SubscriptionCreateOrderResultDto> {
    return merchantFetch<SubscriptionCreateOrderResultDto>('/api/v1/merchant/subscriptions/orders/upgrade', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  previewRenewal(body: {
    readonly billingCycle?: BillingCycle;
    readonly targetPlanCode?: PlanCode;
  }): Promise<RenewalQuoteDto> {
    return merchantFetch<RenewalQuoteDto>('/api/v1/merchant/subscriptions/quotes/renewal', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  createRenewalOrder(body: {
    readonly billingCycle?: BillingCycle;
    readonly targetPlanCode?: PlanCode;
    readonly idempotencyKey: string;
  }): Promise<SubscriptionCreateOrderResultDto> {
    return merchantFetch<SubscriptionCreateOrderResultDto>('/api/v1/merchant/subscriptions/orders/renewal', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  scheduleDowngrade(targetPlanCode: PlanCode): Promise<ScheduleDowngradeResultDto> {
    return merchantFetch<ScheduleDowngradeResultDto>('/api/v1/merchant/subscriptions/downgrade', {
      method: 'POST',
      body: JSON.stringify({ targetPlanCode }),
    });
  },

  cancelDowngrade(): Promise<{ readonly status: string }> {
    return merchantFetch<{ readonly status: string }>('/api/v1/merchant/subscriptions/downgrade', {
      method: 'DELETE',
    });
  },
};
