import type {
  AdminManualActivateBody,
  AdminManualExtendBody,
  AdminSubscriptionDetailViewDto,
  AdminSubscriptionRefundCreateBody,
  AdminSubscriptionRefundPreviewBody,
  CatalogSkuEntity,
  CatalogSkuType,
  CatalogSkuVersionEntity,
  CatalogStatus,
  CreateCatalogSkuInput,
  CreatePricingMeterInput,
  PagedResult,
  PricingMeterEntity,
  PricingMeterMode,
  PricingMeterStatus,
  PricingMeterVersionEntity,
  SimulateMarginInput,
  SubscriptionLifecycleJob,
  UpdateCatalogSkuInput,
  UpdateCatalogStatusInput,
  UpdatePricingMeterInput,
  UpdatePricingMeterStatusInput,
} from '@lingshu/shared';
import { adminFetch } from '../api-client';

/** 与 packages/billing/src/domain/usage-metering.ts 的 MarginScenarioReport 严格对齐 */
export interface MarginSimulationPeriodDto {
  readonly scenario: 'PEAK' | 'OFF_PEAK';
  readonly occurredAt: string;
  readonly isOffPeak: boolean;
  readonly points: number;
  readonly costCnyMicros: number;
  readonly estimatedRevenueMicros: number;
  readonly grossProfitMicros: number;
  readonly grossMarginBps: number;
  readonly belowThreshold: boolean;
}

/** 与 packages/billing/src/domain/usage-metering.ts 的 MarginSimulationReport 严格对齐 */
export interface MarginSimulationReportDto {
  readonly meterKey: string;
  readonly revenuePerPointMicros: number;
  readonly minGrossMarginBps: number;
  readonly peak: MarginSimulationPeriodDto;
  readonly offPeak: MarginSimulationPeriodDto;
  readonly belowThreshold: boolean;
  readonly warnings: readonly string[];
}

/** 与 packages/billing/src/domain/refund-policy.ts 的 SubscriptionRefundPreviewResult 严格对齐 */
export interface SubscriptionRefundPreviewDto {
  readonly allowed: boolean;
  readonly maxRefundableMicros: number;
  readonly willRevokeEntitlements: boolean;
  readonly willRevokeCredits: boolean;
  readonly effectiveLineItemIds: readonly string[];
}

export interface RunLifecycleJobResultDto {
  readonly scanned: number;
  readonly processed: number;
  readonly skipped?: number;
  readonly failed?: number;
  readonly [key: string]: unknown;
}

