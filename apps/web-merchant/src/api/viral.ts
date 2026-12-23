import type {
  FeedViralTaskBody,
  PublishViralTaskBody,
  PutViralMonitorsBody,
  ReconcileViralPublishBody,
  UpdateViralDraftBody,
  ViralMonitorDto,
} from '@lingshu/shared';
import { merchantFetch } from '../api-client';

export interface ViralMonitorsResponse {
  readonly quota: {
    readonly planCode: string;
    readonly usedKeywords: number;
    readonly maxKeywords: number;
    readonly usedBenchmarkAccounts: number;
    readonly maxBenchmarkAccounts: number;
    readonly sweepCadence: string;
  };
  readonly items: readonly ViralMonitorDto[];
}

export interface ViralRadarItemView {
  readonly id: string;
  readonly storeId: string;
  readonly sourceType: string;
  readonly platform: string;
  readonly title: string;
  readonly authorName: string | null;
  readonly durationSec: number | null;
  readonly imageCount: number | null;
  readonly highPotentialReason: string | null;
  readonly isHighPotential: boolean;
  readonly recommendedFormat: 'IMAGE_NOTE' | 'LIGHT_VIDEO' | 'SPOKEN_SCRIPT';
  readonly status: 'NEW' | 'IGNORED' | 'CONVERTED';
}

export interface ViralTaskSummaryView {
  readonly id: string;
  readonly storeId: string;
  readonly sourceType: string;
  readonly title: string;
  readonly status: string;
  readonly updatedAt: string;
}

export interface ViralGeneView {
  readonly id: string;
  readonly scope: 'BRAND_SHARED' | 'STORE_ONLY';
  readonly name: string;
  readonly hookType: string;
  readonly recommendedFormat: 'IMAGE_NOTE' | 'LIGHT_VIDEO' | 'SPOKEN_SCRIPT';
  readonly reuseCount: number;
  readonly totalLeadsAttributed: number;
  readonly totalDealsWon: number;
}

export interface ViralRoiOverviewResponse {
  readonly canViewLeads: boolean;
  readonly summary: {
    readonly publishedCount: number;
    readonly totalExposure: number;
    readonly aggregateEngagementRate: number | null;
    readonly totalLeads?: number;
    readonly totalIntentA?: number;
    readonly totalWonDeals?: number;
    readonly totalWonAmountCents?: number;
  };
  readonly works: ReadonlyArray<{
    readonly publishItemId: string;
    readonly platform: string;
    readonly accountDisplayName: string;
    readonly title: string;
    readonly exposure: number;
    readonly metricsStatus: string;
    readonly leadCount?: number;
    readonly intentACount?: number;
    readonly wonDealCount?: number;
    readonly wonAmountCents?: number | null;
  }>;
}

export interface ViralTaskDetailResponse {
  readonly task: ViralTaskSummaryView;
  readonly drafts: ReadonlyArray<{
    readonly id: string;
    readonly version: number;
    readonly contentSnapshotHash: string;
    readonly platform: string;
    readonly contentFormat: 'IMAGE_NOTE' | 'LIGHT_VIDEO' | 'SPOKEN_SCRIPT';
    readonly title: string;
    readonly bodyText: string;
    readonly complianceStatus: 'PASS' | 'WARNING' | 'BLOCKED';
    readonly diffCheckStatus: 'PASS' | 'BLOCKED';
    readonly storyboardJson: ReadonlyArray<{
      readonly segmentId?: string;
      readonly timeRangeLabel?: string;
      readonly assetId?: string | null;
      readonly assetName?: string;
      readonly spokenText?: string;
    }>;
  }>;
  readonly publishItems: ReadonlyArray<{
    readonly id: string;
    readonly platform: string;
    readonly accountSlotId: string;
    readonly accountDisplayName: string;
    readonly status: string;
  }>;
}