export const adminBillingApi = {
  // === 商品目录 SKU ===
  listSkus(params: {
    readonly page: number;
    readonly pageSize: number;
    readonly skuType?: CatalogSkuType;
    readonly status?: CatalogStatus;
    readonly keyword?: string;
  }): Promise<PagedResult<CatalogSkuEntity>> {
    const sp = new URLSearchParams();
    sp.set('page', String(params.page));
    sp.set('pageSize', String(params.pageSize));
    if (params.skuType) sp.set('skuType', params.skuType);
    if (params.status) sp.set('status', params.status);
    if (params.keyword?.trim()) sp.set('keyword', params.keyword.trim());
    return adminFetch<PagedResult<CatalogSkuEntity>>(`/api/v1/admin/catalog/skus?${sp.toString()}`);
  },

  createSku(body: CreateCatalogSkuInput): Promise<CatalogSkuEntity> {
    return adminFetch<CatalogSkuEntity>('/api/v1/admin/catalog/skus', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateSku(skuCode: string, body: UpdateCatalogSkuInput): Promise<CatalogSkuEntity> {
    return adminFetch<CatalogSkuEntity>(`/api/v1/admin/catalog/skus/${encodeURIComponent(skuCode)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  updateSkuStatus(skuCode: string, body: UpdateCatalogStatusInput): Promise<CatalogSkuEntity> {
    return adminFetch<CatalogSkuEntity>(`/api/v1/admin/catalog/skus/${encodeURIComponent(skuCode)}/status`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  listSkuVersions(skuCode: string, page = 1, pageSize = 20): Promise<PagedResult<CatalogSkuVersionEntity>> {
    return adminFetch<PagedResult<CatalogSkuVersionEntity>>(
      `/api/v1/admin/catalog/skus/${encodeURIComponent(skuCode)}/versions?page=${page}&pageSize=${pageSize}`,
    );
  },

  // === 双轨计量计价规则 ===
  listMeters(params: {
    readonly page: number;
    readonly pageSize: number;
    readonly mode?: PricingMeterMode;
    readonly status?: PricingMeterStatus;
    readonly keyword?: string;
  }): Promise<PagedResult<PricingMeterEntity>> {
    const sp = new URLSearchParams();
    sp.set('page', String(params.page));
    sp.set('pageSize', String(params.pageSize));
    if (params.mode) sp.set('mode', params.mode);
    if (params.status) sp.set('status', params.status);
    if (params.keyword?.trim()) sp.set('keyword', params.keyword.trim());
    return adminFetch<PagedResult<PricingMeterEntity>>(`/api/v1/admin/pricing/meters?${sp.toString()}`);
  },

  createMeter(body: CreatePricingMeterInput): Promise<PricingMeterEntity> {
    return adminFetch<PricingMeterEntity>('/api/v1/admin/pricing/meters', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateMeter(meterKey: string, body: UpdatePricingMeterInput): Promise<PricingMeterEntity> {
    return adminFetch<PricingMeterEntity>(`/api/v1/admin/pricing/meters/${encodeURIComponent(meterKey)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  updateMeterStatus(meterKey: string, body: UpdatePricingMeterStatusInput): Promise<PricingMeterEntity> {
    return adminFetch<PricingMeterEntity>(`/api/v1/admin/pricing/meters/${encodeURIComponent(meterKey)}/status`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  listMeterVersions(meterKey: string, page = 1, pageSize = 20): Promise<PagedResult<PricingMeterVersionEntity>> {
    return adminFetch<PagedResult<PricingMeterVersionEntity>>(
      `/api/v1/admin/pricing/meters/${encodeURIComponent(meterKey)}/versions?page=${page}&pageSize=${pageSize}`,
    );
  },

  simulateMargin(body: SimulateMarginInput): Promise<MarginSimulationReportDto> {
    return adminFetch<MarginSimulationReportDto>('/api/v1/admin/pricing/simulate-margin', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  // === 租户订阅运维、周期任务与商业退款 ===
  getTenantSubscription(tenantId: string): Promise<AdminSubscriptionDetailViewDto> {
    return adminFetch<AdminSubscriptionDetailViewDto>(
      `/api/v1/admin/subscriptions/${encodeURIComponent(tenantId)}`,
    );
  },

  manualActivateSubscription(tenantId: string, body: AdminManualActivateBody): Promise<unknown> {
    return adminFetch<unknown>(
      `/api/v1/admin/subscriptions/${encodeURIComponent(tenantId)}/manual-activate`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },

  manualExtendSubscription(tenantId: string, body: AdminManualExtendBody): Promise<unknown> {
    return adminFetch<unknown>(
      `/api/v1/admin/subscriptions/${encodeURIComponent(tenantId)}/manual-extend`,
      { method: 'POST', body: JSON.stringify(body) },
    );
  },

  runLifecycleJob(job: SubscriptionLifecycleJob): Promise<RunLifecycleJobResultDto> {
    return adminFetch<RunLifecycleJobResultDto>('/api/v1/admin/subscriptions/jobs/run', {
      method: 'POST',
      body: JSON.stringify({ job }),
    });
  },

  previewSubscriptionRefund(body: AdminSubscriptionRefundPreviewBody): Promise<SubscriptionRefundPreviewDto> {
    return adminFetch<SubscriptionRefundPreviewDto>('/api/v1/admin/subscriptions/refunds/preview', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  createSubscriptionRefund(body: AdminSubscriptionRefundCreateBody): Promise<unknown> {
    return adminFetch<unknown>('/api/v1/admin/subscriptions/refunds', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
};