export const viralApi = {
  getMonitors(storeId?: string, signal?: AbortSignal) {
    const qs = storeId ? `?storeId=${encodeURIComponent(storeId)}` : '';
    return merchantFetch<ViralMonitorsResponse>(`/api/v1/merchant/viral/monitors${qs}`, { signal });
  },
  saveMonitors(body: PutViralMonitorsBody) {
    return merchantFetch('/api/v1/merchant/viral/monitors', { method: 'PUT', body: JSON.stringify(body) });
  },
  listRadar(params: { storeId?: string; includeIgnored?: boolean }, signal?: AbortSignal) {
    const q = new URLSearchParams();
    if (params.storeId) q.set('storeId', params.storeId);
    if (params.includeIgnored) q.set('includeIgnored', 'true');
    const qs = q.toString();
    return merchantFetch<{ readonly items: readonly ViralRadarItemView[] }>(
      `/api/v1/merchant/viral/radar${qs ? `?${qs}` : ''}`,
      { signal },
    );
  },
  refreshRadar(storeId?: string) {
    return merchantFetch<{ readonly triggered: boolean; readonly cooldownSeconds: number }>(
      '/api/v1/merchant/viral/radar/refresh',
      { method: 'POST', body: JSON.stringify({ storeId }) },
    );
  },
  ignoreRadar(id: string) {
    return merchantFetch(`/api/v1/merchant/viral/radar/${encodeURIComponent(id)}/ignore`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  restoreRadar(id: string) {
    return merchantFetch(`/api/v1/merchant/viral/radar/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  feedTask(body: FeedViralTaskBody) {
    return merchantFetch<{ readonly id: string; readonly title: string }>('/api/v1/merchant/viral/tasks/feed', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  listTasks(storeId?: string, signal?: AbortSignal) {
    const qs = storeId ? `?storeId=${encodeURIComponent(storeId)}` : '';
    return merchantFetch<{ readonly items: readonly ViralTaskSummaryView[] }>(
      `/api/v1/merchant/viral/tasks${qs}`,
      { signal },
    );
  },
  getTaskDetail(taskId: string, signal?: AbortSignal) {
    return merchantFetch<ViralTaskDetailResponse>(
      `/api/v1/merchant/viral/tasks/${encodeURIComponent(taskId)}`,
      { signal },
    );
  },
  updateDraft(draftId: string, body: UpdateViralDraftBody) {
    return merchantFetch(`/api/v1/merchant/viral/drafts/${encodeURIComponent(draftId)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },
  publishTask(taskId: string, body: PublishViralTaskBody) {
    return merchantFetch(`/api/v1/merchant/viral/tasks/${encodeURIComponent(taskId)}/publish`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  retryPublishItem(itemId: string) {
    return merchantFetch(`/api/v1/merchant/viral/publish-items/${encodeURIComponent(itemId)}/retry`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  reconcilePublishItem(itemId: string, body: ReconcileViralPublishBody) {
    return merchantFetch(`/api/v1/merchant/viral/publish-items/${encodeURIComponent(itemId)}/reconcile`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  listGenes(storeId?: string, signal?: AbortSignal) {
    const qs = storeId ? `?storeId=${encodeURIComponent(storeId)}` : '';
    return merchantFetch<{ readonly items: readonly ViralGeneView[] }>(
      `/api/v1/merchant/viral/genes${qs}`,
      { signal },
    );
  },
  getRoiOverview(storeId?: string, signal?: AbortSignal) {
    const qs = storeId ? `?storeId=${encodeURIComponent(storeId)}` : '';
    return merchantFetch<ViralRoiOverviewResponse>(`/api/v1/merchant/viral/roi/summary${qs}`, { signal });
  },
  refreshWorkMetrics(itemId: string) {
    return merchantFetch(`/api/v1/merchant/viral/roi/works/${encodeURIComponent(itemId)}/refresh`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  listCandidateAssets(storeId?: string, signal?: AbortSignal) {
    const q = new URLSearchParams({ page: '1', pageSize: '20' });
    if (storeId) q.set('storeId', storeId);
    return merchantFetch<{ readonly items: ReadonlyArray<{ readonly id: string; readonly title: string; readonly kind?: string }> }>(
      `/api/v1/merchant/assets?${q.toString()}`,
      { signal },
    );
  },
  listDesktopSlots(platform?: string, signal?: AbortSignal) {
    const qs = platform ? `?platform=${encodeURIComponent(platform)}` : '';
    return merchantFetch<{ readonly items: ReadonlyArray<{ readonly id: string; readonly platform: string; readonly accountLabel?: string; readonly health?: string }> }>(
      `/api/v1/merchant/desktop/slots${qs}`,
      { signal },
    );
  },
};
